import test from 'node:test';
import assert from 'node:assert/strict';

import { hubPortalUrl, isHubManaged } from '../server/hub_managed.js';
import { WORKBENCH_UI_TEXT } from '../src/features/workbench-shell/workbenchText.js';
import { getMobileWorkbenchText } from '../src/features/mobile-workbench/mobileWorkbenchText.js';
import { loadJsxModule } from './helpers/jsx_loader.mjs';

const React = (await import('react')).default;
const { renderToStaticMarkup } = await import('react-dom/server');

const { default: WorkbenchHeader } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from '../src/features/workbench-shell/WorkbenchHeader.jsx';",
});
const { default: MobileNavigation } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from '../src/features/mobile-workbench/MobileNavigation.jsx';",
});

function headerProps(overrides = {}) {
  return {
    hashi: { connections: [], active_connection: '' },
    hashiSelecting: false,
    language: 'en',
    layout: 'telegram',
    onLanguageChange() {},
    onLayoutChange() {},
    onHashiConnectionChange() {},
    onThemeChange() {},
    system: { bridge: { online: true, agents: [] } },
    theme: 'dark',
    ui: WORKBENCH_UI_TEXT.en,
    ...overrides,
  };
}

test('the portal address is published only for a Hub managed instance', () => {
  assert.equal(isHubManaged({ HASHI_HUB_MANAGED: '1' }), true);
  assert.equal(
    hubPortalUrl({ HASHI_HUB_MANAGED: '1', HASHI_HUB_PORTAL_URL: 'https://hub.example/' }),
    'https://hub.example/',
  );
  assert.equal(
    hubPortalUrl({ HASHI_HUB_MANAGED: '1', HASHI_HUB_PORTAL_URL: '  http://10.0.0.5:8080/portal ' }),
    'http://10.0.0.5:8080/portal',
  );

  // Not managed: the URL alone must never publish anything.
  assert.equal(hubPortalUrl({ HASHI_HUB_PORTAL_URL: 'https://hub.example/' }), null);
  assert.equal(hubPortalUrl({ HASHI_HUB_MANAGED: '0', HASHI_HUB_PORTAL_URL: 'https://hub.example/' }), null);
});

test('only a plain http(s) portal address is accepted', () => {
  for (const invalid of [
    '',
    '   ',
    'hub.example',
    '/portal',
    'ftp://hub.example/',
    'javascript:alert(1)',
    'data:text/html,x',
    'http://',
  ]) {
    assert.equal(
      hubPortalUrl({ HASHI_HUB_MANAGED: '1', HASHI_HUB_PORTAL_URL: invalid }),
      null,
      `expected no portal URL for ${JSON.stringify(invalid)}`,
    );
  }
});

test('the return label exists in the four required languages', () => {
  assert.equal(WORKBENCH_UI_TEXT.en.returnToHub, 'Return to Hub');
  assert.equal(WORKBENCH_UI_TEXT.ja.returnToHub, 'Hub に戻る');
  assert.equal(WORKBENCH_UI_TEXT['zh-CN'].returnToHub, '返回 Hub');
  assert.equal(WORKBENCH_UI_TEXT['zh-TW'].returnToHub, '返回 Hub');
  assert.equal(typeof getMobileWorkbenchText('en'), 'object');
});

test('a managed header shows the pill next to the brand and nothing else changes', () => {
  const html = renderToStaticMarkup(
    React.createElement(WorkbenchHeader, headerProps({ hubManaged: true, hubPortalUrl: 'https://hub.example/' })),
  );
  assert.match(html, /data-testid="return-to-hub"/);
  assert.match(html, /href="https:\/\/hub\.example\/"/);
  assert.match(html, /Return to Hub/);
  assert.match(html, /\u2190/, 'the pill carries the arrow affordance');
  assert.match(html, /HASHI/, 'the brand row is still there');
});

test('a private deployment never renders the pill even when a URL is configured', () => {
  const notManaged = renderToStaticMarkup(
    React.createElement(WorkbenchHeader, headerProps({ hubManaged: false, hubPortalUrl: 'https://hub.example/' })),
  );
  assert.doesNotMatch(notManaged, /return-to-hub/);

  const noUrl = renderToStaticMarkup(
    React.createElement(WorkbenchHeader, headerProps({ hubManaged: true, hubPortalUrl: '' })),
  );
  assert.doesNotMatch(noUrl, /return-to-hub/);
});

test('the mobile navigation carries the same link only in managed mode', () => {
  const navProps = {
    mode: 'mobile',
    route: { tab: 'chats' },
    onNavigate() {},
    text: getMobileWorkbenchText('en'),
  };
  const managed = renderToStaticMarkup(
    React.createElement(MobileNavigation, { ...navProps, hubPortalUrl: 'https://hub.example/', hubPortalLabel: 'Return to Hub' }),
  );
  assert.match(managed, /data-testid="return-to-hub-mobile"/);
  assert.match(managed, /href="https:\/\/hub\.example\/"/);
  assert.match(managed, /has-hub-link/);

  const plain = renderToStaticMarkup(React.createElement(MobileNavigation, navProps));
  assert.doesNotMatch(plain, /return-to-hub-mobile/);
  assert.doesNotMatch(plain, /has-hub-link/);
});
test('the API responses publish the portal URL next to the managed flag', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  assert.match(src, /import \{ hubPortalUrl, isHubManaged \} from '\.\/hub_managed\.js';/);
  assert.equal(
    (src.match(/hub_portal_url: hubPortalUrl\(\),/g) || []).length,
    3,
    'both /api/config blocks and /api/system must carry the field',
  );
});