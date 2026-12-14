import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { normalizeCommandMessages, normalizeMessages } from './messagePolicy.js';
import { getChatMessageText } from './chatMessageText.js';
import { getChatRuntimeText } from './chatRuntimeText.js';
import { writeMessageClipboard, messageClipboardHtml } from './messageClipboardPolicy.js';
import { savedSpeechFixture } from './savedSpeech.test_support.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

// Compile the real JSX and its local consumers via the shared loader.
const sourceUrl = new URL('./AgentPanel.jsx', import.meta.url);
const source = await fs.readFile(sourceUrl, 'utf8');
const chatPanelCss = await fs.readFile(new URL('../../design-system/patterns/chat-panel.css', import.meta.url), 'utf8');
const mobileCss = await fs.readFile(new URL('../../design-system/patterns/mobile-workbench.css', import.meta.url), 'utf8');
const simpleCss = await fs.readFile(new URL('../../design-system/patterns/simple-mode.css', import.meta.url), 'utf8');
const components = await loadJsxModule({
  fromUrl: sourceUrl,
  contents: `import ReadingDock from './ReadingCards.jsx';
${source}\nexport { MarkdownMessage, TelegramHtmlMessage, UserMessageContent, DeferredAudioPlayer, ReadingDock };\nexport { restoreCopiedResourcePaste } from './resourceClipboardPolicy.js';`,
});
const { MarkdownMessage, TelegramHtmlMessage, ChatTranscript, UserMessageContent, DeferredAudioPlayer, ReadingDock, restoreCopiedResourcePaste } = components;

const ui = {
  ...getChatMessageText('en'),
  chatMessageLocale: 'en', chatToday: 'Today', chatYesterday: 'Yesterday',
  chatTimeUnknown: 'Time unknown', chatCodeCopy: 'Copy', chatCodeCopied: 'Copied',
  chatCodeCopyFailed: 'Copy failed. Select the code and copy manually, or try again.',
  chatCodeLabel: 'Code', chatTranscriptLabel: 'Conversation',
  you: 'You', pinToCanvas: 'Pin to Canvas', pinMessageToTop: 'Pin to top',
  messageActions: 'Message actions', copyMessage: 'Copy message',
  selectMessageText: 'Select text',
  textSelectionModeActive: 'Text selection is on for 60 seconds.',
  exitTextSelectionMode: 'Exit selection',
  messageCopied: 'Copied', messageCopyFailed: 'Copy failed',
  expandMessage: 'Expand ▾', collapseMessage: 'Collapse ▴',
};

test('message menu opens by right click and long press, then replies or starts requested speech automatically', async () => {
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const replies = [], speechRequests = [];
  const speechFixture=savedSpeechFixture({connectionId:'fixture-connection',
    onCreate:({agentId,...body})=>speechRequests.push({url:'/api/agents/'+agentId+'/speech',body}),
    metadata:{provider:'windows',fallback_from:'edge',fallback_reason_code:'tts_protocol_rejected',
      fallback_reason:'Edge TTS rejected the speech request (HTTP 403).'}});
  Object.defineProperty(globalThis,'fetch',{configurable:true,writable:true,
    value:async(url,options={})=>{const parsed=new URL(String(url),'https://workbench.test');
      return speechFixture(parsed.pathname,options,parsed.search)||Response.json({ok:true});}});
  const Conversation=props=>React.createElement(React.Fragment,null,
    React.createElement(ChatTranscript,props),React.createElement(ReadingDock,{
      connectionId:'fixture-connection',ui,language:'en'}));
  const message = { messageRef: 'reply-target', role: 'assistant', content: '**Read this answer.**',
    plainContent: 'Read this answer.', contentFormat: 'markdown', timestamp: '2026-10-14T00:00:00Z' };
  let view;
  try {
    view = await mount(Conversation, {
      agentId: 'fixture', connectionId:'fixture-connection', sessionId: 'session-a', contextGeneration: 3,
      displayName: 'Fixture', messages: [message], isTyping: false, ui,
      onReplyMessage: quote => replies.push(quote),
    }, undefined, (window) => {
      const root = window.document.getElementById('root');
      const app = window.document.createElement('main');
      app.className = 'app theme-bright';
      root.before(app);
      app.append(root);
    });
    const bubble = view.container.querySelector('.msg.assistant');
    await act(async () => bubble.dispatchEvent(new view.window.MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: 24, clientY: 30,
    })));
    let menu = view.window.document.querySelector('.msg-context-menu[role="menu"]');
    assert.ok(menu);
    assert.ok(menu.parentElement.classList.contains('app'),
      'the portal stays inside the active theme scope');
    assert.equal(menu.querySelector('button').textContent, ui.replyToMessage);
    assert.equal([...menu.querySelectorAll('button')]
      .some(button => button.textContent === ui.selectMessageText), false,
    'desktop right click keeps the standard menu without mobile selection mode');
    await view.click(menu.querySelector('button'));
    assert.equal(view.window.document.querySelector('.msg-context-menu'), null);
    assert.deepEqual(replies, [{
      agentId: 'fixture', sessionId: 'session-a', contextGeneration: 3,
      messageRef: 'reply-target', author: 'Fixture', role: 'assistant',
      timestamp: '2026-10-14T00:00:00Z', text: 'Read this answer.',
    }]);

    const pointerDown = new view.window.Event('pointerdown', { bubbles: true, cancelable: true });
    Object.assign(pointerDown, { pointerType: 'touch', pointerId: 7, clientX: 40, clientY: 52 });
    await act(async () => {
      bubble.dispatchEvent(pointerDown);
      await new Promise(resolve => setTimeout(resolve, 575));
    });
    menu = view.window.document.querySelector('.msg-context-menu[role="menu"]');
    assert.ok(menu, 'a stationary touch opens the same menu after the long-press threshold');
    const read = [...menu.querySelectorAll('button')].find(button => button.textContent === ui.messageReadAloud);
    assert.ok(read);
    let plays = 0;
    view.window.HTMLMediaElement.prototype.play = function play() {
      plays += 1;
      return Promise.resolve();
    };
    view.window.HTMLMediaElement.prototype.pause = () => {};
    view.window.HTMLMediaElement.prototype.load = () => {};
    await view.click(read);
    await act(async () => { await new Promise(resolve => setImmediate(resolve)); });
    assert.deepEqual(speechRequests, [{
      url: '/api/agents/fixture/speech',
      body: {
        text: 'Read this answer.',
        reason: 'message_read_aloud',
        source_language: 'en',
        delivery: 'job', progressive: true,persist:true,connection_id:'fixture-connection',
        source:{session_id:'session-a',message_key:'reply-target',context_generation:3},
      },
    }]);
    const player = view.container.querySelector('audio.msg-voice-player');
    assert.ok(player);
    assert.match(
      view.container.querySelector('.msg-read-aloud-status.is-fallback').textContent,
      /edge.*windows.*HTTP 403/iu,
    );
    assert.equal(plays, 1, 'the original read-aloud action starts playback when synthesis finishes');
    assert.match(player.getAttribute('src'), /^blob:/u);
    assert.equal(view.container.querySelector('.msg-audio-start'), null,
      'successful requested speech never asks for a redundant second click');
  } finally {
    if (view) await view.close();
    if (originalFetch) Object.defineProperty(globalThis, 'fetch', originalFetch);
    else delete globalThis.fetch;
  }
});

