import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { callVoiceCost } from '../live-call/voiceBilling.js';

let CallDock;
test.before(async () => {
  ({ default: CallDock } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export { default } from './CallUI.jsx';",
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

// A real billable voice descriptor: callVoiceCost() must produce a label, so the
// assertions below prove the dock itself dropped the badge rather than the data.
const BILLING = { scope: 'voice_media', excludes: ['backend_text_model'], currency: 'USD', cost_usd: 0.0123 };

function makeCall(overrides = {}) {
  return {
    enabled: true,
    visible: true,
    active: true,
    stage: 'speaking',
    callId: 'call-1',
    rows: [{ event_id: 'ev-1', turn_id: 'turn-1', kind: 'assistant', speaker: 'agent', text: '你好，我是 Arale。' }],
    billing: BILLING,
    agent: { id: 'arale', displayName: 'Arale' },
    scope: { connection_id: 'conn-1', agent_id: 'arale' },
    mute: () => {},
    end: () => {},
    stop: () => {},
    hide: () => {},
    ...overrides,
  };
}

async function renderDock(t, call) {
  const { root } = setupDom(t);
  await act(async () => { root.render(React.createElement(CallDock, { call, language: 'en' })); });
}

// Keeps the same React root and element type across renders so hidden -> visible
// transitions exercise the real hook-count stability rules (P1 regression).
async function rerenderDock(t, call) {
  const { root } = setupDom(t);
  await act(async () => { root.render(React.createElement(CallDock, { call, language: 'en' })); });
  return next => act(async () => { root.render(React.createElement(CallDock, { call: next, language: 'en' })); });
}

test('CallDock renders the live agent caption from spokenText', async t => {
  await renderDock(t, makeCall({ spokenText: '你好，我是 Arale。' }));
  const captions = document.querySelector('.call-captions');
  assert.ok(captions, 'the caption container shows while speech is being spoken');
  assert.equal(captions.getAttribute('aria-live'), 'polite', 'caption updates are announced politely');
  const line = captions.querySelector('.call-caption-text.is-agent');
  assert.ok(line, 'the current agent caption line renders');
  assert.equal(line.querySelector('.call-caption-body').textContent, '你好，我是 Arale。');
  assert.equal(line.getAttribute('dir'), 'auto');
  assert.ok(document.querySelector('.call-status'), 'the status line stays above the captions');
});

test('CallDock shows the user transcript when nothing is being spoken', async t => {
  await renderDock(t, makeCall({
    spokenText: '',
    turn: { phase: 'transcribing', text: '今天天气怎么样？' },
  }));
  const line = document.querySelector('.call-caption-text.is-user');
  assert.ok(line, 'the user transcript caption renders when the agent is silent');
  assert.equal(line.querySelector('.call-caption-body').textContent, '今天天气怎么样？');
  assert.equal(document.querySelector('.call-caption-text.is-agent'), null,
    'no empty agent caption container is invented');
});

test('CallDock keeps hook order stable across visible false -> true -> false', async t => {
  // Regression: the caption useEffect used to sit after the early returns, so
  // toggling `visible` changed the hook count and React threw
  // "Rendered more hooks than during the previous render."
  const rerender = await rerenderDock(t, makeCall({ visible: false, spokenText: '' }));
  assert.equal(document.querySelector('.live-call-card'), null, 'the dock stays hidden while visible is false');
  await rerender(makeCall({ visible: true, spokenText: '你好，我是 Arale。' }));
  assert.ok(document.querySelector('.call-caption-text.is-agent'), 'captions render as soon as the dock becomes visible');
  await rerender(makeCall({ visible: true, spokenText: '换一句新的字幕。' }));
  assert.equal(document.querySelector('.call-caption-text.is-agent').querySelector('.call-caption-body').textContent, '换一句新的字幕。',
    'caption updates re-render without hook errors');
  await rerender(makeCall({ visible: false, spokenText: '换一句新的字幕。' }));
  assert.equal(document.querySelector('.live-call-card'), null, 'the dock hides again cleanly');
  await rerender(makeCall({ visible: true, spokenText: '我又回来了。' }));
  assert.equal(document.querySelector('.call-caption-text.is-agent').querySelector('.call-caption-body').textContent, '我又回来了。',
    'the dock can hide and reappear repeatedly without breaking');
});

test('CallDock keeps spoken caption history and appends new captions without duplicates', async t => {
  // The scrolling timeline never drops old lines: archived captions stay faded
  // above the live ones, and a line already rendered live is not duplicated.
  const rerender = await rerenderDock(t, makeCall({
    spokenText: '',
    captionHistory: [
      { id: 'agent-turn-0', turnId: 'turn-0', role: 'agent', text: '您好，我接到您的电话了。' },
      { id: 'user-turn-1', turnId: 'turn-1', role: 'user', text: '今天天气怎么样？' },
    ],
    turn: { turn_id: 'turn-2', phase: 'thinking', text: '', speech_segments: [] },
    playingIndex: -1,
  }));
  let lines = () => [...document.querySelectorAll('.call-caption-text')];
  assert.equal(lines().length, 2, 'archived history renders on the timeline');
  assert.ok(lines().every(line => line.classList.contains('is-caption-spoken')),
    'archived captions render in the faded spoken state');
  await rerender(makeCall({
    spokenText: '今天天气不错。',
    captionHistory: [
      { id: 'agent-turn-0', turnId: 'turn-0', role: 'agent', text: '您好，我接到您的电话了。' },
      { id: 'user-turn-1', turnId: 'turn-1', role: 'user', text: '今天天气怎么样？' },
      { id: 'agent-turn-2', turnId: 'turn-2', role: 'agent', text: '今天天气不错。' },
    ],
    turn: { turn_id: 'turn-2', phase: 'complete', text: '', speech_segments: [] },
    playingIndex: -1,
  }));
  lines = () => [...document.querySelectorAll('.call-caption-text')];
  assert.equal(lines().length, 3, 'the new caption is appended and nothing disappears');
  assert.equal(lines()[0].querySelector('.call-caption-body').textContent, '您好，我接到您的电话了。',
    'the timeline keeps its original order, oldest first');
});

test('CallDock renders queued captions the moment segments arrive, before any playback', async t => {
  await renderDock(t, makeCall({
    spokenText: '',
    playingIndex: -1,
    turn: { turn_id: 'turn-1', phase: 'complete', text: '',
      speech_segments: ['第一段文字先到。', '第二段还在合成语音。'] },
  }));
  const queued = [...document.querySelectorAll('.call-caption-text.is-caption-queued')];
  assert.equal(queued.length, 2, 'both unspoken segments render as queued');
  assert.equal(queued[0].querySelector('.call-caption-body').textContent, '第一段文字先到。');
  assert.ok(queued[0].textContent.includes('Getting ready to read…'),
    'the queued caption carries the preparing-voice label');
  assert.equal(document.querySelectorAll('.call-caption-text.is-caption-speaking').length, 0,
    'nothing claims to be speaking before playback starts');
});

test('CallDock renders the speaking caption with a pulsing dot while the matching segment plays', async t => {
  await renderDock(t, makeCall({
    spokenText: '第一段文字先到。',
    playingIndex: 0,
    turn: { turn_id: 'turn-1', phase: 'complete', text: '',
      speech_segments: ['第一段文字先到。', '第二段还在合成语音。'] },
  }));
  const speaking = document.querySelector('.call-caption-text.is-caption-speaking');
  assert.ok(speaking, 'the playing segment renders in the speaking state');
  assert.equal(speaking.querySelector('.call-caption-body').textContent, '第一段文字先到。',
    'the speaking line is the segment playingIndex points at');
  assert.ok(speaking.querySelector('.call-caption-pulse'), 'the pulsing dot animation element renders');
  assert.ok(speaking.textContent.includes('Speaking'), 'the speaking label renders');
  const queued = [...document.querySelectorAll('.call-caption-text.is-caption-queued')];
  assert.equal(queued.length, 1, 'only the not-yet-played segment stays queued');
  assert.equal(queued[0].querySelector('.call-caption-body').textContent, '第二段还在合成语音。');
});

test('CallDock keeps spoken segments and drops queued ones when playback is interrupted', async t => {
  // Barge-in: the controller archives what was spoken and the new turn has no
  // segments yet, so the timeline must keep the spoken line and show nothing
  // queued from the interrupted turn.
  const rerender = await rerenderDock(t, makeCall({
    stage: 'listening',
    spokenText: '',
    playingIndex: -1,
    captionHistory: [
      { id: 'agent-turn-1', turnId: 'turn-1', role: 'agent', text: '打断前已经播完的句子。' },
    ],
    // The controller archives the spoken line on interruption and the turn's
    // segments are no longer on screen, so only the history entry remains.
    turn: { turn_id: 'turn-2', phase: 'transcribing', text: '', speech_segments: [] },
  }));
  let lines = () => [...document.querySelectorAll('.call-caption-text')];
  assert.equal(lines().length, 1, 'the interrupted turn collapses to just its spoken caption');
  assert.equal(lines()[0].querySelector('.call-caption-body').textContent, '打断前已经播完的句子。');
  assert.ok(lines()[0].classList.contains('is-caption-spoken'), 'the spoken segment is preserved');
  assert.equal(document.querySelectorAll('.call-caption-text.is-caption-queued').length, 0,
    'unspoken queued segments are removed on interruption');
  await rerender(makeCall({
    stage: 'transcribing',
    spokenText: '',
    playingIndex: -1,
    captionHistory: [
      { id: 'agent-turn-1', turnId: 'turn-1', role: 'agent', text: '打断前已经播完的句子。' },
      { id: 'user-turn-2', turnId: 'turn-2', role: 'user', text: '等等，我想问别的。' },
    ],
    turn: { turn_id: 'turn-2', phase: 'transcribing', text: '等等，我想问别的。', speech_segments: [] },
  }));
  lines = () => [...document.querySelectorAll('.call-caption-text')];
  assert.equal(lines().length, 2, 'the user interruption joins the same timeline');
  assert.equal(lines()[1].querySelector('.call-caption-body').textContent, '等等，我想问别的。');
});

test('CallDock renders no caption container without any text', async t => {
  await renderDock(t, makeCall());
  assert.equal(document.querySelector('.call-captions'), null, 'no empty caption container renders');
  assert.ok(!document.body.textContent.includes('你好，我是 Arale。'),
    'transcript rows never leak into the dock as captions');
});

test('CallDock no longer renders the voice cost badge even with billable voice usage', async t => {
  assert.ok(callVoiceCost(BILLING), 'fixture billing really is billable, so removal is proven by the dock');
  await renderDock(t, makeCall());
  assert.equal(document.querySelector('.live-call-voice-cost'), null, 'the cost badge is gone');
  assert.ok(!/US\$/.test(document.body.textContent), 'no cost figure leaks into any visible text');
});

test('CallDock keeps status text, duration and the stop control', async t => {
  await renderDock(t, makeCall());
  const status = document.querySelector('.call-status');
  assert.ok(status, 'the status line stays');
  assert.equal(status.textContent.trim(), 'Speaking', 'status text is kept without a cost suffix');
  assert.ok(document.querySelector('.call-dock time'), 'the duration clock stays');
  const stop = [...document.querySelectorAll('.call-context-actions button')].find(button => button.textContent === 'Stop speaking');
  assert.ok(stop, 'the stop-speaking control stays');
  assert.ok(document.querySelector('.live-call-controls'), 'the live-call control row stays');
});

test('CallDock keeps archived segments spoken after playback finishes and across turns', async t => {
  const rerender = await rerenderDock(t, makeCall({
    stage: 'listening',
    spokenText: '',
    playingIndex: -1,
    captionHistory: [
      { id: 'user-turn-1', turnId: 'turn-1', role: 'user', segmentIndex: null, text: 'hello', state: 'spoken' },
      { id: 'agent-turn-1-0', turnId: 'turn-1', role: 'agent', segmentIndex: 0, text: 'first', state: 'spoken' },
      { id: 'agent-turn-1-1', turnId: 'turn-1', role: 'agent', segmentIndex: 1, text: 'second', state: 'spoken' },
    ],
    turn: { turn_id: 'turn-1', phase: 'complete', text: 'hello', speech_segments: ['first', 'second'] },
  }));
  const lines = [...document.querySelectorAll('.call-caption-text')];
  assert.equal(lines.length, 3, 'user and both agent segments stay visible without duplicates');
  assert.equal(document.querySelectorAll('.call-caption-text.is-caption-queued').length, 0,
    'finished segments never revert to queued when playingIndex returns to -1');
  assert.ok(lines.every(line => line.classList.contains('is-caption-spoken')));
  await rerender(makeCall({
    stage: 'transcribing',
    spokenText: '',
    playingIndex: -1,
    captionHistory: [
      { id: 'user-turn-1', turnId: 'turn-1', role: 'user', segmentIndex: null, text: 'hello', state: 'spoken' },
      { id: 'agent-turn-1-0', turnId: 'turn-1', role: 'agent', segmentIndex: 0, text: 'first', state: 'spoken' },
      { id: 'agent-turn-1-1', turnId: 'turn-1', role: 'agent', segmentIndex: 1, text: 'second', state: 'spoken' },
    ],
    turn: { turn_id: 'turn-2', phase: 'transcribing', text: '', speech_segments: [] },
  }));
  assert.equal(document.querySelectorAll('.call-caption-text').length, 3,
    'both agent segments persist into the next turn');
});

test('CallDock drops unplayed segments of an interrupted turn even when snapshots still carry them', async t => {
  await renderDock(t, makeCall({
    stage: 'listening',
    spokenText: '',
    playingIndex: -1,
    interruptedTurnId: 'turn-1',
    captionHistory: [
      { id: 'user-turn-1', turnId: 'turn-1', role: 'user', segmentIndex: null, text: 'hello', state: 'spoken' },
      { id: 'agent-turn-1-0', turnId: 'turn-1', role: 'agent', segmentIndex: 0, text: 'first', state: 'spoken' },
    ],
    turn: { turn_id: 'turn-1', phase: 'complete', text: 'hello', speech_segments: ['first', 'second'] },
  }));
  const bodies = [...document.querySelectorAll('.call-caption-body')].map(el => el.textContent);
  assert.deepEqual(bodies, ['hello', 'first'], 'unplayed segment is excluded after interruption');
  assert.equal(document.querySelectorAll('.call-caption-text.is-caption-queued').length, 0);
});

test('CallDock pauses auto-scroll on manual scroll up (even when captions mount later) and resumes on new turn', async t => {
  const rerender = await rerenderDock(t, makeCall({
    stage: 'listening',
    spokenText: '',
    captionHistory: [],
    turn: { turn_id: 'turn-1', phase: 'listening', text: '', speech_segments: [] },
  }));
  assert.equal(document.querySelector('.call-captions'), null, 'starts with no caption container mounted');
  await rerender(makeCall({
    stage: 'speaking',
    spokenText: 'first',
    playingIndex: 0,
    captionHistory: [],
    turn: { turn_id: 'turn-1', phase: 'complete', text: '', speech_segments: ['first'] },
  }));
  const el = document.querySelector('.call-captions');
  assert.ok(el, 'caption container mounts when first caption arrives');
  Object.defineProperty(el, 'scrollHeight', { value: 800, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: 200, configurable: true });
  // Trigger an update so auto-follow scrolls to bottom (600).
  await rerender(makeCall({
    stage: 'speaking',
    spokenText: 'first',
    playingIndex: 0,
    captionHistory: [],
    turn: { turn_id: 'turn-1', phase: 'complete', text: '', speech_segments: ['first', 'second'] },
  }));
  assert.equal(el.scrollTop, 600, 'auto-follow scrolls to the latest caption');
  // User scrolls up to read older captions.
  el.scrollTop = 50;
  await act(async () => { el.dispatchEvent(new window.Event('scroll', { bubbles: false })); });
  // Another segment arrives in the same turn: scrollTop must stay paused at 50.
  await rerender(makeCall({
    stage: 'speaking',
    spokenText: 'second',
    playingIndex: 1,
    captionHistory: [],
    turn: { turn_id: 'turn-1', phase: 'complete', text: '', speech_segments: ['first', 'second', 'third'] },
  }));
  assert.equal(el.scrollTop, 50, 'manual upward scroll pauses auto-follow within the same turn');
  // New turn arrives: auto-follow resumes and scrolls back to 600.
  await rerender(makeCall({
    stage: 'listening',
    spokenText: '',
    playingIndex: -1,
    captionHistory: [
      { id: 'agent-turn-1-0', turnId: 'turn-1', role: 'agent', segmentIndex: 0, text: 'first', state: 'spoken' },
    ],
    turn: { turn_id: 'turn-2', phase: 'transcribing', text: 'new question', speech_segments: [] },
  }));
  assert.equal(el.scrollTop, 600, 'entering a new turn resumes auto-follow');
});

test('CallDock enforces the 40-item cap on the merged stream and allows repeated text across turns/roles', async t => {
  const history = Array.from({ length: 40 }, (_, i) => ({
    id: `agent-old-${i}`,
    turnId: `old-${i}`,
    role: 'agent',
    segmentIndex: 0,
    text: `line-${i}`,
    state: 'spoken',
  }));
  const rerender = await rerenderDock(t, makeCall({
    stage: 'speaking',
    spokenText: 'live-0',
    playingIndex: 0,
    captionHistory: history,
    turn: { turn_id: 'turn-live', phase: 'complete', text: '', speech_segments: ['live-0', 'live-1', 'live-2'] },
  }));
  assert.equal(document.querySelectorAll('.call-caption-text').length, 40,
    '40 history items plus 3 live segments still cap at 40 rendered items');
  // Repeated identical text across roles/turns must never be hidden.
  await rerender(makeCall({
    stage: 'speaking',
    spokenText: '好的',
    playingIndex: 0,
    captionHistory: [
      { id: 'user-turn-1', turnId: 'turn-1', role: 'user', segmentIndex: null, text: '好的', state: 'spoken' },
    ],
    turn: { turn_id: 'turn-1', phase: 'complete', text: '好的', speech_segments: ['好的'] },
  }));
  const bodies = [...document.querySelectorAll('.call-caption-body')].map(el => el.textContent);
  assert.deepEqual(bodies, ['好的', '好的'], 'identical text across user and agent is preserved');
});

test('CallDock overlays the camera badge inside the video frame and skips the duplicated identity row in video mode', async t => {
  const rerender = await rerenderDock(t, makeCall({ video: true, cameraStream: null }));
  const frame = document.querySelector('.call-video-frame');
  assert.ok(frame, 'the video frame renders in video mode');
  const badge = frame.querySelector('.call-video-badge');
  assert.ok(badge, 'the camera status renders as a badge inside the video frame');
  assert.equal(badge.getAttribute('role'), 'status', 'the badge stays announced as a status');
  assert.equal(document.querySelector('.call-identity'), null,
    'the duplicated avatar/name identity row is skipped in video mode');
  await rerender(makeCall({ video: false }));
  assert.ok(document.querySelector('.call-identity'), 'the identity row stays in audio-only mode');
  assert.equal(document.querySelector('.call-video-badge'), null, 'no video badge exists without video');
});

test('CallDock drops the redundant tag on spoken agent captions while keeping tags on speaking, queued and user lines', async t => {
  await renderDock(t, makeCall({
    spokenText: '第二段正在播报。',
    playingIndex: 1,
    turn: { turn_id: 'turn-1', phase: 'complete', text: '',
      speech_segments: ['第一段文字先到。', '第二段正在播报。', '第三段还在合成语音。'] },
    captionHistory: [
      { id: 'user-turn-0', turnId: 'turn-0', role: 'user', text: '今天天气怎么样？', state: 'spoken' },
    ],
  }));
  const spokenAgent = document.querySelector('.call-caption-text.is-caption-spoken.is-agent');
  assert.ok(spokenAgent, 'a spoken agent history line renders');
  assert.equal(spokenAgent.querySelector('.call-caption-tag'), null,
    'faded spoken agent captions carry no tag');
  const speaking = document.querySelector('.call-caption-text.is-caption-speaking');
  assert.ok(speaking.querySelector('.call-caption-tag'), 'the speaking line keeps its tag');
  const queued = document.querySelector('.call-caption-text.is-caption-queued');
  assert.ok(queued.querySelector('.call-caption-tag'), 'the queued line keeps its tag');
  const user = document.querySelector('.call-caption-text.is-user');
  assert.ok(user.querySelector('.call-caption-tag'), 'the user line keeps its tag');
});

test('CallDock shows slow-wait hint when waiting exceeds threshold and clears it when speaking starts', async t => {
  const { root } = setupDom(t);
  await act(async () => {
    root.render(React.createElement(CallDock, {
      call: makeCall({ stage: 'thinking', turn: { turn_id: 'opening-1', phase: 'thinking' } }),
      language: 'zh-CN',
      slowWaitMs: 30,
    }));
  });
  assert.ok(!(document.body.textContent || '').includes('本地模型可能正在加载或显卡较忙'),
    'no slow-wait notice before threshold elapses');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
  assert.ok((document.body.textContent || '').includes('本地模型可能正在加载或显卡较忙'),
    'slow-wait notice appears when reply wait exceeds threshold');
  // Streaming playback can enter stage='speaking' while turn.phase is still 'thinking';
  // the slow-wait notice must still clear immediately once speech starts.
  await act(async () => {
    root.render(React.createElement(CallDock, {
      call: makeCall({ stage: 'speaking', turn: { turn_id: 'opening-1', phase: 'thinking' } }),
      language: 'zh-CN',
      slowWaitMs: 30,
    }));
  });
  assert.ok(!(document.body.textContent || '').includes('本地模型可能正在加载或显卡较忙'),
    'slow-wait notice clears immediately once streaming playback begins even while turn.phase is thinking');
});