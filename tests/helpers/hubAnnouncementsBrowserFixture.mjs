// Serves the real footer + hub-announcement hook with the product stylesheets.
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { build } from 'esbuild';

export async function createHubAnnouncementsBrowserFixture() {
  const built = await build({
    entryPoints: [fileURLToPath(new URL('../fixtures/hubAnnouncementsBrowser.jsx', import.meta.url))],
    bundle: true, write: false, outdir: 'fixture-build', entryNames: 'bundle',
    jsx: 'automatic',
    loader: {
      '.css': 'css', '.png': 'dataurl', '.jpg': 'dataurl', '.svg': 'dataurl',
      '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl',
    },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.BASE_URL': '"/"' },
  });
  const bundle = built.outputFiles.find(file => file.path.endsWith('.js')).text;
  const styles = built.outputFiles.find(file => file.path.endsWith('.css'))?.text || '';
  const here = relative => path.join(path.dirname(fileURLToPath(import.meta.url)), relative);
  const app = express();
  app.get('/bundle.js', (_req, res) => res.type('text/javascript').send(bundle));
  app.get('/bundle.css', (_req, res) => res.type('text/css').send(styles));
  for (const [route, file] of [
    ['/tokens.generated.css', '../../src/design-system/tokens.generated.css'],
    ['/theme-tokens.css', '../../src/design-system/theme-tokens.css'],
    ['/components.generated.css', '../../src/design-system/components.generated.css'],
    ['/styles.css', '../../src/styles.css'],
  ]) {
    app.get(route, (_req, res) => res.type('text/css').send(fs.readFileSync(here(file), 'utf8')));
  }
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><html><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<link rel="stylesheet" href="/tokens.generated.css">'
    + '<link rel="stylesheet" href="/theme-tokens.css">'
    + '<link rel="stylesheet" href="/components.generated.css">'
    + '<link rel="stylesheet" href="/styles.css">'
    + '<link rel="stylesheet" href="/bundle.css">'
    + '<style>body{margin:0}.hub-fixture-bar{display:flex;gap:8px;padding:8px;position:fixed;top:0;left:0;z-index:9}</style>'
    + '</head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>'));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return {
    base: 'http://127.0.0.1:' + server.address().port,
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}