test('mobile text selection writes the selected text before exiting after copy or timeout', async () => {
  const message = {
    messageRef: 'select-target',
    role: 'assistant',
    content: 'Select part of this sentence.',
    plainContent: 'Select part of this sentence.',
  };
  const props = {
    agentId: 'fixture',
    displayName: 'Fixture',
    messages: [message],
    isTyping: false,
    ui,
    textSelectionTimeoutMs: 2_000,
  };
  const view = await mount(ChatTranscript, props, undefined, (window) => {
    const root = window.document.getElementById('root');
    const app = window.document.createElement('main');
    app.className = 'app is-mobile theme-bright';
    root.before(app);
    app.append(root);
  });
  try {
    const bubble = view.container.querySelector('.msg.assistant');
    const longPress = async () => {
      const event = new view.window.Event('pointerdown', { bubbles: true, cancelable: true });
      Object.assign(event, { pointerType: 'touch', pointerId: 4, clientX: 32, clientY: 48 });
      await act(async () => {
        bubble.dispatchEvent(event);
        await new Promise(resolve => setTimeout(resolve, 575));
      });
    };

    await longPress();
    let menu = view.window.document.querySelector('.msg-context-menu[role="menu"]');
    const selectText = [...menu.querySelectorAll('button')]
      .find(button => button.textContent === ui.selectMessageText);
    assert.ok(selectText, 'the touch menu offers an explicit text-selection mode');
    await view.click(selectText);
    assert.ok(view.container.querySelector('.chat-transcript.is-text-selection-mode'));
    assert.equal(view.window.document.querySelector('.msg-context-menu'), null);
    assert.ok(view.container.querySelector('.chat-text-selection-banner'));

    const nativeContextMenu = new view.window.MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: 32, clientY: 48,
    });
    await act(async () => bubble.dispatchEvent(nativeContextMenu));
    assert.equal(nativeContextMenu.defaultPrevented, false,
      'native text-selection handling remains available while the mode is active');
    await longPress();
    assert.equal(view.window.document.querySelector('.msg-context-menu'), null,
      'long press does not reopen the custom menu during selection');

    const selectedContent = bubble.querySelector('[data-message-copy-content]');
    const selection = view.window.getSelection();
    const range = view.window.document.createRange();
    range.selectNodeContents(selectedContent);
    selection.removeAllRanges();
    selection.addRange(range);
    const clipboard = {};
    let selectionModeDuringCopy = false;
    view.window.document.addEventListener('copy', () => {
      selectionModeDuringCopy = Boolean(
        view.container.querySelector('.chat-transcript.is-text-selection-mode'),
      );
    }, { once: true });
    const copyEvent = new view.window.Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(copyEvent, 'clipboardData', {
      value: { setData(type, value) { clipboard[type] = value; } },
    });
    view.window.document.dispatchEvent(copyEvent);
    assert.equal(clipboard['text/plain'], message.plainContent,
      'copy writes the selected message text before selection mode closes');
    assert.equal(copyEvent.defaultPrevented, true,
      'the explicit clipboard payload replaces the fragile WebKit default copy');
    assert.equal(selectionModeDuringCopy, true,
      'selection remains enabled throughout the native copy event');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    assert.equal(view.container.querySelector('.chat-transcript.is-text-selection-mode'), null);
    selection.removeAllRanges();

    await view.update({ ...props, textSelectionTimeoutMs: 35 });
    await longPress();
    menu = view.window.document.querySelector('.msg-context-menu[role="menu"]');
    await view.click([...menu.querySelectorAll('button')]
      .find(button => button.textContent === ui.selectMessageText));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    assert.equal(view.container.querySelector('.chat-transcript.is-text-selection-mode'), null,
      'the temporary mode expires automatically');
  } finally { await view.close(); }
});

test('requested speech explains when browser policy blocks automatic playback and keeps a manual retry', async () => {
  const blocked = Object.assign(new Error('play() requires a fresh user activation'), { name: 'NotAllowedError' });
  const view = await mount(DeferredAudioPlayer, {
    sourceUrl: 'data:audio/ogg;base64,T2dnUw==',
    name: 'Message audio',
    ui: {
      ...ui,
      messageReadAloudPlaybackBlocked:
        'Audio is ready, but the browser blocked automatic playback. Select Play in the player to allow sound.',
    },
    autoPlay: true,
  }, undefined, (window) => {
    window.HTMLMediaElement.prototype.play = () => Promise.reject(blocked);
    window.HTMLMediaElement.prototype.pause = () => {};
    window.HTMLMediaElement.prototype.load = () => {};
  });
  try {
    await act(async () => { await new Promise(resolve => setImmediate(resolve)); });
    assert.match(view.container.querySelector('[role="status"]').textContent,
      /browser blocked automatic playback/iu);
    assert.ok(view.container.querySelector('.msg-audio-start'),
      'manual playback remains available after an explicit browser-policy rejection');
  } finally { await view.close(); }
});

test('commentary menus support right click, keyboard and touch without losing activity provenance', async () => {
  for (const activityTransient of [false, true]) {
    const copied = [], replies = [], tops = [], canvases = [];
    const message = Object.freeze({ role:'assistant', channel:'commentary', activityTransient,
      messageRef:'request-activity:request-a:event-7', requestId:'request-a', runId:'run-a',
      sessionId:'source-session', contextGeneration:7, content:'Progress that can be quoted.',
      plainContent:'Progress that can be quoted.', timestamp:'2026-11-04T00:00:00Z' });
    const view = await mount(ChatTranscript, {
      agentId:'fixture', sessionId:'view-session', contextGeneration:9,
      displayName:'Fixture', messages:[message], ui, isTyping:false,
      onReplyMessage:quote=>replies.push(quote), onPinToTop:(value,key)=>tops.push({value,key}),
      onPinMessage:value=>canvases.push(value),
    }, {writeText:async text=>{copied.push(text);}});
    const bubble=view.container.querySelector('.msg.assistant');
    const buttons=()=>[...view.window.document.querySelectorAll('.msg-context-menu button')];
    const button=label=>buttons().find(node=>node.textContent===label);
    const open=async kind=>{
      await act(async()=>{
        if(kind==='touch'){
          const event=new view.window.Event('pointerdown',{bubbles:true,cancelable:true});
          Object.assign(event,{pointerType:'touch',pointerId:7,clientX:30,clientY:40});
          bubble.dispatchEvent(event);
          await new Promise(resolve=>setTimeout(resolve,575));
        }else if(kind==='keyboard'){
          bubble.dispatchEvent(new view.window.KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'F10',shiftKey:true}));
        }else{
          bubble.dispatchEvent(new view.window.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:30,clientY:40}));
        }
      });
      assert.ok(view.window.document.querySelector('.msg-context-menu'),kind+' must open commentary menu');
      assert.ok(button(ui.messageReadAloud),'read aloud must be available');
    };
    try {
      assert.equal(bubble.tabIndex,0);
      await open('mouse'); await view.click(button(ui.copyMessage));
      assert.deepEqual(copied,[message.content]);
      await open('keyboard'); await view.click(button(ui.replyToMessage));
      assert.equal(replies[0].messageRef,message.messageRef);
      assert.equal(replies[0].sessionId,'source-session');
      assert.equal(replies[0].contextGeneration,7);
      await open('touch');
      assert.ok(button(ui.selectMessageText),'touch menu supports text selection');
      await view.click(button(ui.pinMessageToTop));
      assert.equal(tops[0].value,message);
      assert.equal(tops[0].key,message.messageRef);
      await open('keyboard'); await view.click(button(ui.pinToCanvas));
      assert.equal(canvases[0],message);
      assert.equal(message.channel,'commentary');
      assert.equal(message.activityTransient,activityTransient);
    } finally { await view.close(); }
  }
});

test('long thinking shows a bounded view and copies all available text; reply preview is labelled correctly', async () => {
  const content = '猫'.repeat(300 * 1024) + 'END';
  const copied = [];
  let richWrites = 0;
  const runtimeUi = { ...ui, ...getChatRuntimeText('en') };
  const view = await mount(ChatTranscript, {
    agentId: 'fixture', displayName: 'Fixture', ui: runtimeUi,
    messages: [
      { messageRef: 'long', role: 'thinking', channel: 'thinking', activityTransient: true,
        activityRawThinking: true, content },
      { messageRef: 'preview', role: 'assistant', source: 'frontend-feed:answer-preview',
        kind: 'provisional', bodyTruncated: true, content: 'part of reply' },
    ],
  }, { writeText: async text => copied.push(text), write: async () => { richWrites += 1; } },
  window => { window.ClipboardItem = class { constructor(data) { this.data = data; } }; });
  try {
    const thinking = view.container.querySelector('[data-message-key="long"]');
    assert.ok(thinking.textContent.includes(runtimeUi.chatThinkingPreview));
    assert.ok(thinking.querySelector('.chat-truncated-body').textContent.length < 17 * 1024);
    const button = [...thinking.querySelectorAll('button')]
      .find(item => item.textContent === runtimeUi.chatCopyAvailableText);
    assert.ok(button);
    await view.click(button);
    assert.equal(copied[0], content);
    assert.equal(richWrites, 0, 'never copy the shortened DOM as rich text');
    const preview = view.container.querySelector('[data-message-key="preview"]');
    assert.ok(preview.textContent.includes(runtimeUi.chatAnswerPreviewTruncated));
    assert.equal(preview.textContent.includes(runtimeUi.chatActivityTruncated), false);
  } finally { await view.close(); }
});

