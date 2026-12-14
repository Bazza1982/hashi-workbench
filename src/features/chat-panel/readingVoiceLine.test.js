import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;

const { ReadingCard, ReadingDock, isVisibleSavedReading, configureReadingConnection, loadReadings, playSavedReading, closeReadingDock, readingSnapshot } = await loadJsxModule({
  contents: `import React from 'react'; export { default as ReadingDock, ReadingCard, isVisibleSavedReading } from './ReadingCards.jsx'; export { configureReadingConnection, loadReadings, playSavedReading, closeReadingDock, readingSnapshot } from './readingPlayback.js';`,
  resolveDir: fileURLToPath(new URL('.', import.meta.url)),
});

const base = {
  id: 'reading-1', agent: 'agent-a', state: 'completed',
  created_at: '2026-09-14T04:00:00.000Z', parts: [{ voice_name: 'Kore', media_type: 'audio/mpeg' }],
  performance: {},
};

async function render(reading) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(ReadingCard, { reading, language: 'en' })); });
  return host;
}

test('a voiced reply is one line and drops the stacked regions', async () => {
  const host = await render({ ...base, reason: 'voice_reply',
    source: { session_id: 'session-agent-a', message_key: 'voice-final' } });
  const card = host.querySelector('.reading-card');
  assert.ok(card, 'the card renders');
  assert.equal(card.getAttribute('data-reading-line'), 'voice_reply');
  assert.ok(!card.querySelector('.reading-heading'), 'no heading region');
  assert.ok(!card.querySelector('.reading-facts'), 'no reading-facts region');
  assert.ok(!card.querySelector('.reading-actions'), 'no separate play/replay row');
  assert.equal(card.children.length, 1, 'exactly one row');
  assert.ok(card.querySelector('.reading-player-slot'), 'the row is the player');
});

test('a manual read-aloud attached to a message uses the compact player', async () => {
  const host = await render({ ...base, reason: 'message_read_aloud',
    source: { session_id: 's', message_key: 'answer-1' } });
  const card = host.querySelector('.reading-card');
  assert.equal(card.getAttribute('data-reading-line'), 'message_read_aloud');
  assert.ok(card.querySelector('.voice-bubble-toggle'));
  assert.equal(card.querySelector('.reading-heading, .reading-actions'), null);
});

