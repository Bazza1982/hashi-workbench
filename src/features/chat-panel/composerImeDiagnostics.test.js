import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  enableComposerImeDiagnostics,
  recordComposerImeDiagnostic,
  readComposerImeDiagnostics,
  composerImeDiagnosticLabels,
} from './composerImeDiagnostics.js';

function clockWindow() {
  const state = { now: 0 };
  const target = {
    performance: { now: () => state.now },
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)' },
  };
  return { target, advance(ms) { state.now += ms; } };
}

function startWith(clock) {
  enableComposerImeDiagnostics(clock.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(null, 'composition_start');
}

function lastEntry() {
  const entries = readComposerImeDiagnostics();
  return entries[entries.length - 1];
}

for (const event of ['composition_end', 'composition_recover', 'composition_update']) {
  test('a stalled composition is reported on ' + event, () => {
    const clock = clockWindow();
    startWith(clock);
    clock.advance(2300);
    recordComposerImeDiagnostic(null, event);
    assert.equal(lastEntry().incident, 'composition_stalled');
  });
}

test('a fast composition is never flagged as stalled', () => {
  const clock = clockWindow();
  startWith(clock);
  clock.advance(200);
  recordComposerImeDiagnostic(null, 'composition_update');
  assert.equal(lastEntry().incident, undefined);
});

test('the remote adoption record keeps a phase the probe accepts', () => {
  const clock = clockWindow();
  enableComposerImeDiagnostics(clock.target, { expiresInMs: 0 });
  const entry = recordComposerImeDiagnostic(null, 'remote_adoption', 'applied');
  assert.ok(entry, 'a valid phase must produce a record');
  assert.equal(recordComposerImeDiagnostic(null, 'remote_adoption', 'applied_deferred'), null);
});

test('AgentPanel never passes a phase the probe drops', () => {
  const source = readFileSync(new URL('./AgentPanel.jsx', import.meta.url), 'utf8');
  const calls = [...source.matchAll(/diagnoseIme\(([^;]*)\)/g)].map(match => match[1]);
  assert.ok(calls.length > 0, 'AgentPanel records IME diagnostics');
  const labels = composerImeDiagnosticLabels();
  const events = new Set(Object.keys(labels.events));
  const phases = new Set(['observed', 'deferred', 'applied', 'settled']);
  for (const args of calls) {
    const literals = [...args.matchAll(/'([a-z_]+)'/g)].map(match => match[1]);
    assert.ok(literals.length > 0);
    assert.ok(events.has(literals[0]), 'the first literal must be an event: ' + literals[0]);
    for (const literal of literals.slice(1)) {
      assert.ok(phases.has(literal) || events.has(literal), 'unexpected literal: ' + literal);
    }
  }
});
