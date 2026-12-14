import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { ChatDraftAttachmentStore } from '../../../server/chat_draft_attachment_store.js';
import { getVoiceText } from './voiceText.js';
import { savedSpeechFixture } from './savedSpeech.test_support.js';
import { composerDraftKey } from './composerDraftPolicy.js';
import { decodeModelChoice } from './modelCataloguePolicy.js';
import { createCallLauncher } from '../call/callLauncher.js';

const { Conversation } = await loadJsxModule({
  contents: `import React from 'react';
    import { AgentPanel } from './AgentPanel.jsx';
    import ReadingDock from './ReadingCards.jsx';
    import { useWorkbenchController } from '../workbench-runtime/useWorkbenchController.js';
    export function Conversation({ selectedAgent = 'agent-a', connectionScope = '', readOnly = false, mobileComposer = true, variant, liveCall, observe, onCancel }) {
      const controller = useWorkbenchController(); observe(controller);
      React.useEffect(() => controller.setPresentedAgentIds([selectedAgent]), [
        controller.setPresentedAgentIds,
        controller.hashi.active_connection,
        selectedAgent,
      ]);
      const agent = controller.agents.find(item => item.id === selectedAgent);
      if (!agent) return null;
      return <><AgentPanel agent={agent} backendCatalogue={controller.backendCatalogue}
        session={controller.sessions[agent.id]} state={controller.stateMap[agent.id] || { messages: [] }}
        onSend={controller.sendMessage} onSendStarted={controller.prepareOutgoingMessage}
        onSendFailed={controller.markPreparedMessageFailed} onSendVoice={controller.sendVoiceMessage}
        onCancel={onCancel || controller.cancelMessage} onRunCommand={controller.runAgentCommand}
        connectionId={controller.hashi.active_connection} connectionScope={connectionScope} readOnly={readOnly}
        commands={controller.commandMap[agent.id]}
        ui={controller.ui} mobileComposer={mobileComposer} variant={variant} liveCall={liveCall} />
        <ReadingDock connectionId={controller.hashi.active_connection} ui={controller.ui} language={controller.language}/></>;
    }`,
  fromUrl: import.meta.url,
});

const settle = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const networkFetch = globalThis.fetch;

async function delayedChatResponse() {
  const received = deferred();
  let response;
  const server = createServer((request, reply) => {
    response = reply;
    request.resume();
    request.on('end', received.resolve);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    received: received.promise,
    send: options => networkFetch(`http://127.0.0.1:${server.address().port}/chat`, options),
    respond(body) { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); },
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
  };
}

async function environment({
  upload,
  permission,
  decision,
  connectionScope = '',
  draftSync,
  cancel,
  mobileComposer = true,
  agents: configuredAgents,
  sessions = {},
  backendCatalogue = { backends: {} },
  frontendFeed,
  voiceStatus,
  voiceContext = () => true,
  initialTranscripts = {},
  variant,
  liveCall,
  onCancel,
  speechStorage,
  speechAudio,
  speechMetadata,
} = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.test/', pretendToBeVisual: true });
  const attachmentDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-voice-attachments-'));
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: attachmentDirectory });
  const uploads = [], decisions = [], activity = [], cancelCalls = [], commandCalls = [], speechCalls = [], tracks = [], recorders = [], voiceStatusCalls = [], transcriptRequests = [];
  let clock = 1000, current, selectedAgent = 'agent-a', readOnly = false, unmounted = false;
  let connection = 'connection-a';
  const speechFixture=savedSpeechFixture({connectionId:()=>connection,onCreate:body=>speechCalls.push(body),
  ...(speechAudio?{audio:speechAudio}:{}), ...(speechMetadata?{metadata:speechMetadata}:{}),
    storage:speechStorage});
  let connectionEpoch = 1;
  const generations = { 'agent-a': 1, 'agent-b': 1 }, transcripts = { ...initialTranscripts };
  const agents = configuredAgents || ['agent-a', 'agent-b'].map(id => ({
    id, name: id, display_name: id, online: true, is_active: true, type: 'flex',
  }));
  const stream = () => {
    const track = new dom.window.EventTarget(); track.stopped = 0; track.stop = () => { track.stopped++; }; tracks.push(track);
    return { getTracks: () => [track] };
  };
  class Recorder {
    static isTypeSupported(type) { return type === 'audio/webm;codecs=opus'; }
    constructor(_stream, options) { this.mimeType = options.mimeType; this.state = 'inactive'; recorders.push(this); }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => { this.ondataavailable?.({ data: new Blob(['final-tail'], { type: this.mimeType }) }); this.onstop?.(); });
    }
  }
  const fetchImpl = async (value, options = {}) => {
    const url = new URL(value, dom.window.location.href);
    if (url.pathname === '/api/chat/unread-state/sync') {
      const body = JSON.parse(options.body);
      return json({ schema_version: 1, committed: true, revision: 1, scopes: (body.scopes || [])
        .filter((item) => item.ledger)
        .map((item) => ({ scope_token: item.scope_token, revision: 1, ledger: item.ledger })) });
    }
    if (url.pathname === '/api/chat/drafts/attachments') {
      const files = await Promise.all(options.body.getAll('files').map(async file => ({
        originalname: file.name, mimetype: file.type, size: file.size,
        buffer: Buffer.from(await file.arrayBuffer()),
      })));
      return json({ ok: true, attachments: attachmentStore.stageMany(options.body.get('scope_token'), files) });
    }
    if (url.pathname === '/api/chat/drafts/sync') {
      return draftSync ? draftSync(options) : json({ ok: true, scopes: [] });
    }
    if (url.pathname === '/api/chat') { uploads.push(options.body); return upload ? upload(options, uploads.length) : json({ ok: true, request_id: 'request-voice' }); }
    if (url.pathname === '/api/chat/voice-status') {
      const body = JSON.parse(options.body); voiceStatusCalls.push(body);
      return voiceStatus ? voiceStatus(body) : json({ ok: true, accepted: true,
        request_id: body.request_id, run_id: body.run_id, transcription_pending: false });
    }
    if (url.pathname === '/api/chat/voice-decision') {
      const body = JSON.parse(options.body); decisions.push(body);
      return decision ? decision(body, decisions.length)
        : json(body.decision === 'confirm'
          ? { ok: true, accepted: true, state: 'confirmed', request_id: 'request-confirmed',
            session_id: body.session_id, context_generation: body.session_context_generation }
          : { ok: true, accepted: false, state: 'discarded',
            session_id: body.session_id, context_generation: body.session_context_generation });
    }
    if (url.pathname === '/api/chat/voice-context') {
      // A fixture may answer with a whole response so that a temporarily
      // unavailable instance can be reproduced instead of only true/false.
      const answer = voiceContext();
      if (answer instanceof Response) return answer;
      return json({ ok: true, connection_id: connection, connection_key: `binding-${connection}`, audio_supported: answer });
    }
    const speechResponse=speechFixture(url.pathname,options,url.search);
    if(speechResponse)return speechResponse;
    if (url.pathname.endsWith('/cancel') && url.pathname.includes('/requests/')) {
      cancelCalls.push({ path: url.pathname, body: JSON.parse(options.body || '{}') });
      return cancel ? cancel(options) : json({ ok: true, request_id: url.pathname.split('/').at(-2), status: 'stopped', terminal: true });
    }
    if (url.pathname.includes('/requests/')) { activity.push(url.pathname); return json({ ok: true, request_id: url.pathname.split('/').at(-2), events: [], terminal: false }); }
    if (url.pathname.endsWith('/command')) { commandCalls.push(JSON.parse(options.body || '{}')); return json({ ok: true }); }
    if (url.pathname.startsWith('/api/transcript/')) {
      const agent = url.pathname.split('/')[3];
      transcriptRequests.push(`${url.pathname}${url.search}`);
      return json({ ok: true, messages: [], offset: 0, session_id: `session-${agent}`, context_generation: generations[agent], requests: [], activity_replay_complete: true, ...transcripts[agent] });
    }
    if (url.pathname.startsWith('/api/frontend/sessions/') && frontendFeed) return json(frontendFeed);
    if (url.pathname === '/api/config' || url.pathname === '/api/runtime-summary') return json({
      bridgeMode: 'remote-gateway',
      bridgeUApi: 'https://hashi.invalid',
      agents,
      hashi: {
        mode: 'connected',
        active_connection: connection,
        authorization_namespace: `auth-${connection}`,
        authenticated_instance_id: `instance-${connection}`,
        connection_epoch: connectionEpoch,
        connections: [{ id: connection, remote_url: 'https://hashi.invalid', enabled: true }],
      },
    });
    if (/^\/api\/hashi\/connections\/[^/]+\/select$/.test(url.pathname)) {
      connection = url.pathname.split('/')[4];
      connectionEpoch += 1;
      return json({ ok: true, active_connection: connection,
        probe: { id: connection, online: true, authenticated: true, status: 200 },
        connections: [{ id: connection, remote_url: 'https://hashi.invalid', enabled: true }] });
    }
    if (url.pathname === '/api/system') return json({ bridge: { online: true, status: 'online' } });
    if (url.pathname === '/api/sessions') return json({ sessions });
    if (url.pathname === '/api/project-log/list') return json({ projects: [] });
    if (url.pathname === '/api/backends/catalogue') return json({
      ...backendCatalogue,
      workbench_scope: {
        bridge_mode: 'remote-gateway',
        connection_id: connection,
        remote_url: 'https://hashi.invalid',
        authorization_namespace: `auth-${connection}`,
        authenticated_instance_id: `instance-${connection}`,
        schema_generation: 1,
        connection_epoch: connectionEpoch,
      },
    });
    if (url.pathname.endsWith('/commands')) return json({ commands: [] });
    return json({ ok: true });
  };
  Object.defineProperty(dom.window.navigator, 'mediaDevices', { value: { getUserMedia: () => permission ? permission(stream) : Promise.resolve(stream()) } });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    location: dom.window.location, localStorage: dom.window.localStorage, MediaRecorder: Recorder,
    fetch: fetchImpl, isSecureContext: true, indexedDB: new IDBFactory(), IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  };
  const previous = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const oldNow = Object.getOwnPropertyDescriptor(performance, 'now');
  Object.defineProperty(performance, 'now', { value: () => clock, configurable: true });
  const captures = new Map();
  dom.window.HTMLElement.prototype.setPointerCapture = function(id) { captures.set(this, id); };
  dom.window.HTMLElement.prototype.hasPointerCapture = function(id) { return captures.get(this) === id; };
  dom.window.HTMLElement.prototype.releasePointerCapture = function(id) { if (captures.get(this) === id) captures.delete(this); };
  dom.window.HTMLElement.prototype.attachEvent = () => {};
  dom.window.HTMLElement.prototype.detachEvent = () => {};
  dom.window.HTMLMediaElement.prototype.play=()=>Promise.resolve();
  dom.window.HTMLMediaElement.prototype.pause=()=>{};dom.window.HTMLMediaElement.prototype.load=()=>{};
  const container = dom.window.document.getElementById('root');
  let root = createRoot(container);
  const render = () => act(async () => root.render(React.createElement(React.StrictMode, null,
    React.createElement(Conversation, { selectedAgent, connectionScope, readOnly, mobileComposer, variant, liveCall, onCancel,
      observe: (value) => { current = value; } }))));
  const pointer = async (type, extra = {}) => {
    const button = container.querySelector('.voice-recorder-button'); assert.ok(button, 'composer has microphone');
    // The microphone is click-to-record now, so down and up are both clicks:
    // one click starts the recording and the next one finishes it.
    const event = new dom.window.Event('click', { bubbles: true, cancelable: true });
    Object.assign(event, { button: 0, isPrimary: true, pointerId: 1, clientX: 200, ...extra });
    await act(async () => button.dispatchEvent(event)); await settle(); return event;
  };
  const key = async (type, keyValue, extra = {}) => {
    const button = container.querySelector('.voice-recorder-button'); assert.ok(button);
    const event = new dom.window.KeyboardEvent(type, { key: keyValue, bubbles: true, cancelable: true, ...extra });
    await act(async () => button.dispatchEvent(event)); await settle(); return event;
  };
  await render(); await settle();
  // Startup now waits for the verified connection identity before restoring
  // or fetching the visible conversation.  IndexedDB completion is a real
  // asynchronous boundary, so do not assert against the former offline
  // placeholder merely because one event-loop turn has elapsed.
  for (let attempt = 0; attempt < 40
    && !current?.stateMap?.[selectedAgent]?.hasTranscriptSnapshot; attempt += 1) {
    await settle();
  }
  return { container, document: dom.window.document, storage: dom.window.localStorage, tracks, recorders, uploads, decisions, activity, cancelCalls, commandCalls, speechCalls, voiceStatusCalls, transcriptRequests, pointer, key, generations, transcripts,
    get controller() { return current; }, advance: (ms) => { clock += ms; },
    async start() { await pointer('pointerdown'); assert.equal(container.querySelector('.voice-recorder-button').getAttribute('aria-pressed'), 'true'); },
    async refresh() { await act(async () => current.refreshAgents()); await settle(); },
    async reload() { await act(async () => root.unmount()); root = createRoot(container); await render(); await settle(); },
    async switchAgent(id) { selectedAgent = id; await render(); await settle(); },
    async setReadOnly(value) { readOnly = Boolean(value); await render(); await settle(); },
    async setLiveCall(value) { liveCall = value; await render(); await settle(); },
    async unmount() { if (!unmounted) { await act(async () => root.unmount()); await settle(); unmounted = true; } },
    async click(button) { await act(async () => button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }))); await settle(); },
    async hide() { Object.defineProperty(dom.window.document, 'visibilityState', { configurable: true, value: 'hidden' }); await act(async () => dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'))); await settle(); },
    // Both recovery signals arrive before the page can do any work, exactly as
    // they do when a phone comes back from the lock screen onto a live network.
    async foreground() {
      Object.defineProperty(dom.window.document, 'visibilityState', { configurable: true, value: 'visible' });
      await act(async () => {
        dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
        dom.window.dispatchEvent(new dom.window.Event('online'));
      });
      await settle(); await settle();
    },
    async close() {
      if (!unmounted) await act(async () => root.unmount());
      unmounted = true; await settle(); dom.window.close();
      if (oldNow) Object.defineProperty(performance, 'now', oldNow); else delete performance.now;
      for (const [key, descriptor] of Object.entries(previous)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
      await fs.rm(attachmentDirectory, { recursive: true, force: true });
    },
  };
}

const pendingNativeVoice = {
  session_id: 'session-agent-a', context_generation: 1, offset: 1,
  messages: [{ role: 'user', message_ref: 'native-voice-message', request_id: 'request-native-voice',
    run_id: 'run-native-voice', session_id: 'session-agent-a', context_generation: 1,
    attachments: [{ attachment_id: 'att-native-voice', mime_type: 'audio/webm', semantic_role: 'voice_message' }],
    timestamp: '2026-10-06T01:00:00Z' }],
  requests: [{ request_id: 'request-native-voice', run_id: 'run-native-voice', session_id: 'session-agent-a',
    context_generation: 1, state: 'running' }],
};
const nativeVoiceConfirmation = { ok: true, accepted: false, confirmation_required: true,
  request_id: 'request-native-voice', run_id: 'run-native-voice',
  voice_confirmation: { version: 1, state: 'pending_confirmation', pending_id: 'voice-native-pending',
    transcript: 'Blue River 7', session_id: 'session-agent-a', context_generation: 1 } };

test('a fresh conversation restores pending native voice and confirms the existing running Run without another upload', async () => {
  const page = await environment({ initialTranscripts: { 'agent-a': pendingNativeVoice },
    voiceStatus: () => json(nativeVoiceConfirmation),
    decision: body => json({ ok: true, accepted: true, state: 'confirmed', request_id: 'request-native-voice',
      run_id: 'run-native-voice', session_id: body.session_id, context_generation: 1 }) });
  try {
    await settle();
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true, 'the native Run already exists before confirmation');
    assert.equal(page.container.querySelector('[data-message-key="native-voice-message"]'), null,
      'the transport-only voice message must not occupy a chat bubble');
    assert.equal(page.container.querySelector('.msg-attachment'), null,
      'voice_message audio must not be rendered as an ordinary attachment');
    assert.match(page.container.querySelector('.voice-confirmation')?.textContent || '', /Blue River 7/);
    assert.equal(Boolean(page.container.querySelector('.typing-indicator')), false,
      'an unconfirmed transcript must not raise the Agent thinking bubble');
    assert.equal(Boolean(page.container.querySelector('.chat-runtime-notice')), false,
      'nor a thinking line under the conversation');
    const confirm = page.container.querySelector('.voice-confirmation-actions button');
    assert.equal(confirm.disabled, false, 'waiting for Safe Voice must not disable its own confirmation');
    assert.equal(page.voiceStatusCalls[0].run_id, 'run-native-voice');
    assert.equal(page.voiceStatusCalls[0].session_context_generation, 1);
    await page.click(confirm);
    assert.equal(page.decisions.length, 1);
    assert.equal(page.decisions[0].pending_id, 'voice-native-pending');
    assert.equal(page.decisions[0].session_id, 'session-agent-a');
    assert.equal(page.uploads.length, 0, 'refresh and confirmation must never resend the audio');
    assert.equal(page.container.querySelector('.voice-confirmation'), null);
  } finally { await page.close(); }
});

