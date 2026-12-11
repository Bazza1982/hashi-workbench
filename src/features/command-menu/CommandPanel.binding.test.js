import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

/**
 * A command panel belongs to the connection it read its catalog from.
 *
 * The reviewer reproduced the opposite: open the instance panel on a HASHI that
 * advertises the panel-scope capability, switch Workbench to an older instance
 * that publishes only the catalog, and the panel kept the first instance's
 * executable buttons. Nothing in the panel's state carried a connection, so the
 * new instance inherited a promise its backend never made.
 *
 * These tests mount the real component and drive the switch.
 */

const panelUrl = new URL('./CommandPanel.jsx', import.meta.url);
const { default: CommandPanel } = await loadJsxModule({
  fromUrl: panelUrl,
  resolveDir: fileURLToPath(new URL('.', panelUrl)),
  contents: await fs.readFile(panelUrl, 'utf8'),
});

function catalog({ enforced = true } = {}) {
  return {
    ok: true,
    contract: { type: 'hashi.command-catalog', version: 1 },
    ...(enforced ? { capabilities: ['command_panel_scope'] } : {}),
    locale: 'en',
    panel: 'all',
    categories: [{ id: 'host', label: 'Host power' }],
    counts: { agent: 0, global: 1, both: 0, total: 1 },
    commands: [{
      name: 'reboot', description: 'Restart the instance', scope: 'global',
      panel_category: 'host', panel_visible: true, danger_confirm: false,
      panels: { agent: false, global: true },
      actions: {
        agent: [],
        global: [{
          action_id: 'max', panel: 'global', label: 'Restart every Agent',
          label_key: null, command_template: '/reboot max',
          requires_input: false, danger_confirm: false,
        }],
      },
    }],
  };
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, message) {
  for (let i = 0; i < 100 && !predicate(); i += 1) {
    await act(async () => { await delay(10); });
  }
  assert.ok(predicate(), message);
}

