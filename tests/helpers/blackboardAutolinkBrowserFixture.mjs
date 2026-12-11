// Serves the real ChatTranscript bundle for the bare-blackboard-path checks.
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';

export async function createBlackboardAutolinkBrowserFixture() {
  const built = await build({
    entryPoints: [fileURLToPath(new URL('../fixtures/blackboardAutolinkBrowser.jsx', import.meta.url))],
    bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
    outdir: 'fixture-build', entryNames: 'bundle',
    loader: { '.css': 'css', '.png': 'dataurl', '.svg': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl' },
    logLevel: 'silent',
  });
  // esbuild reports absolute output paths, so index by file name.
  const files = new Map();
  for (const output of built.outputFiles) files.set(output.path.replace(/\\/gu, '/').split('/').pop(), output.contents);

  const app = express();
  app.get('/bundle.js', (_req, res) => {
    res.type('text/javascript').send(Buffer.from(files.get('bundle.js')));
  });
  app.get('/bundle.css', (_req, res) => {
    res.type('text/css').send(Buffer.from(files.get('bundle.css')));
  });
  app.get('/', (_req, res) => res.type('html').send(
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<link rel="stylesheet" href="/bundle.css">'
    + '<style>html,body,#root{height:100%;margin:0}#root{display:flex;min-height:0}</style>'
    + '<div id="root"></div><script type="module" src="/bundle.js"></script>'));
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