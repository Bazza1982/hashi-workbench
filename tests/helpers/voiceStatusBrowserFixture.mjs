// Isolated real Workbench chat panel with the real mobile design-system CSS.
// No installed service, HASHI connection, credential or user browser is used:
// the voice-context/voice-status endpoints are answered by this fixture.
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';

export async function createVoiceStatusBrowserFixture({ entryPoint, configure } = {}) {
  const built = await build({
    entryPoints: [entryPoint || fileURLToPath(new URL('../fixtures/voiceStatusMobileBrowser.jsx', import.meta.url))],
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
  const sends = [];
  // The transcription of a sent recording ends before its Run does, so the
  // follow-up voice status line disappears while the prompt is still in flight.
  let transcriptionPending = true;
  const app = express();
  app.use(express.json());
  configure?.(app);
  app.get('/api/chat/voice-context', (req, res) => res.json({
    ok: true, connection_id: req.query.connection_id || '', connection_key: 'fixture-connection-key',
    audio_supported: true,
  }));
  // Keep the pending recording in "transcribing" so both status blocks coexist
  // exactly as they do while a phone is waiting for its transcription.
  app.post('/api/chat/voice-status', (req, res) => res.json({
    ok: true, request_id: req.body?.request_id || '', run_id: req.body?.run_id || '',
    transcription_pending: transcriptionPending,
  }));
  app.post('/fixture/send', (req, res) => { sends.push(req.body); res.json({ ok: true }); });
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
    base: 'http://127.0.0.1:' + server.address().port, sends,
    setTranscriptionPending(pending) { transcriptionPending = pending !== false; },
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
