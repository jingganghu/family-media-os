import { constants, createReadStream } from 'node:fs';
import { access, copyFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import exifr from 'exifr';
import type { Express } from 'express';
import type { Album, BackupRecord, MediaType, Photo, UploadResponse } from '../shared/types';
import type { ServerConfig } from './config';
import type { StorageManager } from './storage-manager';
import { createRelativePhotoPath, createStoredName, isPathInside } from './storage-utils';

const execFileAsync = promisify(execFile);

interface StoreData {
  albums: Omit<Album, 'photoCount' | 'coverUrl'>[];
  photos: Omit<Photo, 'url'>[];
  backups: BackupRecord[];
}

interface VolumeUsage {
  usedBytes: number;
  mediaCount: number;
}

const initialData: StoreData = {
  albums: [
    { id: 'family', name: '我们的家', description: '每个普通日子，都值得被好好收下。', createdAt: new Date().toISOString() },
    { id: 'children', name: '成长记录', description: '孩子的每一次变化。', createdAt: new Date().toISOString() },
    { id: 'parents', name: '爸妈的时光', description: '把陪伴留得更久一些。', createdAt: new Date().toISOString() },
  ],
  photos: [],
  backups: [],
};

async function checksumFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function extractTakenAt(filePath: string): Promise<string | undefined> {
  try {
    const metadata = await exifr.parse(filePath, { pick: ['DateTimeOriginal', 'CreateDate'] });
    const value = metadata?.DateTimeOriginal ?? metadata?.CreateDate;
    if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
    if (typeof value === 'string') {
      const parsed = new Date(value.replace(/^([0-9]{4}):([0-9]{2}):([0-9]{2})/, '$1-$2-$3'));
      if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    }
  } catch {
    // EXIF is optional; malformed metadata must not block photo backup.
  }
  return undefined;
}

async function moveFile(source: string, destination: string): Promise<void> {
  try {
    await rename(source, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    await copyFile(source, destination);
    await unlink(source);
  }
}

function getMediaType(photo: Pick<Photo, 'mediaType' | 'mimeType'>): MediaType {
  return photo.mediaType ?? (photo.mimeType.startsWith('video/') ? 'video' : 'image');
}

export class PhotoStore {
  private data: StoreData = structuredClone(initialData);
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly checksumLocks = new Map<string, Promise<void>>();
  private videoQueue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly config: ServerConfig,
    private readonly storageManager: StorageManager,
  ) {}

  async init(): Promise<void> {
    this.closed = false;
    await Promise.all([
      mkdir(this.config.dataRoot, { recursive: true }),
      mkdir(this.config.previewRoot, { recursive: true }),
      mkdir(this.config.tempRoot, { recursive: true }),
    ]);

    try {
      this.data = JSON.parse(await readFile(this.config.indexFile, 'utf8')) as StoreData;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await this.persist();
    }

    let migrated = false;
    const defaultVolumeId = this.storageManager.getDefaultVolume().id;
    for (const photo of this.data.photos) {
      if (!photo.mediaType) {
        photo.mediaType = getMediaType(photo);
        migrated = true;
      }
      if (!photo.volumeId) {
        photo.volumeId = defaultVolumeId;
        migrated = true;
      }
    }
    if (migrated) await this.persist();
    await this.backfillVideoDerivatives();
  }

  getAlbums(): Album[] {
    return this.data.albums.map((album) => {
      const photos = this.data.photos.filter((photo) => photo.albumId === album.id);
      const latestItems = [...photos].reverse();
      const latestImage = latestItems.find((photo) => getMediaType(photo) === 'image');
      const latestVideo = latestItems.find((photo) => photo.thumbnailUrl);
      return {
        ...album,
        photoCount: photos.length,
        coverUrl: latestImage ? this.mediaUrl(latestImage.id) : latestVideo?.thumbnailUrl,
      };
    });
  }

  getPhotos(
    albumId?: string,
    sortBy: 'uploadedAt' | 'takenAt' = 'uploadedAt',
    order: 'asc' | 'desc' = 'desc',
  ): Photo[] {
    const photos = this.data.photos
      .filter((photo) => !albumId || photo.albumId === albumId)
      .map((photo) => this.hydratePhoto(photo));

    return photos.sort((first, second) => {
      const firstTime = sortBy === 'takenAt' && first.takenAt ? Date.parse(first.takenAt) : sortBy === 'uploadedAt' ? Date.parse(first.createdAt) : null;
      const secondTime = sortBy === 'takenAt' && second.takenAt ? Date.parse(second.takenAt) : sortBy === 'uploadedAt' ? Date.parse(second.createdAt) : null;
      if (firstTime === null && secondTime !== null) return 1;
      if (firstTime !== null && secondTime === null) return -1;
      if (firstTime === null && secondTime === null) {
        const fallbackDifference = Date.parse(first.createdAt) - Date.parse(second.createdAt);
        return order === 'asc' ? fallbackDifference : -fallbackDifference;
      }
      const difference = (firstTime ?? 0) - (secondTime ?? 0);
      return order === 'asc' ? difference : -difference;
    });
  }

  getPhotoFile(photoId: string): { photo: Photo; absolutePath: string } | undefined {
    const storedPhoto = this.data.photos.find((photo) => photo.id === photoId);
    if (!storedPhoto) return undefined;
    const absolutePath = this.storageManager.resolveMediaPath(storedPhoto.volumeId, storedPhoto.relativePath);
    if (!absolutePath) return undefined;
    return { photo: this.hydratePhoto(storedPhoto), absolutePath };
  }

  async deletePhoto(photoId: string): Promise<Photo | undefined> {
    const target = this.getPhotoFile(photoId);
    if (!target) return undefined;
    try {
      await access(target.absolutePath);
    } catch {
      throw new Error('原文件所在的存储设备未连接，无法删除');
    }

    const derivativePaths = [target.photo.playbackUrl, target.photo.thumbnailUrl]
      .filter((url): url is string => Boolean(url?.startsWith('/previews/')))
      .map((url) => path.join(this.config.previewRoot, url.slice('/previews/'.length)))
      .filter((candidate) => isPathInside(this.config.previewRoot, candidate));
    for (const filePath of [target.absolutePath, ...derivativePaths]) {
      try {
        await unlink(filePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    this.data.photos = this.data.photos.filter((photo) => photo.id !== photoId);
    await this.persist();
    return target.photo;
  }

  getBackups(): BackupRecord[] {
    return this.data.backups.slice(-30).reverse();
  }

  getSummary(): { photoCount: number; imageCount: number; videoCount: number; usedBytes: number } {
    const videoCount = this.data.photos.filter((photo) => getMediaType(photo) === 'video').length;
    return {
      photoCount: this.data.photos.length,
      imageCount: this.data.photos.length - videoCount,
      videoCount,
      usedBytes: this.data.photos.reduce((total, photo) => total + photo.size, 0),
    };
  }

  getVolumeUsage(): Map<string, VolumeUsage> {
    const usage = new Map<string, VolumeUsage>();
    for (const photo of this.data.photos) {
      const volumeId = photo.volumeId ?? this.storageManager.getDefaultVolume().id;
      const current = usage.get(volumeId) ?? { usedBytes: 0, mediaCount: 0 };
      current.usedBytes += photo.size;
      current.mediaCount += 1;
      usage.set(volumeId, current);
    }
    return usage;
  }

  hasAlbum(albumId: string): boolean {
    return this.data.albums.some((album) => album.id === albumId);
  }

  async createAlbum(name: string, description = ''): Promise<Album> {
    const trimmedName = name.trim();
    const trimmedDescription = description.trim();
    if (!trimmedName || trimmedName.length > 40) throw new Error('相册名称不能为空且不能超过 40 个字符');
    if (trimmedDescription.length > 120) throw new Error('相册说明不能超过 120 个字符');
    if (this.data.albums.some((album) => album.name === trimmedName)) throw new Error('已经存在同名相册');

    const album = { id: randomUUID(), name: trimmedName, description: trimmedDescription, createdAt: new Date().toISOString() };
    this.data.albums.push(album);
    await this.persist();
    return { ...album, photoCount: 0 };
  }

  async renameAlbum(albumId: string, name: string): Promise<Album | undefined> {
    const album = this.data.albums.find((candidate) => candidate.id === albumId);
    if (!album) return undefined;
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length > 40) throw new Error('相册名称不能为空且不能超过 40 个字符');
    if (this.data.albums.some((candidate) => candidate.id !== albumId && candidate.name === trimmedName)) throw new Error('已经存在同名相册');
    album.name = trimmedName;
    await this.persist();
    return this.getAlbums().find((candidate) => candidate.id === albumId);
  }

  async deleteAlbum(albumId: string): Promise<{ deletedAlbumId: string; deletedCount: number } | undefined> {
    const album = this.data.albums.find((candidate) => candidate.id === albumId);
    if (!album) return undefined;
    if (this.data.albums.length <= 1) throw new Error('至少需要保留一个相册');

    const photos = this.data.photos.filter((photo) => photo.albumId === albumId);
    const files = photos.flatMap((photo) => {
      const target = this.getPhotoFile(photo.id);
      if (!target) throw new Error(`无法定位“${photo.originalName}”的存储位置`);
      const derivatives = [target.photo.playbackUrl, target.photo.thumbnailUrl]
        .filter((url): url is string => Boolean(url?.startsWith('/previews/')))
        .map((url) => path.join(this.config.previewRoot, url.slice('/previews/'.length)))
        .filter((candidate) => isPathInside(this.config.previewRoot, candidate));
      return [{ source: target.absolutePath, root: path.dirname(target.absolutePath) }, ...derivatives.map((source) => ({ source, root: this.config.previewRoot }))];
    });
    for (const file of files) {
      try {
        await access(file.source);
      } catch {
        throw new Error('相册中有影像所在的存储设备未连接，已取消删除');
      }
    }

    const trashFiles: { source: string; trash: string }[] = [];
    try {
      for (const file of files) {
        const trash = path.join(file.root, '.family-trash', randomUUID());
        await mkdir(path.dirname(trash), { recursive: true });
        await rename(file.source, trash);
        trashFiles.push({ source: file.source, trash });
      }
      const previousPhotos = this.data.photos;
      const previousAlbums = this.data.albums;
      this.data.photos = previousPhotos.filter((photo) => photo.albumId !== albumId);
      this.data.albums = previousAlbums.filter((candidate) => candidate.id !== albumId);
      try {
        await this.persist();
      } catch (error) {
        this.data.photos = previousPhotos;
        this.data.albums = previousAlbums;
        for (const file of trashFiles.reverse()) await rename(file.trash, file.source).catch(() => undefined);
        throw error;
      }
      for (const file of trashFiles) await unlink(file.trash).catch(() => undefined);
      return { deletedAlbumId: albumId, deletedCount: photos.length };
    } catch (error) {
      for (const file of trashFiles.reverse()) await rename(file.trash, file.source).catch(() => undefined);
      throw error;
    }
  }

  async importFiles(files: Express.Multer.File[], albumId: string): Promise<UploadResponse> {
    const photos: Photo[] = [];
    const records: BackupRecord[] = [];

    for (const file of files) {
      try {
        const checksum = await checksumFile(file.path);
        const previousLock = this.checksumLocks.get(checksum);
        if (previousLock) await previousLock;
        let releaseLock!: () => void;
        const currentLock = new Promise<void>((resolve) => { releaseLock = resolve; });
        this.checksumLocks.set(checksum, currentLock);
        try {
          const duplicate = this.data.photos.find((photo) => photo.checksum === checksum);
          if (duplicate) {
            await unlink(file.path);
            records.push(this.createRecord(file, 'duplicate', '影像已备份，无需重复上传'));
            continue;
          }

          const mediaType: MediaType = file.mimetype.startsWith('video/') ? 'video' : 'image';
          const volume = this.storageManager.getTargetVolume(mediaType);
          await this.storageManager.assertWritable(volume);
          const takenAt = mediaType === 'image' ? await extractTakenAt(file.path) : undefined;
          const storedName = createStoredName(checksum, file.mimetype);
          const relativePath = createRelativePhotoPath(albumId, new Date(), storedName);
          const destination = this.storageManager.resolveMediaPath(volume.id, relativePath);
          if (!destination) throw new Error('无效的存储路径');

          await mkdir(path.dirname(destination), { recursive: true });
          await moveFile(file.path, destination);

          const storedPhoto: Omit<Photo, 'url'> = {
            id: randomUUID(),
            albumId,
            originalName: file.originalname,
            storedName,
            relativePath,
            mimeType: file.mimetype,
            mediaType,
            volumeId: volume.id,
            size: file.size,
            checksum,
            createdAt: new Date().toISOString(),
            takenAt,
            playbackStatus: mediaType === 'video' ? 'pending' : undefined,
          };
          this.data.photos.push(storedPhoto);
          photos.push(this.hydratePhoto(storedPhoto));
          records.push(this.createRecord(file, 'stored'));
        } finally {
          if (this.checksumLocks.get(checksum) === currentLock) this.checksumLocks.delete(checksum);
          releaseLock();
        }
      } catch (error) {
        await unlink(file.path).catch(() => undefined);
        records.push(this.createRecord(file, 'failed', error instanceof Error ? error.message : '上传失败'));
      }
    }

    this.data.backups.push(...records);
    await this.persist();
    for (const photo of photos) {
      if (getMediaType(photo) === 'video') this.enqueueVideoDerivatives(photo.id);
    }
    return { photos, records };
  }

  async migrateMedia(mediaType: MediaType, targetVolumeId: string): Promise<{ migratedCount: number; migratedBytes: number }> {
    const targetVolume = this.storageManager.getVolume(targetVolumeId);
    if (!targetVolume?.mediaTypes.includes(mediaType)) throw new Error('目标存储位置不支持这类影像');
    await this.storageManager.assertWritable(targetVolume);
    let migratedCount = 0;
    let migratedBytes = 0;

    for (const photo of this.data.photos.filter((item) => getMediaType(item) === mediaType && item.volumeId !== targetVolume.id)) {
      const sourcePath = this.storageManager.resolveMediaPath(photo.volumeId, photo.relativePath);
      const targetPath = this.storageManager.resolveMediaPath(targetVolume.id, photo.relativePath);
      if (!sourcePath || !targetPath) throw new Error(`无法解析“${photo.originalName}”的存储路径`);
      try {
        await access(sourcePath);
      } catch {
        throw new Error(`“${photo.originalName}”所在的存储设备未连接`);
      }

      await mkdir(path.dirname(targetPath), { recursive: true });
      let createdTarget = false;
      try {
        await copyFile(sourcePath, targetPath, constants.COPYFILE_EXCL);
        createdTarget = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const sourceVolumeId = photo.volumeId;
      try {
        if (await checksumFile(targetPath) !== photo.checksum) throw new Error(`“${photo.originalName}”迁移校验失败`);
        photo.volumeId = targetVolume.id;
        await this.persist();
      } catch (error) {
        photo.volumeId = sourceVolumeId;
        if (createdTarget) await unlink(targetPath).catch(() => undefined);
        throw error;
      }
      await unlink(sourcePath).catch(() => undefined);
      migratedCount += 1;
      migratedBytes += photo.size;
    }
    return { migratedCount, migratedBytes };
  }

  private hydratePhoto(photo: Omit<Photo, 'url'>): Photo {
    return { ...photo, volumeId: photo.volumeId ?? this.storageManager.getDefaultVolume().id, url: this.mediaUrl(photo.id) };
  }

  private mediaUrl(photoId: string): string {
    return `/media/${encodeURIComponent(photoId)}`;
  }

  private enqueueVideoDerivatives(photoId: string): void {
    if (this.closed) return;
    this.videoQueue = this.videoQueue.then(async () => {
      const photo = this.data.photos.find((candidate) => candidate.id === photoId);
      if (!photo || getMediaType(photo) !== 'video' || (photo.playbackUrl && photo.thumbnailUrl)) return;
      const sourcePath = this.storageManager.resolveMediaPath(photo.volumeId, photo.relativePath);
      if (!sourcePath) {
        photo.playbackStatus = 'failed';
        await this.persist();
        return;
      }
      try {
        await access(sourcePath);
      } catch {
        photo.playbackStatus = 'failed';
        await this.persist();
        return;
      }
      try {
        const derivatives = await this.createVideoDerivatives(photo.relativePath, photo.volumeId);
        Object.assign(photo, derivatives, { playbackStatus: derivatives.playbackUrl ? 'ready' : 'failed' });
        await this.persist();
      } catch (error) {
        photo.playbackStatus = 'failed';
        await this.persist();
        console.error('Video derivative generation failed', error);
      }
    }).catch((error) => {
      if (!this.closed) console.error('Video derivative generation failed', error);
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([this.videoQueue, this.writeQueue]);
  }

  private async backfillVideoDerivatives(): Promise<void> {
    let changed = false;
    for (const photo of this.data.photos) {
      if (getMediaType(photo) !== 'video') continue;
      if (photo.playbackUrl && photo.thumbnailUrl) {
        if (photo.playbackStatus !== 'ready') {
          photo.playbackStatus = 'ready';
          changed = true;
        }
        continue;
      }
      const derivatives = await this.createVideoDerivatives(photo.relativePath, photo.volumeId);
      Object.assign(photo, derivatives, { playbackStatus: derivatives.playbackUrl ? 'ready' : 'failed' });
      changed = true;
    }
    if (changed) await this.persist();
  }

  private async createVideoDerivatives(relativePath: string, volumeId?: string): Promise<Pick<Photo, 'playbackUrl' | 'thumbnailUrl'>> {
    const sourcePath = this.storageManager.resolveMediaPath(volumeId, relativePath);
    if (!sourcePath) return {};

    const parsedPath = path.posix.parse(relativePath);
    const derivativeBase = path.posix.join(parsedPath.dir, parsedPath.name);
    const playbackRelativePath = `${derivativeBase}.mp4`;
    const thumbnailRelativePath = `${derivativeBase}.jpg`;
    const playbackPath = path.join(this.config.previewRoot, playbackRelativePath);
    const thumbnailPath = path.join(this.config.previewRoot, thumbnailRelativePath);
    if (!isPathInside(this.config.previewRoot, playbackPath) || !isPathInside(this.config.previewRoot, thumbnailPath)) return {};

    await mkdir(path.dirname(playbackPath), { recursive: true });
    let playbackUrl: string | undefined;
    let thumbnailUrl: string | undefined;

    try {
      const { stdout } = await execFileAsync('ffprobe', [
        '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'json', sourcePath,
      ]);
      const probe = JSON.parse(stdout) as { streams?: { codec_name?: string }[] };
      const videoCodec = probe.streams?.[0]?.codec_name;
      const videoArguments = videoCodec === 'h264'
        ? ['-c:v', 'copy']
        : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p'];
      await execFileAsync('ffmpeg', [
        '-y', '-v', 'error', '-i', sourcePath, '-map', '0:v:0', '-map', '0:a?',
        ...videoArguments, '-c:a', 'aac', '-movflags', '+faststart', playbackPath,
      ]);
      playbackUrl = `/previews/${playbackRelativePath}`;
    } catch {
      await unlink(playbackPath).catch(() => undefined);
    }

    try {
      await execFileAsync('ffmpeg', [
        '-y', '-v', 'error', '-ss', '0.1', '-i', sourcePath, '-frames:v', '1',
        '-vf', 'scale=640:-2', '-q:v', '3', thumbnailPath,
      ]);
      thumbnailUrl = `/previews/${thumbnailRelativePath}`;
    } catch {
      await unlink(thumbnailPath).catch(() => undefined);
    }

    return { playbackUrl, thumbnailUrl };
  }

  private createRecord(file: Express.Multer.File, status: BackupRecord['status'], message?: string): BackupRecord {
    return { id: randomUUID(), fileName: file.originalname, status, createdAt: new Date().toISOString(), size: file.size, message };
  }

  private persist(): Promise<void> {
    const task = this.writeQueue.then(async () => {
      const temporaryFile = `${this.config.indexFile}.${randomUUID()}.tmp`;
      await writeFile(temporaryFile, JSON.stringify(this.data, null, 2), 'utf8');
      try {
        await rename(temporaryFile, this.config.indexFile);
      } catch (error) {
        await unlink(temporaryFile).catch(() => undefined);
        throw error;
      }
    });
    this.writeQueue = task.then(() => undefined, () => undefined);
    return task;
  }
}
