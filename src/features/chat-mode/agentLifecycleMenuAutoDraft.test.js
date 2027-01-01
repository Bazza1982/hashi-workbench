import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const bootstrap = new JSDOM('<div></div>', { url: 'http://localhost/' });
for (const [key, value] of Object.entries({
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
})) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
const ReactModule = await import('react');
const React = ReactModule.default;
const { act } = ReactModule;
const { createRoot } = await import('react-dom/client');

const AgentLifecycleMenu = (await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from './AgentLifecycleMenu.jsx';",
})).default;

const AGENT = { id: 'agent3', name: 'agent3', displayName: 'agent3' };
const UI = {
  agentMenuMore: 'More',
  deactivate: 'Deactivate',
  activate: 'Activate',
  agentMenuOpenChat: 'Open chat',
  agentMenuSettings: 'Settings',
};
const STATUS = { telegramSetup: 'Telegram', lifecycleChanging: 'Working…' };
const AUTO_DRAFT_TEXT = { agentTitle: 'Auto draft', overrideInherit: 'Follow global', overrideOn: 'On', overrideOff: 'Off' };

function render(props) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const element = () => React.createElement(AgentLifecycleMenu, {
    agent: AGENT, position: { x: 10, y: 10 }, ui: UI, statusText: STATUS,
    onClose: () => {}, autoDraftText: AUTO_DRAFT_TEXT, ...props,
  });
  return {
    element,
    async draw(next) {
      await act(async () => { root.render(element.call(null, next) || element()); });
      return document.querySelector('.agent-lifecycle-context-menu');
    },
    async done() { await act(async () => { root.unmount(); }); host.remove(); },
  };
}

test('the agent menu carries one compact auto draft row when it is wired', async () => {
  const changes = [];
  const view = render({ onAutoDraftChange: (id, value) => changes.push([id, value]), autoDraftValue: 'inherit' });
  await act(async () => { view.draw({ onAutoDraftChange: (id, value) => changes.push([id, value]), autoDraftValue: 'inherit' }); });
  const menu = document.querySelector('.agent-lifecycle-context-menu');
  assert.ok(menu);
  const group = menu.querySelector('.agent-context-autodraft');
  assert.ok(group);
  assert.equal(group.getAttribute('aria-label'), 'Auto draft');
  const options = [...group.querySelectorAll('[role="menuitemradio"]')];
  assert.deepEqual(options.map((node) => node.textContent), ['Follow global', 'On', 'Off']);
  assert.equal(options[0].getAttribute('aria-checked'), 'true');
  assert.equal(options[1].getAttribute('aria-checked'), 'false');

  await act(async () => { options[2].click(); });
  assert.deepEqual(changes, [['agent3', 'off']]);
  await view.done();
});

test('the row is absent when the menu is not wired for auto draft', async () => {
  const view = render({});
  await act(async () => { view.draw({}); });
  const menu = document.querySelector('.agent-lifecycle-context-menu');
  assert.ok(menu);
  assert.equal(menu.querySelector('.agent-context-autodraft'), null);
  await view.done();
});
