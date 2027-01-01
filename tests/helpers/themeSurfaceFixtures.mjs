// Fixtures for the multi-theme contrast audit: each one serves a real page
// (real markup, real design-system CSS, only the network is answered locally) so
// the contrast probe measures what a person sees. The surfaces added after
// review - System Settings, the file library with its Filters / Collection
// dialogs, and the Remote Desktop dock - ship no theme prop of their own, so
// `mountTheme` reproduces the one class the app shell puts on its root, and
// `productThemeCss` serves the product entry's stylesheets ahead of the fixture
// bundle so the theme tokens exist at all (see tests/fixtures/productThemeStyles.js).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';
import { fixtureConnections, activeConnectionId } from '../fixtures/remoteDiagnosticsConnections.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function bundle(entry) {
  const built = await build({
    entryPoints: [entry],
    bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
    outdir: 'fixture-build', entryNames: 'bundle',
    loader: {
      '.css': 'css', '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl',
      '.svg': 'dataurl', '.gif': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl',
    },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.BASE_URL': '"/"' },
  });
  return {
    js: built.outputFiles.find((file) => file.path.endsWith('.js')).text,
    css: built.outputFiles.find((file) => file.path.endsWith('.css'))?.text || '',
  };
}

// The product's stylesheets, built once per run: the sheets src/main.jsx loads,
// in its order, so the cascade here matches the app shell (design system first,
// then the component CSS the fixture bundles itself). Without them every theme
// token resolves to nothing and all three themes paint identical fallbacks.
let productThemeCssPromise;
function productThemeCss() {
  productThemeCssPromise ||= bundle(path.join(repo, 'tests/fixtures/productThemeStyles.js'))
    .then((assets) => assets.css);
  return productThemeCssPromise;
}

function page(app, assets, body = '<div id="root"></div>') {
  app.get('/theme.css', async (_req, res) => res.type('css').send(await productThemeCss()));
  app.get('/bundle.js', (_req, res) => res.type('js').send(assets.js));
  app.get('/bundle.css', (_req, res) => res.type('css').send(assets.css));
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<link rel="stylesheet" href="/theme.css">'
    + '<link rel="stylesheet" href="/bundle.css">'
    + `${body}<script type="module" src="/bundle.js"></script>`));
}

