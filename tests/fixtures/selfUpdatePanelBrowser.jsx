import React from 'react';
import { createRoot } from 'react-dom/client';
import SelfUpdatePanel from '../../src/features/workbench-shell/SelfUpdatePanel.jsx';
import { SELF_UPDATE_TEXT } from '../../src/features/workbench-shell/selfUpdateText.js';
import '../../src/features/workbench-shell/self-update.css';

// Controlled self-update backend for the browser regression. Nothing here
// touches a real update: the panel talks to this stub instead of the server,
// so the flow (one click -> one request) can be observed end to end.
const scenario = new URLSearchParams(window.location.search).get('scenario') || 'clean';
const calls = [];
window.__calls = calls;
let releaseStart = null;
const startGate = new Promise((resolve) => { releaseStart = resolve; });
window.__releaseStart = () => releaseStart();

const status = {
  configured: true,
  branch: 'main',
  commitShort: '7fd47f4c',
  commit: '7fd47f4c00000000000000000000000000000000',
  dirty: scenario === 'dirty',
  localChangesCheck: scenario === 'dirty'
    ? { requiresChoice: true, conflicting: [{ path: 'src/app.jsx' }] }
    : null,
  running: null,
  lastRun: null,
};

const json = (payload) => ({
  ok: true,
  status: 200,
  async json() { return payload; },
});

// 'flaky-status' models the server that accepted the update and is building,
// while the next status reads fail (the server restarts during cutover).
let started = false;
let cancelled = false;
let statusFailures = scenario === 'flaky-status' ? 2 : 0;
const statusAfterStart = ['flaky-status', 'cancel-fail'].includes(scenario)
  ? { ...status, running: { phase: 'building', runId: 'run-1', startedAt: new Date().toISOString() } }
  : status;

window.fetch = async (url, options = {}) => {
  const target = String(url);
  calls.push({ url: target, method: options.method || 'GET', body: options.body });
  if (target.includes('/api/self-update/status')) {
    if (started && statusFailures > 0) {
      statusFailures -= 1;
      throw new Error('self_update_status_unavailable');
    }
    // 'cancel-fail': the cancel endpoint is down and the status becomes
    // unreadable exactly when the user cancels — the update keeps running.
    if (cancelled && scenario === 'cancel-fail') throw new Error('self_update_status_unavailable');
    return json(started ? statusAfterStart : status);
  }
  if (target.includes('/api/self-update/cancel')) {
    if (scenario === 'cancel-fail') {
      return { ok: false, status: 503, async json() { return { error_code: 'cancel_unavailable' }; } };
    }
    cancelled = true;
    return json({ ok: true });
  }
  if (target.includes('/api/self-update/start')) {
    started = true;
    await startGate; // stay in flight so the panel can be observed mid-click
    return json({ ok: true });
  }
  if (target.includes('/api/self-update/log')) return json({ entries: [] });
  return json({});
};

// Push the panel below the fold, the way the settings page does: the bug was
// a confirmation block rendered at the bottom of a long panel.
const spacer = document.createElement('div');
spacer.style.height = '1600px';
spacer.textContent = 'scroll spacer';
document.body.appendChild(spacer);

const mount = document.createElement('div');
mount.id = 'self-update-mount';
document.body.appendChild(mount);

createRoot(mount).render(
  React.createElement(SelfUpdatePanel, { ui: SELF_UPDATE_TEXT.en }),
);
