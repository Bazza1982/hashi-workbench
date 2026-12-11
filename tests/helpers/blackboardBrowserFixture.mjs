// Serves the Blackboard mode (real component + real client + real bridge) with a
// fixture REST surface that behaves like the Workbench proxy. The document it
// hands out is adversarial on purpose: it tries to read the parent, to open a
// socket, and to ask for a library the manifest does not carry.
import express from 'express';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));

export const DOCUMENT_HTML = `
<div style="padding:24px">
  <h1 id="doc-title">Quarterly numbers</h1>
  <button id="doc-button" aria-label="doc button">press</button>
</div>
<script>
  (function () {
    window.__notes = [];
    function note(tag) { window.__notes.push(tag); }
    try { void parent.document.title; note('parent-readable'); } catch (error) { note('parent-blocked'); }
    note('origin:' + (window.origin || 'none'));
    note('lib:' + (window.DEMO_LIB === true ? 'demo' : 'missing'));
    // This endpoint is served with Access-Control-Allow-Origin: *, so only the
    // document's own policy can refuse it. That keeps the "no network" check
    // honest: without a CSP the request would actually succeed.
    fetch('http://127.0.0.1:PORT/cors-probe', { method: 'GET' })
      .then(function () { note('network-open'); })
      .catch(function () {
        note('network-blocked');
        window.blackboard.emit('event', { label: 'network-blocked' });
      });
    window.blackboard.setState({ slide: 1 });
    setTimeout(function () { window.blackboard.setState({ slide: 2 }); }, 250);
    document.getElementById('doc-button').addEventListener('click', function () {
      window.blackboard.emit('event', { label: 'pressed' });
    });
  })();
</script>`;

export const EVENT_ONLY_DOCUMENT_HTML = `
<div style="padding:24px">
  <p id="doc-title">Pick one</p>
  <button id="pick-b" aria-label="pick B">B</button>
</div>
<script>
  (function () {
    // This board never calls setState: it only emits a named event.
    document.getElementById('pick-b').addEventListener('click', function () {
      window.blackboard.emit('pick', { choice: 'B' });
    });
  })();
</script>`;

// A board that draws to a canvas, so an on-demand capture has something real to
// take, and records the narration beats it is told about.
export const CANVAS_DOCUMENT_HTML = `
<canvas id="board" width="320" height="200" style="width:320px;height:200px"></canvas>
<script>
  (function () {
    var ctx = document.getElementById('board').getContext('2d');
    ctx.fillStyle = '#123';
    ctx.fillRect(0, 0, 320, 200);
    ctx.fillStyle = '#9f9';
    ctx.fillRect(40, 60, 240, 80);
    window.__narration = [];
    window.blackboard.on('narration', function (payload) {
      window.__narration.push({ action: payload && payload.action, index: payload && payload.index });
    });
  })();
</script>`;

// A board with no canvas at all: an Agent that asks for a picture must be told
// there is none, never handed a blank image.
export const DOM_ONLY_DOCUMENT_HTML = `
<div style="padding:24px"><h1 id="doc-title">Text only</h1></div>
<script>
  (function () {
    window.__narration = [];
    window.blackboard.on('narration', function (payload) {
      window.__narration.push({ action: payload && payload.action, index: payload && payload.index });
    });
  })();
</script>`;
export const DEMO_LIBRARY = 'window.DEMO_LIB = true;';

