// A command whose receipt was lost may already have run. The composer has to
// stay empty and the stored draft has to go with it, otherwise a second tab or
// a remount pulls the line back and invites a second deploy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { ChatDraftStore } from '../../../server/chat_draft_store.js';
import { ChatDraftAttachmentStore } from '../../../server/chat_draft_attachment_store.js';
import { MAX_SYS_PROMPT_CHARS } from '../../../server/command_ui_proxy.js';
import {
  commandDraftRestore,
  commandSendErrorFromFailure,
  commandSendErrorText,
} from './chatSendError.js';
import { WORKBENCH_UI_TEXT } from '../workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../chat-mode/chatExperienceText.js';
import { getCommandMenuText } from '../command-menu/commandMenuText.js';
import { getChatMessageText } from './chatMessageText.js';
import { getChatRuntimeText } from './chatRuntimeText.js';
import { composerDraftKey, writeComposerDraft } from './composerDraftPolicy.js';
import { normalizeCommandMessages } from './messagePolicy.js';
import { getComposerDraftScope, resetDraftSyncStateForTesting } from './composerDraftSync.js';

const { AgentPanel } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { AgentPanel } from './AgentPanel.jsx';",
});

const ui = {
  ...(WORKBENCH_UI_TEXT.en),
  ...getChatExperienceText('en'),
  ...getCommandMenuText('en'),
  ...getChatMessageText('en'),
  ...getChatRuntimeText('en'),
};

async function pump(times = 6) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
}

async function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
  return false;
}

function installGlobals(dom) {
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    location: dom.window.location,
    localStorage: dom.window.localStorage,
    sessionStorage: dom.window.sessionStorage,
    indexedDB: dom.window.indexedDB,
    HTMLElement: dom.window.HTMLElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    Element: dom.window.Element,
    Event: dom.window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  };
  const saved = Object.fromEntries(Object.keys(replacements)
    .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  return () => {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };
}

