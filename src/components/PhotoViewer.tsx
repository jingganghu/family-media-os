import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Download, HardDrive, Maximize2, MoreVertical, Share2, Trash2, X } from 'lucide-react';
import type { Photo } from '../../shared/types';
import { api } from '../lib/api';
import { ShareDialog } from './ShareDialog';

interface PhotoViewerProps {
  photo: Photo;
  albumName: string;
  hasPrevious: boolean;
  hasNext: boolean;
  itemPosition: number;
  itemCount: number;
  canDelete: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
  onDeleted: (photo: Photo) => void;
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(value));
}

function formatBytes(bytes: number): string {
  return bytes < 1024 ** 2 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function PhotoViewer({
  photo,
  albumName,
  hasPrevious,
  hasNext,
  itemPosition,
  itemCount,
  canDelete,
  onPrevious,
  onNext,
  onClose,
  onDeleted,
}: PhotoViewerProps) {
  const touchStartX = useRef<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [playbackError, setPlaybackError] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [error, setError] = useState('');
  const isVideo = (photo.mediaType ?? (photo.mimeType.startsWith('video/') ? 'video' : 'image')) === 'video';
  const mediaLabel = isVideo ? '视频' : '照片';

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowLeft' && hasPrevious) onPrevious();
      if (event.key === 'ArrowRight' && hasNext) onNext();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasNext, hasPrevious, onClose, onNext, onPrevious]);

  useEffect(() => {
    setConfirmingDelete(false);
    setPlaybackError(false);
    setMenuOpen(false);
    setShareOpen(false);
    setError('');
  }, [photo.id]);

  const finishSwipe = (clientX: number) => {
    if (touchStartX.current === null || isVideo) return;
    const distance = clientX - touchStartX.current;
    touchStartX.current = null;
    if (distance > 50 && hasPrevious) onPrevious();
    if (distance < -50 && hasNext) onNext();
  };

  const deletePhoto = async () => {
    setDeleting(true);
    setError('');
    try {
      await api.deletePhoto(photo.id);
      onDeleted(photo);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '影像删除失败');
      setDeleting(false);
    }
  };

  const enterFullscreen = async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      await video.requestFullscreen();
    } catch {
      setError('当前浏览器不支持全屏播放，请使用视频控件中的全屏按钮');
    }
  };

  return (
    <div className={`viewer-backdrop ${isVideo ? 'video-viewer-backdrop' : ''}`} role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className={`photo-viewer ${isVideo ? 'video-viewer' : ''}`} role="dialog" aria-modal="true" aria-label={`查看 ${photo.originalName}`}>
        <div
          className={`viewer-stage ${isVideo ? 'video-stage' : 'image-stage'}`}
          onTouchStart={(event) => { touchStartX.current = event.touches[0]?.clientX ?? null; }}
          onTouchEnd={(event) => finishSwipe(event.changedTouches[0]?.clientX ?? 0)}
        >
          <button className="viewer-close" type="button" onClick={onClose} aria-label="关闭影像"><X size={22} /></button>
          <button className="viewer-arrow previous" type="button" onClick={onPrevious} disabled={!hasPrevious} aria-label="上一项"><ChevronLeft size={28} /></button>
          {isVideo ? (
            <video ref={videoRef} key={photo.id} controls playsInline preload="metadata" onError={() => setPlaybackError(true)}>
              <source src={photo.playbackUrl ?? photo.url} type={photo.playbackUrl ? 'video/mp4' : photo.mimeType} />
            </video>
          ) : <img src={photo.url} alt={photo.originalName} />}
          {isVideo && !confirmingDelete && !playbackError && (
            <div className="video-viewer-menu">
              <button className="video-more-button" type="button" onClick={() => setMenuOpen((open) => !open)} aria-label="更多视频操作" aria-expanded={menuOpen}><MoreVertical size={21} /></button>
              {menuOpen && <div className="video-action-menu"><button type="button" onClick={() => { setMenuOpen(false); void enterFullscreen(); }}><Maximize2 size={17} />全屏播放</button><a href={api.photoDownloadUrl(photo.id)} download={photo.originalName} onClick={() => setMenuOpen(false)}><Download size={17} />保存原视频</a><button type="button" onClick={() => { setMenuOpen(false); setShareOpen(true); }}><Share2 size={17} />临时分享</button>{canDelete && <button className="danger-item" type="button" onClick={() => { setMenuOpen(false); setConfirmingDelete(true); }}><Trash2 size={17} />删除视频</button>}</div>}
            </div>
          )}
          {isVideo && confirmingDelete && canDelete && (
            <div className="video-delete-confirm">
              <strong>永久删除这个视频？</strong>
              <span>视频将从家庭硬盘中移除，此操作无法撤销。</span>
              {error && <em role="alert">{error}</em>}
              <div><button type="button" onClick={() => setConfirmingDelete(false)} disabled={deleting}>取消</button><button type="button" onClick={() => void deletePhoto()} disabled={deleting}>{deleting ? '正在删除' : '确认删除'}</button></div>
            </div>
          )}
          {playbackError && (
            <div className="playback-error" role="alert">
              <strong>当前浏览器无法播放这个视频</strong>
              <span>原视频已安全保存，可以下载后播放。</span>
              <a href={api.photoDownloadUrl(photo.id)} download={photo.originalName}>保存原视频</a>
            </div>
          )}
          <button className="viewer-arrow next" type="button" onClick={onNext} disabled={!hasNext} aria-label="下一项"><ChevronRight size={28} /></button>
        </div>
        <aside className="viewer-details">
          <div className="viewer-heading">
            <p className="eyebrow">{albumName}</p>
            <h2>{photo.originalName}</h2>
          </div>
          <div className="viewer-pagination" aria-label={`第 ${itemPosition} 项，共 ${itemCount} 项`}>
            <button type="button" onClick={onPrevious} disabled={!hasPrevious}><ChevronLeft size={17} />上一项</button>
            <strong>{itemPosition} / {itemCount}</strong>
            <button type="button" onClick={onNext} disabled={!hasNext}>下一项<ChevronRight size={17} /></button>
          </div>
          <dl className="photo-metadata">
            {photo.takenAt && <div><dt><CalendarDays size={17} />拍摄时间</dt><dd>{formatDate(photo.takenAt)}</dd></div>}
            <div><dt><HardDrive size={17} />上传时间</dt><dd>{formatDate(photo.createdAt)}</dd></div>
            <div><dt>文件大小</dt><dd>{formatBytes(photo.size)}</dd></div>
          </dl>

          {confirmingDelete && canDelete ? (
            <div className="delete-confirmation">
              <strong>永久删除这个{mediaLabel}？</strong>
              <p>{mediaLabel}将从家庭硬盘中移除，此操作无法撤销。</p>
              {error && <p className="viewer-error" role="alert">{error}</p>}
              <div>
                <button className="secondary-button" type="button" onClick={() => setConfirmingDelete(false)} disabled={deleting}>取消</button>
                <button className="danger-button" type="button" onClick={deletePhoto} disabled={deleting}><Trash2 size={17} />{deleting ? '正在删除' : '确认删除'}</button>
              </div>
            </div>
          ) : (
            <div className="viewer-actions">
              <a className="primary-button" href={api.photoDownloadUrl(photo.id)} download={photo.originalName}><Download size={18} />{isVideo ? '保存原视频' : '保存原图'}</a>
              <button className="secondary-button" type="button" onClick={() => setShareOpen(true)}><Share2 size={18} />临时分享</button>
              {canDelete && <button className="delete-button" type="button" onClick={() => setConfirmingDelete(true)}><Trash2 size={18} />删除{mediaLabel}</button>}
            </div>
          )}
        </aside>
      </section>
      {shareOpen && <ShareDialog photo={photo} onClose={() => setShareOpen(false)} />}
    </div>
  );
}
