import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { composerFocusGraceRemaining, composerInputState, useComposerIme } from './useComposerIme.js';
import {
  enableComposerImeDiagnostics, readComposerImeDiagnostics, recordComposerImeDiagnostic,
} from './composerImeDiagnostics.js';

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
    guard, field, commits, input, dom,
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

test('a blur ends the keyboard-rise grace so the next out-of-focus write is no incident', async t => {
  const { guard, field } = await mountGuard(t);
  enableComposerImeDiagnostics(globalThis.window, { expiresInMs: 0 });
  await act(async () => {
    guard.blur({ currentTarget: field });
    await nextTask();
  });
  // 点进输入框后 2ms 又失焦（桌面端常见）: 键盘已经没有在抬起, 宽限期必须结束。
  assert.equal(composerFocusGraceRemaining(field), 0);
  assert.equal(composerInputState(field).field_state, 'idle');
  recordComposerImeDiagnostic(field, 'field_write', 'applied', composerInputState(field));
  const entry = readComposerImeDiagnostics().at(-1);
  assert.equal(entry.event, 'field_write');
  assert.equal(entry.incident, undefined, 'an unfocused write is not a keyboard-rise write');
});

test('an unfocused write inside the grace window is still reported', async t => {
  const { guard, field } = await mountGuard(t);
  enableComposerImeDiagnostics(globalThis.window, { expiresInMs: 0 });
  await act(async () => {
    guard.finish(false);
    guard.focus({ currentTarget: field });
    await nextTask();
  });
  assert.ok(composerFocusGraceRemaining(field) > 0, 'the focus grace is armed');
  recordComposerImeDiagnostic(field, 'field_write', 'applied', composerInputState(field));
  assert.equal(readComposerImeDiagnostics().at(-1).incident, 'write_during_keyboard_rise');
});

test('a focus that is followed by a blur never leaves a rise grace behind', async t => {
  const { guard, field } = await mountGuard(t);
  await act(async () => {
    guard.focus({ currentTarget: field });
    assert.ok(composerFocusGraceRemaining(field) > 0);
    guard.blur({ currentTarget: field });
    await nextTask();
  });
  assert.equal(composerFocusGraceRemaining(field), 0);
});

test('a delayed blur from the previous field keeps the new focus grace', async t => {
  const { guard, dom, field } = await mountGuard(t);
  const previousField = dom.window.document.createElement('textarea');
  dom.window.document.body.append(previousField);
  await act(async () => {
    guard.finish(true);
    guard.focus({ currentTarget: previousField });
    guard.focus({ currentTarget: field });
    await nextTask();
  });
  assert.ok(composerFocusGraceRemaining(field) > 0, 'the field that just focused owns the grace');
  // 输入框 A 的 blur 事件迟到，不能把刚聚焦的 B 的宽限期清掉。
  await act(async () => {
    guard.blur({ currentTarget: previousField });
    await nextTask();
  });
  assert.ok(composerFocusGraceRemaining(field) > 0,
    'only the field that owns the grace may end it');
  await act(async () => {
    guard.blur({ currentTarget: field });
    await nextTask();
  });
  assert.equal(composerFocusGraceRemaining(field), 0, 'its own blur still ends it');
});