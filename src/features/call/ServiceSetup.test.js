import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { serviceSetupError, serviceSetupText } from './serviceSetupText.js';

let ServiceSetup;
test.before(async () => {
  ({ default: ServiceSetup } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export { default } from './ServiceSetup.jsx';",
  }));
});

function setupDom(t, fetchImpl) {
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
    fetch: fetchImpl,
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

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const SCOPE = { connection_id: 'conn-1', agent_id: 'lily', session_id: 's1', context_generation: 1 };

test('serviceSetupError maps call_target_unavailable and call_voice_unavailable to clear config copy across all locales', () => {
  const locales = ['en', 'zh-CN', 'zh-TW', 'ja'];
  for (const locale of locales) {
    const expected = serviceSetupText(locale).callTargetUnavailable;
    assert.ok(expected && expected.trim().length > 0, `${locale} copy is present`);
    assert.ok(!/call_profiles\.json|voice_catalog\.json|code/i.test(expected),
      `${locale} copy stays plain: no server file names or codes`);
    for (const code of ['call_target_unavailable', 'call_voice_unavailable']) {
      const msg = serviceSetupError(code, locale);
      assert.equal(msg, expected, `${locale} ${code}`);
      assert.doesNotMatch(msg, /检查连接|檢查連線|check the connection|check connection|接続を確認/i,
        `${locale} ${code} must not blame connection`);
      assert.doesNotMatch(msg, /未能修改|could not be modified|変更できません/i,
        `${locale} ${code} must not claim a modification failed`);
      assert.doesNotMatch(msg, /call_target_unavailable|call_voice_unavailable/,
        `${locale} ${code} must not expose raw error code`);
    }
  }
});

test('Call setup modal renders clear config copy for 409 call_target_unavailable without misleading read/modify copy', async (t) => {
  const fetchImpl = async (url) => {
    if (String(url).includes('/api/media-services/operation')) {
      return jsonResponse(409, { ok: false, error_code: 'call_target_unavailable' });
    }
    return jsonResponse(200, {
      ok: true,
      messages: [{ text: '通话设置未能修改 · call_target_unavailable' }],
    });
  };
  const { root } = setupDom(t, fetchImpl);
  await act(async () => {
    root.render(React.createElement(ServiceSetup, {
      scope: SCOPE,
      entrypoint: 'call',
      language: 'zh-CN',
      availabilityState: { status: 'verified' },
    }));
  });
  const text = document.body.textContent || '';
  assert.ok(text.includes(serviceSetupText('zh-CN').callTargetUnavailable),
    'shows clear human-readable target unavailable copy');
  assert.ok(!text.includes('检查连接'), 'must not tell user to check connection');
  assert.ok(!text.includes('未能修改'), 'must not say settings could not be modified on read-only open');
  assert.ok(!text.includes('call_target_unavailable'), 'must not expose raw error code');
});

test('Call setup modal replaces generic upstream status error when read-only /call open reports call_voice_unavailable', async (t) => {
  const fetchImpl = async (url) => {
    if (String(url).includes('/api/media-services/operation')) {
      return jsonResponse(502, { ok: false, error_code: 'setup_upstream_failed' });
    }
    return jsonResponse(200, {
      ok: true,
      messages: [{ text: '通话设置未能修改 · call_voice_unavailable' }],
    });
  };
  const { root } = setupDom(t, fetchImpl);
  await act(async () => {
    root.render(React.createElement(ServiceSetup, {
      scope: SCOPE,
      entrypoint: 'call',
      language: 'zh-CN',
      availabilityState: { status: 'verified' },
    }));
  });
  const text = document.body.textContent || '';
  assert.ok(text.includes(serviceSetupText('zh-CN').callTargetUnavailable),
    'upgrades generic read error to clear callTargetUnavailable copy');
  assert.ok(!text.includes('检查连接'), 'must not tell user to check connection');
  assert.ok(!text.includes('未能修改'), 'must not say settings could not be modified on read-only open');
  assert.ok(!text.includes('call_voice_unavailable'), 'must not expose raw error code');
});

test('Call setup modal explains disabled Start when route is not ready and Reload settings triggers onChanged', async (t) => {
  const fetchImpl = async (url) => {
    if (String(url).includes('/api/media-services/operation')) {
      return jsonResponse(200, {
        ok: true,
        entrypoint: 'call',
        revision: 'rev-1',
        configured: true,
        services: [{ id: 'stt', label: 'Whisper', kind: 'stt' }],
        connection_key: 'ck-1',
      });
    }
    return jsonResponse(200, { ok: true, messages: [] });
  };
  let changedCount = 0;
  const { root } = setupDom(t, fetchImpl);
  await act(async () => {
    root.render(React.createElement(ServiceSetup, {
      scope: SCOPE,
      entrypoint: 'call',
      language: 'zh-CN',
      canStart: false,
      availabilityState: { status: 'verified' },
      onChanged: () => { changedCount += 1; },
    }));
  });
  const text = document.body.textContent || '';
  assert.ok(text.includes(serviceSetupText('zh-CN').callRouteNotReady),
    'shows clear hint explaining why Start is disabled when route is not ready');

  const reloadBtn = [...document.querySelectorAll('button')].find(b => b.textContent === serviceSetupText('zh-CN').refresh);
  assert.ok(reloadBtn, 'Reload settings button is rendered');
  await act(async () => { reloadBtn.click(); });
  assert.equal(changedCount, 1, 'clicking Reload settings notifies parent to re-probe route');

  // Once canStart recovers to true, the route-not-ready hint disappears.
  await act(async () => {
    root.render(React.createElement(ServiceSetup, {
      scope: SCOPE,
      entrypoint: 'call',
      language: 'zh-CN',
      canStart: true,
      availabilityState: { status: 'verified' },
      onChanged: () => { changedCount += 1; },
    }));
  });
  assert.ok(!(document.body.textContent || '').includes(serviceSetupText('zh-CN').callRouteNotReady),
    'route-not-ready hint clears once canStart becomes true');
});
