import { useEffect, useMemo, useState } from 'react';
import { Check, Database, FolderOpen, HardDrive, LoaderCircle, Plus, RefreshCw, Trash2, Video } from 'lucide-react';
import type { StoragePolicy, StorageSettings, StorageVolumeStatus } from '../../shared/types';
import { api, isDesktopBrowser } from '../lib/api';

interface StorageManagerProps {
  settings: StorageSettings;
  onChanged: () => Promise<void>;
  onMessage: (message: string) => void;
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return '未知空间';
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export function StorageManager({ settings, onChanged, onMessage }: StorageManagerProps) {
  const [policy, setPolicy] = useState<StoragePolicy>(settings.policy);
  const [migrateImage, setMigrateImage] = useState(false);
  const [migrateVideo, setMigrateVideo] = useState(false);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ name: '', rootPath: '', image: true, video: true });
  const [error, setError] = useState('');
  const [pickerAvailable] = useState(() => isDesktopBrowser());
  const [picking, setPicking] = useState(false);

  useEffect(() => setPolicy(settings.policy), [settings.policy]);

  const imageVolumes = useMemo(() => settings.volumes.filter((volume) => volume.mediaTypes.includes('image')), [settings.volumes]);
  const videoVolumes = useMemo(() => settings.volumes.filter((volume) => volume.mediaTypes.includes('video')), [settings.volumes]);

  const savePolicy = async () => {
    setSaving(true);
    setError('');
    try {
      const previous = settings.policy;
      await api.updateStoragePolicy(policy);
      const migrations: Promise<unknown>[] = [];
      if (migrateImage && previous.imageVolumeId !== policy.imageVolumeId) migrations.push(api.migrateStorage('image', policy.imageVolumeId));
      if (migrateVideo && previous.videoVolumeId !== policy.videoVolumeId) migrations.push(api.migrateStorage('video', policy.videoVolumeId));
      const results = await Promise.all(migrations) as { migratedCount: number }[];
      const migratedCount = results.reduce((total, result) => total + result.migratedCount, 0);
      await onChanged();
      onMessage(migratedCount ? `规则已保存，已迁移 ${migratedCount} 项影像` : '存储规则已保存');
      setMigrateImage(false);
      setMigrateVideo(false);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '存储规则保存失败');
    } finally {
      setSaving(false);
    }
  };

  const chooseDirectory = async () => {
    setPicking(true);
    setError('');
    try {
      const result = await api.chooseStorageDirectory();
      setForm((current) => ({ ...current, name: current.name || result.name, rootPath: result.rootPath }));
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : '目录选择失败';
      if (!message.includes('取消')) setError(message);
    } finally {
      setPicking(false);
    }
  };

  const addVolume = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await api.addStorageVolume({
        name: form.name,
        rootPath: form.rootPath,
        mediaTypes: [form.image && 'image', form.video && 'video'].filter(Boolean) as ('image' | 'video')[],
      });
      await onChanged();
      setForm({ name: '', rootPath: '', image: true, video: true });
      setAdding(false);
      onMessage('存储位置已添加');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '存储位置添加失败');
    } finally {
      setSaving(false);
    }
  };

  const removeVolume = async (volume: StorageVolumeStatus) => {
    if (!window.confirm(`确认移除“${volume.name}”吗？`)) return;
    setError('');
    try {
      await api.removeStorageVolume(volume.id);
      await onChanged();
      onMessage('存储位置已移除');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '存储位置移除失败');
    }
  };

  return (
    <section className="storage-manager">
      <header className="storage-manager-header">
        <div><p className="eyebrow">多存储卷</p><h2>存储位置</h2><p>照片和视频可以分别保存到不同硬盘。</p></div>
        <button className="secondary-button compact-action" type="button" onClick={() => void onChanged()}><RefreshCw size={16} />刷新</button>
      </header>

      <div className="storage-volume-list">
        {settings.volumes.map((volume) => (
          <div className="storage-volume" key={volume.id}>
            <span className={`storage-volume-icon ${volume.online ? '' : 'offline'}`}><HardDrive size={20} /></span>
            <div className="storage-volume-info"><strong>{volume.name}{volume.isDefault && <em>默认</em>}</strong><span>{volume.rootPath}</span><small>{volume.online ? `在线 · 已用 ${formatBytes(volume.usedBytes)} · 可用 ${formatBytes(volume.freeBytes)}` : '设备未连接'}</small></div>
            <div className="storage-volume-actions"><span className={volume.online ? 'online-label' : 'offline-label'}>{volume.online ? '在线' : '离线'}</span>{!volume.isDefault && <button className="icon-button" type="button" onClick={() => void removeVolume(volume)} aria-label={`移除 ${volume.name}`}><Trash2 size={17} /></button>}</div>
          </div>
        ))}
      </div>

      <div className="storage-policy">
        <div className="storage-policy-heading"><Database size={20} /><div><strong>影像分配规则</strong><span>更换规则后可选择迁移已有文件</span></div></div>
        <PolicyRow icon={HardDrive} label="照片保存到" value={policy.imageVolumeId} volumes={imageVolumes} onChange={(value) => setPolicy((current) => ({ ...current, imageVolumeId: value }))} />
        <PolicyRow icon={Video} label="视频保存到" value={policy.videoVolumeId} volumes={videoVolumes} onChange={(value) => setPolicy((current) => ({ ...current, videoVolumeId: value }))} />
        <label className="migration-check"><input type="checkbox" checked={migrateImage} onChange={(event) => setMigrateImage(event.target.checked)} /> 保存规则变更后迁移已有照片</label>
        <label className="migration-check"><input type="checkbox" checked={migrateVideo} onChange={(event) => setMigrateVideo(event.target.checked)} /> 保存规则变更后迁移已有视频</label>
        <button className="primary-button storage-save" type="button" onClick={() => void savePolicy()} disabled={saving}><Check size={17} />保存存储规则</button>
      </div>

      {adding ? (
        <form className="add-volume-form" onSubmit={addVolume}>
          <div className="storage-policy-heading"><Plus size={20} /><div><strong>添加存储位置</strong><span>移动硬盘请先连接到电脑</span></div></div>
          <label className="form-field"><span>显示名称</span><input required maxLength={40} value={form.name} placeholder="例如：家庭视频盘" onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} /></label>
          <label className="form-field"><span>服务端路径</span><div className="path-input-row"><input required value={form.rootPath} placeholder="例如：/Volumes/FamilyVideo/Media" onChange={(event) => setForm((current) => ({ ...current, rootPath: event.target.value }))} />{pickerAvailable && <button className="icon-button path-picker" type="button" onClick={() => void chooseDirectory()} disabled={picking} aria-label="打开系统目录选择器" title="打开系统目录选择器">{picking ? <LoaderCircle className="spin" size={17} /> : <FolderOpen size={17} />}</button>}</div></label>
          {settings.candidates.length > 0 && <div className="storage-candidates"><span>已挂载硬盘</span>{settings.candidates.map((candidate) => <button type="button" key={candidate.rootPath} onClick={() => setForm((current) => ({ ...current, name: current.name || candidate.name, rootPath: candidate.rootPath }))}>{candidate.name}</button>)}</div>}
          <div className="storage-type-checks"><label><input type="checkbox" checked={form.image} onChange={(event) => setForm((current) => ({ ...current, image: event.target.checked }))} />照片</label><label><input type="checkbox" checked={form.video} onChange={(event) => setForm((current) => ({ ...current, video: event.target.checked }))} />视频</label></div>
          <div className="dialog-actions"><button className="secondary-button" type="button" onClick={() => setAdding(false)}>取消</button><button className="primary-button" type="submit" disabled={saving}>{saving ? <LoaderCircle className="spin" size={17} /> : <Plus size={17} />}添加</button></div>
        </form>
      ) : <button className="add-volume-button" type="button" onClick={() => setAdding(true)}><Plus size={18} />添加存储位置</button>}
      {error && <p className="storage-error" role="alert">{error}</p>}
    </section>
  );
}

function PolicyRow({ icon: Icon, label, value, volumes, onChange }: { icon: typeof HardDrive; label: string; value: string; volumes: StorageVolumeStatus[]; onChange: (value: string) => void }) {
  return <label className="policy-row"><span><Icon size={17} /></span><strong>{label}</strong><select value={value} onChange={(event) => onChange(event.target.value)}>{volumes.map((volume) => <option key={volume.id} value={volume.id}>{volume.name}{volume.online ? '' : '（离线）'}</option>)}</select></label>;
}