export async function createBlackboardBrowserFixture() {
  const built = await build({
    entryPoints: [here('../fixtures/blackboardBrowser.jsx')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    write: false,
    loader: { '.js': 'jsx' },
    define: { 'process.env.NODE_ENV': '"test"' },
  });
  const bundle = built.outputFiles[0].text;

  const statePosts = [];
  const docReads = [];
  const ttsPosts = [];
  const screenshots = [];
  const captureQueue = [];
  let ttsBehaviour = { delayMs: 0, status: 503 };
  const BLACKBOARD_PAGE_LIMIT = 50;
  let listStatus = 200;
  // A list answer can be computed now and delivered later; holding one shows
  // whether an older answer is allowed to describe a newer state.
  let holdNextList = false;
  const heldLists = [];
  let deleteStatus = 200;
let deleteDelayMs = 0;
  const deletes = [];

  const app = express();
  app.use(express.json({ limit: '256kb' }));

  app.get('/bundle.js', (_req, res) => res.type('text/javascript').send(bundle));

  app.get('/blackboard/libs/manifest.json', (_req, res) => res.json({
    schema_version: 1,
    libraries: [{ name: 'demo', file: 'demo-1.0.0.min.js', version: '1.0.0' }],
  }));
  app.get('/blackboard/libs/demo-1.0.0.min.js', (_req, res) => res.type('text/javascript').send(DEMO_LIBRARY));

  // CORS-open on purpose: only the sandbox's own CSP can refuse this, so the
  // "no network" assertion fails if the policy is dropped.
  app.get('/cors-probe', (_req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.json({ ok: true });
  });

  const initialBoards = [
    { blackboard_id: 'bb-1', title: 'Quarterly numbers', updated_at: '2026-12-08T09:00:00Z', agent: 'may', instance: 'inst-a' },
    { blackboard_id: 'bb-2', title: 'Second board', updated_at: '2026-12-08T08:00:00Z', agent: 'may', instance: 'inst-a' },
  ];
  const list = {
    blackboards: [
      { blackboard_id: 'bb-1', title: 'Quarterly numbers', updated_at: '2026-12-08T09:00:00Z', agent: 'may', instance: 'inst-a' },
      { blackboard_id: 'bb-2', title: 'Second board', updated_at: '2026-12-08T08:00:00Z', agent: 'may', instance: 'inst-a' },
    ],
  };
  // The Workbench proxy resolves every Blackboard request to a connection and
  // re-resolves it per request, so a list read in the middle of a sweep can
  // land on another instance. `activeInstance` models that; `deletesByInstance`
  // records the instance each delete was addressed to.
  let activeInstance = 'inst-a';
  const deletesByInstance = [];
  const otherStores = new Map();
  let pendingSwitch = null;
  let pendingListFailure = null;
  // A Workbench connection name is not the HASHI instance name: the proxy
  // resolves the first to the second before it speaks to a board store.
  const aliases = new Map();
  const storeFor = (name) => {
    const asked = String(name || '').trim() || activeInstance;
    const key = aliases.get(asked.toLowerCase()) || asked;
    if (key === 'inst-a') return list;
    if (!otherStores.has(key)) otherStores.set(key, { blackboards: [] });
    return otherStores.get(key);
  };
  const storeOf = (req) => storeFor(String((req.query && req.query.instance) || '').trim());

  // HASHI answers one page at a time and caps it at 50 when the caller asks for
  // no limit; the Workbench list client passes no limit. Mirroring that cap is
  // what makes a >50-board sweep visible in this harness.
  app.get('/api/v1/blackboards', (req, res) => {
    const store = storeOf(req);
    if (pendingListFailure && deletes.length >= pendingListFailure.after) {
      return res.status(pendingListFailure.status).json({ ok: false, error_code: 'blackboard_unavailable' });
    }
    if (listStatus !== 200) return res.status(listStatus).json({ ok: false, error_code: 'blackboard_unavailable' });
    const asked = Number(req.query.limit);
    const limit = Number.isFinite(asked) && asked > 0 ? asked : BLACKBOARD_PAGE_LIMIT;
    if (holdNextList) {
      holdNextList = false;
      heldLists.push({ res, body: { blackboards: store.blackboards.slice(0, limit) } });
      return undefined;
    }
    return res.json({ blackboards: store.blackboards.slice(0, limit) });
  });

  app.delete('/api/v1/blackboards/:id', (req, res) => {
    const store = storeOf(req);
    deletes.push(req.params.id);
    // The proxy re-resolves the active connection per request: a switch handed
    // in mid-sweep is exactly what a pinned sweep has to ignore.
    deletesByInstance.push({
      id: req.params.id,
      instance: String((req.query && req.query.instance) || '').trim() || activeInstance,
    });
    if (pendingSwitch && deletes.length >= pendingSwitch.after) {
      activeInstance = pendingSwitch.instance;
      pendingSwitch = null;
    }
    const answer = () => {
      if (deleteStatus !== 200) {
        return res.status(deleteStatus).json({ error: { code: 'blackboard_delete_refused' } });
      }
      const rows = store.blackboards;
      const at = rows.findIndex((item) => item.blackboard_id === req.params.id);
      if (at >= 0) rows.splice(at, 1);
      return res.json({ ok: true, deleted: req.params.id });
    };
    if (deleteDelayMs > 0) { setTimeout(answer, deleteDelayMs); return undefined; }
    return answer();
  });
  app.get('/api/v1/blackboards/:id', (req, res) => {
    docReads.push(req.params.id);
    if (req.params.id === 'bb-3') {
      return res.json({
        blackboard: {
          blackboard_id: 'bb-3',
          instance: 'inst-a',
          agent: 'may',
          session_id: 'ses_3',
          title: 'Pick one',
          version: 1,
          html: EVENT_ONLY_DOCUMENT_HTML,
          libraries: [],
          narration: null,
          state: { slide: 9 },
          updated_at: '2026-12-08T09:00:00Z',
        },
      });
    }
    if (req.params.id === 'bb-9' || req.params.id === 'bb-8') {
      const canvas = req.params.id === 'bb-9';
      return res.json({
        blackboard: {
          blackboard_id: req.params.id,
          instance: 'inst-a',
          agent: 'may',
          session_id: canvas ? 'ses_9' : 'ses_8',
          title: canvas ? 'Canvas board' : 'Text only',
          version: 1,
          html: canvas ? CANVAS_DOCUMENT_HTML : DOM_ONLY_DOCUMENT_HTML,
          libraries: [],
          narration: {
            segments: [
              { text: 'Revenue is up.', caption: 'Revenue is up.' },
              { text: 'Costs are flat.', caption: 'Costs are flat.' },
            ],
          },
          state: {},
          updated_at: '2026-12-08T09:00:00Z',
        },
      });
    }
    if (req.params.id === 'bb-empty') {
      return res.json({
        blackboard: {
          blackboard_id: 'bb-empty',
          instance: 'inst-a',
          agent: 'may',
          session_id: 'ses_empty',
          title: 'New board',
          version: 1,
          html: '',
          libraries: [],
          narration: null,
          state: {},
          updated_at: '2026-12-10T00:00:00Z',
        },
      });
    }
    if (req.params.id !== 'bb-1') {
      return res.status(404).json({ ok: false, error_code: 'blackboard_not_found' });
    }
    return res.json({
      blackboard: {
        blackboard_id: 'bb-1',
        instance: 'inst-a',
        agent: 'may',
        session_id: 'ses_1',
        title: 'Quarterly numbers',
        version: 3,
        html: DOCUMENT_HTML.replace('127.0.0.1:PORT', `127.0.0.1:${req.socket.localPort}`),
        libraries: ['demo', 'not-shipped'],
        narration: { segments: [{ text: 'Revenue is up.', caption: 'Revenue is up.' }] },
        state: {},
        updated_at: '2026-12-08T09:00:00Z',
      },
    });
  });
  app.post('/api/v1/blackboards/:id/state', (req, res) => {
    statePosts.push(req.body);
    res.json({ ok: true });
  });
  app.post('/api/v1/blackboards/:id/tts', async (req, res) => {
    ttsPosts.push(req.body);
    const behaviour = ttsBehaviour;
    if (behaviour.delayMs) await new Promise((resolve) => setTimeout(resolve, behaviour.delayMs));
    if (behaviour.status !== 200) {
      // M1 degrade path: the mode must fall back to captions.
      return res.status(behaviour.status).json({ ok: false, error_code: 'tts_unavailable' });
    }
    return res.json({ ok: true, audio_url: 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAABErAAABAAgAZGF0YQAAAAA=' });
  });

  // ---- on-demand capture (Workbench half of the contract) -------------------
  app.post('/api/v1/blackboards/:id/screenshot', (req, res) => {
    screenshots.push({ blackboardId: req.params.id, ...req.body });
    res.json({ ok: true });
  });
  app.post('/api/v1/blackboards/:id/capture-requests', (req, res) => {
    const requestId = `cap_fixture_${captureQueue.length + 1}`;
    captureQueue.push({
      request_id: requestId,
      blackboardId: req.params.id,
      instance: String((req.query && req.query.instance) || ''),
      claimed: false,
    });
    res.status(202).json({ ok: true, request_id: requestId, expires_in_ms: 20000 });
  });
  app.get('/api/v1/blackboards/:id/capture-requests', (req, res) => {
    const instance = String((req.query && req.query.instance) || '').toLowerCase();
    const found = captureQueue.find((entry) => !entry.claimed
      && entry.blackboardId === req.params.id
      && entry.instance.toLowerCase() === instance);
    if (found) found.claimed = true;
    res.json({ ok: true, request_id: found ? found.request_id : '' });
  });

  app.use('/styles', express.static(here('../../src/design-system')));

  app.get('*', (req, res) => {
    // 'plain=1' stands for a phone browser: no Workbench host at all.
    const plainBrowser = String((req.query && req.query.plain) || '') === '1';
    const brokenHost = String((req.query && req.query.hostbroken) || '') === '1';
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/styles/tokens.generated.css">
<link rel="stylesheet" href="/styles/components.generated.css">
<link rel="stylesheet" href="/styles/theme-tokens.css">
<link rel="stylesheet" href="/styles/patterns/blackboard-mode.css">
<script>
  // The packaged Workbench host refuses the sandbox frame's network egress and
  // reports that it can. The fixture speaks for that host; a test sets
  // window.__blackboardHostGuard = false to simulate a desktop host without its guard.
  if (typeof window.__blackboardHostGuard === 'undefined') window.__blackboardHostGuard = true;
  window.__blackboardBrokenHost = ${brokenHost};
  if (!${plainBrowser} && !window.hashiDesktop) {
    window.hashiDesktop = {
      getState: async () => {
        if (window.__blackboardBrokenHost) throw new Error('host state unavailable');
        return { ok: true, blackboard: { sandboxEgressGuard: window.__blackboardHostGuard === true } };
      },
    };
  }
</script>
<script type="module" src="/bundle.js"></script>
</head><body style="margin:0"><div id="root"></div></body></html>`);
  });

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });

  return {
    base: `http://127.0.0.1:${server.address().port}`,
    statePosts,
    docReads,
    ttsPosts,
    screenshots,
    captureQueue,
    setTts(behaviour) { ttsBehaviour = { delayMs: 0, status: 503, ...behaviour }; },
    deletes,
    setListStatus(code) { listStatus = code; },
    setDeleteStatus(code) { deleteStatus = code; },
    setDeleteDelay(ms) { deleteDelayMs = ms; },
    resetBoards() {
      list.blackboards = initialBoards.map((row) => ({ ...row }));
      otherStores.clear();
      activeInstance = 'inst-a';
      pendingSwitch = null;
      pendingListFailure = null;
      deleteStatus = 200;
      deleteDelayMs = 0;
    },
    // Seed more boards than one page holds (HASHI caps a read at 50).
    seedBoards(count, instance = 'inst-a') {
      const rows = [];
      for (let n = 1; n <= count; n += 1) {
        rows.push({
          blackboard_id: `bb-seed-${n}`,
          title: `Seeded board ${n}`,
          updated_at: '2026-12-08T09:00:00Z',
          agent: 'may',
          instance: 'inst-a',
        });
      }
      storeFor(instance).blackboards = rows;
      deleteStatus = 200;
      deleteDelayMs = 0;
    },
    boardsRemaining(instance = 'inst-a') {
      return storeFor(instance).blackboards.length;
    },
    alias(name, instance) {
    aliases.set(String(name || '').trim().toLowerCase(), String(instance || '').trim());
  },

  setActiveInstance(name) {
      activeInstance = String(name || '').trim() || 'inst-a';
    },
    // Hand the active connection to another instance after this many deletes,
    // the way a person switching connections would mid-sweep.
    switchActiveAfterDeletes(count, instance) {
      pendingSwitch = { after: deletes.length + Number(count || 0), instance: String(instance || '').trim() };
    },
    // Make the list read fail after this many deletes (a proxy that drops the
    // connection between two pages of a sweep).
    failListAfterDeletes(count, status = 503) {
      pendingListFailure = { after: deletes.length + Number(count || 0), status };
    },
    // Compute the next list answer now but deliver it only when released, so a
    // test can land it after a newer answer has already been committed.
    holdListOnce() {
      holdNextList = true;
    },
    releaseHeldList() {
      const held = heldLists.shift();
      if (!held) return false;
      held.res.json(held.body);
      return true;
    },
    heldListCount() {
      return heldLists.length;
    },
    deletesByInstance,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export function libraryFile(name) {
  const repo = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
  return path.join(repo, 'public', 'blackboard', 'libs', name);
}
