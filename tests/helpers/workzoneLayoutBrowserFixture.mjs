// Isolated real insights panel with the real design-system CSS. Every HASHI
// endpoint the panel reads is answered here, so the layout can be measured
// without an installed service, a HASHI connection or a user browser.
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';

// Desensitised workspace paths: a short one and a long one with spaces, the
// pair the report asks to verify side by side in a narrow panel.
export const SHORT_WORKZONE_PATH = 'C:\\Users\\demo\\work';
export const LONG_WORKZONE_PATH =
  'C:\\Users\\demo\\Documents\\Project Folders\\Workbench Lane Two\\Very Long Workspace Folder Name\\nested workspace';

export function workzoneScenario(kind = 'long') {
  const main = kind === 'short' ? SHORT_WORKZONE_PATH : LONG_WORKZONE_PATH;
  return {
    revision: 7,
    slots: [
      { slot_id: 'main', path: main },
      { slot_id: '1', path: SHORT_WORKZONE_PATH },
    ],
  };
}

export async function createWorkzoneLayoutBrowserFixture({ entryPoint } = {}) {
  const built = await build({
    entryPoints: [entryPoint || fileURLToPath(new URL('../fixtures/workzoneLayoutBrowser.jsx', import.meta.url))],
    bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
    // CSS is emitted as a sibling asset, so esbuild needs a virtual output dir.
    outdir: 'fixture-build', entryNames: 'bundle',
    loader: {
      '.css': 'css', '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl',
      '.svg': 'dataurl', '.gif': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl',
    },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const bundle = built.outputFiles.find(file => file.path.endsWith('.js')).text;
  const styles = built.outputFiles.find(file => file.path.endsWith('.css'))?.text || '';
  let scenario = workzoneScenario('long');
  const workzoneWrites = [];

  const overview = section => {
    if (section === 'status') return { hashi_status: { available: false } };
    if (section === 'jobs') return { jobs: { available: false, items: [] } };
    return {
      agent: { id: 'agent-demo', name: 'Demo Agent', status: 'idle', online: true },
      workzone: { management_supported: true, ...scenario },
      usage: null, system_prompts: null, parked_topics: null,
      refreshed_at: new Date().toISOString(),
    };
  };

  const app = express();
  app.use(express.json());
  app.get('/fixture/scenario', (_req, res) => res.json({
    workzone: { management_supported: true, revision: scenario.revision, slots: scenario.slots },
  }));
  app.get('/api/agents/:agentId/overview', (req, res) => res.json({
    ok: true, overview: overview(String(req.query.section || 'core')),
  }));
  app.get('/api/chat/insight-sections/:scope', (req, res) => res.json({
    ok: true, scope: req.params.scope, revision: 1, sections: { workzone: true },
  }));
  app.put('/api/chat/insight-sections/:scope/:section', (req, res) => res.json({
    ok: true, scope: req.params.scope, revision: 2, sections: { workzone: true },
  }));
  app.put('/api/agents/:agentId/workzones/:slot', (req, res) => {
    workzoneWrites.push({ agentId: req.params.agentId, slot: req.params.slot, body: req.body });
    res.json({ ok: true });
  });
  app.get('/api/workbench/events/session', (_req, res) => res.json({ ok: true }));
  app.get('/api/workbench/events', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': fixture\n\n');
  });
  app.use('/api', (_req, res) => res.json({ ok: true, commands: [], events: [] }));
  app.get('/bundle.js', (_req, res) => res.type('js').send(bundle));
  app.get('/bundle.css', (_req, res) => res.type('css').send(styles));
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
    workzoneWrites,
    setScenario(kind) { scenario = workzoneScenario(kind); },
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