async function serve(app) {
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

// The app shell paints its theme by putting `app theme-<name>` on one root
// element (src/App.jsx). Fixtures that mount a single panel have no shell, so
// reproduce exactly that pair of classes around the mounted tree.
export async function mountTheme(target, theme) {
  await target.evaluate((name) => {
    let app = document.querySelector('.app');
    if (!app) {
      const root = document.querySelector('#root') || document.body.firstElementChild;
      app = document.createElement('div');
      app.className = 'app';
      root.parentElement.insertBefore(app, root);
      app.appendChild(root);
      app.style.height = '100vh';
    }
    for (const existing of [...app.classList]) {
      if (existing.startsWith('theme-')) app.classList.remove(existing);
    }
    app.classList.add(`theme-${name}`);
  }, theme);
  await target.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  // The design system cross-fades colour changes (components.generated.css), so
  // a probe reading straight after the class swap measures neither theme. Wait
  // for the transitions this swap started, bounded so a stuck one cannot hang.
  await target.evaluate(async () => {
    const running = document.getAnimations().filter((animation) => animation.playState === 'running');
    await Promise.race([
      Promise.all(running.map((animation) => animation.finished.catch(() => {}))),
      new Promise((done) => setTimeout(done, 400)),
    ]);
  });
}

export async function createSettingsBrowserFixture({ autoWindow = false } = {}) {
  const assets = await bundle(path.join(repo, 'tests/fixtures/settingsEditableBrowser.jsx'));
  const app = express();
  const scratch = [];
  if (autoWindow) {
    // `?auto=real` runs the automatic-upgrade window through the product's own
    // hook and the product's own route, so a save is a real round trip instead
    // of a stub that can only echo an answer back.
    const { createSelfUpdateRouter } = await import('../../server/self_update_routes.js');
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-settings-auto-repo-'));
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-settings-auto-state-'));
    scratch.push(repoRoot, stateDir);
    app.use('/api/self-update', express.json({ limit: '16kb' }), createSelfUpdateRouter({
      repoRoot, stateDir, autoUpdate: false,
      spawnSidecar: () => {}, findOtherInstances: () => [],
    }));
  }
  // The embedded group-source panel asks the roster API; answer so the panel
  // reaches its rendered state instead of waiting on a dead endpoint.
  app.use('/api', (_req, res) => res.json({
    ok: true, source: 'workbench', revision: 1, can_manage: false,
    groups: [], layout: { groups: [] }, connections: [],
  }));
  page(app, assets);
  const served = await serve(app);
  return {
    ...served,
    async close() {
      await served.close();
      for (const dir of scratch) fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function createFileLibraryBrowserFixture({
  files = ['alpha-report.txt', 'beta-transcript.md', 'gamma-recording.bin'],
  connections = [{ id: 'fixture', display_name: 'Synthetic HASHI', enabled: true }],
  active = null,
  settings = null,
} = {}) {
  const { FileLibraryStore } = await import('../../server/fileshare_library_store.js');
  const { createFileShareRouter } = await import('../../server/fileshare_routes.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-theme-library-'));
  const store = new FileLibraryStore({ root });
  for (const name of files) {
    await store.upload(Readable.from([Buffer.from(`synthetic ${name} contents`)]), { name });
  }
  if (settings) store.settings(settings, store.settings().revision);
  const rows = connections.map((row) => ({ ...row, remote_url: 'http://fixture.invalid' }));
  const registry = {
    list: () => rows,
    get: (id) => rows.find((row) => row.id === id),
    active: () => rows.find((row) => row.id === active) || null,
    sharedToken: () => 'synthetic-token',
  };
  const collector = { start() {}, stop() {}, pending: Promise.resolve(), status: () => ({}) };
  const assets = await bundle(path.join(repo, 'src/features/fileshare/fileLibrary.fixture.jsx'));
  const app = express();
  app.use('/api/fileshare', createFileShareRouter({ store, registry, collector }));
  page(app, assets);
  const server = await serve(app);
  return {
    base: server.base,
    async close() {
      await server.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

export async function createRemoteDesktopBrowserFixture() {
  const assets = await bundle(path.join(repo, 'src/features/remote-desktop/remoteDesktopFullscreen.fixture.jsx'));
  const app = express();
  page(app, assets, '<div id="root" style="display:flex;height:100vh"></div>');
  return serve(app);
}

// Canvas: one seeded node on a real canvas document, served by the real canvas
// router so the editor opens the way it does in production. HAL is unavailable
// (the same 503 the canvas sync suite uses) because the audit measures colour,
// not automation.
export async function createCanvasBrowserFixture() {
  const { CanvasStore } = await import('../../server/canvas_store.js');
  const { CanvasService } = await import('../../server/canvas/canvas_service.js');
  const { createCanvasRouter } = await import('../../server/canvas_routes.js');
  const { createWorkbenchEventRouter } = await import('../../server/canvas/agent/event_routes.js');
  const crypto = await import('node:crypto');
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-theme-canvas-'));
  const store = new CanvasStore({ stateDir });
  const canvas = new CanvasService({ store });
  store.create({ id: 'default', title: 'Theme canvas' });
  const seeded = store.get('default').document;
  canvas.apply('default', {
    request_id: 'seed-node',
    expected_revision: seeded.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'theme-node', type: 'hal', position: { x: 60, y: 60 },
          data: { title: 'HAL Relay', text: 'Initial script' },
        },
      },
    },
  });
  const assets = await bundle(path.join(repo, 'tests/fixtures/canvasThemeBrowser.jsx'));
  const app = express();
  app.use(express.json());
  app.use('/api/canvases', createCanvasRouter({ store }));
  app.use('/api/workbench/events', createWorkbenchEventRouter({
    events: canvas.events, sessionToken: crypto.randomBytes(32).toString('hex'),
  }));
  app.use('/api/hal', (_req, res) => res.status(503).json({ ok: false }));
  page(app, assets);
  const server = await serve(app);
  return {
    base: server.base,
    async close() {
      await server.close();
      fs.rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

export async function createRemoteDiagnosticsBrowserFixture() {
  const assets = await bundle(path.join(repo, 'tests/fixtures/remoteDiagnosticsPanelBrowser.jsx'));
  const app = express();
  app.use(express.json());
  // The same saved instances the page renders, mutated by the ignore/restore
  // PATCH exactly like the real connection registry does. The panel applies the
  // `connections` the answer carries, so this is the production round trip.
  const connections = fixtureConnections.map((connection) => ({ ...connection }));
  const patches = [];
  app.patch('/api/hashi/connections/:connectionId', (req, res) => {
    const id = String(req.params.connectionId || '').toLowerCase();
    const index = connections.findIndex((connection) => connection.id === id);
    if (index < 0) return res.status(404).json({ ok: false, error: 'hashi_connection_not_found' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    patches.push({ id, body });
    connections[index] = { ...connections[index], enabled: body.enabled !== false };
    return res.json({
      ok: true,
      connection: connections[index],
      active_connection: activeConnectionId,
      connections,
    });
  });
  // Removing deletes the saved record; it is not the same as ignoring it, which
  // only stops monitoring. The answer is the fresh list, as the real one is.
  const deletions = [];
  app.delete('/api/hashi/connections/:connectionId', (req, res) => {
    const id = String(req.params.connectionId || '').toLowerCase();
    const index = connections.findIndex((connection) => connection.id === id);
    if (index < 0) return res.status(404).json({ ok: false, error: 'hashi_connection_not_found' });
    connections.splice(index, 1);
    deletions.push(id);
    return res.json({
      ok: true,
      removed: id,
      active_connection: activeConnectionId,
      connections,
    });
  });
  // A deep run can still be on the wire when the user ignores its target: the
  // test holds the answer, ignores the instance, then releases a 503 timeout.
  const heldAnswers = [];
  let holdNextRun = false;
  app.post('/__diagnostics/hold', (_req, res) => {
    holdNextRun = true;
    res.json({ ok: true });
  });
  app.post('/__diagnostics/release', (_req, res) => {
    const answers = heldAnswers.splice(0);
    for (const answer of answers) answer();
    res.json({ ok: true, released: answers.length });
  });
  // Releasing one answer at a time lets a test interleave two runs: the older
  // answer lands while the newer one is still held.
  app.post('/__diagnostics/release-one', (_req, res) => {
    const answers = heldAnswers.splice(0, 1);
    for (const answer of answers) answer();
    res.json({ ok: true, released: answers.length });
  });
  // The deep run is not what this fixture measures; answer so the panel reaches
  // its rendered state instead of waiting on a dead endpoint.
  app.post('/api/hashi/connections/:connectionId/diagnostics', (_req, res) => {
    if (holdNextRun) {
      holdNextRun = false;
      heldAnswers.push(() => res.status(503).json({ ok: false, reason_code: 'connection_timeout' }));
      return undefined;
    }
    return res.json({ ok: true, diagnostics: null, guidance: null, repair_applicable: false });
  });
  // A lightweight recheck is the shorter run with its own in-flight marker, so
  // it gets its own hold: the test can ignore the target while that answer is
  // still on the wire and then check the actions are usable again.
  let holdNextRecheck = false;
  app.post('/__diagnostics/hold-recheck', (_req, res) => {
    holdNextRecheck = true;
    res.json({ ok: true });
  });
  app.post('/api/hashi/discovery/recheck', (_req, res) => {
    if (holdNextRecheck) {
      holdNextRecheck = false;
      heldAnswers.push(() => res.status(503).json({ ok: false, error: 'connection_timeout' }));
      return undefined;
    }
    return res.json({ ok: true, probed: true, connections });
  });
  app.get('/__patches', (_req, res) => res.json(patches));
  app.get('/__deletions', (_req, res) => res.json(deletions));
  app.use('/api', (_req, res) => res.json({ ok: true, connections, rows: [] }));
  // In the app this entry is a chip on the header's trailing edge and the panel
  // hangs off it towards the page. A bare fixture would put the entry at the
  // left edge, opening the 24rem panel off-screen, so give the mounted tree the
  // same trailing position the header has: the panel then hangs inside the
  // viewport and the folded rows are reachable, as they are in the product.
  page(app, assets, '<div id="root" style="padding-inline-start: 72vw"></div>');
  return serve(app);
}

// Auto Draft Reply: the product's own System Settings entry, its panel and the
// chat composer, served with the real Workbench routes. The model call itself
// is the only stub - everything the browser touches is product code.
export async function createAutoDraftReplyBrowserFixture({ store, fetchImpl }) {
  const assets = await bundle(path.join(repo, 'tests/fixtures/autoDraftReplyBrowser.jsx'));
  const { createAutoDraftReplyRouter } = await import('../../server/auto_draft_reply.js');
  const app = express();
  app.use('/api/chat/auto-draft-reply', createAutoDraftReplyRouter({ store, fetchImpl }));
  app.use('/api', (_req, res) => res.json({
    ok: true, source: 'workbench', revision: 1, can_manage: false,
    groups: [], layout: { groups: [] }, connections: [], rows: [],
  }));
  page(app, assets);
  return serve(app);
}
