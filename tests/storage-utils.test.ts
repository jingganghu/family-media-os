import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRelativePhotoPath, createStoredName, isPathInside, sanitizeSegment } from '../server/storage-utils';

describe('storage utilities', () => {
  it('removes path separators and unsafe characters from user-facing segments', () => {
    expect(sanitizeSegment('../../家庭 相册')).toBe('item');
    expect(sanitizeSegment('family/../../private')).toBe('family-private');
  });

  it('creates deterministic names and date-based storage paths', () => {
    expect(createStoredName('abcdef1234567890abcdef1234567890', 'image/jpeg')).toBe('abcdef1234567890abcd.jpg');
    expect(createRelativePhotoPath('../family', new Date('2026-08-05T10:00:00Z'), '../photo.jpg'))
      .toBe('family/2026/08/photo.jpg');
  });

  it('rejects paths outside the configured photo root', () => {
    const root = path.resolve('/tmp/family-photos');
    expect(isPathInside(root, path.join(root, 'family/photo.jpg'))).toBe(true);
    expect(isPathInside(root, path.resolve(root, '../secret.jpg'))).toBe(false);
  });
});