test('confirming a pending native voice message shows the accepted speech without a reload', async () => {
  const transcript = {
    ...pendingNativeVoice,
    messages: pendingNativeVoice.messages.map(message => ({ ...message })),
  };
  const page = await environment({ initialTranscripts: { 'agent-a': transcript },
    voiceStatus: () => json(nativeVoiceConfirmation),
    decision: body => {
      // Confirmation writes the accepted speech into the existing message row in place,
      // so the row keeps its ordinal and only a fresh snapshot returns the new text.
      transcript.messages[0] = { ...transcript.messages[0], text: 'Blue River 7' };
      return json({ ok: true, accepted: true, state: 'confirmed', request_id: 'request-native-voice',
        run_id: 'run-native-voice', session_id: body.session_id, context_generation: 1 });
    } });
  try {
    await settle();
    assert.equal(page.container.querySelector('[data-message-key="native-voice-message"]'), null,
      'the pending transport-only voice message has no bubble yet');
    const snapshots = () => page.transcriptRequests.filter((url) => !url.includes('/poll')).length;
    const before = snapshots();
    await page.click(page.container.querySelector('.voice-confirmation-actions button'));
    await settle();
    assert.ok(snapshots() > before,
      'confirmation must refresh the conversation snapshot instead of waiting for a later page load');
    const bubble = page.container.querySelector('[data-message-key="native-voice-message"]');
    assert.ok(bubble, 'the confirmed user message must appear in the conversation');
    assert.match(bubble.textContent, /Blue River 7/);
    assert.equal(Boolean(page.container.querySelector('.typing-indicator')), true,
      'the confirmed turn shows the Agent working again');
  } finally { await page.close(); }
});

test('a kept transcript leaves no trace of the voice Run the backend cancels', async () => {
  const transcript = { session_id: 'session-agent-a', context_generation: 1, offset: 1,
    messages: pendingNativeVoice.messages.map(message => ({ ...message })),
    requests: pendingNativeVoice.requests.map(request => ({ ...request })) };
  const page = await environment({ initialTranscripts: { 'agent-a': transcript },
    voiceStatus: () => json(nativeVoiceConfirmation),
    decision: body => {
      transcript.requests[0] = { ...transcript.requests[0], state: 'cancelled' };
      return json({ ok: true, accepted: false, state: 'draft',
        session_id: body.session_id, context_generation: body.session_context_generation });
    } });
  try {
    await settle();
    const keep = [...page.container.querySelectorAll('.voice-confirmation-actions button')]
      .find(button => button.textContent === getVoiceText('en').keepTranscript);
    assert.ok(keep);
    await page.click(keep);
    assert.match(page.container.querySelector('textarea').value, /Blue River 7/,
      'the words are back in the composer');
    await page.refresh();
    assert.equal(Boolean(page.container.querySelector('.chat-runtime-notice')), false,
      'a cancelled transcript-pending Run must not report a stopped generation');
    assert.equal(Boolean(page.container.querySelector('.voice-recorder-status')), false,
      'and nothing repeats "kept as a draft" under the composer');
  } finally { await page.close(); }
});

test('a voice status read completing after a Session switch cannot expose or send the former transcript', async () => {
  const pending = deferred();
  const page = await environment({ initialTranscripts: { 'agent-a': pendingNativeVoice },
    voiceStatus: () => pending.promise });
  try {
    await settle();
    assert.equal(page.voiceStatusCalls.length, 1);
    await page.switchAgent('agent-b');
    await act(async () => pending.resolve(json(nativeVoiceConfirmation)));
    await settle();
    assert.equal(page.container.querySelector('.voice-confirmation'), null);
    assert.equal(page.container.textContent.includes('Blue River 7'), false);
    assert.equal(page.decisions.length, 0);
    assert.equal(page.uploads.length, 0);
  } finally { await page.close(); }
});

test('a slow transcription keeps the Agent quiet until its row lands and the person confirms', async () => {
  let row = null;
  const page = await environment({ initialTranscripts: { 'agent-a': { session_id: 'session-agent-a',
    context_generation: 1, offset: 0, messages: [], requests: [] } },
    upload: () => json({ ok: true, accepted: true, request_id: 'request-slow-transcript',
      run_id: 'run-slow-transcript', session_id: 'session-agent-a', context_generation: 1,
      transcription_pending: true }, 202),
    voiceStatus: () => json({ ok: true, accepted: false, confirmation_required: true,
      request_id: 'request-slow-transcript', run_id: 'run-slow-transcript',
      voice_confirmation: { version: 1, state: 'pending_confirmation', pending_id: 'voice-slow-pending',
        transcript: 'Blue River 7', session_id: 'session-agent-a', context_generation: 1 } }),
    decision: body => {
      if (row) row.content = 'Blue River 7';
      return json({ ok: true, accepted: true, state: 'confirmed', request_id: 'request-slow-transcript',
        run_id: 'run-slow-transcript', session_id: body.session_id, context_generation: 1 });
    } });
  try {
    await page.start(); page.advance(700); await page.pointer('pointerup');
    assert.equal(page.uploads.length, 1, 'the recording uploads straight away');
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true,
      'the transcript-pending 202 already registers the Run');
    assert.equal(page.controller.stateMap['agent-a'].messages.length, 0,
      'the transcript row has not been written yet');
    assert.equal(Boolean(page.container.querySelector('.typing-indicator')), false,
      'a Run whose transcript is still being written raises no thinking bubble');
    assert.equal(Boolean(page.container.querySelector('.chat-runtime-notice')), false,
      'nor a thinking line under the conversation');

    row = { role: 'user', message_ref: 'slow-voice-message', request_id: 'request-slow-transcript',
      run_id: 'run-slow-transcript', session_id: 'session-agent-a', context_generation: 1,
      attachments: [{ attachment_id: 'att-slow-voice', mime_type: 'audio/webm', semantic_role: 'voice_message' }],
      timestamp: '2026-12-08T09:00:00Z' };
    page.transcripts['agent-a'] = { session_id: 'session-agent-a', context_generation: 1, offset: 1,
      messages: [row],
      requests: [{ request_id: 'request-slow-transcript', run_id: 'run-slow-transcript',
        session_id: 'session-agent-a', context_generation: 1, state: 'running' }] };
    await page.refresh();
    assert.equal(Boolean(page.container.querySelector('.typing-indicator')), false,
      'the synced transport-only row still keeps the Agent quiet');
    const confirm = page.container.querySelector('.voice-confirmation-actions button');
    assert.ok(confirm, 'the confirmation is offered once its row exists');
    await page.click(confirm);
    assert.equal(page.decisions.length, 1);
    assert.equal(page.decisions[0].pending_id, 'voice-slow-pending');
    assert.equal(page.uploads.length, 1, 'confirming never resends the audio');
    assert.equal(Boolean(page.container.querySelector('.typing-indicator')), true,
      'after the person confirms the Agent is working again');
  } finally { await page.close(); }
});

test('a typed turn sent while the first recording is still transcribing shows the Agent thinking', async () => {
  const page = await environment({ initialTranscripts: { 'agent-a': { session_id: 'session-agent-a',
    context_generation: 1, offset: 0, messages: [], requests: [] } },
    upload: (request) => (request.body.get('text')
      ? json({ ok: true, accepted: true, request_id: 'request-typed-follow-up',
        run_id: 'run-typed-follow-up', session_id: 'session-agent-a', context_generation: 1 }, 202)
      : json({ ok: true, accepted: true, request_id: 'request-still-transcribing',
        run_id: 'run-still-transcribing', session_id: 'session-agent-a', context_generation: 1,
        transcription_pending: true }, 202)),
    voiceStatus: () => json({ ok: true, accepted: false, confirmation_required: true,
      request_id: 'request-still-transcribing', run_id: 'run-still-transcribing',
      voice_confirmation: { version: 1, state: 'pending_confirmation', pending_id: 'voice-still-pending',
        transcript: 'Blue River 7', session_id: 'session-agent-a', context_generation: 1 } }) });
  try {
    await page.start(); page.advance(700); await page.pointer('pointerup');
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true,
      'the transcript-pending 202 registers the voice Run');
    assert.equal(Boolean(page.container.querySelector('.typing-indicator')), false,
      'a Run whose transcript is still being written raises no thinking bubble');

    await act(async () => page.controller.sendMessage(page.controller.agents[0], 'typed follow-up', []));
    const state = page.controller.stateMap['agent-a'];
    assert.equal(state.activeRequestId, 'request-typed-follow-up',
      'the accepted typed turn is now the Run the conversation waits on');
    assert.equal(state.requestPresentations['request-still-transcribing'].voiceTranscriptionPending, true,
      'the first voice Run is still transcribing');
    assert.equal(Boolean(page.container.querySelector('.typing-indicator')), true,
      'the superseded voice Run must not hide the typed turn thinking bubble');
  } finally { await page.close(); }
});