test('internal thinking and control records do not acquire public actions while remaining locally copyable', async () => {
  for (const message of [
    { role: 'thinking', channel: 'thinking', activityTransient: true },
    { role: 'assistant', channel: 'control', activityTransient: true },
  ]) {
    const copied = [];
    const view = await mount(ChatTranscript, {
      agentId: 'fixture',
      messages: [{ ...message, messageRef: 'internal', content: 'Internal record' }],
      ui,
      onReplyMessage: () => {},
      onPinToTop: () => {},
      onPinMessage: async () => {},
      onParkTopic: async () => {},
    }, { writeText: async (text) => { copied.push(text); } });
    try {
      const bubble = view.container.querySelector('.msg');
      await act(async () => bubble.dispatchEvent(new view.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
      const menu = view.window.document.querySelector('.msg-context-menu[role="menu"]');
      assert.ok(menu, 'rendered internal record still opens local copy menu');
      const labels = [...menu.querySelectorAll('button')].map((node) => node.textContent);
      assert.deepEqual(labels, [ui.copyMessage]);
      await view.click(menu.querySelector('button'));
      assert.deepEqual(copied, ['Internal record']);
    } finally { await view.close(); }
  }
});

test('user optimistic/failed, system command, and error messages open context menu and copy actual text', async () => {
  const copied = [];
  const replies = [];
  const messages = [
    { optimisticId: 'user-opt', role: 'user', content: 'Pending user message', optimistic: true, deliveryState: 'failed' },
    ...normalizeCommandMessages([{ text: 'System notice output', channel: 'system' }], '2026-11-19T10:00:00Z'),
    { messageRef: 'err-1', role: 'activity', channel: 'error', kind: 'error', content: 'Provider error occurred', contentFormat: 'plain-text' },
  ];
  const view = await mount(ChatTranscript, {
    agentId: 'fixture',
    displayName: 'Fixture',
    messages,
    ui,
    onReplyMessage: (quote) => replies.push(quote),
  }, { writeText: async (text) => { copied.push(text); } });
  try {
    const bubbles = [...view.container.querySelectorAll('.msg')];
    assert.equal(bubbles.length, 3);
    for (const bubble of bubbles) {
      await act(async () => bubble.dispatchEvent(new view.window.MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: 20, clientY: 20,
      })));
      const menu = view.window.document.querySelector('.msg-context-menu[role="menu"]');
      assert.ok(menu, `${bubble.dataset.messageKey} must open context menu`);
      const copyBtn = [...menu.querySelectorAll('button')].find((btn) => btn.textContent === ui.copyMessage);
      assert.ok(copyBtn, `${bubble.dataset.messageKey} must offer copy`);
      await view.click(copyBtn);
    }
    assert.deepEqual(copied, ['Pending user message', 'System notice output', 'Provider error occurred']);

    await act(async () => bubbles[2].dispatchEvent(new view.window.MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: 20, clientY: 20,
    })));
    const replyBtn = [...view.window.document.querySelectorAll('.msg-context-menu button')]
      .find((btn) => btn.textContent === ui.replyToMessage);
    assert.ok(replyBtn);
    await view.click(replyBtn);
    assert.equal(replies[0].text, 'Provider error occurred');
  } finally { await view.close(); }
});

test('read aloud eligibility matches executable speech text across text, attachment-only, empty failed, error, and internal messages', async () => {
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const speechRequests = [];
  const copied = [];
  const speechFixture = savedSpeechFixture({
    connectionId: 'read-aloud-connection',
    onCreate: ({ agentId, ...body }) => speechRequests.push({ agentId, text: body.text }),
  });
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: async (url, options = {}) => {
      const parsed = new URL(String(url), 'https://workbench.test');
      return speechFixture(parsed.pathname, options, parsed.search) || Response.json({ ok: true });
    },
  });
  const messages = [
    { messageRef: 'text-only-1', role: 'assistant', content: 'Text only reply', contentFormat: 'plain-text' },
    {
      messageRef: 'attach-only-1',
      role: 'user',
      content: '',
      attachments: [{ attachment_id: 'a1', message_id: 'attach-only-1', modality: 'image', filename: 'photo.png', caption: 'Photo caption' }],
    },
    { optimisticId: 'empty-fail-1', role: 'user', content: '', optimistic: true, deliveryState: 'failed', deliveryError: 'send_failed' },
    { messageRef: 'err-read-1', role: 'activity', channel: 'error', content: 'Normal error message', contentFormat: 'plain-text' },
    { messageRef: 'internal-priv-1', role: 'assistant', visibility: 'private', content: 'Private internal note', contentFormat: 'plain-text' },
  ];
  const Conversation = (props) => React.createElement(React.Fragment, null,
    React.createElement(ChatTranscript, props),
    React.createElement(ReadingDock, { connectionId: 'read-aloud-connection', ui, language: 'en' }));
  let view;
  try {
    view = await mount(Conversation, {
      agentId: 'read-aloud-agent',
      connectionId: 'read-aloud-connection',
      displayName: 'Fixture',
      messages,
      ui,
      onReplyMessage: () => {},
    }, { writeText: async (text) => { copied.push(text); } });
    view.window.HTMLMediaElement.prototype.play = () => Promise.resolve();
    view.window.HTMLMediaElement.prototype.pause = () => {};
    view.window.HTMLMediaElement.prototype.load = () => {};

    const openMenuFor = async (key) => {
      const bubble = view.container.querySelector(`.msg[data-message-key="${key}"]`);
      assert.ok(bubble, `${key} must render`);
      await act(async () => bubble.dispatchEvent(new view.window.MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: 20, clientY: 20,
      })));
      const menu = view.window.document.querySelector('.msg-context-menu[role="menu"]');
      assert.ok(menu, `${key} must open context menu`);
      const buttons = [...menu.querySelectorAll('button')];
      return { menu, buttons, labels: buttons.map((node) => node.textContent) };
    };

    const textMenu = await openMenuFor('text-only-1');
    assert.ok(textMenu.labels.includes(ui.messageReadAloud));
    await view.click(textMenu.buttons.find((btn) => btn.textContent === ui.messageReadAloud));
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });

    const attachMenu = await openMenuFor('attach-only-1');
    assert.equal(attachMenu.labels.includes(ui.messageReadAloud), false, 'attachment-only hides Read Aloud');
    await view.click(attachMenu.buttons.find((btn) => btn.textContent === ui.copyMessage));

    const emptyFailMenu = await openMenuFor('empty-fail-1');
    assert.equal(emptyFailMenu.labels.includes(ui.messageReadAloud), false, 'empty failed message hides Read Aloud');
    await view.click(emptyFailMenu.buttons.find((btn) => btn.textContent === ui.copyMessage));

    const errMenu = await openMenuFor('err-read-1');
    assert.ok(errMenu.labels.includes(ui.messageReadAloud), 'normal error message advertises Read Aloud');
    await view.click(errMenu.buttons.find((btn) => btn.textContent === ui.messageReadAloud));
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });

    const internalMenu = await openMenuFor('internal-priv-1');
    assert.deepEqual(internalMenu.labels, [ui.copyMessage], 'internal private message hides Read Aloud and public actions');

    assert.deepEqual(speechRequests, [
      { agentId: 'read-aloud-agent', text: 'Text only reply' },
      { agentId: 'read-aloud-agent', text: 'Normal error message' },
    ]);
    assert.equal(copied[0], 'Photo caption');
    assert.ok(copied[1].length > 0);
  } finally {
    await view?.close();
    if (originalFetch) Object.defineProperty(globalThis, 'fetch', originalFetch);
    else delete globalThis.fetch;
  }
});

test('internal presentation metadata hides public actions while keeping unusual public notices operable', async () => {
  const copied = [];
  const replies = [];
  const messages = [
    { messageRef: 'priv-vis', role: 'assistant', visibility: 'private', content: 'Private visibility' },
    { messageRef: 'priv-deliv', role: 'assistant', deliveryClass: 'internal', content: 'Internal delivery' },
    { messageRef: 'priv-hidden', role: 'assistant', hidden: true, content: 'Hidden message' },
    { messageRef: 'priv-pres', role: 'assistant', presentationEnabled: false, content: 'Presentation disabled' },
    { messageRef: 'priv-admit', role: 'assistant', admittedToWorkbench: false, content: 'Not admitted' },
    { messageRef: 'priv-verbose', role: 'activity', channel: 'verbose', content: 'Verbose detail' },
    { messageRef: 'pub-system', role: 'system', content: 'System maintenance notice' },
    { messageRef: 'pub-unusual', role: 'custom-status', channel: 'notice', content: 'Unusual public notice' },
  ];
  const view = await mount(ChatTranscript, {
    agentId: 'fixture',
    displayName: 'Fixture',
    messages,
    ui,
    onReplyMessage: (quote) => replies.push(quote),
    onPinToTop: () => {},
    onPinMessage: async () => {},
    onParkTopic: async () => {},
  }, { writeText: async (text) => { copied.push(text); } });
  try {
    for (const key of ['priv-vis', 'priv-deliv', 'priv-hidden', 'priv-pres', 'priv-admit', 'priv-verbose']) {
      const bubble = view.container.querySelector(`.msg[data-message-key="${key}"]`);
      await act(async () => bubble.dispatchEvent(new view.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
      const labels = [...view.window.document.querySelectorAll('.msg-context-menu button')].map((n) => n.textContent);
      assert.deepEqual(labels, [ui.copyMessage], `${key} must expose only local Copy`);
      await view.click(view.window.document.querySelector('.msg-context-menu button'));
    }
    assert.deepEqual(copied, [
      'Private visibility', 'Internal delivery', 'Hidden message', 'Presentation disabled', 'Not admitted', 'Verbose detail',
    ]);

    for (const [key, expected] of [['pub-system', 'System maintenance notice'], ['pub-unusual', 'Unusual public notice']]) {
      const bubble = view.container.querySelector(`.msg[data-message-key="${key}"]`);
      await act(async () => bubble.dispatchEvent(new view.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
      const buttons = [...view.window.document.querySelectorAll('.msg-context-menu button')];
      const labels = buttons.map((n) => n.textContent);
      assert.ok(labels.includes(ui.replyToMessage), `${key} keeps Reply`);
      assert.ok(labels.includes(ui.pinMessageToTop), `${key} keeps Pin to top`);
      assert.ok(labels.includes(ui.pinToCanvas), `${key} keeps Pin to canvas`);
      assert.ok(labels.includes(ui.copyMessage), `${key} keeps Copy`);
      await view.click(buttons.find((n) => n.textContent === ui.replyToMessage));
      assert.equal(replies.at(-1).text, expected);
    }
  } finally { await view.close(); }
});

async function mount(component, props, clipboard, onInit) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.test/' });
  const saved = Object.fromEntries(['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT']
    .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document,
    navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true })) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  Object.defineProperty(dom.window.navigator, 'clipboard', { configurable: true, value: clipboard });
  if (onInit) onInit(dom.window);
  const container = dom.window.document.getElementById('root');
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(component, props)));
  let unmounted = false;
  return {
    container, window: dom.window,
    async update(nextProps) { await act(async () => root.render(React.createElement(component, nextProps))); },
    async click(button) { await act(async () => button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))); },
    async unmount() { if (!unmounted) { await act(async () => root.unmount()); unmounted = true; } },
    async close() {
      if (!unmounted) await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of Object.entries(saved)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    },
  };
}


