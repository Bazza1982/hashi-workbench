import assert from 'node:assert/strict';
import express from 'express';
import test from 'node:test';

import {
  createLocalWorkbenchRequestGuard,
  isCanvasApiPath,
  isLocalWorkbenchRequest,
} from './local_workbench_request.js';

function requestWithHeaders(headers = {}) {
  const normalized = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return {
    get(name) {
      return normalized[String(name || '').toLowerCase()];
    },
  };
}

test('Workbench owner guard accepts same-origin phone and proxy requests', () => {
  assert.equal(isLocalWorkbenchRequest(requestWithHeaders({
    Host: 'workbench.example',
    Origin: 'https://workbench.example',
    'Sec-Fetch-Site': 'same-origin',
  })), true);

  assert.equal(isLocalWorkbenchRequest(requestWithHeaders({
    Host: '127.0.0.1:5176',
    'X-Forwarded-Host': 'workbench.example',
    'X-Forwarded-Proto': 'https',
    Referer: 'https://workbench.example/#wb/canvas',
    'Sec-Fetch-Site': 'same-origin',
  })), true);

  assert.equal(isLocalWorkbenchRequest(requestWithHeaders({
    Host: 'workbench.example',
    'Sec-Fetch-Site': 'same-origin',
  })), true);
});

test('Workbench owner guard still rejects cross-origin browser requests', () => {
  assert.equal(isLocalWorkbenchRequest(requestWithHeaders({
    Host: 'workbench.example',
    Origin: 'https://attacker.example',
    'Sec-Fetch-Site': 'cross-site',
  })), false);
  assert.equal(isLocalWorkbenchRequest(requestWithHeaders({
    Host: '127.0.0.1:5176', 'Sec-Fetch-Site': 'cross-site',
  })), false, 'originless cross-site requests must not inherit loopback trust');
  assert.equal(isLocalWorkbenchRequest(requestWithHeaders({
    Host: 'localhost:5176', Referer: 'https://attacker.example/page',
  })), false, 'a foreign Referer must not be treated as an originless native client');
});

async function withServer(fn) {
  const app = express();
  app.use(express.json());
  app.use(createLocalWorkbenchRequestGuard({ maximumBodyBytes: 64 }));
  app.post('/owner', (_req, res) => res.json({ ok: true }));
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close(
      (error) => (error ? reject(error) : resolve()),
    ));
  }
}

test('local Workbench owner guard rejects foreign origins and oversized bodies', async () => {
  await withServer(async (baseUrl) => {
    const accepted = await fetch(`${baseUrl}/owner`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
      },
      body: JSON.stringify({ action: 'review' }),
    });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.headers.get('cache-control'), 'no-store');

    const foreign = await fetch(`${baseUrl}/owner`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://attacker.example',
      },
      body: JSON.stringify({ action: 'review' }),
    });
    assert.equal(foreign.status, 403);
    assert.equal((await foreign.json()).error_code, 'workbench_origin_denied');

    const oversized = await fetch(`${baseUrl}/owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'x'.repeat(80) }),
    });
    assert.equal(oversized.status, 413);
    assert.equal((await oversized.json()).error_code, 'workbench_limit_exceeded');
  });
});

async function withOuterGuardServer(fn) {
  const app = express();
  app.use('/api', createLocalWorkbenchRequestGuard({
    surface: (req) => (isCanvasApiPath(req.originalUrl || req.url) ? 'canvas' : 'workbench'),
  }));
  app.get('/api/canvases', (_req, res) => res.json({ ok: true }));
  app.get('/api/files', (_req, res) => res.json({ ok: true }));
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close(
      (error) => (error ? reject(error) : resolve()),
    ));
  }
}

test('F17: outer /api guard keeps Canvas codes for Canvas paths only', async () => {
  await withOuterGuardServer(async (baseUrl) => {
    const canvas = await fetch(`${baseUrl}/api/canvases`, {
      headers: { Origin: 'https://attacker.example' },
    });
    assert.equal(canvas.status, 403);
    assert.equal((await canvas.json()).error_code, 'canvas_origin_denied');

    const generic = await fetch(`${baseUrl}/api/files`, {
      headers: { Origin: 'https://attacker.example' },
    });
    assert.equal(generic.status, 403);
    assert.equal((await generic.json()).error_code, 'workbench_origin_denied');
  });
});

test('F17: Canvas API mounts are recognised for the outer guard surface', () => {
  assert.equal(isCanvasApiPath('/api/canvases'), true);
  assert.equal(isCanvasApiPath('/api/canvases/abc?x=1'), true);
  assert.equal(isCanvasApiPath('/api/canvas-blueboxes'), true);
  assert.equal(isCanvasApiPath('/api/canvas-agent/grants'), true);
  assert.equal(isCanvasApiPath('/api/files'), false);
  assert.equal(isCanvasApiPath('/api/canvas-other'), false);
  assert.equal(isCanvasApiPath(''), false);
});
