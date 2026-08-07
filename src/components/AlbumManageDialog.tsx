import { useState } from 'react';
import { AlertTriangle, LoaderCircle, Pencil, Trash2, X } from 'lucide-react';
import type { Album } from '../../shared/types';
import { api } from '../lib/api';

interface AlbumManageDialogProps {
  album: Album;
  onClose: () => void;
  onUpdated: (album: Album) => void;
  onDeleted: (deletedCount: number) => void;
}

export function AlbumManageDialog({ album, onClose, onUpdated, onDeleted }: AlbumManageDialogProps) {
  const [name, setName] = useState(album.name);
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState('');

  const rename = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim()) {
      setError('相册名称不能为空');
      return;
    }
    setSaving(true);
    setError('');
    try {
      onUpdated(await api.renameAlbum(album.id, name));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '相册重命名失败');
      setSaving(false);
    }
  };

  const deleteAlbum = async () => {
    setSaving(true);
    setError('');
    try {
      const result = await api.deleteAlbum(album.id);
      onDeleted(result.deletedCount);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '相册删除失败');
      setSaving(false);
    }
  };

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="album-manage-dialog" role="dialog" aria-modal="true" aria-labelledby="album-manage-title">
        <header className="dialog-header">
          <div><p className="eyebrow">影像库管理</p><h2 id="album-manage-title">管理相册</h2></div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="关闭"><X size={20} /></button>
        </header>
        {!confirmingDelete ? (
          <>
            <form className="album-manage-form" onSubmit={rename}>
              <label className="form-field"><span>相册名称</span><input value={name} maxLength={40} autoFocus onChange={(event) => setName(event.target.value)} /></label>
              {error && <p className="error-message" role="alert">{error}</p>}
              <div className="dialog-actions"><button className="secondary-button" type="button" onClick={onClose}>取消</button><button className="primary-button" type="submit" disabled={saving}>{saving ? <LoaderCircle className="spin" size={17} /> : <Pencil size={17} />}保存名称</button></div>
            </form>
            <div className="album-danger-zone"><strong>删除相册</strong><p>相册中的 {album.photoCount} 项照片与视频将永久删除，无法恢复。</p><button className="delete-button" type="button" onClick={() => setConfirmingDelete(true)}><Trash2 size={17} />删除相册及其中影像</button></div>
          </>
        ) : (
          <div className="album-delete-confirm">
            <span className="album-warning-icon"><AlertTriangle size={28} /></span>
            <h3>确认永久删除？</h3>
            <p>“{album.name}”中的 {album.photoCount} 项照片与视频都会从硬盘中删除。</p>
            {error && <p className="error-message" role="alert">{error}</p>}
            <div className="dialog-actions"><button className="secondary-button" type="button" onClick={() => setConfirmingDelete(false)} disabled={saving}>返回</button><button className="danger-button" type="button" onClick={() => void deleteAlbum()} disabled={saving}>{saving ? <LoaderCircle className="spin" size={17} /> : <Trash2 size={17} />}确认永久删除</button></div>
          </div>
        )}
      </section>
    </div>
  );
}