test('ambiguous inline Windows paths with spaces stay selectable without a partial copy target', async () => {
  const path = "C:\\Users\\Example\\My Folder\\report final.txt";
  for (const contentFormat of ['markdown', 'telegram-html']) {
    for (const content of ['Output: ' + path, 'Review ' + path + ' before sending.']) {
      const copied = [];
      const view = await mount(ChatTranscript, {
        agentId: 'fixture', displayName: 'Fixture', ui,
        messages: [{ role: 'assistant', messageRef: 'boundary', content, contentFormat }],
      }, { writeText: async text => { copied.push(text); } }, window => {
        window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
      });
      try {
        assert.equal(view.container.querySelectorAll('button[data-resource-copy]').length, 0,
          contentFormat + ': whitespace cannot authorize copying a truncated path');
        assert.equal(view.container.querySelector('.msg-content').textContent, content,
          'the full original text remains available for ordinary selection');
        assert.deepEqual(copied, []);
      } finally { await view.close(); }
    }
  }
});

test('compact transcript copies raw paths and URLs from Markdown and Telegram without opening them', async () => {
  const windows = String.raw`c:\Users\Barry\报告 文件%5C.txt`;
  const unc = String.raw`\\server\共享\文件%255C.txt`;
  const url = 'HTTPS://EXAMPLE.COM/A%2Fb?token=%255C&x=%5C';
  for (const [contentFormat, content] of [
    ['markdown', `[路径](<${windows}>)\n\n${unc}\n\n\`${windows}\`\n\n${url}`],
    ['telegram-html', `<a href="${windows}">路径</a><br>${unc}<br><code>${escapeHtml(windows)}</code><br><a href="${url.replaceAll('&','&amp;')}">网址</a>`],
  ]) {
    const copied = [], opened = [];
    const view = await mount(ChatTranscript, {
      agentId:'fixture', sessionId:'session-a', contextGeneration:2, displayName:'Fixture',
      messages:[{role:'assistant', content, contentFormat, messageRef:'resources'}], ui,
    }, {writeText:async text=>{copied.push(text);}}, window=>{
      window.matchMedia=()=>({matches:true,addEventListener(){},removeEventListener(){}});
      window.hashiWorkbench={openChatResource:async value=>{opened.push(value);return {ok:true};}};
    });
    try {
      const controls=[...view.container.querySelectorAll('button[data-resource-copy]')];
      assert.equal(controls.length,4,contentFormat+' exposes each exact target');
      for(const button of controls) await view.click(button);
      assert.deepEqual(copied,[windows,unc,windows,url]);
      assert.deepEqual(opened,[],'copying a mobile resource never opens a desktop path');
      assert.match(view.container.textContent,/Copied/u);
    } finally {await view.close();}
  }
});

test('resource copy follows compact layout and preserves desktop opening and whole-message HTML', async () => {
  const target=String.raw`C:\Users\Barry\含 空格\report.txt`;
  const url='HTTPS://EXAMPLE.COM/A%2Fb?x=%255C';
  const copied=[], opened=[]; let mediaChange;
  const media={matches:false,addEventListener:(_type,fn)=>{mediaChange=fn;},removeEventListener(){}};
  const props={agentId:'fixture',displayName:'Fixture',ui,messages:[{role:'assistant',messageRef:'paths',
    content:`[File](<${target}>)\n\n${target}\n\n[Web](${url})`,contentFormat:'markdown'}]};
  const view=await mount(ChatTranscript,props,{writeText:async text=>{copied.push(text);}},window=>{
    window.matchMedia=()=>media;
    window.hashiWorkbench={openChatResource:async value=>{opened.push(value);return {ok:true};}};
  });
  try{
    assert.equal(view.container.querySelectorAll('button[data-resource-copy]').length,0);
    await view.click(view.container.querySelector('a'));
    assert.deepEqual(opened,[{target}]);
    assert.equal(view.container.querySelector('a[target="_blank"]').href,'https://example.com/A%2Fb?x=%255C');
    await act(async()=>{media.matches=true;mediaChange();});
    const buttons=[...view.container.querySelectorAll('button[data-resource-copy]')];
    assert.equal(buttons.length,3);
    await view.click(buttons[1]);
    assert.deepEqual(copied,[target]);
    const html=messageClipboardHtml(view.container,view.window.document);
    assert.ok(html.includes(target),'whole-message rich copy retains the inline resource text');
    assert.doesNotMatch(html,/⧉|Copied|data-resource-copy/u);
    await act(async()=>{media.matches=false;mediaChange();});
    assert.equal(view.container.querySelectorAll('button[data-resource-copy]').length,0);
    assert.equal(view.container.querySelectorAll('a').length,2);
  }finally{await view.close();}
});

test('compact resource copy shows failure honestly and permits retry or plain-LAN native copy', async()=>{
  let deny=true;const copied=[];const target='https://example.com/%255C?x=%2F';
  const view=await mount(ChatTranscript,{agentId:'fixture',displayName:'Fixture',ui,messages:[
    {role:'assistant',messageRef:'url',content:target}]},
    {writeText:async text=>{if(deny)throw new Error('permission denied');copied.push(text);}},window=>{
      window.matchMedia=()=>({matches:true,addEventListener(){},removeEventListener(){}});
      window.document.execCommand=()=>{throw new Error('copy denied');};
    });
  try{
    const button=view.container.querySelector('button[data-resource-copy]');
    await view.click(button);
    assert.match(view.container.querySelector('[role="status"]').textContent,/Copy failed/u);
    deny=false;await view.click(button);assert.deepEqual(copied,[target]);
    assert.match(view.container.querySelector('[role="status"]').textContent,/Copied/u);
    Object.defineProperty(view.window.navigator,'clipboard',{configurable:true,value:undefined});
    view.window.document.execCommand=command=>{
      assert.equal(command,'copy');copied.push(view.window.document.querySelector('textarea[readonly]').value);return true;
    };
    await view.click(button);assert.deepEqual(copied,[target,target]);
    assert.equal(view.container.querySelectorAll('textarea[readonly]').length,0);
  }finally{await view.close();}
});

test('a late resource copy completion cannot update a different message target',async()=>{
  const pending=[];const props=target=>({agentId:'fixture',sessionId:'a',contextGeneration:1,
    displayName:'Fixture',ui,isTyping:false,messages:[{role:'assistant',messageRef:'resource',content:target}]});
  const view=await mount(ChatTranscript,props('https://example.com/old'),{writeText:()=>new Promise(resolve=>pending.push(resolve))},window=>{
    window.matchMedia=()=>({matches:true,addEventListener(){},removeEventListener(){}});
  });
  try{
    await view.click(view.container.querySelector('[data-resource-copy]'));
    await view.update(props('https://example.com/new'));
    await act(async()=>pending[0]());
    assert.equal(view.container.querySelectorAll('.msg-resource-action [role="status"]').length,0);
    await view.click(view.container.querySelector('[data-resource-copy]'));
    await view.unmount();await act(async()=>pending[1]());
  }finally{await view.close();}
});

const code = '\tconst path = "C:\\含 空格\\a\\b.txt";\n  const text = "<tag> &amp; \\\"quoted\\\" 🌙";\n\n';
const escapeHtml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

