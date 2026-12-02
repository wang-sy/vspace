import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createDb } from '@vspace/core';
import { createApp } from './app.ts';
import { startFeishuJoinTicketCleanup } from './auth/feishu-join.ts';
import { loadConfig } from './config.ts';
import { NoopAdapter, type ImAdapter } from './im/adapter.ts';
import { FeishuAdapter } from './im/feishu.ts';
import { startWorker } from './notify/worker.ts';

// 仓库根目录的 .env.local / .env（已存在的环境变量优先）。
const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
for (const file of ['.env.local', '.env']) {
  const path = resolve(repoRoot, file);
  if (existsSync(path)) process.loadEnvFile(path);
}

const config = loadConfig();
const defaultDist = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../web/dist');
if (!config.webDist && existsSync(defaultDist)) config.webDist = defaultDist;

const db = createDb();
const stopJoinTicketCleanup = startFeishuJoinTicketCleanup(db);
const im: ImAdapter = config.feishu ? new FeishuAdapter(config.feishu) : new NoopAdapter();
const app = createApp({ db, config, im });
const stopWorker = startWorker({ db, im, config });

const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`VSpace 已启动：${config.publicUrl}（端口 ${info.port}）`);
  if (!config.feishu) console.log('未配置飞书应用：飞书登录与通知不可用。');
  if (config.devLogin) console.log('开发登录已开启（AUTH_DEV_LOGIN）。');
  if (!config.webDist) console.log('未找到网页构建产物，只提供 API；开发时请运行 pnpm dev。');
});

const shutdown = () => {
  stopWorker();
  stopJoinTicketCleanup();
  server.close();
  void db.$disconnect().finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
