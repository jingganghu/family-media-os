import { useState } from 'react';
import { Eye, EyeOff, HardDrive, LockKeyhole, ShieldCheck } from 'lucide-react';
import type { AuthUser } from '../../shared/types';
import { api } from '../lib/api';

interface AuthScreenProps {
  configured: boolean;
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthScreen({ configured, onAuthenticated }: AuthScreenProps) {
  const [username, setUsername] = useState(configured ? '' : 'family');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const user = configured
        ? await api.login(username, password)
        : await api.setupAuth({ username, password });
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
      onAuthenticated(user);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '账号操作失败');
      setSubmitting(false);
    }
  };

  return (
    <main className="auth-page">
      <section className="auth-brand-panel">
        <div className="auth-brand">
          <span className="brand-mark"><img src="/app-icon.png" alt="" /></span>
          <div><strong>家影</strong><span>家庭影像馆</span></div>
        </div>
        <div className="auth-message">
          <p className="eyebrow">家庭私密空间</p>
          <h1>{configured ? '欢迎回家' : '先为家庭影像上锁'}</h1>
          <p>一家人共用一个账号，照片与视频只保存在你的家庭硬盘中。</p>
        </div>
        <div className="auth-assurances">
          <span><HardDrive size={18} />原文件留在本地</span>
          <span><ShieldCheck size={18} />密码加盐加密存储</span>
          <span><LockKeyhole size={18} />媒体地址需要登录</span>
        </div>
      </section>

      <section className="auth-form-panel">
        <form className="auth-form" onSubmit={submit}>
          <header>
            <p className="eyebrow">{configured ? '家庭登录' : '首次设置'}</p>
            <h2>{configured ? '进入家庭影像库' : '创建家庭共享账号'}</h2>
            <p>{configured ? '输入家庭共用的账号和密码。' : '设置一次后，家人使用同一账号登录并管理全部家庭影像。'}</p>
          </header>

          <label className="form-field auth-field">
            <span>家庭账号</span>
            <input value={username} maxLength={32} autoComplete="username" onChange={(event) => setUsername(event.target.value)} autoFocus />
          </label>
          <label className="form-field auth-field">
            <span>家庭密码</span>
            <div className="password-input">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                minLength={8}
                maxLength={128}
                autoComplete={configured ? 'current-password' : 'new-password'}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? '隐藏密码' : '显示密码'}>
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </label>

          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="primary-button auth-submit" type="submit" disabled={submitting}>
            <LockKeyhole size={18} />{submitting ? '正在验证' : configured ? '登录' : '创建家庭账号并进入'}
          </button>
        </form>
      </section>
    </main>
  );
}
