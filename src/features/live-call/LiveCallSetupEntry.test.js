import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { createCallLauncher } from '../call/callLauncher.js';
import { liveCallText, liveCallLocales } from './liveCallText.js';
import { translateText, translationDirectionLabel } from '../translate/translateText.js';

let LiveCallCard, CallDock, TranslationSetup;
test.before(async () => {
  ({ LiveCallCard, CallDock, TranslationSetup } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: [
      "export { LiveCallCard } from './LiveCallUI.jsx';",
      "export { default as CallDock } from '../call/CallUI.jsx';",
      "export { default as TranslationSetup } from '../translate/TranslationSetup.jsx';",
    ].join('\n'),
  }));
});

function setupDom(t) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.invalid/', pretendToBeVisual: true });
  const previous = {};
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(document.getElementById('root'));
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

function makeProjection(overrides = {}) {
  return {
    scope: {
      connection_id: 'conn-1',
      agent_id: 'arale',
      session_id: 'sess-1',
      context_generation: 1,
      call_id: 'call-1',
      call_epoch: 1,
    },
    phase: 'failed',
    failureKind: 'credential_expired',
    fragments: {},
    actions: [],
    revision: 1,
    ...overrides,
  };
}

test('healthy idle /phone, /call, and /translate open directly without popping setup', async () => {
  const actions = [];
  const launcher = createCallLauncher({
    call: {
      enabled: true,
      route: { call_ready: true },
      prepareMedia: () => actions.push('call-prepare'),
      startDirect: () => actions.push('call-start'),
    },
    phone: {
      capability: { available: true, protocol_version: '1.0' },
      canStart: true,
      startCall: () => actions.push('phone-start'),
    },
    translation: {
      capability: { available: true, protocol_version: '1.0' },
      canStart: true,
    },
    activeAgentId: 'arale',
    onOpenTranslation: () => { actions.push('translate-open'); return { next: 'translation_setup' }; },
    onOpenSetup: (entry) => actions.push(['setup', entry]),
  });

  await launcher.openEntry('phone');
  await launcher.openEntry('call');
  launcher.openEntry('translate');
  assert.deepEqual(actions, ['phone-start', 'call-prepare', 'call-start', 'translate-open']);
});

test('LiveCallCard renders one-click setup button on credential/runtime failure and interrupted states', async (t) => {
  const { root } = setupDom(t);
  const opened = [];

  for (const [phase, failureKind, entrypoint] of [
    ['failed', 'credential_expired', 'phone'],
    ['failed', 'credential_invalid', 'phone'],
    ['failed', 'credentials_missing', 'phone'],
    ['failed', 'failed', 'phone'],
    ['interrupted', '', 'phone'],
    ['failed', 'credential_expired', 'translate'],
  ]) {
    opened.length = 0;
    const projection = makeProjection({
      phase,
      failureKind,
      phone: entrypoint === 'translate' ? { entrypoint: 'translate', direction: 'en-zh' } : undefined,
    });
    await act(async () => {
      root.render(React.createElement(LiveCallCard, {
        projection,
        displayName: 'Arale',
        language: 'en',
        onMute: () => {},
        onEnd: () => {},
        onDismiss: () => {},
        onOpenSetup: (entry) => opened.push(entry),
      }));
    });
    const button = document.querySelector('[data-testid="live-call-open-setup"]');
    assert.ok(button, `setup button renders for ${entrypoint} ${phase}/${failureKind}`);
    assert.equal(button.textContent, liveCallText('en').openSetup);
    await act(async () => { button.click(); });
    assert.deepEqual(opened, [entrypoint]);
  }

  for (const [phase, failureKind] of [
    ['active', ''],
    ['ended', ''],
    ['failed', 'cancelled'],
  ]) {
    await act(async () => {
      root.render(React.createElement(LiveCallCard, {
        projection: makeProjection({ phase, failureKind }),
        displayName: 'Arale',
        language: 'en',
        onMute: () => {},
        onEnd: () => {},
        onDismiss: () => {},
        onOpenSetup: (entry) => opened.push(entry),
      }));
    });
    assert.equal(
      document.querySelector('[data-testid="live-call-open-setup"]'),
      null,
      `setup button stays hidden for ${phase}/${failureKind}`,
    );
  }
});