test('Markdown v10 and Telegram HTML copy the complete code body without toolbar text or decoding twice', async () => {
  for (const [component, content, expectedCode] of [
    [MarkdownMessage, `\`\`\`js\n${code}\`\`\``, code],
    [TelegramHtmlMessage, `<pre><code class="language-js">${escapeHtml(code)}</code></pre>`, code],
    [TelegramHtmlMessage, `<pre><code class="language-js">${escapeHtml(code.replaceAll('\n', '\r\n'))}</code></pre>`, code.replaceAll('\n', '\r\n')],
  ]) {
    const copied = [];
    const view = await mount(component, { content, ui }, { writeText(value) { copied.push(value); return Promise.resolve(); } });
    try {
      const button = view.container.querySelector('.chat-code-toolbar button');
      assert.ok(button, 'A code block must expose a copy action outside the scrolling body');
      assert.equal(view.container.querySelector('pre code').textContent, expectedCode);
      assert.equal(view.container.querySelector('pre').tabIndex, 0);
      await view.click(button);
      assert.deepEqual(copied, [expectedCode]);
      assert.equal(button.textContent, ui.chatCodeCopied);
      assert.equal(view.container.querySelector('.chat-code-toolbar span').textContent, 'js');
    } finally { await view.close(); }
  }
});

test('clipboard refusal and unavailability expose honest manual selection and support retry', async () => {
  for (const clipboard of [undefined, { writeText: () => Promise.reject(new Error('NotAllowedError')) }]) {
    const view = await mount(MarkdownMessage, { content: `\`\`\`\n${code}\`\`\``, ui }, clipboard);
    try {
      const button = view.container.querySelector('.chat-code-toolbar button');
      assert.ok(button);
      await view.click(button);
      assert.equal(button.textContent, ui.chatCodeCopy);
      assert.equal(view.container.querySelector('[role="status"]').textContent, ui.chatCodeCopyFailed);
      assert.equal(view.window.getSelection().toString(), code);
      const retried = [];
      Object.defineProperty(view.window.navigator, 'clipboard', { configurable: true,
        value: { writeText(value) { retried.push(value); return Promise.resolve(); } } });
      await view.click(button);
      assert.deepEqual(retried, [code]);
      assert.equal(button.textContent, ui.chatCodeCopied);
    } finally { await view.close(); }
  }
});

test('code block copy writes a text/plain clipboard item instead of a URL-flavoured string', async () => {
  const body = 'C:\\Users\\Example\\报告 文件\\run.py\n100%% 完成，覆盖率 87.5%%\n';
  const writes = [];
  const plain = [];
  const view = await mount(MarkdownMessage, { content: '```\n' + body + '```', ui }, {
    writeText(value) { plain.push(value); return Promise.resolve(); },
    write(items) { writes.push(items[0]); return Promise.resolve(); },
  }, (window) => {
    window.ClipboardItem = class {
      constructor(data) { this.data = data; }
    };
  });
  try {
    await view.click(view.container.querySelector('.chat-code-toolbar button'));
    assert.equal(writes.length, 1, 'a drive-path body must be written as a typed clipboard item');
    const item = writes[0].data['text/plain'];
    assert.equal(item.type, 'text/plain');
    assert.equal(await item.text(), body);
    assert.deepEqual(plain, [], 'writeText would let Windows store the body as a URL');
    assert.equal(view.container.querySelector('.chat-code-toolbar button').textContent, ui.chatCodeCopied);
  } finally { await view.close(); }
});

test('a code block copied through the writeText fallback restores a URL-encoded paste', async () => {
  const body = 'C:\\Users\\Example\\报告 文件\\run.py\n100%% 完成\n';
  const plain = [];
  const view = await mount(MarkdownMessage, { content: '```\n' + body + '```', ui }, {
    writeText(value) { plain.push(value); return Promise.resolve(); },
  });
  try {
    await view.click(view.container.querySelector('.chat-code-toolbar button'));
    assert.deepEqual(plain, [body]);
    // Windows stores a text beginning with a drive path as a URL; the paste
    // arrives percent-encoded with the lowercased scheme, as reported on mobile.
    const encoded = encodeURI(body);
    const pasted = encoded[0].toLowerCase() + encoded.slice(1);
    assert.equal(restoreCopiedResourcePaste(view.window.document, pasted), body);
  } finally { await view.close(); }
});

test('a plain LAN origin without a clipboard API copies the code through native selection', async () => {
  const view = await mount(MarkdownMessage, { content: `\`\`\`\n${code}\`\`\``, ui }, undefined, (window) => {
    window.document.execCommand = (command) => command === 'copy';
  });
  try {
    const button = view.container.querySelector('.chat-code-toolbar button');
    await view.click(button);
    assert.equal(button.textContent, ui.chatCodeCopied);
    assert.equal(view.container.querySelector('[role="status"]').textContent, '');
  } finally { await view.close(); }
});

test('copy completion is fenced across repeated attempts, body changes and unmount', async () => {
  const pending = [];
  const view = await mount(MarkdownMessage, { content: '```\nfirst\n```', ui }, {
    writeText: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
  });
  try {
    const button = view.container.querySelector('.chat-code-toolbar button');
    assert.ok(button);
    await view.click(button);
    await view.click(button);
    await act(async () => pending[1].resolve());
    await act(async () => pending[0].reject(new Error('late denied')));
    assert.equal(button.textContent, ui.chatCodeCopied);
    await view.click(button);
    await view.update({ content: '```\nsecond\n```', ui });
    await act(async () => pending[2].resolve());
    assert.equal(button.textContent, ui.chatCodeCopy);
    await view.click(button);
    await view.unmount();
    await act(async () => pending[3].reject(new Error('unmounted')));
    assert.equal(view.container.textContent, '');
  } finally { await view.close(); }
});

test('transcript preserves order and menu pin actions while rendering calendar separators and accessible footer times', async (t) => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'UTC';
  t.after(() => { if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone; });
  const messages = [
    { messageRef: 'one', role: 'assistant', content: 'one', timestamp: '2025-12-31T23:58:00Z' },
    { messageRef: 'unknown', role: 'thinking', content: 'unknown', timestamp: null },
    { messageRef: 'two', role: 'assistant', content: 'two', timestamp: '2026-01-02T00:01:00Z' },
    { messageRef: 'three', role: 'assistant', content: 'three', timestamp: '2025-12-31T23:59:00Z' },
  ];
  const calls = [];
  const props = { agentId: 'fixture', displayName: 'Fixture', messages, isTyping: false, ui,
    quoteUi: { actions: 'Message actions' },
    onPinToTop: (message, key) => calls.push(['top', message.messageRef, key]),
    onPinMessage: async (message) => calls.push(['canvas', message.messageRef]) };
  const view = await mount(ChatTranscript, props);
  try {
    assert.deepEqual([...view.container.querySelectorAll('.msg')].map((node) => node.dataset.messageKey),
      ['one', 'unknown', 'two', 'three']);
    assert.equal(view.container.querySelectorAll('.chat-day-separator').length, 3);
    assert.equal(view.container.querySelectorAll('.msg-footer time').length, 3);
    assert.equal(view.container.querySelector('.msg-time-unknown').textContent, ui.chatTimeUnknown);
    const first = view.container.querySelector('time');
    assert.equal(first.dateTime, '2025-12-31T23:58:00.000Z');
    assert.match(first.getAttribute('aria-label'), /2025/);
    assert.match(first.getAttribute('aria-label'), /UTC|GMT/);
    assert.equal(view.container.querySelector('.msg-header .msg-time'), null);
    const firstMessage = view.container.querySelector('.msg');
    assert.equal(firstMessage.querySelector('.msg-actions'), null,
      'message actions must not reserve permanent space below the message');
    const openMenu = async () => {
      await act(async () => firstMessage.dispatchEvent(new view.window.MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: 24, clientY: 30,
      })));
      const menu = view.window.document.querySelector('.msg-context-menu[role="menu"]');
      assert.ok(menu);
      return menu;
    };

    let menu = await openMenu();
    const pinTop = [...menu.querySelectorAll('button')]
      .find(button => button.textContent === ui.pinMessageToTop);
    assert.ok(pinTop);
    await view.click(pinTop);
    menu = await openMenu();
    const pinCanvas = [...menu.querySelectorAll('button')]
      .find(button => button.textContent === ui.pinToCanvas);
    assert.ok(pinCanvas);
    await view.click(pinCanvas);
    assert.deepEqual(calls, [['top', 'one', 'one'], ['canvas', 'one']]);
    await view.update({ ...props, messages: [{ ...messages[0], timestamp: '2026-01-01T00:01:00Z' }] });
    assert.equal(view.container.querySelector('time').dateTime, '2026-01-01T00:01:00.000Z');
  } finally { await view.close(); }
});

