import path from 'node:path';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-m4v': '.m4v',
};

export const ALLOWED_MEDIA_TYPES = new Set(Object.keys(EXTENSIONS));

export function sanitizeSegment(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'item';
}

export function createStoredName(checksum: string, mimeType: string): string {
  const extension = EXTENSIONS[mimeType] ?? '.bin';
  return `${checksum.slice(0, 20)}${extension}`;
}

export function createRelativePhotoPath(albumId: string, date: Date, storedName: string): string {
  const year = String(date.getUTCFullYear());
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return path.posix.join(sanitizeSegment(albumId), year, month, path.basename(storedName));
}

export function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
