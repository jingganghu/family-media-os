import { constants } from 'node:fs';
import { access, mkdir, readFile, readdir, realpath, rename, statfs, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  MediaType,
  StorageCandidate,
  StoragePolicy,
  StorageSettings,
  StorageVolume,
  StorageVolumeStatus,
} from '../shared/types';
import type { ServerConfig } from './config';
import { isPathInside } from './storage-utils';

interface StorageData {
  volumes: StorageVolume[];
  policy: StoragePolicy;
}

interface VolumeUsage {
  usedBytes: number;
  mediaCount: number;
}

function normalizeMediaTypes(values: unknown): MediaType[] {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter((value): value is MediaType => value === 'image' || value === 'video'))];
}

export class StorageManager {
  private data: StorageData;
  private configQueue: Promise<void> = Promise.resolve();

  constructor(private readonly config: ServerConfig) {
    const defaultVolume: StorageVolume = {
      id: 'default',
      name: '默认存储',
      rootPath: config.photoRoot,
      mediaTypes: ['image', 'video'],
      isDefault: true,
    };
    this.data = {
      volumes: [defaultVolume],
      policy: { imageVolumeId: defaultVolume.id, videoVolumeId: defaultVolume.id },
    };
  }

  async init(): Promise<void> {
    await mkdir(path.dirname(this.config.storageFile), { recursive: true });
    let created = false;
    try {
      this.data = JSON.parse(await readFile(this.config.storageFile, 'utf8')) as StorageData;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      created = true;
      await this.persist();
    }
    if (created) await mkdir(this.getDefaultVolume().rootPath, { recursive: true });
    this.validatePolicy();
  }

  getDefaultVolume(): StorageVolume {
    return this.data.volumes.find((volume) => volume.isDefault) ?? this.data.volumes[0];
  }

  getVolume(volumeId: string | undefined): StorageVolume | undefined {
    return this.data.volumes.find((volume) => volume.id === (volumeId ?? this.getDefaultVolume().id));
  }

  getTargetVolume(mediaType: MediaType): StorageVolume {
    const volumeId = mediaType === 'image' ? this.data.policy.imageVolumeId : this.data.policy.videoVolumeId;
    const volume = this.getVolume(volumeId);
    if (!volume || !volume.mediaTypes.includes(mediaType)) throw new Error(`没有可用的${mediaType === 'image' ? '照片' : '视频'}存储位置`);
    return volume;
  }

  resolveMediaPath(volumeId: string | undefined, relativePath: string): string | undefined {
    const volume = this.getVolume(volumeId);
    if (!volume) return undefined;
    const candidate = path.join(volume.rootPath, relativePath);
    return isPathInside(volume.rootPath, candidate) ? candidate : undefined;
  }

  async assertWritable(volume: StorageVolume): Promise<void> {
    try {
      await access(volume.rootPath, constants.R_OK | constants.W_OK);
    } catch {
      throw new Error(`存储设备“${volume.name}”未连接或不可写`);
    }
  }

  async addVolume(input: { name: string; rootPath: string; mediaTypes: unknown }): Promise<StorageVolume> {
    const name = input.name.trim();
    if (!name || name.length > 40) throw new Error('存储名称不能为空且不能超过 40 个字符');
    const mediaTypes = normalizeMediaTypes(input.mediaTypes);
    if (!mediaTypes.length) throw new Error('请至少选择照片或视频一种类型');
    if (!path.isAbsolute(input.rootPath)) throw new Error('存储路径必须是绝对路径');

    const requestedPath = path.resolve(input.rootPath.trim());
    if (requestedPath === path.parse(requestedPath).root) throw new Error('不能将系统根目录设为影像存储位置');
    await mkdir(requestedPath, { recursive: true });
    const rootPath = await realpath(requestedPath);
    await access(rootPath, constants.R_OK | constants.W_OK);
    const probePath = path.join(rootPath, `.family-media-write-test-${randomUUID()}`);
    try {
      await writeFile(probePath, 'ok', { flag: 'wx' });
    } finally {
      await unlink(probePath).catch(() => undefined);
    }
    if (this.data.volumes.some((volume) => isPathInside(volume.rootPath, rootPath) || isPathInside(rootPath, volume.rootPath))) {
      throw new Error('存储位置不能与已有位置相同或互相嵌套');
    }

    const volume: StorageVolume = { id: randomUUID(), name, rootPath, mediaTypes };
    this.data.volumes.push(volume);
    await this.persist();
    return volume;
  }

