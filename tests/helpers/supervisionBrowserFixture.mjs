// Real-browser fixture for Supervision mode M1.
//
// The two properties under test cannot be seen from unit tests: that a receipt
// arriving for instance A after the operator moved to B cannot strand B's own
// read, and that the console fits a phone viewport without sideways scroll.
import express from 'express';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (rel) => path.resolve(path.dirname(fileURLToPath(import.meta.url)), rel);

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function snapshot(instance) {
  if (instance === 'M') {
    return { instance, role: 'standalone', switches: { administration: false, control: false, supervision: false } };
  }
  const box = instance === 'A' ? 'alpha-box' : 'beta-box';
  return {
    instance,
    role: 'administrator',
    policy_version: 3,
    switches: { administration: true, control: true, supervision: true },
    administrator: { endpoint: 'https://admin.example:8766', instance: 'admin-1' },
    managed: [{
      id: box,
      name: box,
      role: 'managed',
      health: 'online',
      last_report_at: '2026-12-08T08:00:00Z',
      policy_version: 3,
    }],
  };
}

export async function createSupervisionBrowserFixture() {
  const built = await build({
    entryPoints: [here('../fixtures/supervisionBrowser.jsx')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    write: false,
    outdir: 'out',
    entryNames: 'bundle',
    loader: { '.js': 'jsx' },
    define: { 'process.env.NODE_ENV': '"test"' },
  });
  const bundle = built.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const styles = built.outputFiles.find((file) => file.path.endsWith('.css')).text;

  const app = express();
  app.use(express.json());

  const holds = new Map();
  const reads = [];
  const writes = [];
  const summaries = [];
  const states = new Map();
  const stateFor = (instance) => {
    if (!states.has(instance)) states.set(instance, snapshot(instance));
    return states.get(instance);
  };
  let invitation = '';
  const hold = (key) => { const d = deferred(); holds.set(key, d); return d; };
  // HASHI's supervision status reports `managed` but no peer rows, so the default
  // snapshot mirrors that. Cases that need reported peers opt in through this hook.
  // Test hook: stand in for the invitation/pairing flow when a case only needs a
  // managed instance to dispatch to.
  app.post('/__test/managed', (req, res) => {
    const state = stateFor(String(req.query.instance || 'A'));
    const name = String((req.body && req.body.instance) || 'M');
    if (!state.managed.some((row) => row.instance === name)) {
      state.managed.push({ instance: name, health: 'online' });
    }
    if (req.body && req.body.role) stateFor(name).role = String(req.body.role);
    return res.json({ ok: true, managed: state.managed });
  });

  app.post('/__test/peers', (req, res) => {
    const instance = String(req.query.instance || 'A');
    const state = stateFor(instance);
    if (req.body?.peers === null) {
      delete state.peers;
      return res.json({ ok: true, count: null });
    }
    const peers = Array.isArray(req.body?.peers) ? req.body.peers : [];
    state.peers = peers;
    return res.json({ ok: true, count: peers.length });
  });

  app.get('/bundle.js', (_req, res) => res.type('text/javascript').send(bundle));
  const productCss = [
    ['/tokens.generated.css', '../../src/design-system/tokens.generated.css'],
    ['/theme-tokens.css', '../../src/design-system/theme-tokens.css'],
    ['/components.generated.css', '../../src/design-system/components.generated.css'],
    ['/styles.css', '../../src/styles.css'],
    ['/features/live-call/liveCall.css', '../../src/features/live-call/liveCall.css'],
  ];
  for (const [route, file] of productCss) {
    app.get(route, (_req, res) => res.type('text/css').send(fs.readFileSync(here(file), 'utf8')));
  }

  app.get('/bundle.css', (_req, res) => res.type('text/css').send(styles));

  app.get('/api/v1/supervision', async (req, res) => {
    const instance = String(req.query.instance || '');
    reads.push(instance);
    // Keep the handle in the map while waiting: the release endpoint is what
    // resolves it, so deleting it here would strand the request forever.
    const gate = holds.get('state:' + instance);
    if (gate) await gate.promise;
    res.json(stateFor(instance));
  });

  app.get('/api/v1/supervision/summary', (req, res) => {
    const instance = String(req.query.instance || '');
    const window = String(req.query.window || '');
    summaries.push({ instance, window });
    // B refuses reports, so the console has an unauthorised state to show.
    if (instance === 'B') return res.status(403).json({ ok: false, error_code: 'supervision_forbidden' });
    // D refuses the way HASHI does: 401 with its own not_authenticated code.
    if (instance === 'D') return res.status(401).json({ ok: false, error_code: 'not_authenticated' });
    // P exposes the windowed policy events beside ordinary activity.
    if (instance === 'P') {
      return res.json({
        instance,
        role: 'administrator',
        level: 'standard',
        generated_at: '2026-12-12T00:00:00Z',
        event_counts: { 'task.completed': 30, 'agent.started': 12, clock_skew: 2 },
        event_count: 44,
        queued: { count: 0, oldest_age_seconds: 0 },
        managed_instances: 0,
        received: {},
        received_window_seconds: Number(window || 604800),
        received_coverage: { counted: 0, window_seconds: Number(window || 604800), oldest_epoch: null },
        policy_events: [
          { kind: 'task.completed', occurred_at: 1796400000, instance },
          { kind: 'clock_skew', occurred_at: 1796410000, instance: 'inst-a' },
          { kind: 'state_modified', occurred_at: 1796420000, instance: 'inst-b' },
          { kind: 'agent.started', occurred_at: 1796430000, instance },
        ],
      });
    }
    // Z counted nothing in the window and says so; U predates the coverage field.
    if (instance === 'Z') {
      return res.json({
        instance,
        role: 'administrator',
        level: 'standard',
        generated_at: '2026-12-12T00:00:00Z',
        event_counts: { heartbeat: 4, clock_skew: 2 },
        event_count: 6,
        queued: { count: 0 },
        managed_instances: 1,
        received: {},
        received_window_seconds: Number(window || 86400),
        received_coverage: { counted: 0, window_seconds: Number(window || 86400), oldest_epoch: null },
      });
    }
    if (instance === 'U') {
      return res.json({
        instance,
        role: 'administrator',
        level: 'standard',
        generated_at: '2026-12-12T00:00:00Z',
        event_counts: { heartbeat: 2 },
        event_count: 2,
        queued: { count: 0 },
        managed_instances: 0,
        received: {},
        received_window_seconds: Number(window || 86400),
      });
    }
    return res.json({
      instance,
      role: 'administrator',
      level: 'standard',
      generated_at: '2026-12-12T00:00:00Z',
      // Ordinary activity rides along in the same counters, exactly as HASHI
      // reports it: the alert entry has to leave these out.
      event_counts: { heartbeat: 6, state_modified: 2, 'task.completed': 9, 'agent.started': 2, 'task.failed': 1 },
      event_count: 20,
      queued: { count: 1 },
      managed_instances: 1,
      received: { 'inst-a': 3 },
      received_window_seconds: Number(window || 86400),
      received_coverage: { counted: 3, window_seconds: Number(window || 86400), oldest_epoch: 1796428800 },
    });
  });

  app.post('/api/v1/supervision/switches', async (req, res) => {
    const instance = String(req.query.instance || '');
    const sequence = writes.push({ instance, body: req.body });
    const gate = holds.get(`write:${sequence}`) || holds.get('write');
    if (gate) await gate.promise;
    res.json({ ok: true, switches: req.body });
  });

  app.post('/api/v1/supervision/invite', (_req, res) => {
    invitation = 'pairing-fixture';
    res.json({ ok: true, code: invitation });
  });

  app.post('/api/v1/supervision/pair', (req, res) => {
    const managed = stateFor(String(req.query.instance || ''));
    if (managed.instance !== 'M' || !invitation || req.body.code !== invitation
        || req.body.endpoint !== 'https://fixture.invalid:8766') {
      return res.status(400).json({ error_code: 'invalid_invitation' });
    }
    invitation = '';
    managed.role = 'managed';
    managed.administrator = { instance: 'A' };
    managed.overlay = { control: { enforce: true, locked: ['model.local'], usage_window: { start: '09:00', end: '17:00' } } };
    stateFor('A').managed.push({ instance: 'M', health: 'online' });
    return res.json({ ok: true, role: managed.role });
  });

  app.post('/api/v1/supervision/dispatch', (req, res) => {
    const managed = stateFor('M');
    if (req.query.instance !== 'A' || managed.role !== 'managed'
        || req.body.instances?.length !== 1 || req.body.instances[0] !== 'M'
        || req.body.changes?.model?.default_model !== 'fixture-model') {
      return res.status(400).json({ error_code: 'invalid_dispatch' });
    }
    managed.overlay = { ...managed.overlay, ...req.body.changes };
    const row = stateFor('A').managed.find((item) => item.instance === 'M');
    row.last_receipt = { ok: true, applied: ['model'] };
    return res.json({ ok: true, receipts: { M: row.last_receipt } });
  });

  app.delete('/api/v1/supervision/management', (req, res) => {
    if (req.query.instance !== 'M' || stateFor('M').role !== 'managed') {
      return res.status(409).json({ error_code: 'not_managed' });
    }
    states.delete('M');
    const admin = stateFor('A');
    admin.managed = admin.managed.filter((item) => item.instance !== 'M');
    return res.json({ ok: true, role: 'standalone' });
  });

  app.post('/ctl/hold', (req, res) => { hold(String(req.query.key || '')); res.json({ ok: true }); });
  app.post('/ctl/release', (req, res) => {
    const key = String(req.query.key || '');
    const gate = holds.get(key);
    if (gate) { holds.delete(key); gate.resolve(); }
    res.json({ ok: true });
  });
  app.get('/ctl/state', (_req, res) => res.json({ reads, writes }));

  app.get('/', (req, res) => {
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/tokens.generated.css">
<link rel="stylesheet" href="/theme-tokens.css">
<link rel="stylesheet" href="/components.generated.css">
<link rel="stylesheet" href="/styles.css">
<link rel="stylesheet" href="/bundle.css">
<title>supervision</title></head><body><div id="root"></div>
<script type="module" src="/bundle.js"></script></body></html>`);
  });

  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    reads,
    writes,
    summaries,
    holdState: async (instance) => { await fetch(origin + '/ctl/hold?key=state:' + instance, { method: 'POST' }); },
    holdWrite: async (sequence) => {
      const key = sequence ? `write:${sequence}` : 'write';
      await fetch(origin + '/ctl/hold?key=' + encodeURIComponent(key), { method: 'POST' });
    },
    release: async (key) => { await fetch(origin + '/ctl/release?key=' + encodeURIComponent(key), { method: 'POST' }); },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