test('the cancelled typed turn briefly shows its stopped notice while a voice Run is still transcribing', async () => {
  const page = await environment({ initialTranscripts: { 'agent-a': { session_id: 'session-agent-a',
    context_generation: 1, offset: 0, messages: [], requests: [] } },
    upload: (request) => (request.body.get('text')
      ? json({ ok: true, accepted: true, request_id: 'request-typed-follow-up',
        run_id: 'run-typed-follow-up', session_id: 'session-agent-a', context_generation: 1 }, 202)
      : json({ ok: true, accepted: true, request_id: 'request-still-transcribing',
        run_id: 'run-still-transcribing', session_id: 'session-agent-a', context_generation: 1,
        transcription_pending: true }, 202)),
    voiceStatus: () => json({ ok: true, accepted: false, confirmation_required: true,
      request_id: 'request-still-transcribing', run_id: 'run-still-transcribing',
      voice_confirmation: { version: 1, state: 'pending_confirmation', pending_id: 'voice-still-pending',
        transcript: 'Blue River 7', session_id: 'session-agent-a', context_generation: 1 } }) });
  try {
    await page.start(); page.advance(700); await page.pointer('pointerup');
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true,
      'the transcript-pending 202 registers the voice Run');

    await act(async () => page.controller.sendMessage(page.controller.agents[0], 'typed follow-up', []));
    assert.equal(page.controller.stateMap['agent-a'].activeRequestId, 'request-typed-follow-up',
      'the accepted typed turn is the Run the conversation waits on');

    // The session syncs that typed Run's real cancellation: activeRequestId clears
    // while latestRequestId still points at it, and the first recording is still
    // transcribing on an earlier Run.
    page.transcripts['agent-a'] = { session_id: 'session-agent-a', context_generation: 1, offset: 1,
      messages: [{ role: 'user', message_ref: 'typed-message', request_id: 'request-typed-follow-up',
        run_id: 'run-typed-follow-up', session_id: 'session-agent-a', context_generation: 1,
        content: 'typed follow-up', attachments: [], timestamp: '2026-12-08T10:00:00Z' }],
      requests: [
        { request_id: 'request-still-transcribing', run_id: 'run-still-transcribing',
          session_id: 'session-agent-a', context_generation: 1, state: 'running' },
        { request_id: 'request-typed-follow-up', run_id: 'run-typed-follow-up',
          session_id: 'session-agent-a', context_generation: 1, state: 'cancelled' },
      ] };
    await page.refresh();
    const state = page.controller.stateMap['agent-a'];
    assert.equal(state.latestRequestId, 'request-typed-follow-up',
      'the cancelled typed turn is still the newest request');
    assert.equal(Boolean(state.activeRequestId), false, 'nothing is running any more');
    assert.equal(state.requestPresentations['request-still-transcribing'].voiceTranscriptionPending, true,
      'the older voice Run is still transcribing');
    const notice = page.container.querySelector('.chat-runtime-notice');
    assert.equal(Boolean(notice), true,
      'the cancelled typed turn reports that generation stopped');
    assert.match(notice.textContent, /Generation stopped\./);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 3150)); });
    assert.equal(page.container.querySelector('.chat-runtime-notice'), null);
  } finally { await page.close(); }
});

test('a voice row the session syncs with its text opens the Agent without a local confirmation', async () => {
  const page = await environment({ initialTranscripts: { 'agent-a': { session_id: 'session-agent-a',
    context_generation: 1, offset: 0, messages: [], requests: [] } },
    upload: () => json({ ok: true, accepted: true, request_id: 'request-other-tab',
      run_id: 'run-other-tab', session_id: 'session-agent-a', context_generation: 1,
      transcription_pending: true }, 202),
    voiceStatus: () => json({ ok: true, accepted: false, confirmation_required: true,
      request_id: 'request-other-tab', run_id: 'run-other-tab',
      voice_confirmation: { version: 1, state: 'pending_confirmation', pending_id: 'voice-other-tab',
        transcript: 'Blue River 7', session_id: 'session-agent-a', context_generation: 1 } }) });
  try {
    await page.start(); page.advance(700); await page.pointer('pointerup');
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true,
      'the transcript-pending 202 registers the Run here too');
    assert.equal(Boolean(page.container.querySelector('.typing-indicator')), false,
      'a Run whose transcription is still pending raises no thinking bubble');

    // The person confirmed on another device: the session publishes that Run's row
    // with its text, and this page receives it through the normal transcript sync.
    page.transcripts['agent-a'] = { session_id: 'session-agent-a', context_generation: 1, offset: 1,
      messages: [{ role: 'user', message_ref: 'other-tab-voice-message', request_id: 'request-other-tab',
        run_id: 'run-other-tab', session_id: 'session-agent-a', context_generation: 1,
        content: 'Blue River 7',
        attachments: [{ attachment_id: 'att-other-tab', mime_type: 'audio/webm', semantic_role: 'voice_message' }],
        timestamp: '2026-12-08T09:00:00Z' }],
      requests: [{ request_id: 'request-other-tab', run_id: 'run-other-tab', session_id: 'session-agent-a',
        context_generation: 1, state: 'running' }] };
    await page.refresh();
    assert.equal(page.decisions.length, 0, 'this page never answered the confirmation');
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true, 'the Run is still working');
    assert.equal(Boolean(page.container.querySelector('.typing-indicator')), true,
      'the synced sent text proves the message went out, so the Agent shows its thinking bubble');
  } finally { await page.close(); }
});

test('the real conversation retains an owner-defined failure after refresh, view changes and a fresh mount', async () => {
  const requestId = 'request-durable-error';
  const runId = 'run-durable-error';
  const sessionId = 'session-agent-a';
  const publicFailure = { type: 'hashi.public-failure', version: 1, backend: 'her-v3',
    retry_action: 'verify_results', error_code: 'PROVIDER_CONNECTION_FAILED',
    side_effects_possible: true, error_retryable: false,
    text: 'Backend error (her-v3). Nine writes are confirmed. Check the remaining actions; do not replay.',
    effects: { confirmed_write_count: 9, no_change_count: 2, unverified_action_count: 23 } };
  const frontendFeed = { ok: true, connector_id: 'backend_api', endpoint_id: `ep_${'a'.repeat(24)}`,
    session_id: sessionId, durable_watermark: 4, ephemeral_watermark: 0, ephemeral_epoch: 1,
    has_more: false, durable_events: [{ type: 'hashi.frontend-event', version: 2,
      event_id: 'event-durable-error', sequence: 4, durability: 'durable', audience: 'user', visibility: 'public',
      session_id: sessionId, request_id: requestId, run_id: runId, interface_kind: 'display',
      semantic_kind: 'error', presentation_channel: 'error', error_code: publicFailure.error_code,
      public_failure: publicFailure, content_blocks: [{ type: 'text', text: publicFailure.text, format: 'plain' }],
      created_at: '2026-10-06T02:00:00Z' }], ephemeral_events: [] };
  const failedTranscript = { session_id: sessionId, context_generation: 1, messages: [], requests: [{
    request_id: requestId, run_id: runId, session_id: sessionId, context_generation: 1, state: 'failed',
    started_at: '2026-10-06T01:59:00Z', completed_at: '2026-10-06T02:00:00Z',
  }] };
  for (const restored of [false, true]) {
    const page = await environment({ frontendFeed, upload: () => json({ ok: true, accepted: true,
      request_id: requestId, run_id: runId, session_id: sessionId, context_generation: 1 }) });
    const waitForFeed = () => act(async () => new Promise(resolve => setTimeout(resolve, 420)));
    const assertFailure = () => {
      assert.equal(page.container.querySelectorAll('.msg.activity.error').length, 1);
      assert.match(page.container.querySelector('.msg.activity.error').textContent, /Nine writes are confirmed/);
      assert.doesNotMatch(page.container.textContent, /her-v2|try again|retry sending/i);
      assert.equal(page.controller.stateMap['agent-a'].requestPresentations[requestId].phase, 'failed');
      assert.equal(Boolean(page.controller.stateMap['agent-a'].isTyping), false);
      assert.equal(page.container.querySelector('.stop-chat-request'), null);
      assert.ok(!page.controller.stateMap['agent-a'].messages.some(message => message.kind === 'final'));
    };
    try {
      if (!restored) {
        await act(async () => page.controller.sendMessage(page.controller.agents[0], 'Owned failure canary', []));
        await waitForFeed();
      } else {
        page.transcripts['agent-a'] = failedTranscript;
        await page.refresh(); await waitForFeed();
      }
      assertFailure();
      page.transcripts['agent-a'] = failedTranscript;
      await page.refresh(); await waitForFeed(); assertFailure();
      await page.setReadOnly(true); assertFailure();
      await page.setReadOnly(false); assertFailure();
      await page.switchAgent('agent-b');
      assert.doesNotMatch(page.container.textContent, /Nine writes are confirmed/);
      await page.switchAgent('agent-a'); assertFailure();
    } finally { await page.close(); }
  }
});

test('More starts a wired product directly, reports busy, and only opens setup when it is unwired', async () => {
  const actions=[];
  const make=({available=true,busy=false}={})=>createCallLauncher({
    call:{enabled:available,route:{call_ready:available,busy},
      prepareMedia:options=>actions.push(['prepare',options]),startDirect:()=>actions.push('call-start')},
    phone:{capability:{available,protocol_version:'1.0'},canStart:available,startCall:()=>actions.push('phone-start')},
    translation:{capability:{available,protocol_version:'1.0'},canStart:available,startCall:()=>actions.push('translation-start')},
    onOpenSetup:(entry,agent)=>actions.push(['settings',entry,agent]),
    onOpenTranslation:()=>actions.push('translation-direction'),activeAgentId:'agent-a',
  });
  const page=await environment({variant:'simple',liveCall:make()});
  const labels=['Start voice call','Start simultaneous interpretation','Start video call'];
  const menuButton=label=>{
    const matches=[...page.document.querySelectorAll('.chat-attachment-menu [role="menuitem"]')]
      .filter(button=>button.textContent.trim()===label);
    assert.equal(matches.length,1,`one accessible ${label} action`);
    return matches[0];
  };
  // Clicks all three entries from the More menu, one at a time.
  const openEntries=async()=>{
    for(const label of labels){
      await page.click(page.container.querySelector('.attach-btn'));
      const button=menuButton(label);
      assert.equal(button.disabled,false,`${label} must stay reachable`);
      await page.click(button);
      assert.equal(page.document.querySelector('.chat-attachment-menu'),null,'selection closes the menu');
    }
  };
  try{
    assert.equal(page.container.querySelector('.simple-call-entries'),null);
    // Wired and idle: each entry starts its own product; no setup panel appears.
    await openEntries();
    assert.deepEqual(actions.splice(0),[
      'phone-start','translation-direction',['prepare',{camera:true}],'call-start',
    ],'a wired entrance starts its product directly instead of opening its setup panel');
    assert.equal(page.tracks.length,0,'starting from the menu still never requests a microphone');
    assert.equal(page.recorders.length,0);
    assert.equal(page.uploads.length,0,'starting from the menu never creates chat/voice requests');
    // Unwired: the setup panel is the fallback and nothing starts.
    for(const state of [{available:false}]){
      const launcher=make(state);
      await page.setLiveCall(launcher);
      await openEntries();
      assert.deepEqual(actions.splice(0),[
        ['settings','phone','agent-a'],['settings','translate','agent-a'],['settings','call','agent-a'],
      ],'an unwired entrance opens its own setup panel');
      assert.equal(await launcher.startCall(),false);
      assert.equal(await launcher.startDirectCall(),false);
      assert.equal(await launcher.startTranslation(),false);
      assert.equal(launcher.openTranslation(),false);
      assert.deepEqual(actions,[],'the actual startup gate still blocks calls and media');
    }
    // Wired but busy: the entrance keeps its start protection and reports busy;
    // setup is reserved for services that are not wired at all.
    {
      const launcher=make({busy:true});
      await page.setLiveCall(launcher);
      await openEntries();
      assert.deepEqual(actions.splice(0),[],
        'a busy wired entrance never opens setup and starts nothing');
      // The menu that carried the entry is already gone; the refusal the header
      // would show has to be visible on the composer it was launched from.
      const note=page.container.querySelector('.chat-call-entry-note');
      assert.ok(note,'a busy wired entrance reports why nothing started, after its menu closed');
      assert.equal(note.getAttribute('role'),'status');
      assert.equal(note.textContent.trim(),
        'Another call or recording is using audio. Finish it, then start again.',
        'the composer notice reuses the header wording');
      assert.equal(page.document.querySelector('.chat-attachment-menu'),null,
        'the notice does not reopen the menu it came from');
      assert.equal(await launcher.startCall(),false);
      assert.equal(await launcher.startDirectCall(),false);
      assert.equal(await launcher.startTranslation(),false);
      assert.equal(launcher.openTranslation(),false);
      assert.deepEqual(actions,[],'the actual startup gate still blocks calls and media');
      // A later attempt that is not refused clears the stale refusal.
      await page.setLiveCall(make());
      await openEntries();
      assert.equal(page.container.querySelector('.chat-call-entry-note'),null,
        'a fresh attempt replaces the previous refusal instead of stacking it');
      actions.splice(0);
    }
  }finally{await page.close();}
});

