// Serves the real agent-panel header (esbuild bundle + real CSS) on loopback.
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';

export async function createAgentHeaderBrowserFixture() {
  const built = await build({
    entryPoints: [fileURLToPath(new URL('../fixtures/agentHeaderWrapBrowser.jsx', import.meta.url))],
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
  const app = express();
  app.get('/bundle.js', (_req, res) => res.type('js').send(bundle));
  app.get('/bundle.css', (_req, res) => res.type('css').send(styles));
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<link rel="stylesheet" href="/bundle.css">'
    + '<style>body{margin:0;background:var(--ui-surface-page,#fff)}</style>'
    + '<div id="root"></div><script type="module" src="/bundle.js"></script>'));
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