// Mounts the composer with `seedText` already stored, the way a reload or a
// second tab would see it, and hands every draft mutation to the caller.
async function mountComposer(seedText, send) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-command-draft-'));
  const connectionId = path.basename(tmpDir);
  const draftKey = composerDraftKey(connectionId, 'may', '', '');
  const draftScope = getComposerDraftScope(connectionId, 'may', '', '', '');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: tmpDir });
  const store = new ChatDraftStore({ stateDir: tmpDir, attachmentStore });
  store.sync({
    schema_version: 1,
    scopes: [{
      scope_token: draftScope,
      mutation: {
        client_mutation_id: 'seed-draft',
        text: seedText,
        attachment_ids: [],
        base_revision: 0,
      },
    }],
  });
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://workbench.test/', pretendToBeVisual: true,
  });
  dom.window.indexedDB = new IDBFactory();
  const restoreGlobals = installGlobals(dom);
  const originalFetch = globalThis.fetch;
  const mutations = [];
  globalThis.fetch = async (url, options = {}) => {
    if (url === '/api/chat/drafts/sync') {
      const body = JSON.parse(options.body || '{}');
      for (const scope of body.scopes || []) {
        if (scope.scope_token === draftScope && scope.mutation) mutations.push(scope.mutation);
      }
      const result = store.sync(body);
      const status = result.ok ? 200 : result.error_code === 'draft_conflict' ? 409 : 400;
      return new Response(JSON.stringify(result), {
        status, headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ ok: true, messages: [], requests: [] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  resetDraftSyncStateForTesting();
  dom.window.localStorage.clear();
  writeComposerDraft(draftKey, seedText, dom.window.localStorage);
  const root = createRoot(dom.window.document.getElementById('root'));
  let panelState = { messages: [], sessionId: 'session-1', contextGeneration: 1 };
  const render = () => root.render(React.createElement(AgentPanel, {
    agent: { id: 'may', name: 'may', displayName: 'May', online: true, is_active: true, type: 'flex' },
    session: { session_id: 'session-1', context_generation: 1 },
    state: panelState,
    onSend: send,
    onSendStarted: null,
    onSendFailed: null,
    onCancel: null,
    commands: [],
    ui,
    connectionId,
    connectionScope: '',
    language: 'en',
    mobileComposer: false,
  }));
  await act(async () => { render(); });
  await pump();
  // An earlier test in this file can leave a pending act() flush behind; the
  // commit then lands a few ticks later. Wait for this document to actually
  // receive the panel instead of assuming one pump is enough.
  for (let attempt = 0; attempt < 50 && !dom.window.document.querySelector('textarea'); attempt += 1) {
    await pump();
  }
  const composer = dom.window.document.querySelector('textarea');
  const button = dom.window.document.querySelector('button.send');
  return {
    dom,
    composer,
    mutations,
    storedText: () => store.sync({
      schema_version: 1, scopes: [{ scope_token: draftScope, known_revision: 0 }],
    }).scopes?.[0]?.text ?? '',
    setMessages: async (messages) => {
      panelState = { ...panelState, messages };
      await act(async () => { render(); });
      await pump();
    },
    click: async () => {
      // The send button only exists once the restored draft has text, which can
      // land after mount: resolve it at click time rather than trusting the
      // handle captured then.
      const target = dom.window.document.querySelector('button.send') || button;
      await act(async () => {
        target.dispatchEvent(new dom.window.MouseEvent('click', {
          bubbles: true, cancelable: true, detail: 0,
        }));
      });
    },
    cleanup: async () => {
      await act(async () => { root.unmount(); });
      globalThis.fetch = originalFetch;
      restoreGlobals();
    },
  };
}

// The receipt the command proxy really projects: a transient command row with a
// delivery receipt id and no server sequence at all. Deciding on sequences alone
// leaves the banner up over that receipt forever.
test('the projected command receipt retires the banner without a server sequence', async () => {
  const handle = await mountComposer('/hashideploy', async () => {
    const error = new Error('chat_send_failed');
    error.code = 'chat_send_failed';
    error.status = 504;
    throw error;
  });
  try {
    // Nothing but the command's own temporary row is on screen when it leaves.
    await handle.setMessages([{
      role: 'assistant', messageRef: 'm-temp', activityTransient: true,
      sourceSequence: 2050, content: '正在执行…',
    }]);
    await handle.click();
    assert.ok(await waitFor(() => /do not send it again/i.test(handle.dom.window.document.body.textContent)),
      'the unknown-outcome banner is up');
    const receipt = normalizeCommandMessages([{ text: 'origin/main 已拉取并验证完成', channel: 'system' }]);
    assert.equal(receipt.length, 1);
    assert.equal(receipt[0].sourceSequence, undefined, 'the live projection carries no server sequence');
    await handle.setMessages(receipt);
    assert.ok(await waitFor(() => !/do not send it again/i.test(handle.dom.window.document.body.textContent)),
      'the projected receipt answers the banner');
    assert.match(handle.dom.window.document.body.textContent, /origin\/main 已拉取并验证完成/,
      'the receipt really rendered');
    assert.equal(handle.composer.value, '', 'the command is still not restored to the composer');
    assert.equal(handle.storedText(), '', 'the sent draft is still gone');
  } finally {
    await handle.cleanup();
  }
});

// The other half of the same mistake: an older page of history that finishes
// loading after the send is sequenced, but it predates the command. Clearing on
// it would hide a receipt that never came.
test('a sequenced history page finishing loading does not retire the banner', async () => {
  const handle = await mountComposer('/hashideploy', async () => {
    const error = new Error('chat_send_failed');
    error.code = 'chat_send_failed';
    error.status = 504;
    throw error;
  });
  try {
    // No sequence anywhere at send time, so a sequence cannot date anything.
    await handle.setMessages([{
      role: 'assistant', messageRef: 'm-temp', activityTransient: true, content: '正在执行…',
    }]);
    await handle.click();
    assert.ok(await waitFor(() => /do not send it again/i.test(handle.dom.window.document.body.textContent)),
      'the unknown-outcome banner is up');
    await handle.setMessages([{
      role: 'assistant',
      messageRef: 'm-history',
      sourceSequence: 2075,
      isHistorical: true,
      content: 'earlier reply from history',
    }]);
    assert.match(handle.dom.window.document.body.textContent, /earlier reply from history/,
      'the history page really rendered');
    assert.match(handle.dom.window.document.body.textContent, /do not send it again/i,
      'a backfilled history page keeps the banner');
    assert.equal(handle.composer.value, '', 'the command is still not restored to the composer');
  } finally {
    await handle.cleanup();
  }
});

test('a lost receipt keeps the command out of the composer and drops its draft', async () => {
  const handle = await mountComposer('/hashideploy', async () => {
    const error = new Error('chat_send_failed');
    error.code = 'chat_send_failed';
    error.status = 500;
    throw error;
  });
  try {
    assert.equal(handle.composer.value, '/hashideploy', 'the stored draft is in the composer');
    await handle.click();
    assert.ok(await waitFor(() => handle.composer.value === ''),
      'the command stays out of the composer');
    // The version this send emptied has to leave the server too, tied to the
    // revision it replaced, so a remount cannot pull it back.
    assert.ok(await waitFor(() => handle.mutations.some((mutation) => mutation.text === '')),
      'the sent draft version is deleted');
    const cleared = handle.mutations.find((mutation) => mutation.text === '');
    assert.equal(typeof cleared.base_revision, 'number', 'the deletion is version-bound');
    assert.ok(await waitFor(() => handle.storedText() === ''),
      'no stored draft keeps the command');
    assert.match(handle.dom.window.document.body.textContent, /did not answer in time|connection dropped/i);
    assert.match(handle.dom.window.document.body.textContent, /do not send it again/i);
    assert.match(handle.dom.window.document.body.textContent, /\/hashideploy/u);
  } finally {
    await handle.cleanup();
  }
});

test('the unknown-outcome banner retires itself when the agent replies', async () => {
  const handle = await mountComposer('/hashideploy', async () => {
    const error = new Error('chat_send_failed');
    error.code = 'chat_send_failed';
    error.status = 504;
    throw error;
  });
  try {
    await handle.click();
    assert.ok(await waitFor(() => /do not send it again/i.test(handle.dom.window.document.body.textContent)),
      'the unknown-outcome banner is up');
    // The agent answers the question the banner asks: /hashideploy reports it is
    // pulling origin/main. A red "unconfirmed" line underneath that is noise.
    await handle.setMessages([
      { role: 'user', messageRef: 'm-user', content: '/hashideploy' },
      {
        role: 'assistant', messageRef: 'm-progress', activityTransient: true,
        content: '正在拉取并验证 origin/main',
      },
    ]);
    assert.ok(await waitFor(() => !/do not send it again/i.test(handle.dom.window.document.body.textContent)),
      'the banner is gone once the agent speaks');
    // The protection it carried stays: the line is still not put back.
    assert.equal(handle.composer.value, '', 'the command is still not restored to the composer');
    assert.equal(handle.storedText(), '', 'the sent draft is still gone');
  } finally {
    await handle.cleanup();
  }
});

test('a reply that was already on screen when the banner appeared does not clear it', async () => {
  const handle = await mountComposer('/hashideploy', async () => {
    const error = new Error('chat_send_failed');
    error.code = 'chat_send_failed';
    error.status = 504;
    throw error;
  });
  try {
    await handle.setMessages([{ role: 'assistant', messageRef: 'm-old', content: 'earlier reply' }]);
    await handle.click();
    assert.ok(await waitFor(() => /do not send it again/i.test(handle.dom.window.document.body.textContent)),
      'the banner is up');
    // Re-rendering the same transcript (a poll that changed nothing) must not
    // retire the banner: only a newer agent line does.
    await handle.setMessages([
      { role: 'assistant', messageRef: 'm-old', content: 'earlier reply' },
      { role: 'user', messageRef: 'm-user', content: '/hashideploy' },
    ]);
    assert.match(handle.dom.window.document.body.textContent, /do not send it again/i,
      'an unchanged transcript keeps the banner');
  } finally {
    await handle.cleanup();
  }
});

test('a receipt clears the banner after the last line at send time is removed', async () => {
  const handle = await mountComposer('/hashideploy', async () => {
    const error = new Error('chat_send_failed');
    error.code = 'chat_send_failed';
    error.status = 504;
    throw error;
  });
  try {
    const userLine = { role: 'user', messageRef: 'm-user', content: '/hashideploy' };
    const older = { role: 'assistant', messageRef: 'm-old', content: 'earlier reply' };
    const temporary = {
      role: 'assistant', messageRef: 'm-temp', activityTransient: true, content: '正在执行…',
    };
    await handle.setMessages([userLine, older, temporary]);
    await handle.click();
    assert.ok(await waitFor(() => /do not send it again/i.test(handle.dom.window.document.body.textContent)),
      'the unknown-outcome banner is up');

    // Step 1: the command removes its own temporary row. The older reply is still
    // on screen; nothing has answered yet, so the banner has to stay.
    await handle.setMessages([userLine, older]);
    assert.match(handle.dom.window.document.body.textContent, /do not send it again/i,
      'removing the temporary row alone keeps the banner');

    // Step 2: the command now appends its real receipt.
    await handle.setMessages([
      userLine, older,
      { role: 'assistant', messageRef: 'm-receipt', content: 'origin/main 已拉取并验证完成' },
    ]);
    assert.ok(await waitFor(
      () => !/do not send it again/i.test(handle.dom.window.document.body.textContent),
    ), 'the appended receipt retires the banner');
    assert.equal(handle.composer.value, '', 'the command is still not restored to the composer');
    assert.equal(handle.storedText(), '', 'the sent draft is still gone');
  } finally {
    await handle.cleanup();
  }
});

test('a receipt answers when the only line at send time was the temporary row', async () => {
  const handle = await mountComposer('/hashideploy', async () => {
    const error = new Error('chat_send_failed');
    error.code = 'chat_send_failed';
    error.status = 504;
    throw error;
  });
  try {
    // No earlier reply in this conversation: the command's own temporary row is
    // the only assistant line on screen when the send leaves, so the key list
    // alone cannot say what came afterwards.
    const temporary = {
      role: 'assistant', messageRef: 'm-temp', activityTransient: true,
      sourceSequence: 2050, content: '正在执行…',
    };
    await handle.setMessages([temporary]);
    await handle.click();
    assert.ok(await waitFor(() => /do not send it again/i.test(handle.dom.window.document.body.textContent)),
      'the unknown-outcome banner is up');

    // The command clears its own temporary row; nothing has answered yet.
    await handle.setMessages([]);
    assert.match(handle.dom.window.document.body.textContent, /do not send it again/i,
      'removing the temporary row alone keeps the banner');

    // The receipt the command appended afterwards is sequenced past the send.
    await handle.setMessages([
      { role: 'assistant', messageRef: 'm-receipt', sourceSequence: 2075, content: 'origin/main 已拉取并验证完成' },
    ]);
    assert.ok(await waitFor(
      () => !/do not send it again/i.test(handle.dom.window.document.body.textContent),
    ), 'the sequenced receipt retires the banner');
    assert.equal(handle.composer.value, '', 'the command is still not restored to the composer');
    assert.equal(handle.storedText(), '', 'the sent draft is still gone');
  } finally {
    await handle.cleanup();
  }
});

test('an older line falling back in keeps the banner when nothing from the send time is left', async () => {
  const handle = await mountComposer('/hashideploy', async () => {
    const error = new Error('chat_send_failed');
    error.code = 'chat_send_failed';
    error.status = 504;
    throw error;
  });
  try {
    // The command's own temporary row is again the only assistant line on screen
    // at send time, and it is a sequenced server row.
    const temporary = {
      role: 'assistant', messageRef: 'm-temp', activityTransient: true,
      sourceSequence: 2050, content: '正在执行…',
    };
    await handle.setMessages([temporary]);
    await handle.click();
    assert.ok(await waitFor(() => /do not send it again/i.test(handle.dom.window.document.body.textContent)),
      'the unknown-outcome banner is up');

    // An older reply that predates the send falls back into the transcript. It
    // is not an answer, so the banner has to stay: with the temporary row gone
    // the send-time sequence is the only thing that can tell them apart.
    const older = { role: 'assistant', messageRef: 'm-older', sourceSequence: 2000, content: 'earlier reply' };
    await handle.setMessages([older]);
    assert.match(handle.dom.window.document.body.textContent, /do not send it again/i,
      'an older line falling back in does not retire the banner');

    // Only the line appended after the send is the receipt.
    await handle.setMessages([
      older,
      { role: 'assistant', messageRef: 'm-receipt', sourceSequence: 2075, content: 'origin/main 已拉取并验证完成' },
    ]);
    assert.ok(await waitFor(
      () => !/do not send it again/i.test(handle.dom.window.document.body.textContent),
    ), 'the sequenced receipt retires the banner');
    assert.equal(handle.composer.value, '', 'the command is still not restored to the composer');
    assert.equal(handle.storedText(), '', 'the sent draft is still gone');
  } finally {
    await handle.cleanup();
  }
});

test('an ordinary message that was not sent keeps its text', async () => {
  const handle = await mountComposer('hello there', async () => {
    const error = new Error('chat_send_failed');
    error.code = 'chat_send_failed';
    error.status = 500;
    throw error;
  });
  try {
    await handle.click();
    assert.ok(await waitFor(() => handle.composer.value === 'hello there'),
      'plain text follows the ordinary retry path');
  } finally {
    await handle.cleanup();
  }
});

test('a refused command keeps the composer text and the retryable draft', async () => {
  const detail = {
    code: 'command_failed', status: 403, command: '/hashideploy',
    reasonCode: 'command_admin_auth_required',
  };
  const handle = await mountComposer('/hashideploy', async () => {
    const error = new Error('command_failed');
    error.code = 'command_failed';
    error.status = 403;
    error.details = detail;
    throw error;
  });
  try {
    await handle.click();
    assert.ok(await waitFor(() => handle.composer.value === '/hashideploy'),
      'the refusal hands the line back to the composer');
    assert.equal(handle.dom.window.document.body.textContent.includes('do not send it again'), false,
      'a refusal is not reported as an unknown outcome');
    assert.equal(handle.mutations.some((mutation) => mutation.text === ''), false,
      'the stored draft is not cleared after a refusal');
    assert.equal(handle.storedText(), '/hashideploy', 'the server still holds the command');
    const shown = commandSendErrorText({ code: 'command_failed', status: 403, details: detail }, ui);
    assert.match(shown, /HASHI denied \/hashideploy/i);
  } finally {
    await handle.cleanup();
  }
});

test('a refusal made before dispatch comes back with its own wording', async () => {
  // The proxy settles the over-long sys body locally: nothing reaches the
  // instance, so the line is retryable and the maximum has to stay readable.
  const command = `/sys 4 save ${'x'.repeat(MAX_SYS_PROMPT_CHARS + 1)}`;
  const failure = commandSendErrorFromFailure('sys_prompt_too_large', 413, command, [], {
    error_message: `The sys body exceeds ${MAX_SYS_PROMPT_CHARS} characters.`,
  });
  const handle = await mountComposer(command, async () => { throw failure; });
  try {
    await handle.click();
    assert.ok(await waitFor(() => handle.composer.value === command),
      'a locally refused line stays in the composer for editing');
    assert.ok(await waitFor(() => handle.storedText() === command), 'the full draft remains stored');
    assert.deepEqual(handle.mutations.filter((mutation) => mutation.text === ''), [],
      'the stored draft is not cleared');
    assert.match(handle.dom.window.document.body.textContent, new RegExp(String(MAX_SYS_PROMPT_CHARS)));
  } finally {
    await handle.cleanup();
  }
});

test('an unreadable receipt is not proof that the command never ran', () => {
  assert.equal(commandDraftRestore(
    commandSendErrorFromFailure('command_menu_upgrade_required', 501, '/status', [], {}), true), false);
  // "Outcome unknown" outranks a refusal code travelling beside it: the send
  // may have run, so the line must stay out of the composer. The baseline
  // policy asserted this before it was folded into the send-error module.
  for (const reasonCode of ['command_menu_remote_required', 'command_menu_auth_rejected']) {
    assert.equal(commandDraftRestore(
      { code: 'command_outcome_unknown', status: 400, reasonCode, command: '/hashideploy' }, true),
    false, reasonCode);
  }
  assert.equal(commandDraftRestore(
    commandSendErrorFromFailure('command_not_found', 404, '/nope', [], {}), true), true);
  assert.equal(commandDraftRestore(new Error('chat_send_failed'), false), true);
});

test('a command that reported progress before the timeout is never called unanswered', async () => {
  let handle;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  // /hashideploy streams its progress into this very conversation while the
  // composer is still waiting for the receipt.
  const transcript = [
    { role: 'user', messageRef: 'm-user', content: '/hashideploy' },
    { role: 'assistant', messageRef: 'm-progress', content: 'Fetching origin/main...' },
  ];
  handle = await mountComposer('/hashideploy', async () => {
    await handle.setMessages(transcript);
    await held;
    const error = new Error('chat_send_failed');
    error.code = 'chat_send_failed';
    error.status = 504;
    throw error;
  });
  try {
    const click = handle.click();
    assert.ok(await waitFor(() => /Fetching origin\/main/.test(handle.dom.window.document.body.textContent)),
      'the progress line is really on screen');
    release();
    await click;
    // Settle the render the failure triggers, the way the next transcript
    // update would, so an absent banner is a decision and not a pending commit.
    await handle.setMessages(transcript);
    assert.doesNotMatch(handle.dom.window.document.body.textContent, /do not send it again/i,
      'progress already answered the question the banner asks');
    assert.ok(handle.dom.window.document.querySelector('textarea'),
      'the panel is still rendered, so the missing banner is a decision and not a blank screen');
    assert.ok(await waitFor(() => handle.storedText() === ''),
      'the command is still not replayed from the stored draft');
    assert.equal(handle.composer.value, '');
  } finally {
    await handle.cleanup();
  }
});
