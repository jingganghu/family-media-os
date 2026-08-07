export interface AuthUser {
  id: string;
  username: string;
}

export interface AuthStatus {
  configured: boolean;
  user?: AuthUser;
}

export type MediaType = 'image' | 'video';

export interface StorageVolume {
  id: string;
  name: string;
  rootPath: string;
  mediaTypes: MediaType[];
  isDefault?: boolean;
}

export interface StorageVolumeStatus extends StorageVolume {
  online: boolean;
  writable: boolean;
  freeBytes?: number;
  totalBytes?: number;
  usedBytes: number;
  mediaCount: number;
}

export interface StoragePolicy {
  imageVolumeId: string;
  videoVolumeId: string;
}

export interface StorageCandidate {
  name: string;
  rootPath: string;
}

export interface StorageSettings {
  volumes: StorageVolumeStatus[];
  policy: StoragePolicy;
  candidates: StorageCandidate[];
}

export interface StoragePickerStatus {
  available: boolean;
}

export interface StoragePickerResult {
  name: string;
  rootPath: string;
}

export interface AccessInfo {
  deviceName: string;
  url: string;
  urls: string[];
}

export interface MediaShare {
  token: string;
  url: string;
  passcode: string;
  expiresAt: string;
}

export interface SharedMedia {
  originalName: string;
  mediaType: MediaType;
  mimeType: string;
  size: number;
  expiresAt: string;
  unlocked: boolean;
  mediaUrl?: string;
  downloadUrl?: string;
}

export interface Album {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  photoCount: number;
  coverUrl?: string;
}

export interface Photo {
  id: string;
  albumId: string;
  originalName: string;
  storedName: string;
  relativePath: string;
  mimeType: string;
  /** Optional for indexes created before video support. */
  mediaType?: MediaType;
  /** Optional for indexes created before multi-volume storage. */
  volumeId?: string;
  size: number;
  checksum: string;
  /** Upload/write time. Kept as createdAt for backwards compatibility. */
  createdAt: string;
  /** EXIF capture time when the source photo provides it. */
  takenAt?: string;
  /** Browser-compatible derivative for videos when the original container is unsupported. */
  playbackUrl?: string;
  playbackStatus?: 'pending' | 'ready' | 'failed';
  /** Generated preview image for video grids. */
  thumbnailUrl?: string;
  url: string;
}

export interface BackupRecord {
  id: string;
  fileName: string;
  status: 'stored' | 'duplicate' | 'failed';
  createdAt: string;
  size: number;
  message?: string;
}

export interface HealthSummary {
  status: 'online';
  deviceName: string;
  storagePath: string;
  photoCount: number;
  imageCount: number;
  videoCount: number;
  usedBytes: number;
}

export interface UploadResponse {
  photos: Photo[];
  records: BackupRecord[];
}

export interface AppData {
  albums: Album[];
  photos: Photo[];
  backups: BackupRecord[];
  health: HealthSummary;
}
