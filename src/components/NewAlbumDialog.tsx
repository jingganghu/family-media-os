import { useState } from 'react';
import { FolderPlus, LoaderCircle, X } from 'lucide-react';
import type { Album } from '../../shared/types';
import { api } from '../lib/api';

interface NewAlbumDialogProps {
  onClose: () => void;
  onCreated: (album: Album) => void;
}

export function NewAlbumDialog({ onClose, onCreated }: NewAlbumDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim()) {
      setError('请先填写相册名称');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const album = await api.createAlbum(name, description);
      onCreated(album);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '相册创建失败');
      setSubmitting(false);
    }
  };

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="new-album-dialog" role="dialog" aria-modal="true" aria-labelledby="new-album-title">
        <header className="dialog-header">
          <div>
            <p className="eyebrow">家庭相册</p>
            <h2 id="new-album-title">新建相册</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="关闭"><X size={20} /></button>
        </header>
        <form className="new-album-form" onSubmit={submit}>
          <div className="album-icon-large"><FolderPlus size={28} /></div>
          <label className="form-field">
            <span>相册名称</span>
            <input value={name} maxLength={40} placeholder="例如：2026 年春节" onChange={(event) => setName(event.target.value)} autoFocus />
          </label>
          <label className="form-field">
            <span>相册说明 <em>可选</em></span>
            <textarea value={description} maxLength={120} rows={3} placeholder="为这个相册留一句话" onChange={(event) => setDescription(event.target.value)} />
          </label>
          {error && <p className="error-message" role="alert">{error}</p>}
          <div className="dialog-actions">
            <button className="secondary-button" type="button" onClick={onClose} disabled={submitting}>取消</button>
            <button className="primary-button" type="submit" disabled={submitting}>
              {submitting ? <LoaderCircle className="spin" size={18} /> : <FolderPlus size={18} />} 创建相册
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
