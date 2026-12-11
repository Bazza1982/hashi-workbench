import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { filesharePdfAssets } from './scripts/fileshare_pdf_assets.mjs';
import { execFileSync } from 'node:child_process';

const clientPort = parseInt(process.env.HASHI_CLIENT_PORT || '5173');
const serverPort = parseInt(process.env.HASHI_SERVER_PORT || '3001');
const buildId = process.env.HASHI_WORKBENCH_BUILD_ID || (() => {
  try { return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim(); }
  catch { return `package-${process.env.npm_package_version || 'unknown'}`; }
})();

export default defineConfig({
  plugins: [react(), filesharePdfAssets()],
  define: { __WORKBENCH_BUILD_ID__: JSON.stringify(buildId) },
  server: {
    port: clientPort,
    allowedHosts: ['workbench.barryli.phd'],
    proxy: {
      '/api': {
        target: `http://localhost:${serverPort}`,
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
