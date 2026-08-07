import { useEffect, useState } from 'react';
import { Check, Copy, QrCode, RefreshCw, Smartphone } from 'lucide-react';
import QRCode from 'qrcode';
import type { AccessInfo } from '../../shared/types';
import { api, isDesktopBrowser } from '../lib/api';

export function AccessQrCard() {
  const [access, setAccess] = useState<AccessInfo | null>(null);
  const [qrCode, setQrCode] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isDesktopBrowser()) return;
    let active = true;
    void api.accessInfo()
      .then(async (result) => {
        const image = await QRCode.toDataURL(result.url, {
          width: 240,
          margin: 2,
          errorCorrectionLevel: 'M',
          color: { dark: '#20231f', light: '#ffffff' },
        });
        if (!active) return;
        setAccess(result);
        setQrCode(image);
      })
      .catch((requestError) => {
        if (active) setError(requestError instanceof Error ? requestError.message : '二维码生成失败');
      });
    return () => {
      active = false;
    };
  }, []);

  if (!isDesktopBrowser()) return null;

  const copyUrl = async () => {
    if (!access) return;
    try {
      await navigator.clipboard.writeText(access.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('复制失败，请手动复制访问地址');
    }
  };

  return (
    <section className="access-qr-card">
      <div className="access-qr-copy">
        <p className="eyebrow">家庭局域网</p>
        <h2>手机扫码访问</h2>
        <p>让家人扫描二维码，直接打开家庭影像库登录页。手机需要连接同一个 Wi-Fi。</p>
        {access && (
          <div className="access-url-row">
            <code>{access.url}</code>
            <button className="icon-button" type="button" onClick={() => void copyUrl()} aria-label="复制访问地址" title="复制访问地址">
              {copied ? <Check size={16} /> : <Copy size={16} />}
            </button>
          </div>
        )}
        {access && access.urls.length > 1 && <small className="access-url-note">检测到多个网络地址，当前二维码使用第一个地址。</small>}
        {error && <p className="access-qr-error" role="alert">{error}</p>}
        {!access && !error && <span className="access-loading"><RefreshCw className="spin" size={15} />正在生成二维码</span>}
      </div>
      <div className="access-qr-image">
        {qrCode ? <img src={qrCode} alt="扫码访问家庭影像库" /> : <QrCode size={92} />}
        <span><Smartphone size={14} /> 手机扫一扫</span>
      </div>
    </section>
  );
}
