import { useEffect, useState } from 'react';
import { Download, LoaderCircle, LockKeyhole, ShieldCheck } from 'lucide-react';
import type { SharedMedia } from '../../shared/types';
import { api } from '../lib/api';

export function SharedMediaPage({ token }: { token: string }) {
  const [media, setMedia] = useState<SharedMedia | null>(null);
  const [passcode, setPasscode] = useState('');
  const [loading, setLoading] = useState(true);
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    try {
      setMedia(await api.sharedMedia(token));
      setError('');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '分享无法访问');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [token]);

  const unlock = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setUnlocking(true);
    setError('');
    try {
      await api.unlockShare(token, passcode);
      await load();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '提取码验证失败');
    } finally {
      setUnlocking(false);
    }
  };

  if (loading) return <main className="shared-page shared-loading"><LoaderCircle className="spin" size={26} />正在打开家庭影像分享...</main>;
  if (!media) return <main className="shared-page"><section className="shared-unavailable"><LockKeyhole size={30} /><h1>分享无法访问</h1><p>{error || '分享不存在或已经过期'}</p></section></main>;

  return (
    <main className="shared-page">
      <header className="shared-brand"><span className="brand-mark"><img src="/app-icon.png" alt="" /></span><div><strong>家影</strong><span>家庭影像临时分享</span></div></header>
      {media.unlocked ? (
        <section className="shared-content">
          <div className="shared-media-stage">
            {media.mediaType === 'video'
              ? <video controls playsInline src={media.mediaUrl} />
              : <img src={media.mediaUrl} alt={media.originalName} />}
          </div>
          <div className="shared-file-info"><div><strong>{media.originalName}</strong><span>分享有效期至 {new Date(media.expiresAt).toLocaleString('zh-CN')}</span></div><a className="primary-button" href={media.downloadUrl}><Download size={18} />下载原文件</a></div>
        </section>
      ) : (
        <form className="shared-unlock" onSubmit={unlock}>
          <span className="shared-lock"><LockKeyhole size={25} /></span>
          <h1>输入分享提取码</h1>
          <p>这是家庭局域网内的临时分享，验证后可以预览和下载原文件。</p>
          <label className="form-field"><span>4 位提取码</span><input value={passcode} inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="one-time-code" onChange={(event) => setPasscode(event.target.value.replace(/\D/g, '').slice(0, 4))} autoFocus /></label>
          {error && <p className="shared-error" role="alert">{error}</p>}
          <button className="primary-button" type="submit" disabled={passcode.length !== 4 || unlocking}>{unlocking ? <LoaderCircle className="spin" size={17} /> : <ShieldCheck size={17} />}{unlocking ? '正在验证' : '提取影像'}</button>
        </form>
      )}
    </main>
  );
}
