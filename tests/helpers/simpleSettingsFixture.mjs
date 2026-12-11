// Serves the real Simple Mode settings component (bundled with the real
// design-system and Simple Mode stylesheets) for the cleanup checks. Nothing
// here talks to a HASHI instance.
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';

const REPO = new URL('../../', import.meta.url);

export async function createSimpleSettingsFixture() {
  const built = await build({
    entryPoints: [fileURLToPath(new URL('../fixtures/simpleSettingsBrowser.jsx', import.meta.url))],
    absWorkingDir: fileURLToPath(REPO),
    bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
    outdir: 'fixture-build', entryNames: 'bundle',
    loader: {
      '.css': 'css', '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl',
      '.svg': 'dataurl', '.gif': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl',
    },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const bundle = built.outputFiles.find(file => file.path.endsWith('.js')).text;
  const styles = built.outputFiles.find(file => file.path.endsWith('.css'))?.text || '';

  const app = express();
  app.get('/bundle.js', (_req, res) => res.type('js').send(bundle));
  app.get('/bundle.css', (_req, res) => res.type('css').send(styles));
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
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
