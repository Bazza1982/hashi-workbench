import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { RemoteDesktopClient } from './remoteDesktopClient.js';
import { MAX_TEXT_CHARS } from './remoteDesktopPolicy.js';
import { sendRemoteDesktopShortcut } from './remoteDesktopShortcuts.js';

function clientRecording(events) {
  return new RemoteDesktopClient(async (operation, value) => {
    if (operation === 'targets') return { targets: [{ capability_id: 'cap-a', instance_id: 'NP2' }] };
    if (operation === 'open') return { session_id: 's1', displays: [{ id: 'd1' }] };
    if (operation === 'view') return { ok: true };
    if (operation === 'frame') {
      return { meta: { frame_id: 'f1', view_revision: 'v1', width: 800, height: 600, age_ms: 0, next_poll_ms: 500 }, blob: null };
    }
    if (operation === 'control') return { ok: true, controlling: value.mode !== 'release', lease_id: 'l1' };
    if (operation === 'input') {
      events.push(value.event);
      return { ok: true, seq: value.event.seq, injected: true };
    }
    return { ok: true };
  }, () => {});
}

async function readyClient(t) {
  const events = [];
  const client = clientRecording(events);
  t.after(() => client.dispose());
  await client.discover();
  await client.acquire();
  return { client, events };
}

const keyEvents = events => events.filter(event => event.kind === 'key_down' || event.kind === 'key_up');

test('a two-line draft is one text event whose newline survives, with no Enter', async t => {
  const { client, events } = await readyClient(t);
  const draft = 'first line\nsecond line';
  const receipt = await client.sendText(draft);
  assert.equal(receipt.status, 'confirmed');
  assert.deepEqual(events.map(event => event.kind), ['text']);
  assert.equal(events[0].text, draft);
  assert.deepEqual(keyEvents(events), [], 'the composer never synthesises a Return key');
});

test('empty lines, a trailing newline and CRLF reach the target unrewritten', async t => {
  const { client, events } = await readyClient(t);
  for (const draft of ['a\n\nb', 'a\n', 'a\r\nb']) {
    events.length = 0;
    const receipt = await client.sendText(draft);
    assert.equal(receipt.status, 'confirmed');
    assert.equal(events.length, 1);
    assert.equal(events[0].text, draft, 'the draft is forwarded exactly as typed');
    assert.deepEqual(keyEvents(events), []);
  }
});

test('a single line keeps its established behavior', async t => {
  const { client, events } = await readyClient(t);
  const receipt = await client.sendText('Local editor');
  assert.equal(receipt.status, 'confirmed');
  assert.deepEqual(events.map(event => [event.kind, event.text]), [['text', 'Local editor']]);
});

test('only the explicit Enter shortcut presses Enter, exactly once', async t => {
  const { client, events } = await readyClient(t);
  const receipt = await sendRemoteDesktopShortcut(client, 'enter');
  assert.equal(receipt.status, 'confirmed');
  assert.deepEqual(events.filter(event => event.kind !== 'reset').map(event => [event.kind, event.key]),
    [['key_down', 'Enter'], ['key_up', 'Enter']]);
});

test('a target that refuses the text is never reported as sent', async t => {
  const client = new RemoteDesktopClient(async (operation, value) => {
    if (operation === 'targets') return { targets: [{ capability_id: 'cap-a', instance_id: 'NP2' }] };
    if (operation === 'open') return { session_id: 's1', displays: [{ id: 'd1' }] };
    if (operation === 'view') return { ok: true };
    if (operation === 'frame') {
      return { meta: { frame_id: 'f1', view_revision: 'v1', width: 800, height: 600, age_ms: 0, next_poll_ms: 500 }, blob: null };
    }
    if (operation === 'control') return { ok: true, controlling: value.mode !== 'release', lease_id: 'l1' };
    if (operation === 'input') throw Object.assign(new Error('desktop_worker_unavailable'), { status: 503, layer: 'worker', retryable: true });
    return { ok: true };
  }, () => {});
  t.after(() => client.dispose());
  await client.discover();
  await client.acquire();
  const receipt = await client.sendText('first line\nsecond line');
  assert.notEqual(receipt.status, 'confirmed', 'a refused injection is not a success');
});

