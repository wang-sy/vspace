import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { openDatabase } from '@vspace/core';
import { createApp } from './app.js';

const envFile = [resolve(process.cwd(), '.env.local'), resolve(process.cwd(), '../../.env.local')].find(existsSync);
if (envFile) process.loadEnvFile(envFile);

const app = createApp(await openDatabase(), { devLogin: process.env.AUTH_DEV_LOGIN === 'true', production: process.env.NODE_ENV === 'production' });
serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 8787) }, info => console.log(`VSpace listening on ${info.port}`));
