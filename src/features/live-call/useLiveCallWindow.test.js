import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

let useLiveCallWindow;
test.before(async () => {
  useLiveCallWindow = (await loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export * from './useLiveCallWindow.js';",
  })).useLiveCallWindow;
});

function setupWindow(t, { width, height, storage = null, composerTop = null }) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.invalid/', pretendToBeVisual: true });
  Object.defineProperty(dom.window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(dom.window, 'innerHeight', { value: height, configurable: true });
  if (storage) dom.window.localStorage.setItem('hashi-workbench-live-call-window-v1', storage);
  if (composerTop != null) {
    // The production selector is `.telegram-main:not([hidden]) .composer-field`,
    // so the fixture must mirror the real DOM: an outer .telegram-main wrapper.
    const main = dom.window.document.createElement('div');
    main.className = 'telegram-main';
    main.innerHTML = `<div class="composer-field" style="position:absolute;top:${composerTop}px;left:0;height:48px"></div>`;
    dom.window.document.body.append(main);
    main.querySelector('.composer-field').getBoundingClientRect = () => ({
      top: composerTop, left: 0, right: width, bottom: composerTop + 48, width, height: 48,
    });
  }
  const previous = {};
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    localStorage: dom.window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return { root };
}

// Renders the hook and returns a handle that reads the latest window state.
async function renderHook(t, { width, height, storage = null, composerTop = null }) {
  const { root } = setupWindow(t, { width, height, storage, composerTop });
  let latest = null;
  function Probe() {
    latest = useLiveCallWindow(true, { expandedHeight: 640 });
    return null;
  }
  await act(async () => { root.render(React.createElement(Probe)); });
  return {
    state: () => latest,
    async mutate(fn) { await act(async () => fn()); },
  };
}

function pointer(type, init) {
  return {
    pointerType: type,
    pointerId: 1,
    button: type === 'touch' ? 0 : 1,
    clientX: 0,
    clientY: 0,
    preventDefault() {},
    currentTarget: {
      focus() {},
      setPointerCapture() {},
      hasPointerCapture: () => false,
      releasePointerCapture() {},
    },
    ...init,
  };
}

const MOBILE = { width: 390, height: 844 };

test('mobile minimized window docks below the top app bar and clears the composer', async t => {
  const hook = await renderHook(t, MOBILE);
  await hook.mutate(() => hook.state().minimize());
  const { style, mobile } = hook.state();
  assert.ok(mobile, 'the 390px viewport counts as mobile');
  assert.equal(style.top, 64, 'the default dock sits under the top app bar, not the screen bottom');
  assert.ok(style.top + style.height < MOBILE.height - 200, 'the bottom composer area stays uncovered');
});

test('mobile minimized drag updates position and stays clamped inside the viewport', async t => {
  const hook = await renderHook(t, MOBILE);
  await hook.mutate(() => hook.state().minimize());
  const before = hook.state().style.top;
  await hook.mutate(() => hook.state().dragHandle.onPointerDown(pointer('touch', { clientX: 200, clientY: before })));
  await hook.mutate(() => hook.state().dragHandle.onPointerMove(pointer('touch', { clientX: 240, clientY: before + 120 })));
  await hook.mutate(() => hook.state().dragHandle.onPointerUp(pointer('touch', { clientX: 240, clientY: before + 120 })));
  const moved = hook.state().style;
  assert.equal(moved.top, before + 120, 'a finger drag moves the minimized window');
  assert.equal(moved.left, 390 - moved.width - 16, 'the drag keeps horizontal clamping');
  // Drag far past the bottom edge: the window must clamp, never overflow.
  await hook.mutate(() => hook.state().dragHandle.onPointerDown(pointer('touch', { clientX: 240, clientY: moved.top })));
  await hook.mutate(() => hook.state().dragHandle.onPointerMove(pointer('touch', { clientX: 240, clientY: moved.top + 5000 })));
  await hook.mutate(() => hook.state().dragHandle.onPointerUp(pointer('touch', { clientX: 240, clientY: moved.top + 5000 })));
  const clamped = hook.state().style;
  assert.ok(clamped.top + clamped.height <= MOBILE.height, 'the window stays fully inside the viewport');
});

test('dragging the minimized phone window down never covers the composer', async t => {
  const composerTop = 700;
  const hook = await renderHook(t, { ...MOBILE, composerTop });
  await hook.mutate(() => hook.state().minimize());
  await hook.mutate(() => hook.state().dragHandle.onPointerDown(pointer('touch', { clientX: 200, clientY: 64 })));
  await hook.mutate(() => hook.state().dragHandle.onPointerMove(pointer('touch', { clientX: 200, clientY: composerTop + 400 })));
  await hook.mutate(() => hook.state().dragHandle.onPointerUp(pointer('touch', { clientX: 200, clientY: composerTop + 400 })));
  const style = hook.state().style;
  assert.ok(style.top + style.height <= composerTop - 8,
    `the minimized window bottom stays at least 8px above the composer (bottom ${style.top + style.height}, composer top ${composerTop})`);
});

test('a saved drag position survives and is used by the minimized mobile window', async t => {
  const hook = await renderHook(t, {
    ...MOBILE,
    storage: JSON.stringify({ collapsed: true, position: { x: 40, y: 240 } }),
  });
  const { style } = hook.state();
  assert.equal(style.top, 240, 'a manually dragged position is respected over the default dock');
  assert.equal(style.left, 390 - style.width - 16, 'x stays inside the mobile inset range');
});

test('expanded mobile window fills the screen and its handle refuses drags', async t => {
  const hook = await renderHook(t, MOBILE);
  const before = hook.state().style.top;
  await hook.mutate(() => hook.state().dragHandle.onPointerDown(pointer('touch', { clientX: 200, clientY: 200 })));
  await hook.mutate(() => hook.state().dragHandle.onPointerMove(pointer('touch', { clientX: 240, clientY: 400 })));
  const after = hook.state().style;
  assert.equal(after.top, before, 'the full-screen phone window is not draggable');
  assert.equal(after.left, 0);
  assert.equal(after.width, 390);
});

test('desktop windows keep their existing drag behavior', async t => {
  const hook = await renderHook(t, { width: 1280, height: 800 });
  await hook.mutate(() => hook.state().minimize());
  const before = hook.state().style;
  await hook.mutate(() => hook.state().dragHandle.onPointerDown(pointer('mouse', { button: 0, clientX: 1000, clientY: 40 })));
  await hook.mutate(() => hook.state().dragHandle.onPointerMove(pointer('mouse', { button: 0, clientX: 900, clientY: 160 })));
  await hook.mutate(() => hook.state().dragHandle.onPointerUp(pointer('mouse', { button: 0, clientX: 900, clientY: 160 })));
  const moved = hook.state().style;
  assert.equal(moved.top, before.top + 120, 'mouse drag still works on desktop');
  assert.equal(moved.left, before.left - 100);
});