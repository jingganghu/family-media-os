import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, isLocalAddress } from '../server/app';
import { isDesktopBrowser } from '../src/lib/api';

const temporaryDirectories: string[] = [];
const activeApps: { close: () => Promise<void> }[] = [];
const setupPayload = {
  username: 'family',
  password: 'family-password-123',
};

async function emptyApp() {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'family-media-os-test-'));
  temporaryDirectories.push(dataRoot);
  const created = await createApp({ dataRoot, webRoot: path.join(dataRoot, 'no-web-build') });
  activeApps.push(created);
  return created;
}

async function testApp() {
  const created = await emptyApp();
  const account = request.agent(created.app);
  await account.post('/api/auth/setup').send(setupPayload).expect(201);
  return { ...created, account };
}

afterEach(async () => {
  await Promise.all(activeApps.splice(0).map((created) => created.close()));
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('family photo API', () => {
  it('only treats loopback or local interface addresses as local', () => {
    expect(isLocalAddress('127.0.0.1')).toBe(true);
    expect(isLocalAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLocalAddress('203.0.113.10')).toBe(false);
  });

  it('identifies desktop browsers separately from mobile browsers', () => {
    expect(isDesktopBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15')).toBe(true);
    expect(isDesktopBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1')).toBe(false);
    expect(isDesktopBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', 5)).toBe(false);
  });

  it('requires setup and gives the shared family account full access', async () => {
    const { app } = await emptyApp();
    const account = request.agent(app);
    await account.get('/api/auth/status').expect(200, { configured: false });
    await account.get('/api/health').expect(428, { error: '请先完成家庭账号设置' });

    const setup = await account.post('/api/auth/setup').send(setupPayload).expect(201);
    expect(setup.body).toMatchObject({ username: 'family' });
    expect(setup.headers['set-cookie'][0]).toContain('HttpOnly');
    expect(setup.headers['set-cookie'][0]).toContain('SameSite=Strict');
    await account.get('/api/health').expect(200);
    await account.get('/api/access-info').expect((response) => {
      expect([200, 503]).toContain(response.status);
      if (response.status === 200) {
        expect(response.body.url).toMatch(/^https?:\/\//);
        expect(response.body.urls.length).toBeGreaterThan(0);
      }
    });
    await account.get('/api/not-supported').expect(404, { error: '家影接口不存在，请重启并打开新版服务' });
    const picker = await account.get('/api/storage/picker').expect(200);
    expect(typeof picker.body.available).toBe('boolean');
    await request(app).get('/api/storage/picker').expect(401, { error: '请先登录家庭影像库' });
    await account.post('/api/albums').send({ name: '家庭旅行' }).expect(201);
    await request(app).post('/api/auth/setup').send(setupPayload).expect(400);

    await account.post('/api/auth/logout').expect(204);
    await account.get('/api/albums').expect(401, { error: '请先登录家庭影像库' });
    const login = await account.post('/api/auth/login').send(setupPayload).expect(200);
    expect(login.body).toMatchObject({ username: 'family' });
    await account.get('/api/albums').expect(200);
    await request(app).post('/api/auth/login').send({ username: 'family', password: 'wrong-password' }).expect(401, { error: '账号或密码不正确' });
  });

  it('reports an online empty photo library', async () => {
    const { account } = await testApp();
    const response = await account.get('/api/health').expect(200);
    expect(response.body).toMatchObject({ status: 'online', photoCount: 0, usedBytes: 0 });
  });

  it('stores a photo once and reports later uploads as duplicates', async () => {
    const { account, config } = await testApp();
    const photoBytes = Buffer.from('test-jpeg-content');

    const first = await account
      .post('/api/photos')
      .field('albumId', 'family')
      .attach('photos', photoBytes, { filename: 'summer.jpg', contentType: 'image/jpeg' })
      .expect(201);
    expect(first.body.photos).toHaveLength(1);
    expect(first.body.records[0].status).toBe('stored');

    const second = await account
      .post('/api/photos')
      .field('albumId', 'family')
      .attach('photos', photoBytes, { filename: 'summer-copy.jpg', contentType: 'image/jpeg' })
      .expect(200);
    expect(second.body.photos).toHaveLength(0);
    expect(second.body.records[0].status).toBe('duplicate');

    const storedPath = path.join(config.photoRoot, first.body.photos[0].relativePath);
    expect(await readFile(storedPath)).toEqual(photoBytes);
    const photos = await account.get('/api/photos').expect(200);
    expect(photos.body).toHaveLength(1);
  });

  it('serializes concurrent duplicate uploads', async () => {
    const { account } = await testApp();
    const bytes = Buffer.from('concurrent-same-image');
    const results = await Promise.all([
      account.post('/api/photos').field('albumId', 'family').attach('photos', bytes, { filename: 'same-a.jpg', contentType: 'image/jpeg' }),
      account.post('/api/photos').field('albumId', 'family').attach('photos', bytes, { filename: 'same-b.jpg', contentType: 'image/jpeg' }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 201]);
    const photos = await account.get('/api/photos').expect(200);
    expect(photos.body.filter((photo: { originalName: string }) => photo.originalName.startsWith('same-'))).toHaveLength(1);
  });

  it('creates passcode-protected temporary shares for one media item', async () => {
    const { account, app } = await testApp();
    const sharedBytes = Buffer.from('passcode-protected-share');
    const uploaded = await account
      .post('/api/photos')
      .field('albumId', 'family')
      .attach('photos', sharedBytes, { filename: 'shared-memory.png', contentType: 'image/png' })
      .expect(201);
    const photoId = uploaded.body.photos[0].id as string;

    await request(app).post(`/api/photos/${photoId}/share`).send({ lifetimeHours: 1 }).expect(401);
    const created = await account.post(`/api/photos/${photoId}/share`).send({ lifetimeHours: 1 }).expect(201);
    expect(created.body.passcode).toMatch(/^\d{4}$/);
    expect(created.body.url).toContain(`/share/${created.body.token}`);

    const guest = request.agent(app);
    const locked = await guest.get(`/api/share/${created.body.token}`).expect(200);
    expect(locked.body.unlocked).toBe(false);
    expect(locked.body.mediaUrl).toBeUndefined();
    const wrongPasscode = created.body.passcode === '0000' ? '0001' : '0000';
    await guest.post(`/api/share/${created.body.token}/unlock`).send({ passcode: wrongPasscode }).expect(401);
    await guest.post(`/api/share/${created.body.token}/unlock`).send({ passcode: created.body.passcode }).expect(204);

    const unlocked = await guest.get(`/api/share/${created.body.token}`).expect(200);
    expect(unlocked.body.unlocked).toBe(true);
    const media = await guest.get(unlocked.body.mediaUrl).expect(200);
    expect(media.body).toEqual(sharedBytes);
    const download = await guest.get(unlocked.body.downloadUrl).expect(200);
    expect(download.headers['content-disposition']).toContain('attachment');
  });

  it('stores videos and supports authenticated byte-range playback', async () => {
    const created = await testApp();
    const { account, app } = created;
    const videoBytes = Buffer.from('0123456789-video-content');
    const uploaded = await account
      .post('/api/photos')
      .field('albumId', 'family')
      .attach('photos', videoBytes, { filename: 'family-movie.mp4', contentType: 'video/mp4' })
      .expect(201);

    expect(uploaded.body.photos[0]).toMatchObject({
      originalName: 'family-movie.mp4',
      mimeType: 'video/mp4',
      mediaType: 'video',
    });
    expect(uploaded.body.photos[0].storedName).toMatch(/\.mp4$/);
    await request(app).get(uploaded.body.photos[0].url).expect(401, { error: '请先登录家庭影像库' });

    const range = await account
      .get(uploaded.body.photos[0].url)
      .set('Range', 'bytes=0-3')
      .expect(206);
    expect(range.headers['accept-ranges']).toBe('bytes');
    expect(range.body).toEqual(videoBytes.subarray(0, 4));

    await created.close();
    const processed = await account.get('/api/photos').expect(200);
    expect(processed.body[0].playbackStatus).toBe('failed');

    const health = await account.get('/api/health').expect(200);
    expect(health.body).toMatchObject({ photoCount: 1, imageCount: 0, videoCount: 1 });
  });

  it('routes photos and videos to separate volumes and safely migrates existing media', async () => {
    const { account, config } = await testApp();
    const imageRoot = path.join(config.dataRoot, 'external-images');
    const videoRoot = path.join(config.dataRoot, 'external-videos');
    const archiveRoot = path.join(config.dataRoot, 'image-archive');
    const imageVolume = await account.post('/api/storage/volumes').send({ name: '照片盘', rootPath: imageRoot, mediaTypes: ['image'] }).expect(201);
    const videoVolume = await account.post('/api/storage/volumes').send({ name: '视频盘', rootPath: videoRoot, mediaTypes: ['video'] }).expect(201);
    await account.put('/api/storage/policy').send({ imageVolumeId: imageVolume.body.id, videoVolumeId: videoVolume.body.id }).expect(200);

    const imageBytes = Buffer.from('multi-volume-image');
    const videoBytes = Buffer.from('multi-volume-video');
    const imageUpload = await account.post('/api/photos').field('albumId', 'family').attach('photos', imageBytes, { filename: 'routed.jpg', contentType: 'image/jpeg' }).expect(201);
    const videoUpload = await account.post('/api/photos').field('albumId', 'family').attach('photos', videoBytes, { filename: 'routed.mp4', contentType: 'video/mp4' }).expect(201);
    const image = imageUpload.body.photos[0];
    const video = videoUpload.body.photos[0];
    expect(image.volumeId).toBe(imageVolume.body.id);
    expect(video.volumeId).toBe(videoVolume.body.id);
    expect(await readFile(path.join(imageRoot, image.relativePath))).toEqual(imageBytes);
    expect(await readFile(path.join(videoRoot, video.relativePath))).toEqual(videoBytes);
    expect(image.url).toBe(`/media/${image.id}`);

    const archiveVolume = await account.post('/api/storage/volumes').send({ name: '照片归档盘', rootPath: archiveRoot, mediaTypes: ['image'] }).expect(201);
    await account.put('/api/storage/policy').send({ imageVolumeId: archiveVolume.body.id, videoVolumeId: videoVolume.body.id }).expect(200);
    await account.post('/api/storage/migrate').send({ mediaType: 'image', targetVolumeId: archiveVolume.body.id }).expect(200, { migratedCount: 1, migratedBytes: imageBytes.length });
    expect(await readFile(path.join(archiveRoot, image.relativePath))).toEqual(imageBytes);
    await expect(readFile(path.join(imageRoot, image.relativePath))).rejects.toMatchObject({ code: 'ENOENT' });
    await account.delete(`/api/storage/volumes/${imageVolume.body.id}`).expect(204);

    await rm(videoRoot, { recursive: true, force: true });
    const offlineUpload = await account.post('/api/photos').field('albumId', 'family').attach('photos', Buffer.from('another-video'), { filename: 'offline.mp4', contentType: 'video/mp4' }).expect(200);
    expect(offlineUpload.body.records[0]).toMatchObject({ status: 'failed', message: '存储设备“视频盘”未连接或不可写' });
    const storage = await account.get('/api/storage').expect(200);
    expect(storage.body.volumes.find((volume: { id: string }) => volume.id === videoVolume.body.id)).toMatchObject({ online: false, writable: false });
  });

  it('allows the family account to download and permanently delete media', async () => {
    const { account, config } = await testApp();
    const photoBytes = Buffer.from('download-and-delete-photo');
    const uploaded = await account
      .post('/api/photos')
      .field('albumId', 'family')
      .attach('photos', photoBytes, { filename: 'family-memory.jpg', contentType: 'image/jpeg' })
      .expect(201);
    const photo = uploaded.body.photos[0];
    const storedPath = path.join(config.photoRoot, photo.relativePath);

    const download = await account.get(`/api/photos/${photo.id}/download`).expect(200);
    expect(download.headers['content-disposition']).toContain('attachment');
    expect(download.headers['content-disposition']).toContain('family-memory.jpg');
    expect(download.body).toEqual(photoBytes);

    await account.delete(`/api/photos/${photo.id}`).expect(200, { deletedId: photo.id });
    await expect(readFile(storedPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await account.get(`/api/photos/${photo.id}/download`).expect(404, { error: '影像不存在' });
    await account.delete(`/api/photos/${photo.id}`).expect(404, { error: '影像不存在' });
    const health = await account.get('/api/health').expect(200);
    expect(health.body).toMatchObject({ photoCount: 0, usedBytes: 0 });
  });

  it('creates albums and rejects invalid or duplicate names', async () => {
    const { account } = await testApp();
    const created = await account
      .post('/api/albums')
      .send({ name: '旅行日记', description: '一家人的出发' })
      .expect(201);
    expect(created.body).toMatchObject({ name: '旅行日记', description: '一家人的出发', photoCount: 0 });

    await account.post('/api/albums').send({ name: '旅行日记' }).expect(400, { error: '已经存在同名相册' });
    await account.post('/api/albums').send({ name: '   ' }).expect(400, { error: '相册名称不能为空且不能超过 40 个字符' });
  });

  it('renames albums and permanently deletes contained media', async () => {
    const { account, config } = await testApp();
    const created = await account.post('/api/albums').send({ name: '待整理' }).expect(201);
    const renamed = await account.patch(`/api/albums/${created.body.id}`).send({ name: '已整理' }).expect(200);
    expect(renamed.body.name).toBe('已整理');
    const uploaded = await account.post('/api/photos').field('albumId', created.body.id).attach('photos', Buffer.from('album-photo'), { filename: 'album-photo.jpg', contentType: 'image/jpeg' }).expect(201);
    const storedPath = path.join(config.photoRoot, uploaded.body.photos[0].relativePath);

    const deleted = await account.delete(`/api/albums/${created.body.id}`).expect(200);
    expect(deleted.body).toMatchObject({ deletedAlbumId: created.body.id, deletedCount: 1 });
    await expect(readFile(storedPath)).rejects.toMatchObject({ code: 'ENOENT' });
    const albums = await account.get('/api/albums').expect(200);
    expect(albums.body.some((album: { id: string }) => album.id === created.body.id)).toBe(false);
  });

  it('sorts by EXIF capture time and keeps photos without EXIF last', async () => {
    const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'family-media-os-sort-test-'));
    temporaryDirectories.push(dataRoot);
    await writeFile(path.join(dataRoot, 'index.json'), JSON.stringify({
      albums: [{ id: 'family', name: '我们的家', description: '', createdAt: '2026-01-01T00:00:00.000Z' }],
      photos: [
        { id: 'late', albumId: 'family', originalName: 'late.jpg', storedName: 'late.jpg', relativePath: 'late.jpg', mimeType: 'image/jpeg', size: 1, checksum: 'late', createdAt: '2026-08-03T00:00:00.000Z', takenAt: '2026-08-02T00:00:00.000Z' },
        { id: 'early', albumId: 'family', originalName: 'early.jpg', storedName: 'early.jpg', relativePath: 'early.jpg', mimeType: 'image/jpeg', size: 1, checksum: 'early', createdAt: '2026-08-04T00:00:00.000Z', takenAt: '2026-07-02T00:00:00.000Z' },
        { id: 'unknown', albumId: 'family', originalName: 'unknown.jpg', storedName: 'unknown.jpg', relativePath: 'unknown.jpg', mimeType: 'image/jpeg', size: 1, checksum: 'unknown', createdAt: '2026-08-05T00:00:00.000Z' },
      ],
      backups: [],
    }));
    const created = await createApp({ dataRoot, webRoot: path.join(dataRoot, 'no-web-build') });
    activeApps.push(created);
    const account = request.agent(created.app);
    await account.post('/api/auth/setup').send(setupPayload).expect(201);

    const response = await account.get('/api/photos?sortBy=takenAt&order=asc').expect(200);
    expect(response.body.map((photo: { id: string }) => photo.id)).toEqual(['early', 'late', 'unknown']);
  });

  it('rejects missing files and unknown albums', async () => {
    const { account } = await testApp();
    await account.post('/api/photos').field('albumId', 'family').expect(400, { error: '请选择支持的照片或视频文件' });
    await account
      .post('/api/photos')
      .field('albumId', 'unknown')
      .attach('photos', Buffer.from('image'), { filename: 'photo.png', contentType: 'image/png' })
      .expect(400, { error: '请选择有效的家庭相册' });
  });
});
