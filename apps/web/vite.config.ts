import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { agentDownloads } from './agent-downloads.ts';

const server = process.env.VSPACE_SERVER ?? 'http://localhost:8787';
const proxied = ['/api', '/auth', '/mcp', '/oauth/authorize', '/oauth/token', '/oauth/register', '/.well-known'];

export default defineConfig({
  plugins: [react(), tailwindcss(), agentDownloads()],
  server: {
    port: 5173,
    proxy: Object.fromEntries(proxied.map((path) => [path, { target: server, changeOrigin: false }])),
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
