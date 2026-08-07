import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import multer from 'multer';
import type { ServerConfig } from './config';
import { AuthStore, parseCookie, SESSION_COOKIE, SESSION_MAX_AGE_SECONDS } from './auth';
import { createConfig } from './config';
import { PhotoStore } from './store';
import { ShareStore } from './share-store';
import { StorageManager } from './storage-manager';
import { ALLOWED_MEDIA_TYPES } from './storage-utils';

interface LoginAttempt {
  count: number;
  resetAt: number;
}

const execFileAsync = promisify(execFile);

function normalizeAddress(address?: string): string {
  return (address ?? '').replace(/^::ffff:/, '').split('%')[0];
}

export function isLocalAddress(address?: string): boolean {
  const normalized = normalizeAddress(address);
  if (normalized === '127.0.0.1' || normalized === '::1') return true;
  return Object.values(networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .some((entry) => normalizeAddress(entry.address) === normalized);
}

function getLanAddresses(): string[] {
  return [...new Set(Object.values(networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter((entry) => !entry.internal && entry.family === 'IPv4')
    .map((entry) => entry.address))];
}

function getAccessUrl(address: string, port: number): string {
  const host = address.includes(':') ? `[${address}]` : address;
  const protocol = process.env.COOKIE_SECURE === 'true' ? 'https' : 'http';
  return `${protocol}://${host}:${port}`;
}

function hasDesktopDirectoryPicker(): boolean {
  if (process.platform === 'darwin' || process.platform === 'win32') return true;
  return process.platform === 'linux' && Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

async function chooseStorageDirectory(): Promise<{ name: string; rootPath: string }> {
  let stdout: string;
  if (process.platform === 'darwin') {
    ({ stdout } = await execFileAsync('osascript', [
      '-e', 'set selectedFolder to choose folder with prompt "选择家影存储目录"',
      '-e', 'POSIX path of selectedFolder',
    ]));
  } else if (process.platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$dialog.Description = "选择家影存储目录"',
      'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {',
      '  [Console]::Out.Write($dialog.SelectedPath)',
      '} else { exit 1 }',
    ].join('; ');
    ({ stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]));
  } else if (process.platform === 'linux') {
    ({ stdout } = await execFileAsync('zenity', ['--file-selection', '--directory', '--title=选择家影存储目录']));
  } else {
    throw new Error('当前系统不支持目录选择器');
  }

  const rootPath = path.resolve(stdout.trim());
  if (!stdout.trim() || rootPath === path.parse(rootPath).root) throw new Error('请选择具体的存储目录');
  return { name: path.basename(rootPath), rootPath };
}

export async function createApp(overrides: Partial<ServerConfig> = {}) {
  const config = createConfig(overrides);
  const storageManager = new StorageManager(config);
  const store = new PhotoStore(config, storageManager);
  const authStore = new AuthStore(config.authFile);
  const shareStore = new ShareStore(config.shareFile);
  await storageManager.init();
  await Promise.all([store.init(), authStore.init(), shareStore.init()]);

  const loginAttempts = new Map<string, LoginAttempt>();
  const upload = multer({
    dest: config.tempRoot,
    limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 50 },
    fileFilter: (_request, file, done) => {
      done(null, ALLOWED_MEDIA_TYPES.has(file.mimetype));
    },
  });

  const app = express();
  app.disable('x-powered-by');
  app.use((_request, response, next) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
    );
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  const setSessionCookie = (response: express.Response, token: string) => {
    response.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: process.env.COOKIE_SECURE === 'true',
      maxAge: SESSION_MAX_AGE_SECONDS * 1000,
      path: '/',
    });
  };

  app.get('/api/auth/status', (request, response) => {
    const token = parseCookie(request.headers.cookie, SESSION_COOKIE);
    response.json({ configured: authStore.isConfigured(), user: authStore.authenticate(token) });
  });

  app.post('/api/auth/setup', async (request, response) => {
    try {
      const result = await authStore.setup({
        username: typeof request.body.username === 'string' ? request.body.username : '',
        password: typeof request.body.password === 'string' ? request.body.password : '',
      });
      setSessionCookie(response, result.token);
      response.status(201).json(result.user);
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : '账号初始化失败' });
    }
  });

  app.post('/api/auth/login', async (request, response) => {
    if (!authStore.isConfigured()) {
      response.status(409).json({ error: '请先完成家庭账号设置' });
      return;
    }

    const attemptKey = request.ip ?? 'unknown';
    const now = Date.now();
    const attempts = loginAttempts.get(attemptKey);
    if (attempts && attempts.resetAt > now && attempts.count >= 5) {
      response.status(429).json({ error: '登录尝试次数过多，请 15 分钟后再试' });
      return;
    }
    if (attempts && attempts.resetAt <= now) loginAttempts.delete(attemptKey);

    const username = typeof request.body.username === 'string' ? request.body.username : '';
    const password = typeof request.body.password === 'string' ? request.body.password : '';
    const result = await authStore.login(username, password);
    if (!result) {
      const current = loginAttempts.get(attemptKey);
      loginAttempts.set(attemptKey, {
        count: (current?.count ?? 0) + 1,
        resetAt: current?.resetAt ?? now + 15 * 60 * 1000,
      });
      response.status(401).json({ error: '账号或密码不正确' });
      return;
    }

    loginAttempts.delete(attemptKey);
    setSessionCookie(response, result.token);
    response.json(result.user);
  });

  app.post('/api/auth/logout', (_request, response) => {
    response.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'strict', path: '/' });
    response.status(204).end();
  });

  const requireAuth: RequestHandler = (request, response, next) => {
    if (!authStore.isConfigured()) {
      response.status(428).json({ error: '请先完成家庭账号设置' });
      return;
    }
    const user = authStore.authenticate(parseCookie(request.headers.cookie, SESSION_COOKIE));
    if (!user) {
      response.status(401).json({ error: '请先登录家庭影像库' });
      return;
    }
    response.locals.user = user;
    next();
  };

  app.get('/api/share/:token', (request, response) => {
    const token = String(request.params.token);
    const share = shareStore.get(token);
    const target = share ? store.getPhotoFile(share.photoId) : undefined;
    if (!share || !target) {
      response.status(404).json({ error: '分享不存在或已经过期' });
      return;
    }
    const unlocked = shareStore.authenticate(token, parseCookie(request.headers.cookie, shareStore.cookieName(token)));
    response.json({
      originalName: target.photo.originalName,
      mediaType: target.photo.mediaType ?? (target.photo.mimeType.startsWith('video/') ? 'video' : 'image'),
      mimeType: target.photo.mimeType,
      size: target.photo.size,
      expiresAt: share.expiresAt,
      unlocked,
      mediaUrl: unlocked ? `/api/share/${token}/media` : undefined,
      downloadUrl: unlocked ? `/api/share/${token}/download` : undefined,
    });
  });

  app.post('/api/share/:token/unlock', async (request, response) => {
    const token = String(request.params.token);
    const passcode = typeof request.body.passcode === 'string' ? request.body.passcode.trim() : '';
    if (!/^\d{4}$/.test(passcode)) {
      response.status(400).json({ error: '请输入 4 位提取码' });
      return;
    }
    const result = await shareStore.unlock(token, passcode);
    if (result.retryAfter) {
      response.setHeader('Retry-After', String(result.retryAfter));
      response.status(429).json({ error: '提取码错误次数过多，请稍后再试' });
      return;
    }
    if (!result.accessToken) {
      response.status(401).json({ error: '提取码不正确或分享已过期' });
      return;
    }
    const share = shareStore.get(token);
    response.cookie(shareStore.cookieName(token), result.accessToken, {
      httpOnly: true,
      sameSite: 'strict',
      secure: process.env.COOKIE_SECURE === 'true',
      maxAge: Math.max(0, Math.min(12 * 60 * 60 * 1000, Date.parse(share?.expiresAt ?? '') - Date.now())),
      path: '/',
    });
    response.status(204).end();
  });

  const requireShareAccess: RequestHandler = (request, response, next) => {
    const token = String(request.params.token);
    if (!shareStore.authenticate(token, parseCookie(request.headers.cookie, shareStore.cookieName(token)))) {
      response.status(401).json({ error: '请先输入分享提取码' });
      return;
    }
    next();
  };

  app.get('/api/share/:token/media', requireShareAccess, (request, response, next) => {
    const share = shareStore.get(String(request.params.token));
    const target = share ? store.getPhotoFile(share.photoId) : undefined;
    if (!target) {
      response.status(404).json({ error: '分享不存在或已经过期' });
      return;
    }
    response.sendFile(target.absolutePath, { maxAge: 0 }, (error) => {
      if (error && !response.headersSent) next(error);
    });
  });

  app.get('/api/share/:token/download', requireShareAccess, (request, response) => {
    const share = shareStore.get(String(request.params.token));
    const target = share ? store.getPhotoFile(share.photoId) : undefined;
    if (!target) {
      response.status(404).json({ error: '分享不存在或已经过期' });
      return;
    }
    response.download(target.absolutePath, target.photo.originalName);
  });

  app.get('/media/:photoId', requireAuth, async (request, response, next) => {
    const photoId = Array.isArray(request.params.photoId) ? request.params.photoId[0] : request.params.photoId;
    const target = store.getPhotoFile(photoId);
    if (!target) {
      response.status(404).json({ error: '影像不存在' });
      return;
    }
    try {
      await access(target.absolutePath);
    } catch {
      response.status(409).json({ error: '影像所在的存储设备未连接' });
      return;
    }
    response.sendFile(target.absolutePath, { immutable: true, maxAge: '7d' }, (error) => {
      if (error && !response.headersSent) next(error);
    });
  });
  app.use('/previews', requireAuth, express.static(config.previewRoot, {
    immutable: true,
    maxAge: '7d',
    fallthrough: false,
  }));
  app.use('/api', requireAuth);

  app.get('/api/health', (_request, response) => {
    response.json({
      status: 'online',
      deviceName: config.deviceName,
      storagePath: config.photoRoot,
      ...store.getSummary(),
    });
  });

  app.get('/api/access-info', (_request, response) => {
    const urls = getLanAddresses().map((address) => getAccessUrl(address, config.port));
    if (!urls.length) {
      response.status(503).json({ error: '未检测到可用的局域网地址' });
      return;
    }
    response.json({ deviceName: config.deviceName, url: urls[0], urls });
  });

  app.post('/api/photos/:photoId/share', async (request, response) => {
    const photoId = String(request.params.photoId);
    if (!store.getPhotoFile(photoId)) {
      response.status(404).json({ error: '影像不存在' });
      return;
    }
    const lifetimeHours = Number(request.body.lifetimeHours ?? 24);
    if (![1, 24, 72, 168].includes(lifetimeHours)) {
      response.status(400).json({ error: '分享有效期不正确' });
      return;
    }
    const address = getLanAddresses()[0];
    if (!address) {
      response.status(503).json({ error: '未检测到可用的局域网地址' });
      return;
    }
    const share = await shareStore.create(photoId, lifetimeHours);
    response.status(201).json({
      ...share,
      url: `${getAccessUrl(address, config.port)}/share/${share.token}`,
    });
  });

  app.get('/api/storage', async (_request, response) => {
    response.json(await storageManager.getSettings(store.getVolumeUsage()));
  });
  app.get('/api/storage/picker', (_request, response) => {
    response.json({ available: hasDesktopDirectoryPicker() });
  });
  app.post('/api/storage/picker', async (request, response) => {
    if (!isLocalAddress(request.socket.remoteAddress) || !hasDesktopDirectoryPicker()) {
      response.status(403).json({ error: '目录选择器仅支持在服务端电脑本机打开' });
      return;
    }
    try {
      response.json(await chooseStorageDirectory());
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : '目录选择已取消' });
    }
  });
  app.post('/api/storage/volumes', async (request, response) => {
    try {
      const volume = await storageManager.addVolume({
        name: typeof request.body.name === 'string' ? request.body.name : '',
        rootPath: typeof request.body.rootPath === 'string' ? request.body.rootPath : '',
        mediaTypes: request.body.mediaTypes,
      });
      response.status(201).json(volume);
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : '存储位置添加失败' });
    }
  });
  app.put('/api/storage/policy', async (request, response) => {
    try {
      response.json(await storageManager.updatePolicy({
        imageVolumeId: typeof request.body.imageVolumeId === 'string' ? request.body.imageVolumeId : '',
        videoVolumeId: typeof request.body.videoVolumeId === 'string' ? request.body.videoVolumeId : '',
      }));
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : '存储规则更新失败' });
    }
  });
  app.post('/api/storage/migrate', async (request, response) => {
    const mediaType = request.body.mediaType === 'video' ? 'video' : request.body.mediaType === 'image' ? 'image' : undefined;
    const targetVolumeId = typeof request.body.targetVolumeId === 'string' ? request.body.targetVolumeId : '';
    if (!mediaType) {
      response.status(400).json({ error: '请选择照片或视频类型' });
      return;
    }
    try {
      response.json(await store.migrateMedia(mediaType, targetVolumeId));
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : '影像迁移失败' });
    }
  });
  app.delete('/api/storage/volumes/:volumeId', async (request, response) => {
    const volumeId = Array.isArray(request.params.volumeId) ? request.params.volumeId[0] : request.params.volumeId;
    const usage = store.getVolumeUsage().get(volumeId) ?? { usedBytes: 0, mediaCount: 0 };
    try {
      await storageManager.removeVolume(volumeId, usage);
      response.status(204).end();
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : '存储位置移除失败' });
    }
  });

  app.get('/api/albums', (_request, response) => response.json(store.getAlbums()));
  app.post('/api/albums', async (request, response) => {
    const name = typeof request.body.name === 'string' ? request.body.name : '';
    const description = typeof request.body.description === 'string' ? request.body.description : '';
    try {
      response.status(201).json(await store.createAlbum(name, description));
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : '相册创建失败' });
    }
  });

  app.patch('/api/albums/:albumId', async (request, response) => {
    const albumId = Array.isArray(request.params.albumId) ? request.params.albumId[0] : request.params.albumId;
    try {
      const album = await store.renameAlbum(albumId, typeof request.body.name === 'string' ? request.body.name : '');
      if (!album) {
        response.status(404).json({ error: '相册不存在' });
        return;
      }
      response.json(album);
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : '相册重命名失败' });
    }
  });
  app.delete('/api/albums/:albumId', async (request, response) => {
    const albumId = Array.isArray(request.params.albumId) ? request.params.albumId[0] : request.params.albumId;
    try {
      const result = await store.deleteAlbum(albumId);
      if (!result) {
        response.status(404).json({ error: '相册不存在' });
        return;
      }
      response.json(result);
    } catch (error) {
      response.status(409).json({ error: error instanceof Error ? error.message : '相册删除失败' });
    }
  });

  app.get('/api/photos', (request, response) => {
    const albumId = typeof request.query.albumId === 'string' ? request.query.albumId : undefined;
    const sortBy = request.query.sortBy === 'takenAt' ? 'takenAt' : 'uploadedAt';
    const order = request.query.order === 'asc' ? 'asc' : 'desc';
    response.json(store.getPhotos(albumId, sortBy, order));
  });

  app.get('/api/photos/:photoId/download', requireAuth, async (request, response, next) => {
    const photoId = Array.isArray(request.params.photoId) ? request.params.photoId[0] : request.params.photoId;
    const target = store.getPhotoFile(photoId);
    if (!target) {
      response.status(404).json({ error: '影像不存在' });
      return;
    }
    try {
      await access(target.absolutePath);
    } catch {
      response.status(409).json({ error: '影像所在的存储设备未连接' });
      return;
    }
    response.download(target.absolutePath, target.photo.originalName, (error) => {
      if (error && !response.headersSent) next(error);
    });
  });

  app.delete('/api/photos/:photoId', async (request, response) => {
    const photoId = Array.isArray(request.params.photoId) ? request.params.photoId[0] : request.params.photoId;
    try {
      const deleted = await store.deletePhoto(photoId);
      if (!deleted) {
        response.status(404).json({ error: '影像不存在' });
        return;
      }
      response.json({ deletedId: deleted.id });
    } catch (error) {
      response.status(409).json({ error: error instanceof Error ? error.message : '影像删除失败' });
    }
  });

  app.get('/api/backups', (_request, response) => response.json(store.getBackups()));
  app.post('/api/photos', upload.array('photos', 50), async (request, response) => {
    const albumId = typeof request.body.albumId === 'string' ? request.body.albumId : '';
    const files = (request.files as Express.Multer.File[] | undefined) ?? [];

    if (!store.hasAlbum(albumId)) {
      await Promise.all(files.map((file) => import('node:fs/promises').then(({ unlink }) => unlink(file.path).catch(() => undefined))));
      response.status(400).json({ error: '请选择有效的家庭相册' });
      return;
    }
    if (files.length === 0) {
      response.status(400).json({ error: '请选择支持的照片或视频文件' });
      return;
    }

    const result = await store.importFiles(files, albumId);
    response.status(result.photos.length ? 201 : 200).json(result);
  });

  app.use('/api', (_request, response) => {
    response.status(404).json({ error: '家影接口不存在，请重启并打开新版服务' });
  });

  if (existsSync(config.webRoot)) {
    app.use(express.static(config.webRoot, {
      setHeaders: (response, filePath) => {
        if (path.basename(filePath) === 'index.html') response.setHeader('Cache-Control', 'no-store');
        else if (filePath.includes(`${path.sep}assets${path.sep}`)) response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else response.setHeader('Cache-Control', 'no-cache');
      },
    }));
    app.get('*splat', (_request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      response.sendFile(path.join(config.webRoot, 'index.html'));
    });
  }

  const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error instanceof multer.MulterError) {
      const message = error.code === 'LIMIT_FILE_SIZE' ? '单个文件不能超过 2GB' : '影像上传数量或格式不符合要求';
      response.status(400).json({ error: message });
      return;
    }
    console.error(error);
    response.status(500).json({ error: '家庭影像库暂时无法处理请求' });
  };
  app.use(errorHandler);

  return {
    app,
    config,
    store,
    authStore,
    storageManager,
    close: () => store.close(),
  };
}