test('runtime selectors preserve FC backend, provider routing, model and effort identifiers', async () => {
  const model = 'Model.Exact/V1';
  const provider = 'Provider.Exact/V2';
  const efforts = ['off', 'high', 'max', 'Reasoning.Custom-V1'];
  const page = await environment({
    agents: [{
      id: 'agent-a',
      name: 'agent-a',
      display_name: 'agent-a',
      online: true,
      is_active: true,
      type: 'flex',
      active_backend: 'her-v3',
      model,
      provider,
      // Existing-Agent choices are the PAO-projected grants, not creation catalogue options.
      allowed_backends: [{ engine: 'her-v3', provider, model, providers: {
        [provider]: { available: true, models: [model], model_efforts: { [model]: efforts } },
      } }],
    }],
    sessions: {
      'agent-a': { engine: 'her-v3', provider, model, effort: 'high' },
    },
    backendCatalogue: {
      backends: {
        'her-v3': {
          models: [],
          efforts: [],
          providers: {
            [provider]: {
              available: true,
              models: [model],
              model_efforts: { [model]: efforts },
            },
          },
        },
      },
    },
  });
  try {
    await page.refresh();
    const runtimeSelects = [...page.container.querySelectorAll('.runtime-control select')];
    assert.equal(runtimeSelects[0]?.selectedOptions[0]?.textContent, 'her-v3');
    const modelChoices = [...page.container.querySelectorAll('.runtime-control select option')]
      .map(option => ({label:option.textContent,choice:decodeModelChoice(option.value)}))
      .filter(item => item.choice?.model === model);
    assert.equal(modelChoices.length,1);
    assert.deepEqual(modelChoices[0].choice,{engine:'her-v3',provider,model});
    assert.ok(modelChoices[0].label.includes(model));
    const effortLabels = [...page.container.querySelectorAll('.effort-select option')]
      .map(option => option.textContent);
    assert.deepEqual(effortLabels, efforts);
  } finally {
    await page.close();
  }
});

test('Workbench /say stays local and renders a playable voice reply', async () => {
  const page = await environment();
  try {
    exposeVoiceReplyLayout(page);
    page.transcripts['agent-a'] = {
      messages: [{ role: 'assistant', text: 'Read this answer', message_ref: 'answer-for-say',
        session_id: 'session-agent-a', context_generation: 1, timestamp: '2026-09-14T04:00:00.000Z' }],
      offset: 1,
    };
    await page.refresh();
    await act(async () => page.controller.sendMessage(page.controller.agents[0], '/say', []));
    await settle();
    assert.equal(page.uploads.length, 0, '/say was not enqueued as chat');
    assert.deepEqual(page.speechCalls, [{
      agentId: 'agent-a', text: 'Read this answer', reason: 'say', source_language: 'en',
      delivery: 'job', progressive: true, persist:true,connection_id:'connection-a',
      source:{session_id:'session-agent-a',context_generation:1,message_key:'answer-for-say'},
    }]);
    const player = page.container.querySelector('audio.msg-voice-player');
    assert.ok(player);
    assert.ok(page.container.querySelector('.reading-card'));
    assert.match(player.getAttribute('src'),/^blob:/u);
    let plays = 0;
    player.play = () => { plays++; return Promise.resolve(); };
    player.pause = () => {};
    player.load = () => {};
    await page.click(page.container.querySelector('.reading-card .voice-bubble-toggle'));
    assert.equal(plays, 1, 'the local speech player starts from the user gesture');
    assert.match(player.getAttribute('src'), /^blob:/u);
  } finally { await page.close(); }
});

test('temporary speech delivery is played by one owner, the reading dock', async () => {
  const page = await environment({ speechStorage: 'degraded' });
  try {
    exposeVoiceReplyLayout(page);
    page.transcripts['agent-a'] = {
      messages: [{ role: 'assistant', text: 'Read this answer', message_ref: 'answer-for-say',
        session_id: 'session-agent-a', context_generation: 1, timestamp: '2026-09-14T04:00:00.000Z' }],
      offset: 1,
    };
    await page.refresh();
    await act(async () => page.controller.sendMessage(page.controller.agents[0], '/say', []));
    await settle();
    assert.equal(page.speechCalls.length, 1, 'temporary delivery is still requested');
    const players = page.container.querySelectorAll('audio.msg-voice-player');
    assert.equal(players.length, 1, 'temporary audio must not create a second chat player');
    assert.ok(players[0].closest('[data-reading-line="say"]'), 'the reading dock owns the temporary stream');
    assert.equal(page.container.querySelector('[data-message-key^="workbench-speech"]'), null,
      'no duplicate chat speech message accompanies the dock player');
    assert.match(page.container.querySelector('.reading-notice')?.textContent || '', /not saved/u,
      'the dock reports that the audio was not saved');
  } finally { await page.close(); }
});

test('the attachment menu starts recording on the first selection and preserves the text draft', async () => {
  const page = await environment({ mobileComposer: true });
  try {
    const composer = page.container.querySelector('textarea');
    const propsKey = Object.keys(composer).find((key) => key.startsWith('__reactProps$'));
    await act(async () => composer[propsKey].onChange({ target: { value: 'Keep this draft' } }));
    await page.click(page.container.querySelector('.attach-btn'));
    const start = [...page.document.querySelectorAll('.chat-attachment-menu [role="menuitem"]')]
      .find(button => button.textContent.includes('Start recording'));
    assert.ok(start);
    assert.equal(start.disabled, false);
    await page.click(start);
    assert.equal(page.recorders.length, 1);
    assert.equal(page.recorders[0].state, 'recording');
    assert.equal(composer.value, 'Keep this draft');
    page.advance(700);
    const finish = [...page.container.querySelectorAll('.voice-recorder-status button')]
      .find(button => button.textContent === 'Send recording');
    assert.ok(finish);
    await page.click(finish);
    assert.equal(page.uploads.length, 1);
    assert.equal(composer.value, 'Keep this draft');
  } finally { await page.close(); }
});

// WebKit only honours the activation window of the task that dispatched the
// press or the click. These two cases reproduce that browser: the voice-context
// answer arrives in a later task, and a capture request issued after it is
// refused with NotAllowedError even though the site may record.
function activationGuardedPermission() {
  const state = { open: true };
  return {
    state,
    permission: (makeStream) => (state.open
      ? Promise.resolve(makeStream())
      : Promise.reject(Object.assign(new Error('The request is not allowed by the user agent'), { name: 'NotAllowedError', code: 0 }))),
    closeWindow() { setTimeout(() => { state.open = false; }, 0); },
    async replyInALaterTask(input, init, realFetch) {
      const response = await realFetch(input, init);
      if (String(input).includes('/api/chat/voice-context')) await new Promise(resolve => setTimeout(resolve, 0));
      return response;
    },
  };
}

test('holding the composer microphone records when only the press task may ask for capture', async () => {
  const guard = activationGuardedPermission();
  const page = await environment({ permission: guard.permission });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => guard.replyInALaterTask(input, init, realFetch);
  try {
    guard.closeWindow();
    await page.pointer('pointerdown');
    assert.equal(page.container.querySelector('.voice-recorder-button').getAttribute('aria-pressed'), 'true');
    assert.equal(page.recorders.length, 1, 'the click itself opens the microphone');
    assert.equal(page.recorders[0].state, 'recording');
    page.advance(700);
    await page.pointer('pointerup');
    assert.equal(page.uploads.length, 1);
  } finally { globalThis.fetch = realFetch; await page.close(); }
});

test('the attachment menu recording entry records when only the click task may ask for capture', async () => {
  const guard = activationGuardedPermission();
  const page = await environment({ mobileComposer: true, permission: guard.permission });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => guard.replyInALaterTask(input, init, realFetch);
  try {
    await page.click(page.container.querySelector('.attach-btn'));
    const start = [...page.document.querySelectorAll('.chat-attachment-menu [role="menuitem"]')]
      .find(button => button.textContent.includes('Start recording'));
    assert.ok(start);
    guard.closeWindow();
    await page.click(start);
    assert.equal(page.recorders.length, 1, 'the selection itself opens the microphone');
    assert.equal(page.recorders[0].state, 'recording');
    const notice = page.container.querySelector('.voice-recorder-status')?.textContent || '';
    assert.doesNotMatch(notice, /denied/u, 'a stale activation is not reported as a denial');
  } finally { globalThis.fetch = realFetch; await page.close(); }
});

test('a conversation that stops supporting voice disables both entries and keeps that reason', async () => {
  let audioSupported = true;
  let captures = 0;
  const page = await environment({
    mobileComposer: true,
    voiceContext: () => audioSupported,
    // The browser refuses this attempt. That is exactly the case where an
    // authoritative "this instance does not carry voice" used to be presented
    // as a permission problem the user could not fix.
    permission: () => {
      captures += 1;
      return Promise.reject(Object.assign(new Error('the request is not allowed'), { name: 'NotAllowedError', code: 0 }));
    },
  });
  try {
    const button = page.container.querySelector('.voice-recorder-button');
    assert.equal(button.disabled, false, 'the initial probe enables the composer microphone');
    audioSupported = false; // same connection, same session: the remote stops carrying voice
    await page.pointer('pointerdown');
    const notice = page.container.querySelector('.voice-recorder-status')?.textContent || '';
    assert.match(notice, /Recording is not enabled for this HASHI instance/u,
      'the instance reason is shown, not a browser refusal');
    assert.doesNotMatch(notice, /Microphone access was denied|did not allow this microphone request/u,
      'a browser refusal cannot be presented as the reason');
    await page.click(page.container.querySelector('.voice-recorder-status .notice-dismiss'));
    assert.equal(page.container.querySelector('.voice-recorder-status'), null);
    assert.equal(captures, 1, 'only the press that discovered the change asked for capture');
    assert.equal(page.recorders.length, 0);
    assert.equal(button.disabled, true, 'the composer entry stops offering voice at once');
    await page.click(page.container.querySelector('.attach-btn'));
    const start = [...page.document.querySelectorAll('.chat-attachment-menu [role="menuitem"]')]
      .find(item => item.textContent.includes('Start recording'));
    assert.ok(start);
    assert.equal(start.disabled, true, 'the attachment entry is disabled as well');
    await page.click(start);
    assert.equal(captures, 1, 'neither entry opens the microphone again once the capability is known');
  } finally { await page.close(); }
});

test('a conversation that stops supporting voice offers both entries again once the instance recovers', async () => {
  let audioSupported = true;
  let queries = 0;
  const page = await environment({
    mobileComposer: true,
    voiceContext: () => { queries += 1; return audioSupported; },
  });
  try {
    const button = page.container.querySelector('.voice-recorder-button');
    assert.equal(button.disabled, false, 'the initial probe enables the composer microphone');
    const startEntry = () => [...page.document.querySelectorAll('.chat-attachment-menu [role="menuitem"]')]
      .find(item => item.textContent.includes('Start recording'));
    audioSupported = false; // same connection, same session: the instance stops carrying voice
    await page.pointer('pointerdown');
    assert.equal(button.disabled, true, 'the refusal disables the composer entry');
    assert.equal(page.recorders.length, 0);
    await page.click(page.container.querySelector('.attach-btn'));
    assert.equal(startEntry()?.disabled, true, 'the attachment entry is disabled too');
    // The same instance answers again on the same connection and session, and
    // the page comes back to the foreground on a live network.
    audioSupported = true;
    const before = queries;
    await page.hide();
    await page.foreground();
    assert.ok(queries > before, 'a foreground or network recovery re-checks the voice capability');
    assert.equal(button.disabled, false, 'the composer entry offers voice again');
    assert.equal(page.container.querySelector('.voice-recorder-status'), null,
      'the instance reason from before the recovery does not stay on screen');
    const start = startEntry();
    assert.equal(start?.disabled, false, 'the attachment entry is enabled again');
    await page.click(start);
    assert.equal(page.recorders.length, 1, 'the recovered entry records again');
    assert.equal(page.recorders[0].state, 'recording');
  } finally { await page.close(); }
});