function mount() {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://workbench.example/#wb/workspace', pretendToBeVisual: true,
  });
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  };
  const saved = Object.fromEntries(Object.keys(replacements)
    .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  return {
    dom,
    root,
    body: dom.window.document,
    async render(element) { await act(async () => { root.render(element); }); },
    async unmount() {
      await act(async () => { root.unmount(); });
      dom.window.close();
      for (const [key, descriptor] of Object.entries(saved)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    },
  };
}

const executableButtons = (body) => [...body.querySelectorAll('button code')]
  .map((node) => node.textContent.trim());

const noticeText = (body) => (body.querySelector('.command-panel-notice')?.textContent || '').trim();

test('switching connection discards the previous instance\'s executable commands', async () => {
  const page = mount();
  const calls = [];
  const pendingRead = [];
  const fetchCatalog = ({ panel }) => {
    calls.push(panel);
    return new Promise((resolve) => { pendingRead.push(resolve); });
  };
  try {
    await page.render(React.createElement(CommandPanel, {
      open: true, panel: 'global', language: 'en', connectionId: 'hashi-a', fetchCatalog,
    }));
    await waitFor(() => pendingRead.length === 1, 'the panel asks the first instance');
    await act(async () => { pendingRead[0]({ ok: true, payload: catalog() }); });
    await waitFor(() => executableButtons(page.body).includes('/reboot max'),
      'the enforcing instance offers its command');

    // The user switches to an instance that publishes a catalog but never
    // judges the declared panel. That answer is not in yet.
    await page.render(React.createElement(CommandPanel, {
      open: true, panel: 'global', language: 'en', connectionId: 'hashi-b', fetchCatalog,
    }));

    // The first instance's promise is still unresolved work; above all, its
    // buttons may not survive the switch even for one frame.
    assert.deepEqual(executableButtons(page.body), [],
      'the previous instance\'s buttons are gone as soon as the connection changes');
    await waitFor(() => calls.length === 2, 'the panel re-reads for the new connection');

    await act(async () => { pendingRead[1]({ ok: true, payload: catalog({ enforced: false }) }); });
    await waitFor(() => noticeText(page.body).length > 0, 'the new instance is judged on its own evidence');
    assert.deepEqual(executableButtons(page.body), [],
      'an instance that does not check the panel never gets executable buttons');
    assert.match(noticeText(page.body), /does not check which panel a command came from/iu);
  } finally {
    await page.unmount();
  }
});

test('a stale answer from the previous connection never becomes the panel\'s answer', async () => {
  const page = mount();
  const pendingRead = [];
  const fetchCatalog = () => new Promise((resolve) => { pendingRead.push(resolve); });
  try {
    await page.render(React.createElement(CommandPanel, {
      open: true, panel: 'global', language: 'en', connectionId: 'hashi-a', fetchCatalog,
    }));
    await waitFor(() => pendingRead.length === 1, 'first read starts');
    await page.render(React.createElement(CommandPanel, {
      open: true, panel: 'global', language: 'en', connectionId: 'hashi-b', fetchCatalog,
    }));
    await waitFor(() => pendingRead.length === 2, 'second read starts');

    // The abandoned read answers late, with an instance that would allow the
    // panel. It must be discarded, not raced against the current connection.
    await act(async () => { pendingRead[0]({ ok: true, payload: catalog() }); });
    assert.deepEqual(executableButtons(page.body), [],
      'the abandoned connection cannot hand its commands to the panel');

    await act(async () => { pendingRead[1]({ ok: true, payload: catalog({ enforced: false }) }); });
    await waitFor(() => noticeText(page.body).length > 0, 'only the current connection decides');
    assert.deepEqual(executableButtons(page.body), []);
  } finally {
    await page.unmount();
  }
});

test('while a switch is in flight the panel states it and reads nothing', async () => {
  const page = mount();
  const calls = [];
  const fetchCatalog = ({ panel }) => {
    calls.push(panel);
    return Promise.resolve({ ok: true, payload: catalog() });
  };
  try {
    await page.render(React.createElement(CommandPanel, {
      open: true, panel: 'global', language: 'en',
      connectionId: 'hashi-a', connectionBusy: false, fetchCatalog,
    }));
    await waitFor(() => executableButtons(page.body).includes('/reboot max'), 'first instance is ready');

    await page.render(React.createElement(CommandPanel, {
      open: true, panel: 'global', language: 'en',
      connectionId: 'hashi-a', connectionBusy: true, fetchCatalog,
    }));
    assert.deepEqual(executableButtons(page.body), [],
      'a switching panel offers no command at all');
    assert.match(noticeText(page.body), /Switching HASHI connection/iu);
    assert.equal(calls.length, 1, 'a switching panel does not read a catalog it cannot act on');
  } finally {
    await page.unmount();
  }
});

test('a confirmation opened on one connection is dropped by the switch', async () => {
  const page = mount();
  const fetchCatalog = () => Promise.resolve({
    ok: true,
    payload: (() => {
      const value = catalog();
      value.commands[0].danger_confirm = true;
      value.commands[0].actions.global[0].danger_confirm = true;
      return value;
    })(),
  });
  const runs = [];
  try {
    await page.render(React.createElement(CommandPanel, {
      open: true, panel: 'global', language: 'en', connectionId: 'hashi-a', fetchCatalog,
      onRun: async (command) => { runs.push(command); return { messages: [] }; },
    }));
    await waitFor(() => executableButtons(page.body).includes('/reboot max'), 'command is offered');
    const button = [...page.body.querySelectorAll('button')]
      .find((node) => node.textContent.includes('/reboot max'));
    await act(async () => { button.dispatchEvent(new page.dom.window.MouseEvent('click', { bubbles: true })); });
    await waitFor(() => page.body.querySelector('[role="alertdialog"]'), 'a high-impact command asks first');

    await page.render(React.createElement(CommandPanel, {
      open: true, panel: 'global', language: 'en', connectionId: 'hashi-b', fetchCatalog,
      onRun: async (command) => { runs.push(command); return { messages: [] }; },
    }));
    assert.equal(page.body.querySelector('[role="alertdialog"]'), null,
      'a confirmation cannot outlive the connection it was raised on');
    assert.equal(runs.length, 0, 'the switch never runs the command it confirmed');
  } finally {
    await page.unmount();
  }
});

// The instance-wide panel dispatches through the ordinary command path, which
// converts a proxy answer into a ChatSendError and widens unknown codes to
// `command_failed`. A typed refusal therefore has to survive that conversion and
// still be explained here.
test('the global panel explains a refused instance instead of a generic failure', async () => {
  const { commandSendErrorFromFailure } = await import('../chat-panel/chatSendError.js');
  const page = mount();
  try {
    await page.render(React.createElement(CommandPanel, {
      open: true, panel: 'global', language: 'en', connectionId: 'hashi-a',
      fetchCatalog: async () => ({ ok: true, payload: catalog() }),
      onRun: async () => {
        throw commandSendErrorFromFailure('command_admin_auth_required', 403, '/reboot max');
      },
    }));
    await waitFor(() => executableButtons(page.body).includes('/reboot max'), 'the action is offered');
    const button = [...page.body.querySelectorAll('button')]
      .find((node) => node.textContent.includes('/reboot max'));
    await act(async () => { button.dispatchEvent(new page.dom.window.Event('click', { bubbles: true })); });
    await waitFor(() => /admin token/i.test(noticeText(page.body)),
      'the panel names the missing credential, not "command failed"');
  } finally {
    await page.unmount();
  }
});

// A refusal can name the gateway, the instance gate, or neither. Each answer has
// to reach the panel as itself: "it needs an admin token" sends an operator to
// the wrong place when the gateway never even forwarded the command.
for (const [code, expected] of [
  ['command_remote_auth_required', /gateway/i],
  ['command_admin_token_transport_refused', /Use HTTPS or configure the target Remote/i],
  ['command_menu_auth_rejected', /which stage/i],
]) {
  test(`the global panel explains ${code} in its own words`, async () => {
    const { commandSendErrorFromFailure } = await import('../chat-panel/chatSendError.js');
    const page = mount();
    try {
      await page.render(React.createElement(CommandPanel, {
        open: true, panel: 'global', language: 'en', connectionId: 'hashi-a',
        fetchCatalog: async () => ({ ok: true, payload: catalog() }),
        onRun: async () => {
          throw commandSendErrorFromFailure(code, 403, '/reboot max');
        },
      }));
      await waitFor(() => executableButtons(page.body).includes('/reboot max'), 'the action is offered');
      const button = [...page.body.querySelectorAll('button')]
        .find((node) => node.textContent.includes('/reboot max'));
      await act(async () => { button.dispatchEvent(new page.dom.window.Event('click', { bubbles: true })); });
      await waitFor(() => expected.test(noticeText(page.body)),
        'the panel says which stage answered, not "command failed"');
    } finally {
      await page.unmount();
    }
  });
}