test('a saved voice reply loaded after a refresh stays playable on its own line', async () => {
  const asked = [];
  const original = globalThis.fetch;
  globalThis.fetch = async url => { asked.push(String(url)); return new Response('', { status: 503 }); };
  try {
    const host = await render({ ...base, reason: 'voice_reply', connection_id: 'conn-1' });
    const card = host.querySelector('.reading-card');
    assert.equal(card.children.length, 1, 'still exactly one row');
    const entry = card.querySelector('.voice-bubble-toggle');
    assert.ok(entry, 'a completed voice reply keeps a playable entry without an active player');
    assert.ok(entry.getAttribute('aria-label') === 'Play audio', 'the entry is labelled');
    await act(async () => { entry.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
    assert.ok(asked.some(url => url.includes('reading-1')), 'clicking asks for the saved audio');
    assert.ok(host.querySelector('.voice-bubble-toggle'),
      'a failed attempt leaves the entry in place instead of an empty bar');
  } finally { globalThis.fetch = original; }
});

test('non-running readings with zero audio parts are hidden for both voice replies and manual readings', async () => {
  for (const state of ['failed', 'completed']) {
    for (const reason of ['voice_reply', 'message_read_aloud']) {
      const empty = {
        ...base,
        id: `reading-${state}-${reason}`,
        connection_id: 'conn-1',
        state,
        parts: [],
        reason,
      };
      assert.equal(isVisibleSavedReading(empty, 'agent-a', 'conn-1'), false, `${state}/${reason} must be filtered`);
      const host = await render(empty);
      assert.equal(host.querySelector('.reading-card'), null, `${state}/${reason} renders nothing`);
    }
  }
});

test('bottom reading dock exposes a close control that dismisses the failure', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const record = { ...base, id: 'reading-404', connection_id: 'conn-inline', reason: 'message_read_aloud' };
  const origRects = window.HTMLElement.prototype.getClientRects;
  window.HTMLElement.prototype.getClientRects = function () { return [{ width: 100, height: 40 }]; };
  try {
    configureReadingConnection('conn-inline');
    await loadReadings('agent-a', { fetchImpl: async () => Response.json({ ok: true, records: [record] }) });
    await act(async () => {
      root.render(React.createElement(React.Fragment, null,
        React.createElement(ReadingCard, { reading: record, language: 'en' }),
        React.createElement(ReadingDock, { connectionId: 'conn-inline', ui: {}, language: 'en', activeAgentId: 'agent-a' }),
      ));
    });
    await act(async () => {
      await playSavedReading(record, async () => new Response('', { status: 404 })).catch(() => {});
    });
    const closeBtn = host.querySelector('.reading-dock.is-compact button[aria-label="Close player"]');
    assert.ok(closeBtn, 'bottom dock renders a close button');
    await act(async () => { closeBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
    assert.equal(readingSnapshot().active, null, 'clicking close dismisses the failed dock');
    assert.deepEqual(readingSnapshot().entries, [], 'closing a 404 failed reading also evicts the expired entry');
  } finally {
    window.HTMLElement.prototype.getClientRects = origRects;
    await act(async () => { root.unmount(); });
  }
});

test('manual read-aloud card deletes its saved reading via DELETE and removes it from store', async () => {
  const deletedUrls = [];
  const confirm = window.confirm;
  window.confirm = () => true;
  const original = globalThis.fetch;
  const record = { ...base, id: 'reading-manual-del', connection_id: 'conn-del', reason: 'message_read_aloud' };
  globalThis.fetch = async (url, init) => {
    if (init?.method === 'DELETE') { deletedUrls.push(String(url)); return new Response(null, { status: 204 }); }
    return Response.json({ ok: true, records: [record] });
  };
  try {
    configureReadingConnection('conn-del');
    await loadReadings('agent-a');
    assert.equal(readingSnapshot().entries.length, 1);
    const host = await render(record);
    const delBtn = [...host.querySelectorAll('.reading-actions button')].find(b => /delete/i.test(b.textContent));
    assert.ok(delBtn, 'manual read-aloud card exposes delete button');
    await act(async () => { delBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
    assert.ok(deletedUrls.some(u => u.includes('reading-manual-del')), 'clicking delete calls DELETE API');
    assert.deepEqual(readingSnapshot().entries, [], 'deleted manual reading is removed from entries');
  } finally {
    window.confirm = confirm;
    globalThis.fetch = original;
  }
});

test('a 404 failure on reading A cannot evict a valid reading B when closing B', async () => {
  const recA = { ...base, id: 'reading-a-404', connection_id: 'conn-ab', reason: 'message_read_aloud' };
  const recB = { ...base, id: 'reading-b-ok', connection_id: 'conn-ab', reason: 'message_read_aloud' };
  configureReadingConnection('conn-ab');
  await loadReadings('agent-a', { fetchImpl: async () => Response.json({ ok: true, records: [recA, recB] }) });
  await playSavedReading(recA, async () => new Response('', { status: 404 })).catch(() => {});
  // Switch to valid reading B (returns speech-parts-v1 status + valid Ogg page header)
  const oggBytes = new Uint8Array(32);
  oggBytes.set([0x4f, 0x67, 0x67, 0x53]);
  await playSavedReading(recB, async url => {
    if (String(url).includes('/audio?')) {
      return new Response(oggBytes, {
        status: 200,
        headers: { 'content-type': 'audio/ogg', 'x-hashi-audio-offset': '0', 'x-hashi-audio-size': '32' },
      });
    }
    return Response.json({
      ok: true, protocol: 'speech-parts-v1', state: 'completed',
      parts: [{ index: 0, media_type: 'audio/ogg', size_bytes: 32 }], available: 1, total: 1, reading: recB,
    });
  });
  closeReadingDock();
  assert.deepEqual(readingSnapshot().entries.map(r => r.id), ['reading-a-404', 'reading-b-ok'],
    'closing valid reading B must not evict B due to prior 404 on reading A');
});
