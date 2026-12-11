// Serves the real Minato workflow run renderer plus the two endpoints it reads,
// so the detail dialog can be measured when the optional artefact list fails,
// hangs or answers. Every request is recorded, so a test can tell a cancelled
// read from one the page left in flight.
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';

const PACKAGE_SHA = 'a'.repeat(64);

export async function createWorkflowRunArtifactsBrowserFixture({
  failDetails = [],
  hangArtifacts = [],
} = {}) {
  const built = await build({
    entryPoints: [fileURLToPath(new URL('../fixtures/workflowRunArtifactsBrowser.jsx', import.meta.url))],
    bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
    outdir: 'fixture-build', entryNames: 'bundle',
    loader: {
      '.css': 'css', '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl',
      '.svg': 'dataurl', '.gif': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl',
    },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const bundle = built.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const styles = built.outputFiles.find((file) => file.path.endsWith('.css'))?.text || '';

  const requests = [];

  const app = express();
  app.get('/bundle.js', (_req, res) => res.type('js').send(bundle));
  app.get('/bundle.css', (_req, res) => res.type('css').send(styles));
  app.get('/api/workflow-runs/:runId/artifacts', (req, res) => {
    const record = {
      runId: req.params.runId, kind: 'artifacts', startedAt: Date.now(), answeredAt: null, closedAt: null,
    };
    requests.push(record);
    if (hangArtifacts.includes(req.params.runId)) {
      // Deliberately never answered: the read stays in flight until the page gives
      // up on it. `closedAt` records that the page gave up.
      res.on('close', () => { if (record.answeredAt === null) record.closedAt = Date.now(); });
      return;
    }
    record.answeredAt = Date.now();
    res.json({
      ok: true,
      run_id: req.params.runId,
      artifacts: [{
        key: 'register',
        relative_path: 'register.md',
        size_bytes: 12,
        sha256: 'b'.repeat(64),
        preview_text: 'exact artefact preview',
      }],
    });
  });
  app.get('/api/workflow-runs/:runId', (req, res) => {
    const runId = req.params.runId;
    if (failDetails.includes(runId)) {
      res.status(500).json({ ok: false, error_code: 'workflow_run_unavailable' });
      return;
    }
    res.json({
      ok: true,
      run_id: runId,
      package_sha256: PACKAGE_SHA,
      submission_id: 'sub-00000000',
      canvas_revision: 4,
      mode: 'dry_run',
      status: 'paused',
      steps: { draft: { status: 'completed' }, review: { status: 'pending' } },
      approvals: [{ approval_id: 'owner-gate', status: 'pending' }],
      result: { note: 'exact runner result' },
    });
  });
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<link rel="stylesheet" href="/bundle.css">'
    + '<style>body{margin:0}</style>'
    + '<div id="root"></div><script type="module" src="/bundle.js"></script>'));

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    requests,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}