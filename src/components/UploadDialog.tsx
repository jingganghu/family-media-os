import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ImagePlus, RotateCcw, Upload, X } from 'lucide-react';
import type { Album, UploadResponse } from '../../shared/types';
import { uploadPhotos } from '../lib/api';

interface UploadDialogProps {
  albums: Album[];
  onClose: () => void;
  onComplete: (result: UploadResponse) => void;
}

type UploadState = 'selecting' | 'uploading' | 'complete' | 'error';

export function UploadDialog({ albums, onClose, onComplete }: UploadDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [albumId, setAlbumId] = useState(albums[0]?.id ?? 'family');
  const [state, setState] = useState<UploadState>('selecting');
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState('');
  const [previews, setPreviews] = useState<string[]>([]);
  const imageCount = files.filter((file) => !file.type.startsWith('video/')).length;
  const videoCount = files.length - imageCount;
  const selectionSummary = [
    imageCount ? `${imageCount} 张照片` : '',
    videoCount ? `${videoCount} 个视频` : '',
  ].filter(Boolean).join('、');

  useEffect(() => {
    const urls = files.slice(0, 6).map((file) => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach(URL.revokeObjectURL);
  }, [files]);

  const chooseFiles = (selected: FileList | null) => {
    if (!selected) return;
    setFiles(Array.from(selected));
    setState('selecting');
    setMessage('');
  };

  const startUpload = async () => {
    if (!files.length) return;
    setState('uploading');
    setProgress(0);
    try {
      const result = await uploadPhotos(files, albumId, setProgress);
      const duplicateCount = result.records.filter((record) => record.status === 'duplicate').length;
      const failedRecord = result.records.find((record) => record.status === 'failed');
      const pendingVideo = result.photos.some((photo) => photo.playbackStatus === 'pending');
      if (failedRecord && result.photos.length === 0) throw new Error(failedRecord.message ?? '目标存储设备不可用');
      setMessage(pendingVideo ? `已保存 ${result.photos.length} 项，视频播放版本正在生成` : failedRecord ? `已保存 ${result.photos.length} 项，另有影像未能写入` : duplicateCount ? `已保存 ${result.photos.length} 项，跳过 ${duplicateCount} 项重复影像` : `已安全保存 ${result.photos.length} 项影像`);
      setState('complete');
      onComplete(result);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '上传失败');
      setState('error');
    }
  };

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="upload-dialog" role="dialog" aria-modal="true" aria-labelledby="upload-title">
        <header className="dialog-header">
          <div>
            <p className="eyebrow">本次备份</p>
            <h2 id="upload-title">备份照片与视频</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="关闭">
            <X size={20} />
          </button>
        </header>

        {state === 'complete' ? (
          <div className="result-state">
            <span className="result-icon success"><Check size={28} /></span>
            <h3>备份完成</h3>
            <p>{message}</p>
            <button className="primary-button" type="button" onClick={onClose}>查看家庭影像</button>
          </div>
        ) : (
          <>
            <button className="file-drop" type="button" onClick={() => inputRef.current?.click()} disabled={state === 'uploading'}>
              <ImagePlus size={30} />
              <strong>{files.length ? `已选择 ${selectionSummary}` : '从手机相册选择'}</strong>
              <span>{files.length ? '点击可重新选择' : '支持照片以及 MP4、MOV、WebM 视频'}</span>
            </button>
            <input
              ref={inputRef}
              className="visually-hidden"
              type="file"
              accept="image/jpeg,image/png,image/webp,image/heic,image/heif,video/mp4,video/quicktime,video/webm,video/x-m4v"
              multiple
              onChange={(event) => chooseFiles(event.target.files)}
            />

            {previews.length > 0 && (
              <div className="preview-strip" aria-label="已选择影像预览">
                {previews.map((preview, index) => files[index].type.startsWith('video/')
                  ? <video key={preview} src={preview} aria-label={files[index].name} muted preload="metadata" />
                  : <img key={preview} src={preview} alt={files[index].name} />)}
                {files.length > previews.length && <span className="preview-more">+{files.length - previews.length}</span>}
              </div>
            )}

            <label className="select-field">
              <span>保存到</span>
              <div>
                <select value={albumId} onChange={(event) => setAlbumId(event.target.value)} disabled={state === 'uploading'}>
                  {albums.map((album) => <option key={album.id} value={album.id}>{album.name}</option>)}
                </select>
                <ChevronDown size={18} />
              </div>
            </label>

            {state === 'uploading' && (
              <div className="progress-block" aria-live="polite">
                <div className="progress-copy"><span>正在写入家庭影像库</span><strong>{progress}%</strong></div>
                <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>
              </div>
            )}
            {state === 'error' && <p className="error-message" role="alert">{message}</p>}

            <div className="dialog-actions">
              {state === 'error' && (
                <button className="secondary-button" type="button" onClick={startUpload}>
                  <RotateCcw size={18} /> 重试
                </button>
              )}
              <button className="primary-button" type="button" onClick={startUpload} disabled={!files.length || state === 'uploading'}>
                <Upload size={18} /> {state === 'uploading' ? '正在备份' : '开始备份'}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
