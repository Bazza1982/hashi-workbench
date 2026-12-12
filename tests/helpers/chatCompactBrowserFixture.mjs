// Serves the real tray/lightbox and shell chrome (real CSS) for the compact-layout checks.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';

export async function createChatCompactBrowserFixture() {
  const built = await build({
    entryPoints: [fileURLToPath(new URL('../fixtures/chatCompactBrowser.jsx', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    loader: { '.css': 'css' },
    outdir: 'chat-compact',
    define: { 'import.meta.env.BASE_URL': '"/"' },
    logLevel: 'silent',
  });

  const js = built.outputFiles.find((file) => file.path.endsWith('.js'));
  const css = built.outputFiles.find((file) => file.path.endsWith('.css'));

  const app = express();
  app.get('/', (req, res) => {
    res.type('html').send('<!doctype html><html><head><meta charset="utf-8">'
      + '<link rel="stylesheet" href="/bundle.css"></head>'
      + '<body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
  });
  const oldCss = execFileSync('git', ['show', 'origin/main:src/design-system/patterns/chat-panel.css'], { cwd: process.cwd(), encoding: 'utf8' });
  app.get('/old.css', (req, res) => {
    res.type('text/css').send(oldCss);
  });
  app.get('/bundle.js', (req, res) => {
    res.type('text/javascript').send(js.text);
  });
  app.get('/bundle.css', (req, res) => {
    res.type('text/css').send(css ? css.text : '');
  });

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });

  return {
    base: 'http://127.0.0.1:' + server.address().port,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