  async updatePolicy(policy: StoragePolicy): Promise<StoragePolicy> {
    const imageVolume = this.getVolume(policy.imageVolumeId);
    const videoVolume = this.getVolume(policy.videoVolumeId);
    if (!imageVolume?.mediaTypes.includes('image')) throw new Error('所选存储位置不支持照片');
    if (!videoVolume?.mediaTypes.includes('video')) throw new Error('所选存储位置不支持视频');
    await Promise.all([this.assertWritable(imageVolume), this.assertWritable(videoVolume)]);
    this.data.policy = { imageVolumeId: imageVolume.id, videoVolumeId: videoVolume.id };
    await this.persist();
    return this.data.policy;
  }

  async removeVolume(volumeId: string, usage: VolumeUsage): Promise<void> {
    const volume = this.getVolume(volumeId);
    if (!volume) throw new Error('存储位置不存在');
    if (volume.isDefault) throw new Error('默认存储位置不能移除');
    if (usage.mediaCount > 0) throw new Error('请先迁移这个位置中的影像');
    if (this.data.policy.imageVolumeId === volumeId || this.data.policy.videoVolumeId === volumeId) {
      throw new Error('请先修改照片或视频的存储规则');
    }
    this.data.volumes = this.data.volumes.filter((candidate) => candidate.id !== volumeId);
    await this.persist();
  }

  async getSettings(usageByVolume: Map<string, VolumeUsage>): Promise<StorageSettings> {
    const volumes = await Promise.all(this.data.volumes.map(async (volume): Promise<StorageVolumeStatus> => {
      const usage = usageByVolume.get(volume.id) ?? { usedBytes: 0, mediaCount: 0 };
      try {
        await access(volume.rootPath, constants.R_OK | constants.W_OK);
        const fileSystem = await statfs(volume.rootPath);
        return {
          ...volume,
          online: true,
          writable: true,
          freeBytes: fileSystem.bavail * fileSystem.bsize,
          totalBytes: fileSystem.blocks * fileSystem.bsize,
          ...usage,
        };
      } catch {
        return { ...volume, online: false, writable: false, ...usage };
      }
    }));
    return { volumes, policy: { ...this.data.policy }, candidates: await this.listCandidates() };
  }

  private async listCandidates(): Promise<StorageCandidate[]> {
    if (process.platform !== 'darwin') return [];
    try {
      const entries = await readdir('/Volumes', { withFileTypes: true });
      return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => ({ name: entry.name, rootPath: path.join('/Volumes', entry.name, 'FamilyMedia') }));
    } catch {
      return [];
    }
  }

  private validatePolicy(): void {
    const fallbackId = this.getDefaultVolume().id;
    if (!this.getVolume(this.data.policy.imageVolumeId)?.mediaTypes.includes('image')) this.data.policy.imageVolumeId = fallbackId;
    if (!this.getVolume(this.data.policy.videoVolumeId)?.mediaTypes.includes('video')) this.data.policy.videoVolumeId = fallbackId;
  }

  private persist(): Promise<void> {
    const task = this.configQueue.then(async () => {
      const temporaryFile = `${this.config.storageFile}.${randomUUID()}.tmp`;
      await writeFile(temporaryFile, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
      try {
        await rename(temporaryFile, this.config.storageFile);
      } catch (error) {
        await unlink(temporaryFile).catch(() => undefined);
        throw error;
      }
    });
    this.configQueue = task.then(() => undefined, () => undefined);
    return task;
  }
}