test('desktop, Pad, phone, and Simple layouts reserve no space for legacy message actions', () => {
  const legacyActionSelector = /\.msg-actions\b|\.msg-(?:copy|pin|top-pin)-button\b/;
  for (const [layout, css] of [
    ['desktop and Pad', chatPanelCss], ['phone', mobileCss], ['Simple', simpleCss],
  ]) {
    assert.doesNotMatch(css, legacyActionSelector, `${layout} must not retain legacy message actions`);
  }
});

test('mobile transcript CSS keeps long press on the custom menu until text selection is explicitly enabled', () => {
  assert.match(mobileCss,
    /chat-transcript:not\(\.is-text-selection-mode\)[\s\S]*user-select:\s*none[\s\S]*touch-callout:\s*none/u);
  assert.match(mobileCss,
    /chat-transcript\.is-text-selection-mode[\s\S]*user-select:\s*text[\s\S]*touch-callout:\s*default/u);
});

test('user and agent messages copy semantic HTML plus a plain-text fallback without action chrome', async () => {
  const writes = [];
  const messages = [
    { messageRef: 'user-copy', role: 'user', content: '**User** `request`', contentFormat: 'markdown' },
    { messageRef: 'agent-copy', role: 'assistant', content: '<b>Agent</b> <u>answer</u>', contentFormat: 'telegram-html' },
    { messageRef: 'thinking-copy', role: 'thinking', content: 'private-looking progress' },
  ];
  const view = await mount(ChatTranscript, {
    agentId: 'fixture', displayName: 'Fixture', messages, isTyping: false, ui,
  }, {
    async write(items) { writes.push(items); },
  }, (win) => {
    win.ClipboardItem = class ClipboardItem {
      constructor(data) { this.data = data; }
    };
  });
  try {
    const bubbles = [...view.container.querySelectorAll('.msg.user, .msg.assistant')];
    assert.equal(bubbles.length, 2, 'transient reasoning is not presented as a copyable chat message');
    assert.equal(view.container.querySelector('.msg-actions'), null);
    for (const bubble of bubbles) {
      await act(async () => bubble.dispatchEvent(new view.window.MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: 24, clientY: 30,
      })));
      const menu = view.window.document.querySelector('.msg-context-menu[role="menu"]');
      assert.ok(menu);
      const copy = [...menu.querySelectorAll('button')]
        .find(button => button.textContent === ui.copyMessage);
      assert.ok(copy);
      await view.click(copy);
    }
    assert.equal(writes.length, 2);
    const userItem = writes[0][0].data;
    assert.equal(await userItem['text/plain'].text(), '**User** `request`');
    assert.match(await userItem['text/html'].text(), /<strong>User<\/strong>/);
    assert.doesNotMatch(await userItem['text/html'].text(), /Copy message|chat-code-toolbar/);
    const agentItem = writes[1][0].data;
    assert.equal(await agentItem['text/plain'].text(), 'Agent answer');
    assert.match(await agentItem['text/html'].text(), /<strong>Agent<\/strong>\s*<u>answer<\/u>/);
    assert.equal(view.container.querySelector(
      '[data-message-key="agent-copy"] [data-message-action="copy"]').textContent, ui.messageCopied);
  } finally { await view.close(); }
});

test('a stalled rich clipboard write falls back to plain text instead of leaving copy pending', async () => {
  const dom = new JSDOM('<!doctype html><div id="copy"><strong>Answer</strong></div>', { url: 'https://workbench.test/' });
  let written = '';
  class ClipboardItem {
    constructor(data) { this.data = data; }
  }
  const result = await writeMessageClipboard(
    { role: 'assistant', content: '**Answer**', contentFormat: 'markdown' },
    dom.window.document.getElementById('copy'),
    {
      document: dom.window.document,
      navigator: { clipboard: {
        write: () => new Promise(() => {}),
        writeText: async (text) => { written = text; },
      } },
      ClipboardItem,
      Blob,
      setTimeout,
      clearTimeout,
    },
    { richTimeoutMs: 5 },
  );
  assert.deepEqual(result, { ok: true, rich: false });
  assert.equal(written, '**Answer**');
  dom.window.close();
});

test('ordinary consecutive messages expose local initials and visual group positions', async () => {
  const messages = [
    { messageRef: 'a1', role: 'assistant', content: 'one', timestamp: '2026-09-20T01:00:00Z' },
    { messageRef: 'a2', role: 'assistant', content: 'two', timestamp: '2026-09-20T01:01:00Z' },
    { messageRef: 'u1', role: 'user', content: 'three', timestamp: '2026-09-20T01:02:00Z' },
    { messageRef: 'u2', role: 'user', content: 'four', timestamp: '2026-09-20T01:03:00Z' },
  ];
  const view = await mount(ChatTranscript, {
    agentId: 'fixture', displayName: 'Ling', messages, isTyping: false, ui,
  });
  try {
    const nodes = [...view.container.querySelectorAll('.msg')];
    assert.deepEqual(nodes.map((node) => [...node.classList].filter((name) => name.startsWith('is-group-'))),
      [['is-group-start'], ['is-group-end'], ['is-group-start'], ['is-group-end']]);
    assert.deepEqual(nodes.map((node) => node.querySelector('.msg-avatar')?.textContent.trim()),
      ['L', 'L', ui.you.trim().slice(0, 1), ui.you.trim().slice(0, 1)]);
    assert.equal(view.container.querySelector('.msg-avatar img'), null);
  } finally { await view.close(); }
});

test('a selected Agent avatar is reused across assistant messages without duplicate profile reads', async () => {
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const requests = [];
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: async (url) => {
      requests.push(String(url));
      return Response.json({
        ok: true,
        avatar: {
          mode: 'system',
          system_avatar_id: 'future-men-01',
          system_avatar_url: '/avatars/future-men/future-men-01.webp',
          custom_revision: null,
        },
      });
    },
  });
  let view;
  try {
    view = await mount(ChatTranscript, {
      agent: { id: 'fixture', displayName: 'Ling' },
      agentId: 'fixture',
      connectionId: 'connection-a',
      connectionScope: 'https://workbench.test',
      displayName: 'Ling',
      messages: [
        { messageRef: 'assistant-1', role: 'assistant', content: 'First' },
        { messageRef: 'assistant-2', role: 'assistant', content: 'Second' },
        { messageRef: 'user-1', role: 'user', content: 'Third' },
      ],
      isTyping: false,
      ui,
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });

    assert.deepEqual(requests, ['/api/agents/fixture/avatar/ensure']);
    const images = [...view.container.querySelectorAll('.msg.assistant .msg-avatar img')];
    assert.equal(images.length, 2);
    assert.deepEqual(images.map((image) => image.getAttribute('src')),
      ['/avatars/future-men/future-men-01.webp', '/avatars/future-men/future-men-01.webp']);
    assert.equal(view.container.querySelectorAll('.msg.user .msg-avatar img').length, 0);
  } finally {
    if (view) await view.close();
    if (originalFetch) Object.defineProperty(globalThis, 'fetch', originalFetch);
    else delete globalThis.fetch;
  }
});

test('transcript bodies consistently prefix commentary and reasoning like Telegram', async () => {
  const messages = [
    { messageRef: 'commentary', role: 'assistant', content: 'Checking the live state.',
      channel: 'commentary', activityChannel: 'commentary', activityTransient: true },
    { messageRef: 'labelled-commentary', role: 'assistant', content: '💬 Already labelled.',
      channel: 'commentary', activityChannel: 'commentary', activityTransient: true },
    { messageRef: 'thinking', role: 'thinking', content: 'Compare the evidence.' },
    { messageRef: 'reasoning', role: 'assistant', content: 'Verify the route.', channel: 'reasoning' },
    { messageRef: 'final', role: 'assistant', content: 'Done.' },
  ];
  const view = await mount(ChatTranscript, {
    agentId: 'fixture', displayName: 'Fixture', messages, isTyping: false, ui,
  });
  try {
    assert.deepEqual([...view.container.querySelectorAll('.msg-header b')].map((node) => node.textContent),
      ['Fixture:', 'Fixture:', 'Fixture:', 'Fixture:', 'Fixture:']);
    assert.deepEqual([...view.container.querySelectorAll('.msg-content')].map((node) => node.textContent),
      ['💬 Checking the live state.', '💬 Already labelled.', '💭 Compare the evidence.', '💭 Verify the route.', 'Done.']);
  } finally { await view.close(); }
});

test('meter and herv2 transcript channels survive normalization and render without synthetic product state', async () => {
  const messages = normalizeMessages([
    { role: 'assistant', text: 'meter channel fixture', presentation_channel: 'meter' },
    { role: 'assistant', text: 'herv2 channel fixture', presentation_channel: 'herv2' },
  ]);
  assert.deepEqual(messages.map((message) => message.channel), ['meter', 'herv2']);

  const view = await mount(ChatTranscript, {
    agentId: 'fixture', displayName: 'Fixture', messages, isTyping: false, ui,
  });
  try {
    assert.deepEqual([...view.container.querySelectorAll('.msg')].map((node) => node.className),
      ['msg assistant meter', 'msg assistant']);
    assert.deepEqual([...view.container.querySelectorAll('.msg-header b')].map((node) => node.textContent),
      ['Fixture 📊:', 'Fixture:']);
    assert.deepEqual([...view.container.querySelectorAll('.msg-content')].map((node) => node.textContent),
      ['meter channel fixture', 'herv2 channel fixture']);
  } finally { await view.close(); }
});

