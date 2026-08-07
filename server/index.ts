import { readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { createApp } from './app';

const keyPath = process.env.HTTPS_KEY_PATH;
const certPath = process.env.HTTPS_CERT_PATH;
if (keyPath && certPath) process.env.COOKIE_SECURE = 'true';
const { app, config, close } = await createApp();
const server = keyPath && certPath
  ? https.createServer(
    {
      key: await readFile(keyPath),
      cert: await readFile(certPath),
    },
    app,
  )
  : http.createServer(app);

server.listen(config.port, config.host, () => {
  const protocol = keyPath && certPath ? 'https' : 'http';
  console.log(`Family photo server: ${protocol}://localhost:${config.port}`);
  console.log(`Photo storage: ${config.photoRoot}`);
});

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  await close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
};
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