test('one temporary failure during a recovery check retries by itself and enables both entries again', async () => {
  let queries = 0, failures = 0;
  const page = await environment({
    mobileComposer: true,
    voiceContext: () => {
      queries += 1;
      // The instance is up, but its voice backend is not ready yet: the server
      // answers 503 until the next attempt can succeed.
      if (failures > 0) { failures -= 1; return json({ ok: false, error_code: 'voice_transcription_unavailable' }, 503); }
      return true;
    },
  });
  try {
    const button = page.container.querySelector('.voice-recorder-button');
    const startEntry = () => [...page.document.querySelectorAll('.chat-attachment-menu [role="menuitem"]')]
      .find(item => item.textContent.includes('Start recording'));
    assert.equal(button.disabled, false, 'the initial probe enables the composer microphone');
    // The first check already succeeded, then the page comes back and the
    // instance answers that one look with a temporary failure.
    const beforeRecovery = queries;
    failures = 1;
    await page.hide();
    await page.foreground();
    const afterRecovery = queries;
    assert.ok(afterRecovery > beforeRecovery, 'the recovery signal asks the instance again');
    assert.equal(button.disabled, true, 'a failed check does not claim voice works');
    // The first retry is due after one second of backoff. A probe that already
    // settled must not swallow it, or the entries stay dead until the user
    // happens to restore the page a second time.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1250)); });
    await settle();
    assert.ok(queries > afterRecovery, 'the scheduled retry asks again even though the first check settled');
    assert.equal(button.disabled, false, 'the composer entry offers voice again after one transient failure');
    await page.click(page.container.querySelector('.attach-btn'));
    const start = startEntry();
    assert.equal(start?.disabled, false, 'the attachment entry is usable again too');
    // A successful answer ends the retries instead of turning recovery into polling.
    const afterSuccess = queries;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1250)); });
    await settle();
    assert.equal(queries, afterSuccess, 'a successful check schedules no further query');
    await page.click(start);
    assert.equal(page.recorders.length, 1, 'the recovered entry records again');
    assert.equal(page.recorders[0].state, 'recording');
  } finally { await page.close(); }
});

function exposeVoiceReplyLayout(page) {
  const view = page.document.defaultView;
  const prototype = view.HTMLElement.prototype;
  const original = prototype.getClientRects;
  // JSDOM has no layout. Give the connected voice slot a box so the actual
  // ReadingDock can place its portal in the same message as a browser.
  prototype.getClientRects = function () {
    if (this.matches('[data-reading-line]') && this.isConnected && !this.closest('[hidden]')) {
      return [new view.DOMRect(0, 0, 200, 44)];
    }
    return original.call(this);
  };
}

function assertInlineVoiceReply(page) {
  const players = page.container.querySelectorAll('audio.msg-voice-player');
  assert.equal(players.length, 1, 'one player owns the reply');
  const [audio] = players;
  assert.equal(audio.closest('.msg.assistant')?.dataset.messageKey, 'voice-final');
  const bubble = audio.closest('[data-reading-line="voice_reply"] .voice-bubble');
  assert.ok(bubble, 'the matching final reply contains the voice bubble');
  assert.match(audio.getAttribute('src'), /^blob:/u);
  assert.equal(audio.controls, false, 'the bubble has one set of playback controls');
  assert.equal(bubble.querySelector('.voice-bubble-transcript')?.hidden, false);
  assert.equal(bubble.querySelector('.reading-actions'), null);
}

test('a Workbench voice request presents its matching final reply as local audio', async () => {
  const page = await environment();
  try {
    exposeVoiceReplyLayout(page);
    await page.start();
    page.advance(700);
    await page.pointer('pointerup');
    page.transcripts['agent-a'] = {
      messages: [{ role: 'assistant', text: 'Voice-origin answer', message_ref: 'voice-final',
        request_id: 'request-voice', session_id: 'session-agent-a', context_generation: 1,
        kind: 'final', channel: 'final', timestamp: '2026-09-14T04:01:00.000Z' }],
      offset: 1,
      requests: [{ request_id: 'request-voice', run_id: 'run-voice', session_id: 'session-agent-a',
        context_generation: 1, state: 'completed' }],
    };
    await page.refresh();
    await settle();
    assert.deepEqual(page.speechCalls, [{
      agentId: 'agent-a', text: 'Voice-origin answer', reason: 'voice_reply', source_language: 'en',
      delivery: 'job', progressive: true,persist:true,connection_id:'connection-a',
      source:{session_id:'session-agent-a',context_generation:1,message_key:'voice-final'},
    }]);
    assertInlineVoiceReply(page);
    await page.refresh();
    await settle();
    assert.equal(page.speechCalls.length, 1, 'refreshing the same final reply does not synthesize it again');
    assertInlineVoiceReply(page);
  } finally { await page.close(); }
});

test('a reply delivered as MP3 plays through the same single-line bar', async () => {
  const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(4800, 0x20)]);
  const page = await environment({ speechAudio: mp3, speechMetadata: { media_type: 'audio/mpeg' } });
  try {
    exposeVoiceReplyLayout(page);
    await page.start();
    page.advance(700);
    await page.pointer('pointerup');
    page.transcripts['agent-a'] = {
      messages: [{ role: 'assistant', text: 'Voice-origin answer', message_ref: 'voice-final',
        request_id: 'request-voice', session_id: 'session-agent-a', context_generation: 1,
        kind: 'final', channel: 'final', timestamp: '2026-09-14T04:01:00.000Z' }],
      offset: 1,
      requests: [{ request_id: 'request-voice', run_id: 'run-voice', session_id: 'session-agent-a',
        context_generation: 1, state: 'completed' }],
    };
    await page.refresh();
    await settle();
    assert.deepEqual(page.speechCalls, [{
      agentId: 'agent-a', text: 'Voice-origin answer', reason: 'voice_reply', source_language: 'en',
      delivery: 'job', progressive: true,persist:true,connection_id:'connection-a',
      source:{session_id:'session-agent-a',context_generation:1,message_key:'voice-final'},
    }]);
    assertInlineVoiceReply(page);
    assert.equal(page.speechCalls.at(-1).persist, true);
  } finally { await page.close(); }
});

test('React composer pointer recording reaches the real Controller, keeps tail bytes and subscribes using the returned request ID', async () => {
  const page = await environment();
  try {
    assert.equal(page.recorders.length, 0);
    await page.start(); page.advance(700); await page.pointer('pointerup');
    assert.equal(page.uploads.length, 1);
    const form = page.uploads[0];
    assert.equal(form.get('media_type'), 'voice'); assert.equal(form.get('session_id'), 'session-agent-a');
    assert.equal(form.get('session_context_generation'), '1'); assert.equal(await form.get('files').text(), 'final-tail');
    assert.equal(page.controller.stateMap['agent-a'].activeRequestId, 'request-voice');
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true);
    assert.ok(page.container.querySelector('.stop-chat-request'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 380)); });
    assert.ok(page.activity.some(route => route.endsWith('/request-voice/activity')));
  } finally { await page.close(); }
});

test('Stop targets one Session Run and never stops the Agent when cancellation fails', async () => {
  const page = await environment({ cancel: () => json({ ok: false, error_code: 'route_not_found' }, 404) });
  try {
    page.transcripts['agent-a'] = {
      requests: [{ request_id: 'req-running', run_id: 'run-running',
        session_id: 'session-agent-a', context_generation: 1, state: 'running' }],
    };
    await page.refresh();
    const stop = page.container.querySelector('.stop-chat-request');
    assert.ok(stop);
    await page.click(stop);
    assert.deepEqual(page.cancelCalls, [{
      path: '/api/agents/agent-a/requests/req-running/cancel',
      body: { session_id: 'session-agent-a', run_id: 'run-running' },
    }]);
    assert.deepEqual(page.commandCalls, []);
    assert.match(page.container.textContent, /Could not stop this reply/);
    assert.equal(page.controller.stateMap['agent-a'].activeRequestId, 'req-running');
  } finally { await page.close(); }
});

test('Stop confirms only the selected reply after its Run is terminal', async () => {
  const page = await environment();
  try {
    page.transcripts['agent-a'] = {
      requests: [{ request_id: 'req-running', run_id: 'run-running',
        session_id: 'session-agent-a', context_generation: 1, state: 'running' }],
    };
    await page.refresh();
    await page.click(page.container.querySelector('.stop-chat-request'));
    assert.equal(page.cancelCalls.length, 1);
    assert.deepEqual(page.commandCalls, []);
    assert.match(page.container.textContent, /Generation stopped/);
    assert.equal(page.controller.stateMap['agent-a'].isTyping, false);
  } finally { await page.close(); }
});

test('Stop resolves the single running reply when queued replies also exist', async () => {
  const page = await environment();
  try {
    page.transcripts['agent-a'] = {
      requests: [
        { request_id: 'req-running', run_id: 'run-running',
          session_id: 'session-agent-a', context_generation: 1, state: 'running' },
        { request_id: 'req-queued', run_id: 'run-queued',
          session_id: 'session-agent-a', context_generation: 1, state: 'queued' },
      ],
    };
    await page.refresh();
    await act(async () => page.controller.cancelMessage(page.controller.agents[0], null));
    assert.deepEqual(page.cancelCalls, [{
      path: '/api/agents/agent-a/requests/req-running/cancel',
      body: { session_id: 'session-agent-a', run_id: 'run-running' },
    }]);
    assert.deepEqual(page.commandCalls, []);
  } finally { await page.close(); }
});

test('keyboard recording stays available when focus moves to the finish control', async () => {
  const page = await environment();
  try {
    await page.key('keydown', 'Enter');
    const button = page.container.querySelector('.voice-recorder-button');
    const propsKey = Object.keys(button).find((key) => key.startsWith('__reactProps$'));
    await act(async () => button[propsKey].onBlur());
    assert.equal(page.recorders[0].state, 'recording');
    page.advance(700);
    const finish = [...page.container.querySelectorAll('.voice-recorder-status button')]
      .find(item => item.textContent === 'Send recording');
    await page.click(finish);
    assert.equal(page.uploads.length, 1);
  } finally { await page.close(); }
});

test('React keyboard start/finish suppresses repeats and browser default clicks; Esc never sends and a second click does', async () => {
  const page = await environment();
  try {
        assert.equal((await page.key('keydown', ' ')).defaultPrevented, true);
    assert.equal(page.recorders.length, 1);
    await page.key('keydown', ' ', { repeat: true });
    assert.equal(page.recorders[0].state, 'recording'); assert.equal(page.uploads.length, 0);
    assert.equal((await page.key('keyup', ' ')).defaultPrevented, true);
    page.advance(700); await page.key('keydown', 'Escape');
    assert.equal(page.tracks[0].stopped, 1); assert.equal(page.uploads.length, 0);
    await page.start(); page.advance(700); await page.pointer('click');
    // A second click on the microphone finishes the recording and dispatches
    // it through the same chain the keyboard toggle uses.
    assert.equal(page.uploads.length, 1);
  } finally { await page.close(); }
});

test('React conversation change and context reset discard; page hiding keeps the audio without dispatch', async () => {
  const page = await environment();
  try {
    await page.start(); page.advance(700); await page.switchAgent('agent-b');
    assert.equal(page.uploads.length, 0); assert.equal(page.tracks[0].stopped, 1);
    await page.start(); page.advance(700); page.generations['agent-b'] = 2; await page.refresh();
    assert.equal(page.uploads.length, 0); assert.equal(page.tracks[1].stopped, 1);
    await page.start(); page.advance(700); await page.hide();
    assert.equal(page.uploads.length, 0); assert.equal(page.tracks[2].stopped, 1);
    // F25: hiding the tab ends capture without dispatching anything, and the
    // captured audio stays available instead of being deleted silently.
    assert.match(page.container.textContent, /Recording interrupted/);
    assert.ok([...page.container.querySelectorAll('.voice-recorder-status button')]
      .some(button => /Delete recording/i.test(button.textContent)));
  } finally { await page.close(); }
});

