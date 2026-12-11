import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DIAG_GATE_PATH,
  diagGateStatusText,
  readDiagLogGate,
  writeDiagLogGate,
} from './diagLogGate.js';
import { getSystemSettingsText } from './systemSettingsText.js';

const text = getSystemSettingsText('en');

function jsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() { return body; },
  };
}

test('the route is the published one, and nothing else is needed', () => {
  assert.equal(DIAG_GATE_PATH, '/api/diag/gate');
});

test('one sentence says what the switch is doing', () => {
  assert.equal(diagGateStatusText(text, { loading: true }), text.diagGateLoading);
  assert.equal(diagGateStatusText(text, { saving: true }), text.diagGateSaving);
  assert.equal(diagGateStatusText(text, { enabled: false }), text.diagGateOff);
  assert.equal(
    diagGateStatusText(text, { enabled: true, remaining_seconds: 600 }),
    text.diagGateRemaining.replace('{minutes}', '10'),
  );
  assert.equal(diagGateStatusText(text, { error_code: 'nope' }), text.diagGateFailed);
});

test('reading the switch maps the server answer, and a shut window is not an error', async () => {
  const open = await readDiagLogGate({
    fetchImpl: async (path, options) => {
      assert.equal(path, DIAG_GATE_PATH);
      assert.equal(options.method, 'GET');
      return jsonResponse(200, {
        ok: true,
        enabled: true,
        remaining_seconds: 312,
        can_toggle: true,
        can_read: true,
        access: { current_origin: 'http://127.0.0.1:5176', logs_path: '/api/diag/logs' },
      });
    },
  });
  assert.equal(open.enabled, true);
  assert.equal(open.can_toggle, true);
  assert.equal(open.logs_url, 'http://127.0.0.1:5176/api/diag/logs');

  const shut = await readDiagLogGate({ fetchImpl: async () => jsonResponse(404, { ok: false, error: 'diagnostics_disabled' }) });
  assert.equal(shut.enabled, false);
  assert.equal(shut.error_code, '');
});

test('flipping it posts the boolean and maps the new state', async () => {
  const seen = [];
  const next = await writeDiagLogGate(true, {
    fetchImpl: async (path, options) => {
      seen.push({ path, options });
      return jsonResponse(200, { ok: true, enabled: true, remaining_seconds: 3600, can_toggle: true, can_read: true, access: { current_origin: '', logs_path: '/api/diag/logs' } });
    },
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].path, DIAG_GATE_PATH);
  assert.equal(seen[0].options.method, 'POST');
  assert.equal(seen[0].options.body, JSON.stringify({ enabled: true }));
  assert.equal(next.enabled, true);
  assert.equal(next.remaining_seconds, 3600);
});

test('a refusal keeps its own code', async () => {
  await assert.rejects(
    () => writeDiagLogGate(true, {
      fetchImpl: async () => jsonResponse(403, { ok: false, error: 'workbench_page_required' }),
    }),
    (error) => error.code === 'workbench_page_required' && error.status === 403,
  );
});
