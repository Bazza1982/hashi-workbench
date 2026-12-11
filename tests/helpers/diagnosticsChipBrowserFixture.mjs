// Serves the real header fixture (esbuild bundle + real CSS) on a loopback port.
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';

export async function createDiagnosticsChipFixture({ entryPoint } = {}) {
  const built = await build({
    entryPoints: [entryPoint || fileURLToPath(new URL('../fixtures/diagnosticsChipBrowser.jsx', import.meta.url))],
    bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
    outdir: 'fixture-build', entryNames: 'bundle',
    loader: {
      '.css': 'css', '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl',
      '.svg': 'dataurl', '.gif': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl',
    },
    define: {
      'process.env.NODE_ENV': '"production"',
      // The real header reads Vite's BASE_URL when it syncs browser branding.
      'import.meta.env.BASE_URL': '"/"',
    },
  });
  const bundle = built.outputFiles.find(file => file.path.endsWith('.js')).text;
  const styles = built.outputFiles.find(file => file.path.endsWith('.css'))?.text || '';
  const app = express();
  app.get('/bundle.js', (_req, res) => res.type('js').send(bundle));
  app.get('/bundle.css', (_req, res) => res.type('css').send(styles));
  // Diagnostics talks to the instance it targets; answer locally so the panel
  // opens with real content instead of hanging on a connection error.
  app.use('/api', (req, res) => res.json({
    ok: true, connection_id: req.query.connection_id || '', severity: 'green',
    rows: [], commands: [], events: [], checked_at: new Date().toISOString(),
  }));
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<link rel="stylesheet" href="/bundle.css">'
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
