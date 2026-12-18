import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { useComposerIme } from './useComposerIme.js';
import { enableComposerImeDiagnostics, readComposerImeDiagnostics } from './composerImeDiagnostics.js';

async function mountGuard(t) {
  const dom = new JSDOM('<main></main><textarea></textarea>');
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.querySelector('main'));
  const field = document.querySelector('textarea');
  const commits = [];
  let guard;
  function Fixture() {
    const { guard: current } = useComposerIme(null, null);
    guard = current;
    current.commit = (node, confirmed) => { if (node) commits.push([node.value, confirmed]); };
    useLayoutEffect(() => { current.attach(field); return () => current.attach(null); }, [current]);
    return null;
  }
  t.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  });
  await act(() => root.render(React.createElement(Fixture)));
  const event = { currentTarget: field };
  field.focus();
  field.value = 'abc';
  guard.start(event);
  const input = (value, data, inputType, isComposing) => {
    field.value = value;
    guard.change({ ...event, nativeEvent: { data, inputType, isComposing } });
  };
  input('abcpin', 'pin', 'insertCompositionText', true);
  return {
    guard, field, commits, input,
    end: data => guard.end({ ...event, data }),
    blur() { field.blur(); guard.blur(event); },
  };
}

const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));

test('final input before compositionend survives an immediate blur', async t => {
  const { guard, commits, input, end, blur } = await mountGuard(t);
  await act(async () => {
    input('abc拼', '拼', 'insertText', false);
    blur();
    end('拼');
    assert.equal(guard.active, true);
    assert.deepEqual(commits, []);
    await nextTask();
  });
  assert.deepEqual(commits, [['abc拼', true]]);
  assert.equal(guard.active || guard.unconfirmed, false);
});

test('compositionend keeps the draft protected through blur until final input', async t => {
  const { guard, commits, input, end, blur } = await mountGuard(t);
  await act(async () => {
    end('拼');
    blur();
    assert.equal(guard.active, true);
    assert.deepEqual(commits, []);
    input('abc拼', '拼', 'insertCompositionText', false);
    await nextTask();
  });
  assert.deepEqual(commits, [['abc拼', true]]);
  assert.equal(guard.active || guard.unconfirmed, false);
});

test('an end without its native replacement never promotes the marked value', async t => {
  const { guard, commits, end, blur } = await mountGuard(t);
  await act(async () => {
    end('拼');
    blur();
    await nextTask();
  });
  assert.deepEqual(commits, [['abcpin', false]]);
  assert.equal(guard.unconfirmed, true);
});

test('a blur released before selection rejects its trailing compositionend and input', async t => {
  const { guard, commits, input, end, blur } = await mountGuard(t);
  await act(async () => {
    blur();
    end('pin');
    input('abcpin', 'pin', 'insertText', false);
    await nextTask();
  });
  assert.deepEqual(commits, [['abcpin', false]]);
  assert.equal(guard.unconfirmed, true);
});

test('read-only blur still discards a pending composition', async t => {
  const { guard, field, commits, end, blur } = await mountGuard(t);
  await act(async () => {
    end('拼');
    field.readOnly = true;
    blur();
    await nextTask();
  });
  assert.deepEqual(commits, [['abcpin', false]]);
  assert.equal(guard.unconfirmed, true);
});


test('focus loss with an unchanged compositionend keeps the marked text tentative', async t => {
  const { guard, commits, end, blur } = await mountGuard(t);
  await act(async () => {
    end('pin');
    blur();
    await nextTask();
  });
  assert.deepEqual(commits, [['abcpin', false]]);
  assert.equal(guard.unconfirmed, true);
});


test('a new marked update clears final-input evidence from the interrupted edit', async t => {
  const { guard, commits, input, end, blur } = await mountGuard(t);
  await act(async () => {
    input('abc拼', '拼', 'insertText', false);
    input('abcpinyin', 'pinyin', 'insertCompositionText', true);
    end('pinyin');
    blur();
    await nextTask();
  });
  assert.deepEqual(commits, [['abcpinyin', false]]);
  assert.equal(guard.unconfirmed, true);
});

test('an apostrophe added by native confirmation still confirms through a blurred end', async t => {
  const { guard, field, commits, input, end, blur } = await mountGuard(t);
  await act(async () => {
    input('I dont', 'dont', 'insertCompositionText', true);
    field.value = "I don't";
    end("don't");
    blur();
    await nextTask();
  });
  assert.deepEqual(commits, [["I don't", true]]);
  assert.equal(guard.active || guard.unconfirmed, false);
});

test('a trailing space added by native confirmation is not a stripped separator', async t => {
  const { guard, field, commits, input, end, blur } = await mountGuard(t);
  await act(async () => {
    input('abcpin', 'pin', 'insertCompositionText', true);
    field.value = 'abcpin ';
    end('pin ');
    blur();
    await nextTask();
  });
  assert.deepEqual(commits, [['abcpin ', true]]);
  assert.equal(guard.active || guard.unconfirmed, false);
});

test('blur that strips pinyin separators never confirms the unfinished composition', async t => {
  const { guard, field, commits, input, end, blur } = await mountGuard(t);
  await act(async () => {
    input('abczhi qi', 'zhi qi', 'insertCompositionText', true);
    field.value = 'abczhiqi';
    end('zhi qi');
    blur();
    await nextTask();
  });
  assert.deepEqual(commits, [['abczhiqi', false]]);
  assert.equal(guard.unconfirmed, true);
});

test('a separator-only native input turn is not final selection evidence', async t => {
  const { guard, field, commits, input, end, blur } = await mountGuard(t);
  await act(async () => {
    input('abczhi qi', 'zhi qi', 'insertCompositionText', true);
    guard.nativeInputTurn = { separatorOnly: true };
    field.value = 'abczhiqi';
    end('zhi qi');
    blur();
    await nextTask();
  });
  assert.deepEqual(commits, [['abczhiqi', false]]);
  assert.equal(guard.unconfirmed, true);
});

test('a real Chinese selection still confirms after a blurred end', async t => {
  const { guard, commits, input, end, blur } = await mountGuard(t);
  await act(async () => {
    input('abc知其', '知其', 'insertCompositionText', true);
    guard.nativeInputTurn = { separatorOnly: false };
    end('知其');
    blur();
    await nextTask();
  });
  assert.deepEqual(commits, [['abc知其', true]]);
  assert.equal(guard.active || guard.unconfirmed, false);
});

test('confirming English text after pinyin still commits it', async t => {
  const { commits, input, blur } = await mountGuard(t);
  await act(async () => {
    input('abchello', 'hello', 'insertCompositionText', true);
    input('hello', 'hello', 'insertText', false);
    blur();
    await nextTask();
  });
  assert.deepEqual(commits, [['hello', true]]);
});

test('a composition update reports the field state instead of idle', async t => {
  const { guard, field } = await mountGuard(t);
  enableComposerImeDiagnostics(globalThis.window, { expiresInMs: 0 });
  await act(async () => {
    guard.update({ currentTarget: field });
    await nextTask();
  });
  const entries = readComposerImeDiagnostics();
  const update = [...entries].reverse().find(entry => entry.event === 'composition_update');
  assert.ok(update, 'the update was recorded');
  assert.notEqual(update.field_state || 'idle', 'idle');
});
