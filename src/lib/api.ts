import type { AccessInfo, Album, AuthStatus, AuthUser, BackupRecord, HealthSummary, MediaShare, Photo, SharedMedia, StoragePickerResult, StoragePickerStatus, StoragePolicy, StorageSettings, StorageVolume, UploadResponse } from '../../shared/types';

export type PhotoSortBy = 'uploadedAt' | 'takenAt';
export type PhotoSortOrder = 'asc' | 'desc';

export function isDesktopBrowser(userAgent = globalThis.navigator?.userAgent ?? '', maxTouchPoints = globalThis.navigator?.maxTouchPoints ?? 0): boolean {
  if (/iPad|iPhone|iPod|Android|Mobile|Tablet/i.test(userAgent)) return false;
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) return false;
  return true;
}

async function readJson<T>(response: Response): Promise<(T & { error?: string }) | undefined> {
  const contentType = response.headers.get('content-type') ?? '';
  const body = await response.text();
  if (!body && response.ok) return undefined;
  if (!contentType.includes('application/json')) {
    throw new Error('当前页面没有连接到家影服务，请使用 http://127.0.0.1:8787 重新打开');
  }
  if (!body) return undefined;
  try {
    return JSON.parse(body) as T & { error?: string };
  } catch {
    throw new Error('家影服务返回了无效数据，请重启服务后刷新页面');
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const payload = await readJson<T>(response);
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event('auth-expired'));
    throw new Error(payload?.error ?? '无法连接家庭影像库');
  }
  if (!payload) throw new Error('家影服务没有返回有效数据');
  return payload;
}

async function requestWithoutBody(path: string, init: RequestInit): Promise<void> {
  const response = await fetch(path, init);
  const payload = await readJson<{ error?: string }>(response);
  if (!response.ok) throw new Error(payload?.error ?? '请求失败');
}

export const api = {
  authStatus: () => request<AuthStatus>('/api/auth/status'),
  setupAuth: (input: { username: string; password: string }) => request<AuthUser>('/api/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }),
  login: (username: string, password: string) => request<AuthUser>('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  }),
  logout: () => requestWithoutBody('/api/auth/logout', { method: 'POST' }),
  health: () => request<HealthSummary>('/api/health'),
  accessInfo: () => request<AccessInfo>('/api/access-info'),
  storage: () => request<StorageSettings>('/api/storage'),
  storagePickerStatus: () => request<StoragePickerStatus>('/api/storage/picker'),
  chooseStorageDirectory: () => request<StoragePickerResult>('/api/storage/picker', { method: 'POST' }),
  addStorageVolume: (input: { name: string; rootPath: string; mediaTypes: ('image' | 'video')[] }) => request<StorageVolume>('/api/storage/volumes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }),
  updateStoragePolicy: (policy: StoragePolicy) => request<StoragePolicy>('/api/storage/policy', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(policy),
  }),
  migrateStorage: (mediaType: 'image' | 'video', targetVolumeId: string) => request<{ migratedCount: number; migratedBytes: number }>('/api/storage/migrate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaType, targetVolumeId }),
  }),
  removeStorageVolume: (volumeId: string) => requestWithoutBody(`/api/storage/volumes/${encodeURIComponent(volumeId)}`, { method: 'DELETE' }),
  albums: () => request<Album[]>('/api/albums'),
  photos: (albumId?: string, sortBy: PhotoSortBy = 'uploadedAt', order: PhotoSortOrder = 'desc') => {
    const params = new URLSearchParams({ sortBy, order });
    if (albumId) params.set('albumId', albumId);
    return request<Photo[]>(`/api/photos?${params.toString()}`);
  },
  createAlbum: (name: string, description: string) => request<Album>('/api/albums', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, description }),
  }),
  renameAlbum: (albumId: string, name: string) => request<Album>(`/api/albums/${encodeURIComponent(albumId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  }),
  deleteAlbum: (albumId: string) => request<{ deletedAlbumId: string; deletedCount: number }>(`/api/albums/${encodeURIComponent(albumId)}`, {
    method: 'DELETE',
  }),
  deletePhoto: (photoId: string) => request<{ deletedId: string }>(`/api/photos/${encodeURIComponent(photoId)}`, {
    method: 'DELETE',
  }),
  createShare: (photoId: string, lifetimeHours: number) => request<MediaShare>(`/api/photos/${encodeURIComponent(photoId)}/share`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lifetimeHours }),
  }),
  sharedMedia: (token: string) => request<SharedMedia>(`/api/share/${encodeURIComponent(token)}`),
  unlockShare: (token: string, passcode: string) => requestWithoutBody(`/api/share/${encodeURIComponent(token)}/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  }),
  photoDownloadUrl: (photoId: string) => `/api/photos/${encodeURIComponent(photoId)}/download`,
  backups: () => request<BackupRecord[]>('/api/backups'),
};

export function uploadPhotos(
  files: File[],
  albumId: string,
  onProgress: (progress: number) => void,
): Promise<UploadResponse> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const body = new FormData();
    body.append('albumId', albumId);
    files.forEach((file) => body.append('photos', file));

    request.open('POST', '/api/photos');
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    });
    request.addEventListener('load', () => {
      const payload = JSON.parse(request.responseText || '{}') as UploadResponse & { error?: string };
      if (request.status >= 200 && request.status < 300) resolve(payload);
      else reject(new Error(payload.error ?? '照片上传失败'));
    });
    request.addEventListener('error', () => reject(new Error('局域网连接中断，请确认手机与照片库在同一 Wi-Fi')));
    request.send(body);
  });
}
