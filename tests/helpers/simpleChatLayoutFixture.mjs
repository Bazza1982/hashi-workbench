// Serves the real Simple Mode chat panel (real design-system CSS) for the long
// message layout checks and for the Simple Mode draft-banner checks. The draft
// endpoint is backed by the real ChatDraftStore rather than a canned answer, so
// a check can assert what the store actually persists (for example that a
// closed suggestion never deletes the saved draft). Nothing here talks to a
// HASHI instance.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';

const REPO = new URL('../../', import.meta.url);

async function loadDraftStore() {
  const { ChatDraftStore } = await import(new URL('server/chat_draft_store.js', REPO).href);
  const { ChatDraftAttachmentStore } = await import(new URL('server/chat_draft_attachment_store.js', REPO).href);
  return { ChatDraftStore, ChatDraftAttachmentStore };
}

export async function createSimpleChatLayoutFixture() {
  const built = await build({
    entryPoints: [fileURLToPath(new URL('../fixtures/simpleChatLayoutBrowser.jsx', import.meta.url))],
    bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
    outdir: 'fixture-build', entryNames: 'bundle',
    loader: {
      '.css': 'css', '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl',
      '.svg': 'dataurl', '.gif': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl',
    },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const bundle = built.outputFiles.find(file => file.path.endsWith('.js')).text;
  const styles = built.outputFiles.find(file => file.path.endsWith('.css'))?.text || '';

  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-chat-draft-fixture-'));
  const { ChatDraftStore, ChatDraftAttachmentStore } = await loadDraftStore();
  const store = new ChatDraftStore({
    stateDir,
    attachmentStore: new ChatDraftAttachmentStore({ stateDir }),
  });
  // 'empty' leaves the scope without a record; 'available' answers with a draft
  // the server already holds, which Simple Mode must offer instead of
  // conflicting. That draft is seeded into the real store on the first pull.
  let draftMode = 'empty';
  let mutations = 0;

  // Read the store the same way its owner does, so a probe sees what is on disk.
  const readScopes = () => {
    try {
      return JSON.parse(fs.readFileSync(store.filePath, 'utf8')).scopes || {};
    } catch {
      return {};
    }
  };
  const seed = (scopeToken, text, baseRevision) => store.sync({
    schema_version: 1,
    scopes: [{
      scope_token: scopeToken,
      known_revision: baseRevision,
      mutation: {
        base_revision: baseRevision,
        client_mutation_id: `fixture-seed-${Date.now()}-${Math.random()}`,
        text,
      },
    }],
  });
  const seedAvailable = (request) => {
    if (draftMode !== 'available') return;
    const held = readScopes();
    for (const scope of request?.scopes || []) {
      if (scope.mutation || held[scope.scope_token]) continue;
      seed(scope.scope_token, 'Saved elsewhere', 0);
    }
  };
  const answer = (request) => {
    seedAvailable(request);
    if ((request?.scopes || []).some(scope => scope.mutation)) mutations += 1;
    return store.sync(request);
  };

  const app = express();
  app.use(express.json());
  app.get('/bundle.js', (_req, res) => res.type('js').send(bundle));
  app.get('/bundle.css', (_req, res) => res.type('css').send(styles));
  app.post('/api/chat/drafts/sync', (req, res) => {
    let result;
    try {
      result = answer(req.body);
    } catch (error) {
      res.status(typeof error?.status === 'number' ? error.status : 400)
        .json({ ok: false, error_code: error?.code || 'draft_store_error' });
      return;
    }
    const status = result.ok ? 200 : result.error_code === 'draft_conflict' ? 409 : 400;
    res.status(status).json(result);
  });
  // Probes: what the store holds, and how many writes it accepted.
  app.get('/__drafts/state', (_req, res) => res.json({ scopes: readScopes(), mutations }));
  app.post('/__drafts/seed', (req, res) => {
    const { scope_token: scopeToken, text = '', base_revision: baseRevision = 0 } = req.body || {};
    res.json(seed(scopeToken, text, baseRevision));
  });
  app.use('/api', (_req, res) => res.json({ ok: true, commands: [], events: [], agents: [] }));
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<link rel="stylesheet" href="/bundle.css">'
    + '<style>html,body,#root{height:100%;margin:0}#root{display:flex;min-height:0}</style>'
    + '<div id="root"></div><script type="module" src="/bundle.js"></script>'));

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return {
    base: 'http://127.0.0.1:' + server.address().port,
    setDraftMode(mode) { draftMode = mode; },
    // Start a check from an empty store instead of whatever earlier checks left.
    resetDrafts() {
      fs.rmSync(store.filePath, { force: true });
      mutations = 0;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(stateDir, { recursive: true, force: true });
    },
  };
}
