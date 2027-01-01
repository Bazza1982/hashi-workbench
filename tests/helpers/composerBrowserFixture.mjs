// Isolated real React composer + real Workbench draft/attachment routers.
// No installed service, HASHI connection, credential or user browser is used.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';
import { ChatDraftStore, createChatDraftRouter } from '../../server/chat_draft_store.js';
import { ChatDraftAttachmentStore } from '../../server/chat_draft_attachment_store.js';

function journalProbe(source) {
  const names = [];
  const instrumented = source.replace(/export function (\w+)\(/g, (_match, name) => {
    names.push(name);
    return 'function measured_' + name + '(';
  });
  return instrumented + names.map(name => `
export function ${name}(...args) {
  const probe = globalThis.__draftJournalProbe;
  if (!probe) return measured_${name}(...args);
  const started = performance.now();
  probe.depth += 1;
  probe.calls['${name}'] = (probe.calls['${name}'] || 0) + 1;
  try {
    const result = measured_${name}(...args);
    if ('${name}' === 'recordDraftDeviceEdit' || '${name}' === 'recordDraftMemoryEdit') globalThis.__lastRecordedDraftEdit = result;
    return result;
  }
  finally { probe.depth -= 1; if (!probe.depth) probe.elapsed += performance.now() - started; }
}`).join('\n');
}

export async function createComposerBrowserFixture({ journalSource, entryPoint } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-draft-browser-'));
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: directory });
  const store = new ChatDraftStore({ stateDir: directory, attachmentStore });
  const built = await build({
    entryPoints: [entryPoint || fileURLToPath(new URL('../fixtures/composerDraftBrowser.jsx', import.meta.url))],
    bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
    loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'journal-timing', setup(builder) {
      builder.onLoad({ filter: /[\\/]composerDraftDevice\.js$/ }, ({ path: modulePath }) => ({
        contents: journalProbe(journalSource ?? fs.readFileSync(modulePath, 'utf8')), loader: 'js',
      }));
    } }],
  });
  const bundle = built.outputFiles[0].text;
  const app = express();
  const requests = [], sends = [], gates = new Set();
  let holdSave = null, holdSend = null;
  const syncFaults = new Map();
  const gate = () => {
    let arrived, released = false, send;
    const value = {
      seen: new Promise(resolve => { arrived = resolve; }),
      release() { if (released) return; released = true; send?.(); gates.delete(value); },
      capture(callback, detail) { send = callback; arrived(detail); if (released) callback(); },
    };
    gates.add(value);
    return value;
  };
  app.use(express.json());
  app.post('/fixture/send', (req, res) => {
    sends.push(req.body);
    const pending = holdSend; holdSend = null;
    if (pending) pending.capture(() => res.status(pending.status).json({ ok: pending.status === 200 }), req.body);
    else res.json({ ok: true });
  });
  app.use('/api/chat/drafts', (req, res, next) => {
    if (req.path === '/sync') {
      requests.push(req.body);
      const fault = req.body.scopes?.map(item => syncFaults.get(item.scope_token)).find(Boolean);
      if (fault) {
        fault.requests += 1;
        if (req.body.scopes.some(item => item.mutation)) fault.mutations += 1;
        if (fault.mode === 'disconnect') req.socket.destroy();
        else res.status(503).json({ ok: false, error_code: 'fixture_service_outage' });
        return;
      }
      if (holdSave && req.body.scopes?.some(item => item.mutation?.text === holdSave.text)) {
        const pending = holdSave; holdSave = null;
        const json = res.json.bind(res);
        res.json = result => { pending.gate.capture(() => json(result), result); return res; };
      }
    }
    next();
  }, createChatDraftRouter({ store, attachmentStore }));
  app.use('/api', (_req, res) => res.json({ ok: true, commands: [], events: [] }));
  app.get('/bundle.js', (_req, res) => res.type('js').send(bundle));
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><meta charset="utf-8"><style>textarea{width:600px;height:100px}</style>' +
    '<div id="root"></div><script type="module" src="/bundle.js"></script>'));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return {
    base: 'http://127.0.0.1:' + server.address().port, store, directory, requests, sends,
    holdNextSave(text) { const pending = gate(); holdSave = { text, gate: pending }; return pending; },
    failDraftSync(scope, mode = 'unavailable') {
      const fault = { mode, requests: 0, mutations: 0 };
      syncFaults.set(scope, fault);
      return { mode, get active() { return syncFaults.get(scope) === fault; }, get requests() { return fault.requests; }, get mutations() { return fault.mutations; }, recover() { syncFaults.delete(scope); } };
    },
    holdNextSend({ status = 200 } = {}) { const pending = gate(); pending.status = status; holdSend = pending; return pending; },
    read(scope) { return store.sync({ schema_version: 1, scopes: [{ scope_token: scope }] }).scopes[0]; },
    async close() {
      for (const pending of gates) pending.release();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      fs.rmSync(directory, { recursive: true, force: true });
    },
  };
}