test('React known rejection retains the file with a plain retry; retry uses the same key and creates typing only after acceptance', async () => {
  const page = await environment({ upload: (_request, number) => number === 1
    ? json({ ok: false, accepted: false, error_code: 'voice_transcription_unavailable' }, 503)
    : json({ ok: true, request_id: 'request-voice' }) });
  try {
    await page.start(); page.advance(700); await page.pointer('pointerup');
    assert.equal(Boolean(page.controller.stateMap['agent-a'].isTyping), false);
    const ui = getVoiceText('en');
    assert.match(page.container.textContent, /Local voice transcription is unavailable/);
    const retry = [...page.container.querySelectorAll('.voice-recorder-status button')].find(button => button.textContent === ui.retry);
    assert.ok(retry); await page.click(retry);
    assert.equal(page.uploads.length, 2);
    assert.equal(page.uploads[0].get('idempotency_key'), page.uploads[1].get('idempotency_key'));
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true);
  } finally { await page.close(); }
});

test('React Safe Voice shows the transcript and creates a request only after confirmation', async () => {
  const page = await environment({ upload: () => json({ ok: true, accepted: false,
    confirmation_required: true, voice_confirmation: { version: 1, state: 'pending_confirmation',
      pending_id: 'voice-react-confirm', transcript: 'Please review these words.',
      session_id: 'session-agent-a', context_generation: 1, expires_at: '2026-09-13T14:00:00Z' } }) });
  try {
    await page.start(); page.advance(700); await page.pointer('pointerup');
    assert.equal(Boolean(page.controller.stateMap['agent-a'].isTyping), false);
    assert.match(page.container.textContent, /Review voice transcript/);
    assert.match(page.container.textContent, /Please review these words/);
    const ui = getVoiceText('en');
    const confirm = [...page.container.querySelectorAll('.voice-confirmation-actions button')]
      .find(button => button.textContent === ui.confirmTranscript);
    assert.ok(confirm); await page.click(confirm);
    assert.equal(page.decisions.length, 1);
    assert.equal(page.decisions[0].decision, 'confirm');
    assert.equal(page.decisions[0].pending_id, 'voice-react-confirm');
    assert.equal(page.controller.stateMap['agent-a'].activeRequestId, 'request-confirmed');
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true);
  } finally { await page.close(); }
});

test('React Safe Voice discard sends only the discard decision and never creates a request', async () => {
  const page = await environment({ upload: () => json({ ok: true, accepted: false,
    confirmation_required: true, voice_confirmation: { version: 1, state: 'pending_confirmation',
      pending_id: 'voice-react-discard', transcript: 'Do not submit these words.',
      session_id: 'session-agent-a', context_generation: 1, expires_at: '2026-09-13T14:00:00Z' } }) });
  try {
    await page.start(); page.advance(700); await page.pointer('pointerup');
    const ui = getVoiceText('en');
    const discard = [...page.container.querySelectorAll('.voice-confirmation-actions button')]
      .find(button => button.textContent === ui.discardTranscript);
    assert.ok(discard); await page.click(discard);
    assert.equal(page.decisions.length, 1);
    assert.equal(page.decisions[0].decision, 'discard');
    assert.equal(Boolean(page.controller.stateMap['agent-a'].isTyping), false);
    assert.equal(Boolean(page.controller.stateMap['agent-a'].activeRequestId), false);
    assert.equal(page.container.querySelector('.voice-recorder-status'), null, 'discard leaves no status row');
  } finally { await page.close(); }
});

test('Safe Voice keeps the transcript in the existing editable draft without sending it', async () => {
  const page = await environment({ initialTranscripts: { 'agent-a': pendingNativeVoice },
    voiceStatus: () => json(nativeVoiceConfirmation),
    decision: body => json({ ok: true, accepted: false, state: 'draft',
      session_id: body.session_id, context_generation: body.session_context_generation }) });
  try {
    await settle();
    const composer = page.container.querySelector('textarea');
    const propsKey = Object.keys(composer).find(key => key.startsWith('__reactProps$'));
    await act(async () => composer[propsKey].onChange({ target: { value: 'Existing draft' } }));
    const keep = [...page.container.querySelectorAll('.voice-confirmation-actions button')]
      .find(button => button.textContent === getVoiceText('en').keepTranscript);
    assert.ok(keep);
    await page.click(keep);
    assert.equal(page.decisions.length, 1);
    assert.equal(page.decisions[0].decision, 'keep');
    assert.equal(composer.value, 'Existing draft\nBlue River 7');
    assert.equal(page.uploads.length, 0, 'keeping a draft never sends text or audio');
    assert.equal(Boolean(page.container.querySelector('.voice-recorder-status')), false,
      'keeping a draft leaves no status line above the composer');
    assert.equal(Boolean(page.container.querySelector('.chat-runtime-notice')), false,
      'and no "generation stopped" line for a Run that was only ever a draft');
    assert.ok([...Array(page.storage.length)].some((_, i) =>
      page.storage.getItem(page.storage.key(i)) === 'Existing draft\nBlue River 7'));
    await page.switchAgent('agent-b');
    assert.equal(page.container.querySelector('textarea').value, '');
    await page.switchAgent('agent-a');
    const restored = page.container.querySelector('textarea');
    assert.equal(restored.value, 'Existing draft\nBlue River 7');
    const restoredProps = Object.keys(restored).find(key => key.startsWith('__reactProps$'));
    await act(async () => restored[restoredProps].onChange({ target: { value: 'Edited message' } }));
    await page.click(page.container.querySelector('button.send'));
    assert.equal(page.uploads.length, 1, 'only the later explicit Send submits text');
    assert.equal(page.uploads[0].get('text'), 'Edited message');
  } finally { await page.close(); }
});


test('offline Safe Voice keeps a local draft once and finishes the pending choice only after reconnecting', async () => {
  const agents = ['agent-a', 'agent-b'].map(id => ({ id, name: id, display_name: id, online: true, is_active: true, type: 'flex' }));
  const page = await environment({ agents, initialTranscripts: { 'agent-a': pendingNativeVoice },
    voiceStatus: () => json(nativeVoiceConfirmation),
    decision: body => json({ ok: true, accepted: false, state: 'draft',
      session_id: body.session_id, context_generation: body.session_context_generation }) });
  try {
    await settle();
    const composer = page.container.querySelector('textarea');
    const propsKey = Object.keys(composer).find(key => key.startsWith('__reactProps$'));
    await act(async () => composer[propsKey].onChange({ target: { value: 'Existing draft' } }));
    const picker = page.container.querySelector('input[type="file"]');
    const pickerProps = Object.keys(picker).find(key => key.startsWith('__reactProps$'));
    await act(async () => picker[pickerProps].onChange({
      target: { files: [new File(['existing attachment'], 'keep-existing.txt', { type: 'text/plain' })], value: '' },
    }));
    for (let i = 0; i < 20 && !page.container.querySelector('[data-testid="attachment-open"]'); i += 1) await settle();
    assert.equal(page.container.querySelector('[data-testid="attachment-open"]')?.getAttribute('aria-label'), 'keep-existing.txt');
    agents[0].online = false;
    await page.refresh();
    await page.setReadOnly(true);
    const button = label => [...page.container.querySelectorAll('.voice-confirmation-actions button')]
      .find(item => item.textContent === label);
    assert.match(page.container.querySelector('.voice-confirmation')?.textContent || '', /Blue River 7/);
    const keep = button(getVoiceText('en').keepTranscript);
    assert.ok(keep && !keep.disabled, 'offline Keep must remain usable');
    await page.click(keep);
    assert.equal(composer.value, 'Existing draft\nBlue River 7');
    assert.match(page.container.textContent, /reconnect.*(decision|choice)/i);
    assert.equal(page.decisions.length, 0, 'an offline keep must not claim a server decision');
    await page.click(button(getVoiceText('en').keepTranscript));
    assert.equal(composer.value, 'Existing draft\nBlue River 7', 'repeating Keep must not duplicate the transcript');
    assert.equal(page.uploads.length, 0, 'keeping must not send text or audio');
    await page.reload();
    assert.equal(page.container.querySelector('textarea').value, 'Existing draft\nBlue River 7');
    assert.equal(page.container.querySelector('[data-testid="attachment-open"]')?.getAttribute('aria-label'), 'keep-existing.txt');
    agents[0].online = true;
    await page.setReadOnly(false);
    await page.refresh();
    await page.click(button(getVoiceText('en').keepTranscript));
    assert.equal(page.decisions.length, 1);
    assert.equal(page.decisions[0].decision, 'keep');
    assert.equal(page.container.querySelector('textarea').value, 'Existing draft\nBlue River 7');
    assert.equal(page.container.querySelector('[data-testid="attachment-open"]')?.getAttribute('aria-label'), 'keep-existing.txt');
    await page.click(page.container.querySelector('button.send'));
    assert.equal(page.uploads.length, 1, 'only explicit Send creates a text submission');
    assert.equal(page.uploads[0].get('text'), 'Existing draft\nBlue River 7');
    assert.equal(JSON.parse(page.uploads[0].get('draft_attachment_ids')).length, 1);
  } finally { await page.close(); }
});

test('a freshly recorded Safe Voice transcript remains keepable when the Agent goes offline', async () => {
  const agents = ['agent-a', 'agent-b'].map(id => ({ id, name: id, display_name: id, online: true, is_active: true, type: 'flex' }));
  const page = await environment({ agents, upload: () => json({ ok: true, accepted: false,
    confirmation_required: true, voice_confirmation: { version: 1, state: 'pending_confirmation',
      pending_id: 'voice-offline-recording', transcript: 'Fresh transcript',
      session_id: 'session-agent-a', context_generation: 1, expires_at: '2026-09-13T14:00:00Z' } }),
    decision: body => json({ ok: true, accepted: false, state: 'draft',
      session_id: body.session_id, context_generation: body.session_context_generation }) });
  try {
    await page.start(); page.advance(700); await page.pointer('pointerup');
    assert.match(page.container.textContent, /Fresh transcript/);
    agents[0].online = false;
    await page.refresh(); await page.setReadOnly(true);
    const button = label => [...page.container.querySelectorAll('.voice-confirmation-actions button')]
      .find(item => item.textContent === label);
    assert.ok(button(getVoiceText('en').keepTranscript));
    await page.click(button(getVoiceText('en').keepTranscript));
    assert.equal(page.container.querySelector('textarea').value, 'Fresh transcript');
    assert.match(page.container.textContent, /reconnect.*(decision|choice)/i);
    assert.equal(page.uploads.length, 1, 'the original audio is not uploaded again');
    assert.equal(page.decisions.length, 0);
    await page.click(button(getVoiceText('en').keepTranscript));
    assert.equal(page.container.querySelector('textarea').value, 'Fresh transcript');
    agents[0].online = true;
    await page.setReadOnly(false); await page.refresh();
    await page.click(button(getVoiceText('en').keepTranscript));
    assert.equal(page.decisions.length, 1);
    assert.equal(page.decisions[0].decision, 'keep');
    assert.equal(page.uploads.length, 1);
  } finally { await page.close(); }
});

test('offline Safe Voice discard reports its unconfirmed outcome and can finish after reconnecting', async () => {
  const agents = ['agent-a', 'agent-b'].map(id => ({ id, name: id, display_name: id, online: true, is_active: true, type: 'flex' }));
  const page = await environment({ agents, initialTranscripts: { 'agent-a': pendingNativeVoice },
    voiceStatus: () => json(nativeVoiceConfirmation) });
  try {
    await settle();
    agents[0].online = false;
    await page.refresh();
    const button = label => [...page.container.querySelectorAll('.voice-confirmation-actions button')]
      .find(item => item.textContent === label);
    const discard = button(getVoiceText('en').discardTranscript);
    assert.ok(discard && !discard.disabled);
    await page.click(discard);
    assert.match(page.container.textContent, /reconnect.*(decision|choice)/i);
    assert.match(page.container.querySelector('.voice-confirmation')?.textContent || '', /Blue River 7/);
    assert.equal(page.decisions.length, 0);
    agents[0].online = true;
    await page.refresh();
    await page.click(button(getVoiceText('en').discardTranscript));
    assert.equal(page.decisions.length, 1);
    assert.equal(page.decisions[0].decision, 'discard');
    assert.equal(page.container.querySelector('.voice-confirmation'), null);
    assert.equal(page.uploads.length, 0);
  } finally { await page.close(); }
});

test('React late upload response after a connection change cannot populate the replacement conversation', async () => {
  const pending = deferred(); const page = await environment({ upload: () => pending.promise });
  try {
    await page.start(); page.advance(700); await page.pointer('pointerup');
    assert.equal(page.uploads.length, 1);
    await act(async () => page.controller.selectHashiConnection('connection-b')); await settle();
    await act(async () => pending.resolve(json({ ok: true, request_id: 'late-request' }))); await settle();
    assert.equal(page.controller.hashi.active_connection, 'connection-b');
    assert.notEqual(page.controller.stateMap['agent-a'].activeRequestId, 'late-request');
    assert.equal(Boolean(page.controller.stateMap['agent-a'].isTyping), false);
  } finally { await page.close(); }
});

