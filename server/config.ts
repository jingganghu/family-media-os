import path from 'node:path';

export interface ServerConfig {
  port: number;
  host: string;
  deviceName: string;
  dataRoot: string;
  photoRoot: string;
  previewRoot: string;
  tempRoot: string;
  indexFile: string;
  authFile: string;
  storageFile: string;
  shareFile: string;
  webRoot: string;
}

export function createConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const projectRoot = path.resolve(import.meta.dirname, '..');
  const dataRoot = overrides.dataRoot ?? process.env.DATA_ROOT ?? path.join(projectRoot, 'data');

  return {
    port: overrides.port ?? Number(process.env.PORT ?? 8787),
    host: overrides.host ?? process.env.HOST ?? '0.0.0.0',
    deviceName: overrides.deviceName ?? process.env.DEVICE_NAME ?? '家庭影像库',
    dataRoot,
    photoRoot: overrides.photoRoot ?? process.env.PHOTO_ROOT ?? path.join(dataRoot, 'photos'),
    previewRoot: overrides.previewRoot ?? path.join(dataRoot, 'previews'),
    tempRoot: overrides.tempRoot ?? path.join(dataRoot, '.uploads'),
    indexFile: overrides.indexFile ?? path.join(dataRoot, 'index.json'),
    authFile: overrides.authFile ?? path.join(dataRoot, 'auth.json'),
    storageFile: overrides.storageFile ?? path.join(dataRoot, 'storage.json'),
    shareFile: overrides.shareFile ?? path.join(dataRoot, 'shares.json'),
    webRoot: overrides.webRoot ?? path.join(projectRoot, 'dist'),
  };
}
