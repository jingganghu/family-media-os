import { useEffect, useState } from 'react';
import { Check, Copy, LoaderCircle, QrCode, Share2, X } from 'lucide-react';
import QRCode from 'qrcode';
import type { MediaShare, Photo } from '../../shared/types';
import { api } from '../lib/api';

interface ShareDialogProps {
  photo: Photo;
  onClose: () => void;
}

export function ShareDialog({ photo, onClose }: ShareDialogProps) {
  const [lifetimeHours, setLifetimeHours] = useState(24);
  const [share, setShare] = useState<MediaShare | null>(null);
  const [qrCode, setQrCode] = useState('');
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!share) return;
    void QRCode.toDataURL(share.url, { width: 220, margin: 2, errorCorrectionLevel: 'M' })
      .then(setQrCode)
      .catch(() => setError('二维码生成失败，请复制分享链接'));
  }, [share]);

  const createShare = async () => {
    setCreating(true);
    setError('');
    try {
      setShare(await api.createShare(photo.id, lifetimeHours));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '创建分享失败');
    } finally {
      setCreating(false);
    }
  };

  const copyShare = async () => {
    if (!share) return;
    try {
      await navigator.clipboard.writeText(`家影分享：${share.url}\n提取码：${share.passcode}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('复制失败，请手动复制链接和提取码');
    }
  };

  return (
    <div className="dialog-backdrop share-dialog-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="share-dialog" role="dialog" aria-modal="true" aria-labelledby="share-title">
        <header className="dialog-header"><div><p className="eyebrow">临时访问</p><h2 id="share-title">分享这项影像</h2></div><button className="icon-button" type="button" onClick={onClose} aria-label="关闭"><X size={20} /></button></header>
        {share ? (
          <div className="share-result">
            <div className="share-qr">{qrCode ? <img src={qrCode} alt="扫码打开临时分享" /> : <QrCode size={88} />}</div>
            <div className="share-result-copy"><strong>分享已创建</strong><span>有效期至 {new Date(share.expiresAt).toLocaleString('zh-CN')}</span><code>{share.url}</code><p>提取码 <b>{share.passcode}</b></p></div>
            <button className="primary-button" type="button" onClick={() => void copyShare()}>{copied ? <Check size={17} /> : <Copy size={17} />}{copied ? '已复制' : '复制链接和提取码'}</button>
          </div>
        ) : (
          <div className="share-form">
            <div className="share-file"><Share2 size={20} /><div><strong>{photo.originalName}</strong><span>只分享当前这一项影像</span></div></div>
            <label className="form-field"><span>分享有效期</span><select value={lifetimeHours} onChange={(event) => setLifetimeHours(Number(event.target.value))}><option value={1}>1 小时</option><option value={24}>1 天</option><option value={72}>3 天</option><option value={168}>7 天</option></select></label>
            <p className="share-note">系统会生成随机 4 位提取码。对方需要连接同一个家庭 Wi-Fi 才能打开、预览和下载。</p>
            {error && <p className="error-message" role="alert">{error}</p>}
            <div className="dialog-actions"><button className="secondary-button" type="button" onClick={onClose}>取消</button><button className="primary-button" type="button" onClick={() => void createShare()} disabled={creating}>{creating ? <LoaderCircle className="spin" size={17} /> : <Share2 size={17} />}创建临时分享</button></div>
          </div>
        )}
      </section>
    </div>
  );
}