test('a named refusal keeps the whole draft and the control lease', async t => {
  let inputs = 0;
  const client = new RemoteDesktopClient(async (operation, value) => {
    if (operation === 'targets') return { targets: [{ capability_id: 'cap-a', instance_id: 'NP2' }] };
    if (operation === 'open') return { session_id: 's1', displays: [{ id: 'd1' }] };
    if (operation === 'view') return { ok: true };
    if (operation === 'frame') {
      return { meta: { frame_id: 'f1', view_revision: 'v1', width: 800, height: 600, age_ms: 0, next_poll_ms: 500 }, blob: null };
    }
    if (operation === 'control') return { ok: true, controlling: value.mode !== 'release', lease_id: 'l1' };
    if (operation === 'input') {
      inputs++;
      // The target answered: this text will not be taken, nothing was injected.
      throw Object.assign(new Error('desktop_text_multiline_unsupported'), { status: 422, layer: 'windows', retryable: false });
    }
    return { ok: true };
  }, () => {});
  t.after(() => client.dispose());
  await client.discover();
  await client.acquire();
  const draft = 'first line\nsecond line';
  const receipt = await client.sendText(draft);
  assert.equal(receipt.status, 'rejected', 'a definite refusal is not an unknown outcome');
  assert.equal(receipt.refusal, 'desktop_text_multiline_unsupported', 'the reason travels with the receipt');
  assert.equal(receipt.unsent, draft, 'the whole draft comes back so the box can keep it');
  assert.equal(receipt.uncertain, '', 'nothing is left in the never-replay zone');
  assert.equal(inputs, 1, 'the refused segment is not retried');
  await new Promise(r => setImmediate(r));
  assert.equal(client.controlFailure, false, 'a refusal never reaches the target, so the lease is still good');
});

test('the native supervisor injects draft newlines as characters, never as VK_RETURN', () => {
  const source = readFileSync(new URL('../../../standalone_desktop/host.cs', import.meta.url), 'utf8');
  const start = source.indexOf('} else if(kind=="text") {');
  const end = source.indexOf('} else if(kind!="move")');
  assert.ok(start > 0 && end > start, 'the text branch of host.cs stays locatable');
  const branch = source.slice(start, end).split('\n').map(line => line.split('//')[0]).join('\n');
  assert.ok(branch.includes('TextPlan.Units(text)'), 'the text branch types from the shipped plan');
  assert.ok(branch.includes('TextCharacter(unit.Value)'), 'draft characters go through the Unicode injector');
  assert.ok(branch.includes('desktop_text_multiline_unsupported'), 'a multiline draft the login desktop cannot take is refused by name');
  assert.equal(/\b13\b/.test(branch), false, 'no draft newline is played back as VK_RETURN');
});

test('the draft box keeps what the target refused and says why', () => {
  const source = readFileSync(new URL('./RemoteDesktopMode.jsx', import.meta.url), 'utf8');
  assert.ok(source.includes("result.refusal === 'desktop_text_multiline_unsupported' ? text.textTargetUnsupported"),
    'a refused multi-line draft is explained in its own words, not as a generic failure');
  assert.ok(source.includes('if (draftRef.current === submitted) setDraft(result.unsent);'),
    'the refused draft is written back into the box instead of being cleared');
});

test('a draft that lost only its tail is reported as partially sent, not as nothing sent', async () => {
  // The first segment reaches the target and the second is refused, so both
  // facts come back together. Announcing "nothing was sent" after 4096
  // characters reached the target is simply false: what was confirmed wins.
  let inputs = 0;
  const client = new RemoteDesktopClient(async (operation, value) => {
    if (operation === 'targets') return { targets: [{ capability_id: 'cap-a', instance_id: 'NP2' }] };
    if (operation === 'open') return { session_id: 's1', displays: [{ id: 'd1' }] };
    if (operation === 'view') return { ok: true };
    if (operation === 'frame') {
      return { meta: { frame_id: 'f1', view_revision: 'v1', width: 800, height: 600, age_ms: 0, next_poll_ms: 500 }, blob: null };
    }
    if (operation === 'control') return { ok: true, controlling: value.mode !== 'release', lease_id: 'l1' };
    if (operation === 'input') {
      inputs += 1;
      if (value.event.kind === 'text' && String(value.event.text).includes('\n')) {
        throw Object.assign(new Error('desktop_text_multiline_unsupported'), { status: 422, layer: 'windows', retryable: false });
      }
      return { seq: value.event.seq, injected: true };
    }
    return { ok: true };
  }, () => {});
  try {
    await client.discover();
    await client.acquire();
    const draft = 'a'.repeat(MAX_TEXT_CHARS) + '\nsecond line';
    const receipt = await client.sendText(draft);
    assert.equal(inputs, 2, 'the first segment was typed, the second refused');
    assert.equal(receipt.status, 'partial', 'a lost tail is not a lost draft');
    assert.equal(receipt.confirmed, 1);
    assert.equal(receipt.refusal, 'desktop_text_multiline_unsupported');
    assert.ok(receipt.unsent.endsWith('second line') && !receipt.unsent.startsWith('a'),
      'the rest stays with the user and the confirmed segment is not offered again');
    const source = readFileSync(new URL('./RemoteDesktopMode.jsx', import.meta.url), 'utf8');
    const calls = [...source.matchAll(/setInputNotice\(/g)].map(match => match.index);
    assert.ok(calls.length >= 2, 'both entry points (clipboard and draft) still set a notice');
    for (const at of calls) {
      const branch = source.slice(at, at + 320);
      const partial = branch.indexOf("'partial'");
      const refusal = branch.indexOf('result.refusal ===');
      if (refusal < 0) continue;
      assert.ok(partial >= 0 && partial < refusal,
        'what was confirmed is reported before why the rest was refused');
    }
  } finally { client.dispose(); }
});