test('canonical image attachments render through the bounded transcript preview route', async () => {
  const [message] = normalizeMessages([{
    role: 'user',
    message_ref: 'photo-message',
    attachments: [{
      attachment_id: 'attachment photo',
      message_id: 'message/photo',
      modality: 'image',
      mime_type: 'image/jpeg',
      filename: 'family photo.jpg',
      caption: 'From Telegram',
    }],
  }]);
  const view = await mount(ChatTranscript, {
    agentId: 'agent/photo', displayName: 'Fixture', messages: [message], isTyping: false, ui,
  });
  try {
    const preview = view.container.querySelector('.msg-attachment-preview');
    assert.ok(preview);
    assert.equal(preview.getAttribute('src'),
      '/api/transcript/agent%2Fphoto/attachments/message%2Fphoto/attachment%20photo');
    assert.equal(preview.getAttribute('alt'), 'From Telegram');
    assert.equal(preview.getAttribute('loading'), 'lazy');
    assert.equal(view.container.querySelector('.msg-attachment-name').textContent, 'family photo.jpg');
    await view.click(preview.closest('button'));
    const viewer = view.window.document.querySelector('.msg-image-viewer');
    assert.ok(viewer, 'opening a transcript image mounts the real viewer');
    assert.equal(viewer.querySelector('.msg-image-viewer-image').getAttribute('src'), preview.getAttribute('src'));
    await view.click(viewer.querySelector('.msg-image-viewer-close'));
    assert.equal(view.window.document.querySelector('.msg-image-viewer'), null);
  } finally { await view.close(); }
});

test('document attachments open the in-app viewer and keep download inside its toolbar', async () => {
  const [message] = normalizeMessages([{
    role: 'assistant',
    message_ref: 'doc-message',
    attachments: [{
      attachment_id: 'att_doc_1',
      message_id: 'msg_doc_1',
      kind: 'document',
      modality: 'document',
      mime_type: 'text/markdown',
      filename: 'wb016-wb020_fix_spec.md',
      caption: 'Fix spec document',
    }],
  }]);
  const view = await mount(ChatTranscript, {
    agentId: 'agent-doc', displayName: 'Fixture', messages: [message], isTyping: false, ui,
  });
  try {
    const open = view.container.querySelector('button.msg-attachment-link');
    assert.ok(open);
    assert.equal(open.textContent, 'wb016-wb020_fix_spec.md');
    assert.equal(view.container.querySelector('a[target="_blank"]'), null);
    assert.equal(view.container.querySelector('.msg-attachment-kind').textContent, 'document');
    assert.equal(view.container.querySelector('.msg-attachment-caption').textContent, 'Fix spec document');
    await view.click(open);
    const viewer = view.window.document.querySelector('.msg-attachment-viewer');
    assert.ok(viewer);
    assert.equal(viewer.getAttribute('role'), 'dialog');
    assert.equal(viewer.querySelector('.msg-attachment-viewer-title').textContent,
      'wb016-wb020_fix_spec.md');
    const download = viewer.querySelector('a[download="wb016-wb020_fix_spec.md"]');
    assert.equal(download.getAttribute('href'),
      '/api/transcript/agent-doc/attachments/msg_doc_1/att_doc_1?download=1');
  } finally { await view.close(); }
});

test('server audio attachments expose an inline player and an in-app detail viewer', async () => {
  const [message] = normalizeMessages([{
    role: 'assistant',
    message_ref: 'audio-message',
    attachments: [{
      attachment_id: 'att_audio_1',
      message_id: 'msg_audio_1',
      kind: 'audio',
      modality: 'audio',
      mime_type: 'audio/ogg',
      filename: 'audiomorning.ogg',
      caption: 'Morning voice',
    }],
  }]);
  const view = await mount(ChatTranscript, {
    agentId: 'sunny', displayName: 'Sunny', messages: [message], isTyping: false, ui,
  });
  try {
    const player = view.container.querySelector('audio.msg-voice-player');
    assert.ok(player);
    assert.equal(player.getAttribute('src'), null, 'idle attachments never receive a media URL');
    let plays = 0;
    player.play = () => { plays++; return Promise.resolve(); };
    player.pause = () => {};
    player.load = () => {};
    await view.click(view.container.querySelector('.voice-bubble-toggle'));
    assert.equal(plays, 1, 'a user activation starts the native player');
    assert.equal(player.getAttribute('src'),
      '/api/transcript/sunny/attachments/msg_audio_1/att_audio_1');
    const open = view.container.querySelector('button.voice-bubble-details');
    assert.ok(open);
    assert.doesNotMatch(view.container.textContent, /audiomorning\.ogg/);
    await view.click(open);
    const viewerPlayer = view.window.document.querySelector('.msg-attachment-viewer audio');
    assert.ok(viewerPlayer);
    assert.equal(viewerPlayer.getAttribute('src'), player.getAttribute('src'));
  } finally { await view.close(); }
});

test('real transcript footers distinguish received command responses from recorded history in the selected language', async () => {
  const receivedAt = '2026-09-12T10:00:00.000Z';
  const sourceAt = '2026-09-12T09:57:43.000Z';
  const messages = [
    ...normalizeCommandMessages([{ text: 'command reply' }], receivedAt),
    ...normalizeMessages([{ role: 'assistant', text: 'logged answer', ts: sourceAt, message_ref: 'logged' }]),
    ...normalizeCommandMessages([{ text: 'source event', ts: sourceAt }], receivedAt),
  ];
  const props = { agentId: 'fixture', displayName: 'Fixture', messages, isTyping: false };
  const view = await mount(ChatTranscript, { ...props, ui: { ...ui, ...getChatMessageText('zh-CN') } });
  try {
    for (const locale of ['zh-CN', 'ja', 'en', 'zh-TW']) {
      const labels = getChatMessageText(locale);
      await view.update({ ...props, ui: { ...ui, ...labels } });
      const [received, recorded, source] = [...view.container.querySelectorAll('.msg-footer time')];
      assert.equal(received.dateTime, receivedAt);
      assert.equal(recorded.dateTime, sourceAt);
      assert.equal(source.dateTime, sourceAt);
      for (const [element, label] of [[received, labels.chatTimeReceived], [recorded, labels.chatTimeRecorded]]) {
        assert.ok(label, 'the active locale owns a nonempty provenance label');
        assert.ok(element.textContent.trim().startsWith(label));
        assert.ok(element.title.startsWith(label));
        assert.equal(element.getAttribute('aria-label'), element.title);
      }
      assert.doesNotMatch(source.textContent.trim(), /[^\d:]/, 'verified event time needs no receipt or recording claim');
    }
  } finally { await view.close(); }
});

test('a frozen transcript adopts canonical corrections without inserting new messages or losing position', async () => {
  const scope = { sessionId: 'session-mimi', contextGeneration: 1, runId: 'run-mimi', requestId: 'req-mimi' };
  const oldInput = { ...scope, role: 'user', content: 'My question', canonical: false,
    messageRef: 'run:run-mimi:user', timestamp: '2026-10-28T14:16:32.316Z' };
  const oldFinal = { ...scope, role: 'assistant', content: 'Completed', canonical: true, kind: 'final',
    source: 'frontend-feed:final', messageRef: 'msg-final', timestamp: '2026-10-28T14:16:32.015Z' };
  const props = { agentId: 'fixture', displayName: 'Fixture', messages: [oldFinal, oldInput], isTyping: false, ui };
  const view = await mount(ChatTranscript, props);
  try {
    const chat = view.container.querySelector('.chat');
    Object.defineProperty(chat, 'clientHeight', { configurable: true, value: 100 });
    Object.defineProperty(chat, 'scrollHeight', { configurable: true, value: 1000 });
    await act(async () => {
      chat.dispatchEvent(new view.window.WheelEvent('wheel', { bubbles: true, deltaY: -120 }));
      chat.scrollTop = 100;
      chat.dispatchEvent(new view.window.Event('scroll', { bubbles: true }));
    });
    const input = { ...oldInput, canonical: true, sourceSequence: 2051,
      timestamp: '2026-10-28T13:40:54.000Z', createdAt: '2026-10-28T13:40:54.000Z' };
    const final = { ...oldFinal, source: 'codex-cli', messageRef: 'run:run-mimi:assistant',
      identityAliases: ['msg-final'], sourceSequence: 2075, timestamp: '2026-10-28T14:16:31.000Z' };
    const later = { role: 'assistant', content: 'New unrelated message', messageRef: 'later',
      timestamp: '2026-10-28T14:17:00.000Z' };
    await view.update({ ...props, messages: [input, final, later] });
    const rows = [...view.container.querySelectorAll('.msg[data-message-key]')];
    assert.deepEqual(rows.map(row => row.dataset.messageKey), ['run:run-mimi:user', 'run:run-mimi:assistant']);
    assert.equal(rows[0].querySelector('time').dateTime, input.timestamp);
    assert.equal(chat.scrollTop, 100);
    assert.doesNotMatch(view.container.textContent, /New unrelated message/);
  } finally { await view.close(); }
});