test('a retained recording can be retried and queued while a later text request is running', async () => {
  const page = await environment({ upload: (_request, number) => number === 1
    ? json({ ok: false, accepted: false, error_code: 'voice_transcription_unavailable' }, 503)
    : json({ ok: true, request_id: `request-voice-${number}` }) });
  try {
    await page.start(); page.advance(700); await page.pointer('pointerup');
    await act(async () => page.controller.sendMessage(page.controller.agents[0], 'ordinary text', [])); await settle();
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true);
    const ui = getVoiceText('en');
    const retry = [...page.container.querySelectorAll('.voice-recorder-status button')].find(button => button.textContent === ui.retry);
    assert.ok(retry);
    // A running request never made a kept recording unsendable; the chat
    // endpoint queues this turn the same way it queues text.
    assert.equal(retry.disabled, false, 'a running request must not block a retained recording');
    await page.click(retry);
    assert.equal(page.uploads.length, 3);
    assert.ok(page.uploads[2].get('files'));
  } finally { await page.close(); }
});

test('the microphone stays available while the Agent is working and queues the spoken turn', async () => {
  const page = await environment({ upload: (_request, number) => json({ ok: true, request_id: `request-busy-${number}` }) });
  try {
    await act(async () => page.controller.sendMessage(page.controller.agents[0], 'first running turn', [])); await settle();
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true);
    const mic = page.container.querySelector('.voice-recorder-button');
    assert.ok(mic, 'a running Agent must not remove the voice entry point');
    assert.equal(mic.disabled, false);
    await page.start(); page.advance(700); await page.pointer('pointerup');
    assert.equal(page.uploads.length, 2);
    assert.ok(page.uploads[1].get('files'));
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true);
  } finally { await page.close(); }
});

test('a recording started while the Agent was idle survives the Agent starting to work', async () => {
  const page = await environment({ upload: (_request, number) => json({ ok: true, request_id: `request-live-${number}` }) });
  try {
    await page.start();
    await act(async () => page.controller.sendMessage(page.controller.agents[0], 'turn that starts working', [])); await settle();
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true);
    assert.equal(page.container.querySelector('.voice-recorder-button').getAttribute('aria-pressed'), 'true');
    page.advance(700); await page.pointer('pointerup');
    assert.equal(page.uploads.length, 2);
    assert.ok(page.uploads[1].get('files'));
    assert.doesNotMatch(page.container.textContent, /Recording interrupted/);
  } finally { await page.close(); }
});

test('the simple panel keeps a stop entry while the Agent is working', async () => {
  const cancelled = [];
  const page = await environment({
    variant: 'simple',
    onCancel: (agent, requestId) => { cancelled.push({ agent: agent?.id, requestId }); },
    upload: (_request, number) => json({ ok: true, request_id: `request-simple-${number}` }),
  });
  try {
    await act(async () => page.controller.sendMessage(page.controller.agents[0], 'running in the simple panel', []));
    await settle();
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true);
    const stop = page.container.querySelector('.stop-chat-request');
    assert.ok(stop, 'Simple mode must keep a stop entry while the Agent works');
    assert.equal(stop.tagName, 'BUTTON');
    assert.equal(stop.getAttribute('data-ui-variant'), 'danger');
    const MouseEventCtor = page.document.defaultView.MouseEvent;
    await act(async () => { stop.dispatchEvent(new MouseEventCtor('click', { bubbles: true })); });
    await settle();
    assert.equal(cancelled.length, 1, 'the stop entry reaches the session cancel callback');
    assert.equal(cancelled[0].requestId, 'request-simple-1');
  } finally { await page.close(); }
});

test('the composer accepts and queues another text turn while the Agent is working', async () => {
  const page = await environment({ upload: (_request, number) => json({
    ok: true,
    request_id: `request-queued-${number}`,
  }) });
  try {
    await act(async () => page.controller.sendMessage(
      page.controller.agents[0], 'first running turn', [],
    ));
    await settle();
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true);

    const composer = page.container.querySelector('textarea');
    assert.ok(composer);
    assert.equal(composer.disabled, false, 'an active Run must not lock the next draft');
    const propsKey = Object.keys(composer).find((key) => key.startsWith('__reactProps$'));
    assert.ok(propsKey);
    await act(async () => composer[propsKey].onChange({
      target: { value: 'queued from the composer' },
    }));
    await settle();
    assert.equal(composer.value, 'queued from the composer');
    const send = page.container.querySelector('button.send');
    assert.ok(send);
    assert.equal(send.disabled, false);
    await page.click(send);

    assert.equal(page.uploads.length, 2);
    assert.equal(page.uploads[1].get('text'), 'queued from the composer');
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true);
  } finally { await page.close(); }
});

test('the simple panel still stops a running reply while a draft is typed', async () => {
  const cancelled = [];
  const page = await environment({
    variant: 'simple',
    onCancel: (agent, requestId) => { cancelled.push({ agent: agent?.id, requestId }); },
    upload: (_request, number) => json({ ok: true, request_id: `request-simple-${number}` }),
  });
  try {
    await act(async () => page.controller.sendMessage(page.controller.agents[0], 'running in the simple panel', []));
    await settle();
    assert.equal(page.controller.stateMap['agent-a'].isTyping, true);

    const composer = page.container.querySelector('textarea');
    assert.ok(composer);
    const propsKey = Object.keys(composer).find((key) => key.startsWith('__reactProps$'));
    assert.ok(propsKey);
    await act(async () => composer[propsKey].onChange({
      target: { value: 'next turn waiting' },
    }));
    await settle();

    const stop = page.container.querySelector('.stop-chat-request');
    assert.ok(stop, 'a typed draft must not take the stop entry away from the simple panel');
    const MouseEventCtor = page.document.defaultView.MouseEvent;
    await act(async () => { stop.dispatchEvent(new MouseEventCtor('click', { bubbles: true })); });
    await settle();

    assert.equal(cancelled.length, 1, 'the stop entry still reaches the session cancel callback');
    assert.equal(cancelled[0].requestId, 'request-simple-1');
    assert.equal(page.container.querySelector('textarea').value, 'next turn waiting',
      'stopping the reply must keep the typed draft');
  } finally { await page.close(); }
});

test('the composer and conversation preview share the endpoint-scoped draft record', async () => {
  const connectionScope = 'https://workbench.example/hashi4';
  const page = await environment({ connectionScope });
  try {
    const composer = page.container.querySelector('textarea');
    assert.ok(composer);
    const propsKey = Object.keys(composer).find((key) => key.startsWith('__reactProps$'));
    assert.ok(propsKey);
    await act(async () => composer[propsKey].onChange({
      target: { value: 'Scoped draft preview' },
    }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });

    const scopedKey = composerDraftKey('connection-a', 'agent-a', connectionScope);
    const legacyKey = composerDraftKey('connection-a', 'agent-a');
    assert.equal(page.storage.getItem(scopedKey), 'Scoped draft preview');
    assert.equal(page.storage.getItem(legacyKey), null);

    const send = page.container.querySelector('button.send');
    assert.ok(send);
    await page.click(send);
    assert.equal(page.storage.getItem(scopedKey), null);
  } finally { await page.close(); }
});

test('Workbench /say 1-3 speaks three final replies and skips the meter tail', async () => {
  const page = await environment();
  try {
    page.transcripts['agent-a'] = {
      messages: [
        { role: 'assistant', text: 'First answer', kind: 'final', message_ref: 'say-1',
          session_id: 'session-agent-a', context_generation: 1 },
        { role: 'assistant', text: 'Second answer', kind: 'final', message_ref: 'say-2',
          session_id: 'session-agent-a', context_generation: 1 },
        { role: 'assistant', text: 'Third answer', kind: 'final', message_ref: 'say-3',
          session_id: 'session-agent-a', context_generation: 1 },
        { role: 'assistant', text: 'Cost tail', presentation_channel: 'meter',
          history_eligible: false, message_ref: 'say-meter',
          session_id: 'session-agent-a', context_generation: 1 },
      ],
      offset: 4,
    };
    await page.refresh();
    await act(async () => page.controller.sendMessage(page.controller.agents[0], '/say 1-3', []));
    await settle();
    assert.equal(page.uploads.length, 0);
    assert.deepEqual(page.speechCalls.map(call => call.text),
      ['First answer\n\nSecond answer\n\nThird answer']);
    assert.equal(page.container.querySelectorAll('audio.msg-voice-player').length, 1);
    await act(async () => page.controller.sendMessage(page.controller.agents[0], '/say 2-4', []));
    await settle();
    assert.deepEqual(page.speechCalls.map(call => call.text).slice(1),
      ['First answer\n\nSecond answer']);
    assert.match(page.container.textContent, /Only 3 recent replies are available\./);
    await act(async () => page.controller.sendMessage(page.controller.agents[0], '/say 5', []));
    await settle();
    assert.equal(page.speechCalls.length, 2);
    assert.equal(page.uploads.length, 0);
  } finally { await page.close(); }
});

test('a slow chat acceptance keeps the desktop composer focused and allows the next message to queue', async () => {
  const draftSyncCalls = [];
  const sendDraft = deferred();
  const cleanupDraft = deferred();
  const chatAccepted = deferred();
  const page = await environment({
    mobileComposer: false,
    upload: (_request, number) => number === 1
      ? chatAccepted.promise
      : json({ ok: true, request_id: 'queued-after-slow-acceptance' }),
    draftSync: (options) => {
      const body = JSON.parse(options.body);
      const mutation = body.scopes?.find((scope) => scope.mutation)?.mutation;
      draftSyncCalls.push(mutation || null);
      if (!mutation) return json({ ok: true, scopes: [] });
      if (mutation.text === 'Visible while the network is slow') return sendDraft.promise;
      return cleanupDraft.promise;
    },
  });
  try {
    const composer = page.container.querySelector('textarea');
    const propsKey = Object.keys(composer).find((key) => key.startsWith('__reactProps$'));
    await act(async () => composer[propsKey].onChange({
      target: { value: 'Visible while the network is slow' },
    }));
    composer.focus();
    await page.click(page.container.querySelector('button.send'));

    assert.equal(page.uploads.length, 1, 'chat transport must start without waiting for the draft operation');
    assert.match(page.container.textContent, /Visible while the network is slow/);
    assert.equal(page.container.querySelector('.msg-delivery-status')?.textContent, 'Sending…');
    assert.equal(composer.disabled, false, 'delivery acceptance must not disable the composer');
    assert.equal(page.container.ownerDocument.activeElement, composer,
      'sending must return focus to the composer');

    await act(async () => composer[propsKey].onChange({
      target: { value: 'Queued while the first message is pending' },
    }));
    await settle();
    const sendButton = page.container.querySelector('button.send');
    assert.equal(sendButton.disabled, false, 'a new draft must remain sendable');
    await page.click(sendButton);
    assert.equal(page.uploads.length, 2, 'the next message must be admitted while the first is pending');
    assert.equal(page.uploads[1].get('text'), 'Queued while the first message is pending');

    chatAccepted.resolve(json({ ok: true, request_id: 'slow-draft-request' }));
    await settle(); await settle();
    assert.equal(page.uploads.length, 2);
    assert.ok(draftSyncCalls.some((mutation) => mutation?.text === 'Visible while the network is slow'));
    assert.equal(composer.disabled, false);
    assert.equal(page.container.querySelector('.msg-delivery-status'), null);
  } finally {
    sendDraft.resolve(json({ ok: true, scopes: [] }));
    cleanupDraft.resolve(json({ ok: true, scopes: [] }));
    await page.close();
  }
});

test('a failed pending send does not replace a newer composer draft', async () => {
  const firstResponse = deferred();
  const page = await environment({ upload: () => firstResponse.promise });
  try {
    const composer = page.container.querySelector('textarea');
    const propsKey = Object.keys(composer).find((key) => key.startsWith('__reactProps$'));
    await act(async () => composer[propsKey].onChange({
      target: { value: 'Message whose delivery will fail' },
    }));
    await page.click(page.container.querySelector('button.send'));

    await act(async () => composer[propsKey].onChange({
      target: { value: 'New draft that must survive' },
    }));
    await settle();
    firstResponse.resolve(json({ ok: false, error_code: 'temporary_failure' }, 503));
    await settle(); await settle();

    assert.equal(composer.value, 'New draft that must survive');
    assert.equal(composer.disabled, false);
    assert.match(page.container.textContent, /Message whose delivery will fail/,
      'the failed submitted message must remain visible outside the newer draft');
    const deliveryError = page.container.querySelector('.msg-delivery-status.failed')?.textContent || '';
    assert.match(deliveryError, /send result could not be confirmed/i);
    assert.doesNotMatch(deliveryError, /check the connection/i);
  } finally {
    await page.close();
  }
});

