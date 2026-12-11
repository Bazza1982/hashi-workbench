// Isolated browser fixture for input-latency diagnostics: a real React
// composer, the real observability module and an in-memory telemetry sink.
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';

export async function createInputLatencyBrowserFixture({ entryPoint } = {}) {
  const built = await build({
    entryPoints: [entryPoint || fileURLToPath(new URL('../fixtures/inputLatencyBrowser.jsx', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const bundle = built.outputFiles[0].text;
  const app = express();
  const events = [];
  const batches = [];
  app.use(express.json({ limit: '4mb' }));
  app.post('/api/chat/unread-state/telemetry', (req, res) => {
    const incoming = Array.isArray(req.body?.events) ? req.body.events : [];
    batches.push({ ...req.body, received_at: Date.now() });
    events.push(...incoming);
    res.json({ ok: true, persisted: true, accepted_count: incoming.length });
  });
  app.use('/api', (_req, res) => res.json({ ok: true, commands: [], events: [] }));
  app.get('/bundle.js', (_req, res) => res.type('js').send(bundle));
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><meta charset="utf-8">'
    + '<style>body{font-family:system-ui;margin:16px}textarea{display:block}</style>'
    // The query value deliberately contains a slash: a script URL is only ever
    // logged as its file name, so this must never surface as `branch`.
    + '<div id="root"></div><script type="module" src="/bundle.js?v=feature/branch"></script>',
  ));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    events,
    batches,
    reset() { events.length = 0; batches.length = 0; },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