test('CallDock renders one-click setup button on error states and invokes onOpenSetup("call")', async (t) => {
  const { root } = setupDom(t);
  const opened = [];
  const baseCall = {
    enabled: true,
    visible: true,
    active: false,
    stage: 'ended',
    error: 'call_service_unavailable',
    rows: [],
    agent: { id: 'arale', displayName: 'Arale' },
    scope: { connection_id: 'conn-1', agent_id: 'arale' },
    mute: () => {},
    end: () => {},
    hide: () => {},
  };

  await act(async () => {
    root.render(React.createElement(CallDock, {
      call: baseCall,
      language: 'en',
      onOpenSetup: (entry) => opened.push(entry),
    }));
  });
  const button = document.querySelector('[data-testid="call-open-setup"]');
  assert.ok(button, 'CallDock renders setup button when ended with an error');
  await act(async () => { button.click(); });
  assert.deepEqual(opened, ['call']);

  await act(async () => {
    root.render(React.createElement(CallDock, {
      call: { ...baseCall, active: true, stage: 'listening', error: '' },
      language: 'en',
      onOpenSetup: (entry) => opened.push(entry),
    }));
  });
  assert.equal(
    document.querySelector('[data-testid="call-open-setup"]'),
    null,
    'CallDock does not show setup button during a healthy active call',
  );
});

test('TranslationSetup exposes one-click service setup button when settings load fails', async (t) => {
  const { root } = setupDom(t);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 503,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => ({ ok: false, error_code: 'translation_unavailable' }),
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  const events = [];
  await act(async () => {
    root.render(React.createElement(TranslationSetup, {
      scope: { connection_id: 'conn-1', agent_id: 'arale', session_id: 'sess-1', context_generation: 1 },
      language: 'en',
      canStart: false,
      onClose: () => events.push('close'),
      onOpenSetup: (entry) => events.push(['setup', entry]),
    }));
  });
  const button = document.querySelector('[data-testid="translation-open-setup"]');
  assert.ok(button, 'TranslationSetup renders setup button when /translate settings fail to load');
  await act(async () => { button.click(); });
  assert.deepEqual(events, ['close', ['setup', 'translate']]);
});

test('openSetup copy exists and is non-empty across all 4 active locales', () => {
  assert.deepEqual([...liveCallLocales].sort(), ['en', 'ja', 'zh-CN', 'zh-TW']);
  for (const locale of liveCallLocales) {
    const live = liveCallText(locale);
    const trans = translateText(locale);
    assert.equal(typeof live.openSetup, 'string');
    assert.ok(live.openSetup.trim().length > 0, `${locale} liveCallText.openSetup is non-empty`);
    assert.equal(trans.openSetup, live.openSetup, `${locale} translateText inherits openSetup`);
  }
});

test('translationDirectionLabel("auto") resolves in all 4 active locales while single directions stay', () => {
  const expected = {
    en: 'Auto (English ⇄ Chinese)',
    'zh-CN': '自动双向（中 ⇄ 英）',
    'zh-TW': '自動雙向（中 ⇄ 英）',
    ja: '自動双方向（中 ⇄ 英）',
  };
  for (const [locale, label] of Object.entries(expected)) {
    assert.equal(translationDirectionLabel('auto', locale), label, `${locale} auto direction label`);
  }
  // Existing single-direction options must survive alongside "auto".
  for (const locale of ['en', 'zh-CN', 'zh-TW', 'ja']) {
    const { directions } = translateText(locale);
    assert.deepEqual(Object.keys(directions).sort(), ['auto', 'en-zh', 'zh-en']);
    assert.ok(translationDirectionLabel('en-zh', locale));
    assert.ok(translationDirectionLabel('zh-en', locale));
  }
});

test('directionHint copy exists for every active locale and TranslationSetup renders it', async (t) => {
  for (const locale of ['en', 'zh-CN', 'zh-TW', 'ja']) {
    const hint = translateText(locale).directionHint;
    assert.equal(typeof hint, 'string');
    assert.ok(hint.trim().length > 0, `${locale} directionHint is non-empty`);
  }

  const { root } = setupDom(t);
  await act(async () => {
    root.render(React.createElement(TranslationSetup, {
      scope: { connection_id: 'conn-1', agent_id: 'arale', session_id: 'sess-1', context_generation: 1 },
      language: 'zh-CN',
      canStart: false,
      onClose: () => {},
    }));
  });
  const hint = document.querySelector('.translation-direction-hint');
  assert.ok(hint, 'TranslationSetup renders the direction hint paragraph');
  assert.equal(hint.textContent, translateText('zh-CN').directionHint);
  const section = hint.closest('section');
  assert.equal(section.getAttribute('aria-label'), translateText('zh-CN').direction);
  assert.ok(section.querySelector('h3'), 'hint sits inside the direction section below the heading');
});
