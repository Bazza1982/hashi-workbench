// Serves the real Simple Mode workspace chrome bundle (real simpleUpgrade.css)
// for the phone layout and hosted-frame checks. Nothing here talks to a HASHI
// instance.
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';

export async function createSimpleWorkspaceChromeFixture() {
  const built = await build({
    entryPoints: [fileURLToPath(new URL('../fixtures/simpleWorkspaceChromeBrowser.jsx', import.meta.url))],
    bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
    outdir: 'fixture-build', entryNames: 'bundle',
    loader: { '.css': 'css' },
  });
  const outputs = built.outputFiles || [];
  const js = outputs.find(file => file.path.endsWith('.js'));
  const css = outputs.find(file => file.path.endsWith('.css'));

  const app = express();
  app.get('/bundle.js', (_req, res) => res.type('text/javascript').send(js.text));
  app.get('/bundle.css', (_req, res) => res.type('text/css').send(css ? css.text : ''));
  app.get('/', (_req, res) => res.type('html').send(
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<link rel="stylesheet" href="/bundle.css"></head><body>'
    + '<style>html,body{margin:0;background:#101614}#root{display:block}</style>'
    + '<div id="root"></div><script type="module" src="/bundle.js"></script></body></html>',
  ));

  const server = await new Promise((resolve) => {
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
