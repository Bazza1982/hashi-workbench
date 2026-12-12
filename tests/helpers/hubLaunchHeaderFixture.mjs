// Real-browser fixture for the Hub -> Workbench hand-over.
//
// Two things can only be seen in a browser: that `?lang=` really replaces the
// language the person sees, and that the Instance selector shows the saved
// friendly name instead of the internal id.
import express from 'express';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (rel) => path.resolve(path.dirname(fileURLToPath(import.meta.url)), rel);

export async function createHubLaunchHeaderFixture() {
  const built = await build({
    entryPoints: [here('../fixtures/hubLaunchHeader.jsx')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    write: false,
    outdir: 'out',
    entryNames: 'bundle',
    loader: { '.js': 'jsx' },
    define: { 'process.env.NODE_ENV': '"test"', 'import.meta.env.BASE_URL': '"/"' },
  });
  const bundle = built.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const styles = built.outputFiles.find((file) => file.path.endsWith('.css')).text;

  const app = express();
  app.get('/bundle.js', (_req, res) => res.type('text/javascript').send(bundle));
  app.get('/bundle.css', (_req, res) => res.type('text/css').send(styles));
  app.get('/', (_req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Hub launch fixture</title>
    <link rel="stylesheet" href="/bundle.css" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/bundle.js"></script>
  </body>
</html>`);
  });

  const listening = await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
  const base = `http://127.0.0.1:${listening.address().port}`;
  return {
    base,
    async close() {
      await new Promise((resolve) => listening.close(resolve));
    },
  };
}