test('an unknown transfer rejection keeps the unsent text without suggesting a network retry', async () => {
  const page = await environment({ upload: () => json({
    ok: false,
    accepted: false,
    state: 'rejected',
    error: 'Upstream wording must not be rendered.',
    error_code: 'session_transfer_outcome_unknown',
    transfer_id: 'trf-ui-unknown-1',
    target_agent: 'target-agent',
    target_instance: 'HASHI3',
    session_id: 'ses-source',
    request_id: 'transfer_redirect_ui_1',
    admission: {
      status: 'rejected',
      run_id: null,
      reason: 'session_transfer_outcome_unknown',
    },
  }, 409) });
  try {
    const composer = page.container.querySelector('textarea');
    const propsKey = Object.keys(composer).find((key) => key.startsWith('__reactProps$'));
    await act(async () => composer[propsKey].onChange({
      target: { value: 'Keep this unsent transfer message' },
    }));
    await page.click(page.container.querySelector('button.send'));
    await settle(); await settle();

    assert.equal(page.uploads.length, 1, 'a transfer rejection must never be retried automatically');
    assert.equal(composer.value, 'Keep this unsent transfer message');
    assert.match(page.container.textContent, /Keep this unsent transfer message/);
    const disposition = page.container.querySelector('.msg-delivery-status.failed')?.textContent || '';
    assert.match(disposition, /not accepted/i);
    assert.match(disposition, /trf-ui-unknown-1/);
    assert.doesNotMatch(disposition, /check the connection|try again/i);
    assert.doesNotMatch(page.container.textContent, /Upstream wording must not be rendered/);
  } finally {
    await page.close();
  }
});

test('a HASHI version rejection names incompatibility without suggesting a reconnect', async () => {
  const page = await environment({ upload: () => json({
    ok: false,
    error: 'Upstream compatibility wording must not be rendered.',
    error_code: 'message_freshness_unsupported',
  }, 409) });
  try {
    const composer = page.container.querySelector('textarea');
    const propsKey = Object.keys(composer).find((key) => key.startsWith('__reactProps$'));
    await act(async () => composer[propsKey].onChange({
      target: { value: 'Keep this unsent compatibility message' },
    }));
    await page.click(page.container.querySelector('button.send'));
    await settle(); await settle();

    assert.equal(page.uploads.length, 1, 'a compatibility rejection must never be retried automatically');
    assert.equal(composer.value, 'Keep this unsent compatibility message');
    const failedMessage = page.container.querySelector('.msg.has-delivery-error');
    assert.ok(failedMessage, 'the failed message must opt into the wide mobile error layout');
    const disposition = failedMessage.querySelector('.msg-delivery-status.failed')?.textContent || '';
    assert.match(disposition, /connection is working/i);
    assert.match(disposition, /version.+not compatible/i);
    assert.doesNotMatch(disposition, /check the connection|reconnect|try again/i);
    assert.doesNotMatch(page.container.textContent, /Upstream compatibility wording must not be rendered/);
  } finally {
    await page.close();
  }
});

test('an offline read-only handoff cannot write a cleared draft back during unmount', async () => {
  const connectionScope = 'https://workbench.example/hashi4';
  const page = await environment({ connectionScope });
  try {
    const composer = page.container.querySelector('textarea');
    const propsKey = Object.keys(composer).find((key) => key.startsWith('__reactProps$'));
    await act(async () => composer[propsKey].onChange({
      target: { value: 'Draft present before disconnect' },
    }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
    const draftKey = composerDraftKey('connection-a', 'agent-a', connectionScope);
    assert.equal(page.storage.getItem(draftKey), 'Draft present before disconnect');

    await page.setReadOnly(true);
    page.storage.removeItem(draftKey);
    await page.unmount();

    assert.equal(page.storage.getItem(draftKey), null,
      'the read-only offline panel restored a draft after it had been cleared');
  } finally {
    await page.close();
  }
});

test('an explicit offline draft edit remains saved when the panel unmounts', async () => {
  const connectionScope = 'https://workbench.example/hashi4';
  const page = await environment({ connectionScope });
  try {
    await page.setReadOnly(true);
    const composer = page.container.querySelector('textarea');
    assert.equal(composer.readOnly, false);
    const propsKey = Object.keys(composer).find((key) => key.startsWith('__reactProps$'));
    await act(async () => composer[propsKey].onChange({
      target: { value: 'Saved during the outage' },
    }));
    await page.unmount();
    const draftKey = composerDraftKey('connection-a', 'agent-a', connectionScope);
    assert.equal(page.storage.getItem(draftKey), 'Saved during the outage');
  } finally {
    await page.close();
  }
});

for (const attachmentOnly of [false, true]) {
  const kind = attachmentOnly ? 'attachment-only' : 'text';
  const requestIds = attachmentOnly ? ['request-file-a', 'request-file-b'] : ['request-text'];
  const content = () => attachmentOnly
    ? ['', [new File(['first attachment'], 'first.txt', { type: 'text/plain' }), new File(['second attachment'], 'second.txt', { type: 'text/plain' })]]
    : ['ordinary question', []];

  test(`real Controller subscribes to every accepted ${kind} request identity`, async () => {
    const page = await environment({ upload: () => json({ ok: true, request_id: requestIds[0], request_ids: requestIds }) });
    try {
      let delivery;
      await act(async () => { delivery = await page.controller.sendMessage(page.controller.agents[0], ...content()); });
      await settle();
      assert.equal(delivery.requestId, requestIds[0]);
      assert.equal(page.uploads.length, 1);
      assert.equal(page.uploads[0].getAll('files').length, attachmentOnly ? 2 : 0);
      assert.equal(page.uploads[0].get('text'), attachmentOnly ? null : 'ordinary question');
      for (const id of requestIds) assert.equal(page.controller.stateMap['agent-a'].requestPresentations[id].phase, 'running');
      assert.equal(page.controller.stateMap['agent-a'].isTyping, true);
      assert.ok(page.container.querySelector('.stop-chat-request'));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 380)); });
      for (const id of requestIds) assert.ok(page.activity.some(route => route.endsWith(`/${id}/activity`)), `${id} activity is subscribed`);
    } finally { await page.close(); }
  });

  test(`final precedes real HTTP acceptance for ${kind} without reviving typing`, async () => {
    const http = await delayedChatResponse();
    const page = await environment({ upload: options => http.send(options) });
    let sending;
    try {
      await act(async () => {
        sending = page.controller.sendMessage(page.controller.agents[0], ...content());
        // Observe network rejection immediately as well, including test cleanup.
        sending.catch(() => {});
        await http.received;
      });
      const id = `request-late-${kind}`;
      page.transcripts['agent-a'] = {
        messages: [{ role: 'assistant', text: 'Authoritative completed reply', message_ref: `final-${id}`,
          request_id: id, session_id: 'session-agent-a', context_generation: 1, kind: 'final', channel: 'final',
          timestamp: '2026-09-12T10:00:00.000Z' }],
        offset: 1,
        requests: [{ request_id: id, run_id: `run-${id}`, session_id: 'session-agent-a', context_generation: 1, state: 'completed' }],
      };
      await page.refresh();
      assert.match(page.container.textContent, /Authoritative completed reply/);
      assert.equal(page.controller.stateMap['agent-a'].requestPresentations[id].phase, 'complete');
      assert.equal(Boolean(page.controller.stateMap['agent-a'].isTyping), false);
      await act(async () => { http.respond({ ok: true, request_id: id }); await sending; });
      await settle();
      const state = page.controller.stateMap['agent-a'];
      assert.equal(state.requestPresentations[id].phase, 'complete');
      assert.equal(Boolean(state.isTyping), false, 'late acceptance cannot restart the completed response indicator');
      assert.equal(Boolean(state.activeRequestId), false);
      assert.equal(page.container.querySelector('.stop-chat-request'), null);
      assert.match(page.container.textContent, /Authoritative completed reply/);
    } finally { await http.close(); if (sending) await sending.catch(() => {}); await page.close(); }
  });

  test(`successful ${kind} delivery without request identity leaves no progress notice`, async () => {
    const page = await environment({ upload: () => json({ ok: true }) });
    try {
      await act(async () => page.controller.sendMessage(page.controller.agents[0], ...content()));
      await settle();
      const state = page.controller.stateMap['agent-a'];
      assert.equal(state.requestIdentityUnavailable, true);
      assert.equal(Boolean(state.isTyping), false);
      assert.equal(Boolean(state.activeRequestId), false);
      assert.equal(page.container.querySelector('.stop-chat-request'), null);
      assert.equal(page.container.querySelector('.chat-runtime-notice[role="status"]'), null);
      assert.equal(page.activity.length, 0);
    } finally { await page.close(); }
  });
}

// A real pointer click, unlike page.click(), carries detail: 1. The old
// hold-to-record button only reacted to synthesized clicks, so the difference
// is what proves the plain click now starts the recording.
const realClick = async (element) => {
  const view = element.ownerDocument.defaultView;
  await act(async () => element.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })));
  await settle();
};

test('the microphone records on one click and sends on the next, exactly like Start recording', async () => {
  const page = await environment();
  try {
    const button = page.container.querySelector('.voice-recorder-button');
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    await realClick(button);
    assert.equal(button.getAttribute('aria-pressed'), 'true', 'one click starts recording');
    assert.equal(page.recorders.length, 1, 'the click itself opens the microphone');
    assert.equal(page.recorders[0].state, 'recording');
    page.advance(700);
    await realClick(button);
    assert.equal(page.uploads.length, 1, 'the second click finishes and sends');
    assert.equal(page.recorders[0].state, 'inactive');
  } finally { await page.close(); }
});

test('a short take expires while the next recording keeps its controls', async () => {
  const page = await environment();
  try {
    const mic = page.container.querySelector('.voice-recorder-button');
    const shortTake = async () => {
      await realClick(mic);
      page.advance(50);
      await realClick(mic);
      assert.match(page.container.querySelector('.voice-recorder-status').textContent, /too short/i);
    };
    await shortTake();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 3150)); });
    assert.equal(page.container.querySelector('.voice-recorder-status'), null);
    await shortTake();
    await realClick(mic);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 3150)); });
    assert.match(page.container.querySelector('.voice-recorder-status').textContent, /Cancel recording/);
    assert.equal(page.uploads.length, 0);
  } finally { await page.close(); }
});

test('the recording status offers Send and Cancel, and Cancel never sends', async () => {
  const page = await environment();
  try {
    await realClick(page.container.querySelector('.voice-recorder-button'));
    page.advance(500);
    const status = page.container.querySelector('.voice-recorder-status');
    assert.ok(status, 'the recording status is visible');
    const send = [...status.querySelectorAll('button')].find(button => button.textContent === 'Send recording');
    const cancel = [...status.querySelectorAll('button')].find(button => button.textContent === 'Cancel recording');
    assert.ok(send, 'Send is offered while recording');
    assert.ok(cancel, 'Cancel is offered while recording');
    assert.equal(status.textContent.includes('Hold'), false, 'no hold-to-record wording is left');
    await page.click(cancel);
    assert.equal(page.uploads.length, 0, 'Cancel discards instead of sending');
    assert.equal(page.tracks[0].stopped, 1);
  } finally { await page.close(); }
});

test('Safe Voice still confirms a click-to-record Send before the conversation receives it', async () => {
  const page = await environment({ upload: (options, count) => (count === 1
    ? json({ ok: true, accepted: false, confirmation_required: true,
      voice_confirmation: { version: 1, state: 'pending_confirmation', pending_id: 'voice-click',
        transcript: 'Click Send please', session_id: 'session-agent-a', context_generation: 1 } })
    : json({ ok: true, accepted: true, transcript: 'Click Send please', message_id: 'voice-click-1' })) });
  try {
    await realClick(page.container.querySelector('.voice-recorder-button'));
    page.advance(700);
    const send = [...page.container.querySelectorAll('.voice-recorder-status button')]
      .find(button => button.textContent === 'Send recording');
    await page.click(send);
    await settle();
    const confirmation = page.container.querySelector('.voice-confirmation');
    assert.ok(confirmation, 'Safe Voice asks the person before the transcript reaches the conversation');
    assert.equal(confirmation.textContent.includes('Click Send please'), true);
    assert.equal(page.decisions.length, 0, 'nothing is decided without the person');
    const confirm = [...confirmation.querySelectorAll('button')]
      .find(button => button.textContent === 'Confirm and send');
    assert.ok(confirm, 'the confirmation can be accepted');
    await page.click(confirm);
    await settle();
    assert.equal(page.decisions.length, 1, 'the confirmed transcript goes through the Safe Voice decision route');
  } finally { await page.close(); }
});