test('user messages render inside UserMessageContent container', async () => {
  const userMessage = { messageRef: 'user-prompt-1', role: 'user', content: 'Short prompt' };
  const view = await mount(ChatTranscript, {
    agentId: 'fixture', displayName: 'Fixture', messages: [userMessage], isTyping: false, ui,
  });
  try {
    const container = view.container.querySelector('.user-message-container');
    assert.ok(container, 'user message must be wrapped in user-message-container');
    const body = container.querySelector('.user-message-body');
    assert.ok(body, 'user message body must exist');
    assert.match(body.className, /is-clamped/);
    assert.doesNotMatch(body.className, /has-fade/);
    assert.equal(container.querySelector('.user-message-toggle'), null);
  } finally { await view.close(); }
});

test('UserMessageContent displays toggle and expands on overflow', async () => {
  const view = await mount(
    UserMessageContent,
    { content: 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7', ui },
    undefined,
    (win) => {
      Object.defineProperty(win.HTMLDivElement.prototype, 'scrollHeight', {
        configurable: true,
        get() {
          return this.classList.contains('user-message-body') ? 200 : 0;
        },
      });
      Object.defineProperty(win.HTMLDivElement.prototype, 'clientHeight', {
        configurable: true,
        get() {
          return this.classList.contains('user-message-body') ? 96 : 0;
        },
      });
    },
  );
  try {
    const body = view.container.querySelector('.user-message-body');
    assert.ok(body);
    assert.match(body.className, /is-clamped/);
    assert.match(body.className, /has-fade/);

    const toggle = view.container.querySelector('.user-message-toggle');
    assert.ok(toggle, 'toggle button must be rendered on overflow');
    assert.equal(toggle.textContent, ui.expandMessage);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');

    await view.click(toggle);
    assert.match(body.className, /is-expanded/);
    assert.doesNotMatch(body.className, /has-fade/);
    assert.equal(toggle.textContent, ui.collapseMessage);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');

    await view.click(toggle);
    assert.match(body.className, /is-clamped/);
    assert.match(body.className, /has-fade/);
    assert.equal(toggle.textContent, ui.expandMessage);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  } finally { await view.close(); }
});
test('markdown messages preserve explicit single newlines as visible line breaks', async () => {
  const view = await mount(MarkdownMessage, {
    content: 'First line\nSecond line',
    ui,
  }, {});
  try {
    const paragraph = view.container.querySelector('p');
    assert.ok(paragraph);
    assert.equal(paragraph.querySelectorAll('br').length, 1);
    assert.equal(paragraph.textContent, 'First line\nSecond line');
  } finally { await view.close(); }
});

test('typed Session reply references render a quoted card in the Workbench transcript', async () => {
  const [message] = normalizeMessages([{
    role: 'user',
    text: 'What did I quote?',
    reply_reference: {
      event_id: 'evt_reply_target',
      message_ref: 'evt_reply_target',
      agent_id: 'test-agent',
      session_id: 'session-a',
      context_generation: 1,
      role: 'assistant',
      author: 'Test Agent',
      timestamp: '2026-09-26T00:00:00Z',
      text: 'The quoted original answer.',
    },
  }]);
  assert.equal(message.replyReference.text, 'The quoted original answer.');

  const view = await mount(UserMessageContent, {
    content: message.content,
    contentFormat: message.contentFormat,
    replyReference: message.replyReference,
    ui,
    quoteUi: { quotedReply: 'Quoted message' },
  }, {});
  try {
    const card = view.container.querySelector('.chat-quoted-reply-card');
    assert.ok(card);
    assert.equal(card.querySelector('strong').textContent, 'Quoted message');
    assert.equal(card.querySelector('span').textContent, 'The quoted original answer.');
    assert.match(view.container.textContent, /What did I quote\?/u);
  } finally { await view.close(); }
});

test('an archived HChat receipt is one quiet line until the reader opens it', async () => {
  const [receipt] = normalizeMessages([{
    role: 'assistant', text: 'The peer answered this in HChat.',
    message_ref: 'hchat-receipt', presentation_channel: 'hchat-reply',
    hchat_from_agent: 'KQS', hchat_from_instance: 'lab',
  }]);
  const receiptUi = { ...ui, chatHchatReplyArchived: '\u5df2\u5b58\u6863\u56de\u6267\uff08\u65e0\u9700\u5904\u7406\uff09' };
  const view = await mount(ChatTranscript, {
    agentId: 'fixture', displayName: 'Fixture', messages: [receipt], isTyping: false, ui: receiptUi,
  });
  try {
    const bar = view.container.querySelector('[data-hchat-reply-archived="true"]');
    assert.ok(bar, 'the archived receipt renders its own toggle');
    assert.equal(bar.tagName, 'BUTTON');
    const label = bar.querySelector('.chat-archived-receipt-label');
    assert.equal(label.textContent, 'kqs@LAB \u00b7 \u5df2\u5b58\u6863\u56de\u6267\uff08\u65e0\u9700\u5904\u7406\uff09');
    assert.doesNotMatch(label.textContent, /::/u, 'the sender label never doubles its separator');
    assert.equal(bar.getAttribute('aria-expanded'), 'false');
    // The folded receipt is one row: its time rides along and no footer line is left behind.
    assert.ok(bar.querySelector('.chat-archived-receipt-time'), 'the folded bar carries its own timestamp');
    assert.equal(view.container.querySelector('.msg-footer'), null, 'a folded receipt leaves no second time row');

    const body = view.container.querySelector('.msg-content');
    assert.equal(body.hidden, true, 'the peer reply stays folded by default');
    await view.click(bar);
    assert.equal(bar.getAttribute('aria-expanded'), 'true');
    assert.equal(bar.querySelector('.chat-archived-receipt-time'), null, 'an opened receipt hands the time back to the footer');
    assert.ok(view.container.querySelector('.msg-footer .msg-time'), 'the opened receipt keeps its timestamp');
    assert.equal(body.hidden, false, 'one click reveals the original reply');
    assert.match(body.textContent, /The peer answered this in HChat\./u);
    await view.click(bar);
    assert.equal(bar.getAttribute('aria-expanded'), 'false');
    assert.equal(body.hidden, true, 'a second click folds it back to one line');
  } finally { await view.close(); }
});

test('a voice reply renders a compact bubble without the half-screen script box', async () => {
  const [message] = normalizeMessages([{
    role: 'assistant',
    message_ref: 'voice-bubble',
    attachments: [{
      attachment_id: 'att_voice_1',
      message_id: 'msg_voice_1',
      kind: 'audio',
      modality: 'audio',
      mime_type: 'audio/mpeg',
      filename: 'reply.mp3',
      caption: 'A long spoken script that used to fill half the screen with text. '.repeat(6).trim(),
    }],
  }]);
  const view = await mount(ChatTranscript, {
    agentId: 'sunny', displayName: 'Sunny', messages: [message], isTyping: false, ui,
  });
  try {
    assert.ok(view.container.querySelector('audio.msg-voice-player'), 'the compact player renders');
    assert.ok(view.container.querySelector('button.voice-bubble-details'), 'the detail viewer entry stays');
    const transcript = view.container.querySelector('.voice-bubble-transcript');
    assert.equal(transcript.hidden, true);
    await view.click(view.container.querySelector('.voice-bubble-text-toggle'));
    assert.equal(transcript.hidden, false);
    assert.match(transcript.textContent, /A long spoken script/);
    assert.equal(view.container.querySelector('.msg-attachment-caption'), null,
      'the spoken script is not rendered as a caption block');
  } finally { await view.close(); }
});

test('a document attachment still shows its caption', async () => {
  const [message] = normalizeMessages([{
    role: 'assistant',
    message_ref: 'doc-caption',
    attachments: [{
      attachment_id: 'att_doc_1',
      message_id: 'msg_doc_1',
      kind: 'document',
      modality: 'file',
      filename: 'spec.pdf',
      caption: 'Fix spec document',
    }],
  }]);
  const view = await mount(ChatTranscript, {
    agentId: 'sunny', displayName: 'Sunny', messages: [message], isTyping: false, ui,
  });
  try {
    assert.equal(view.container.querySelector('.msg-attachment-caption').textContent, 'Fix spec document');
  } finally { await view.close(); }
});
