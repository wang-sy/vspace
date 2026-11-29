import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { openDatabase } from '@vspace/core';
import { createApp } from './app.js';
import { createIMAdapter, OutboxWorker } from './notifications.js';

const envFile = [
  resolve(process.cwd(), '.env.local'),
  resolve(process.cwd(), '../../.env.local'),
].find(existsSync);
if (envFile) process.loadEnvFile(envFile);

const db = await openDatabase();
const worker = new OutboxWorker(
  db,
  createIMAdapter(),
  process.env.PUBLIC_URL || 'http://localhost:8787',
);
if (process.env.NOTIFICATIONS_ENABLED !== 'false') worker.start();
const app = createApp(db, {
  devLogin: process.env.AUTH_DEV_LOGIN === 'true',
  production: process.env.NODE_ENV === 'production',
});
const server = serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 8787) }, (info) =>
  console.log(`VSpace listening on ${info.port}`),
);

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    server.close();
    void worker
      .stop()
      .then(() => db.close())
      .finally(() => process.exit(0));
  });
