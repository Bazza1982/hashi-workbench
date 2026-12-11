import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyFrontendAnswerFeed,
  frontendAnswerFeedCursor,
  frontendAnswerFeedsToPoll,
  reconcileFrontendAnswerFinals,
} from './frontendAnswerFeedPolicy.js';

const identity = {
  session_id: 'ses-stream',
  context_generation: 4,
  request_id: 'req-stream',
  run_id: 'run-stream',
};

function state(messages = []) {
  return {
    sessionId: identity.session_id,
    contextGeneration: identity.context_generation,
    messages,
    requestPresentations: {
      [identity.request_id]: {
        requestId: identity.request_id,
        sessionId: identity.session_id,
        contextGeneration: identity.context_generation,
        runId: identity.run_id,
        phase: 'running',
      },
    },
  };
}

function preview(sequence, text) {
  return {
    type: 'hashi.frontend-event',
    version: 2,
    event_id: `eph:17:${sequence}`,
    session_id: identity.session_id,
    sequence: null,
    run_id: identity.run_id,
    request_id: identity.request_id,
    durability: 'ephemeral',
    epoch: 17,
    ephemeral_sequence: sequence,
    audience: 'user',
    visibility: 'ephemeral_preview',
    interface_kind: 'state',
    semantic_kind: 'answer_preview',
    presentation_channel: 'answer',
    content_blocks: [{ type: 'text', text, format: 'markdown' }],
    created_at: `2026-09-27T09:00:0${sequence}Z`,
  };
}

function final(sequence, text = 'Hello **world**') {
  return {
    type: 'hashi.frontend-event',
    version: 2,
    event_id: `evt-final-${sequence}`,
    message_id: 'msg-final-stream',
    session_id: identity.session_id,
    sequence,
    run_id: identity.run_id,
    request_id: identity.request_id,
    durability: 'durable',
    epoch: null,
    ephemeral_sequence: null,
    audience: 'user',
    visibility: 'public',
    interface_kind: 'message',
    semantic_kind: 'final',
    presentation_channel: 'final',
    content_blocks: [{ type: 'text', text, format: 'markdown' }],
    created_at: '2026-09-27T09:00:09Z',
  };
}

function failure(sequence, errorCode, text = 'Request failed') {
  return {
    type: 'hashi.frontend-event',
    version: 2,
    event_id: `evt-error-${sequence}`,
    message_id: null,
    session_id: identity.session_id,
    sequence,
    run_id: identity.run_id,
    request_id: identity.request_id,
    durability: 'durable',
    epoch: null,
    ephemeral_sequence: null,
    audience: 'user',
    visibility: 'public',
    interface_kind: 'display',
    semantic_kind: 'error',
    presentation_channel: 'error',
    ...(errorCode ? { error_code: errorCode } : {}),
    content_blocks: [{ type: 'text', text, format: 'markdown' }],
    created_at: '2026-10-03T03:56:08Z',
  };
}

function feed({ previews = [], finals = [], extra = {} } = {}) {
  return {
    ok: true,
    connector_id: 'backend_api',
    endpoint_id: 'ep_aaaaaaaaaaaaaaaaaaaaaaaa',
    session_id: identity.session_id,
    durable_events: finals,
    durable_watermark: finals.at(-1)?.sequence || 0,
    has_more: false,
    ephemeral_events: previews,
    ephemeral_epoch: 17,
    ephemeral_watermark: previews.at(-1)?.ephemeral_sequence || 0,
    ephemeral_latest_sequence: previews.at(-1)?.ephemeral_sequence || 0,
    ephemeral_has_more: false,
    ephemeral_replay_complete: true,
    ephemeral_gap: false,
    ephemeral_reset: false,
    ephemeral_available: true,
    ...extra,
  };
}

test('unchanged empty FC reads preserve state and message identity without losing cursor progress', () => {
  const initial = state([{ role: 'assistant', content: 'Existing history' }]);
  const first = applyFrontendAnswerFeed(initial, identity.request_id, feed());
  assert.equal(first.messages, initial.messages);
  const repeated = applyFrontendAnswerFeed(first, identity.request_id, feed());
  assert.equal(repeated, first);
  const progressed = applyFrontendAnswerFeed(first, identity.request_id, feed({ extra: { durable_watermark: 7 } }));
  assert.notEqual(progressed, first);
  assert.equal(progressed.messages, first.messages);
  assert.equal(frontendAnswerFeedCursor(progressed, identity.request_id).durableSequence, 7);
});

test('FC answer deltas append to one provisional answer in provider order', () => {
  const result = applyFrontendAnswerFeed(
    state(),
    identity.request_id,
    feed({ previews: [preview(2, '**world**'), preview(1, 'Hello ')] }),
  );

  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].kind, 'provisional');
  assert.equal(result.messages[0].channel, 'answer');
  assert.equal(result.messages[0].content, 'Hello **world**');
  assert.equal(result.messages[0].activityTransient, true);
  assert.equal(result.messages[0].source, 'frontend-feed:answer-preview');
  assert.deepEqual(frontendAnswerFeedCursor(result, identity.request_id), {
    durableSequence: 0,
    ephemeralSequence: 2,
    ephemeralEpoch: 17,
  });
});

test('the durable FC final atomically replaces its provisional answer', () => {
  const withPreview = applyFrontendAnswerFeed(
    state(),
    identity.request_id,
    feed({ previews: [preview(1, 'Hello '), preview(2, '**wor')] }),
  );
  const completed = applyFrontendAnswerFeed(
    withPreview,
    identity.request_id,
    feed({ finals: [final(12)] }),
  );

  assert.equal(completed.messages.length, 1);
  assert.equal(completed.messages[0].kind, 'final');
  assert.equal(completed.messages[0].activityTransient, false);
  assert.equal(completed.messages[0].messageRef, 'msg-final-stream');
  assert.equal(completed.messages[0].content, 'Hello **world**');
  assert.equal(completed.frontendAnswerFeeds[identity.request_id].complete, true);
});

test('a late FC final preserves canonical transcript attachments and Run identity', () => {
  const attachment = { attachmentId: 'att-managed', name: 'qa-red.png', mediaType: 'image/png' };
  const canonical = { role: 'assistant', content: 'Ready', kind: 'final', canonical: true,
    messageRef: `run:${identity.run_id}:assistant`, requestId: identity.request_id,
    runId: identity.run_id, sessionId: identity.session_id,
    contextGeneration: identity.context_generation, attachments: [attachment] };
  const result = applyFrontendAnswerFeed(state([canonical]), identity.request_id,
    feed({ finals: [final(12, 'Ready')] }));
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].messageRef, canonical.messageRef);
  assert.deepEqual(result.messages[0].attachments, [attachment]);
});

test('a transcript final removes an earlier FC preview without removing independent reasoning', () => {
  const reasoning = {
    role: 'thinking', content: 'private reasoning', channel: 'thinking',
    messageRef: 'thinking-1', requestId: identity.request_id,
  };
  const withPreview = applyFrontendAnswerFeed(
    state([reasoning]),
    identity.request_id,
    feed({ previews: [preview(1, 'partial')] }),
  );
  const transcriptFinal = {
    role: 'assistant', content: 'complete', kind: 'final', channel: 'final',
    messageRef: 'msg-transcript', requestId: identity.request_id,
    sessionId: identity.session_id, runId: identity.run_id,
  };
  const reconciled = reconcileFrontendAnswerFinals({
    ...withPreview,
    messages: [...withPreview.messages, transcriptFinal],
  });

  assert.deepEqual(reconciled.messages.map(message => message.messageRef), [
    'thinking-1',
    'msg-transcript',
  ]);
  assert.equal(reconciled.messages[1].logicalId, `answer:${identity.request_id}`);
});

test('an incomplete ephemeral replay is never presented as a complete answer prefix', () => {
  const withPreview = applyFrontendAnswerFeed(
    state(),
    identity.request_id,
    feed({ previews: [preview(1, 'safe prefix')] }),
  );
  const gap = applyFrontendAnswerFeed(
    withPreview,
    identity.request_id,
    feed({
      previews: [preview(9, 'misleading suffix')],
      extra: { ephemeral_gap: true, ephemeral_replay_complete: false },
    }),
  );

  assert.equal(gap.messages.some(message => message.kind === 'provisional'), false);
  assert.equal(gap.frontendAnswerFeeds[identity.request_id].gap, true);
});

test('only the authenticated FC output contract can create an answer preview', () => {
  const wrongConnector = applyFrontendAnswerFeed(
    state(),
    identity.request_id,
    feed({ previews: [preview(1, 'must not render')], extra: { connector_id: 'telegram' } }),
  );
  const rawProvider = applyFrontendAnswerFeed(
    state(),
    identity.request_id,
    feed({ previews: [{ ...preview(1, 'raw'), semantic_kind: 'text_delta' }] }),
  );

  assert.equal(wrongConnector.messages.length, 0);
  assert.equal(rawProvider.messages.length, 0);
});

test('answer feed polling follows request scope and stops at an authoritative final', () => {
  const pending = frontendAnswerFeedsToPoll(state());
  assert.deepEqual(pending.map(item => item.requestId), [identity.request_id]);

  const completed = applyFrontendAnswerFeed(
    state(),
    identity.request_id,
    feed({ finals: [final(12)] }),
  );
  assert.deepEqual(frontendAnswerFeedsToPoll(completed), []);
});

test('a transcript final still drains its FC endpoint once before polling stops', () => {
  const transcriptFinal = {
    role: 'assistant', content: 'complete', kind: 'final', channel: 'final',
    messageRef: 'msg-transcript', requestId: identity.request_id,
    sessionId: identity.session_id, runId: identity.run_id,
  };
  const terminal = reconcileFrontendAnswerFinals({
    ...state([transcriptFinal]),
    latestRequestId: identity.request_id,
    requestPresentations: {
      [identity.request_id]: {
        ...state().requestPresentations[identity.request_id],
        phase: 'complete', executionTerminal: true,
      },
    },
  });
  assert.deepEqual(frontendAnswerFeedsToPoll(terminal).map(item => item.requestId), [identity.request_id]);

  const drained = applyFrontendAnswerFeed(terminal, identity.request_id, feed());
  assert.deepEqual(frontendAnswerFeedsToPoll(drained), []);
  assert.equal(drained.frontendAnswerFeeds[identity.request_id].terminalSynced, true);
});

test('terminal feed catch-up waits for the last page, including failed runs with files', () => {
  const failed = {
    ...state(), latestRequestId: identity.request_id,
    requestPresentations: {
      [identity.request_id]: {
        ...state().requestPresentations[identity.request_id],
        phase: 'failed', executionTerminal: true,
      },
    },
  };
  const firstPage = applyFrontendAnswerFeed(
    failed, identity.request_id, feed({ extra: { has_more: true } }),
  );
  assert.deepEqual(frontendAnswerFeedsToPoll(firstPage).map(item => item.requestId), [identity.request_id]);
  const lastPage = applyFrontendAnswerFeed(firstPage, identity.request_id, feed());
  assert.deepEqual(frontendAnswerFeedsToPoll(lastPage), []);
});

test('durable public errors retain a typed safe code without parsing display text', () => {
  const failed = {
    ...state(), latestRequestId: identity.request_id,
    requestPresentations: {
      [identity.request_id]: {
        ...state().requestPresentations[identity.request_id],
        phase: 'failed', executionTerminal: true,
      },
    },
  };
  const typed = applyFrontendAnswerFeed(
    failed,
    identity.request_id,
    feed({ finals: [failure(7, 'PROVIDER_AUTHENTICATION_FAILED')] }),
  );
  assert.equal(
    typed.requestPresentations[identity.request_id].failureCode,
    'PROVIDER_AUTHENTICATION_FAILED',
  );
  assert.equal(typed.messages.length, 1);
  assert.equal(typed.messages[0].kind, 'error', 'an error display is not an assistant final');

  const textOnly = applyFrontendAnswerFeed(
    failed,
    identity.request_id,
    feed({ finals: [failure(8, null, '[PROVIDER_AUTHENTICATION_FAILED] do not parse')] }),
  );
  assert.equal(textOnly.requestPresentations[identity.request_id].failureCode, undefined);
});

test('connection and unknown public errors are visible, terminal and idempotent without suggesting replay', () => {
  for (const code of ['PROVIDER_CONNECTION_FAILED', 'FUTURE_PUBLIC_FAILURE', null]) {
    const ownerFailure = { type: 'hashi.public-failure', version: 1, backend: 'her-v3',
      retry_action: 'verify_results', error_retryable: false, side_effects_possible: true,
      text: 'Connection interrupted. Preserve completed results; do not replay.',
      effects: { confirmed_write_count: 9, no_change_count: 2, unverified_action_count: 23 } };
    const event = { ...failure(9, code, ownerFailure.text), public_failure: ownerFailure };
    const initial = applyFrontendAnswerFeed(
      { ...state(), activeRequestId: identity.request_id, isTyping: true },
      identity.request_id,
      feed({ previews: [preview(1, 'unfinished draft')] }),
    );
    assert.equal(initial.messages[0].kind, 'provisional');
    const result = applyFrontendAnswerFeed(initial, identity.request_id, feed({ finals: [event] }));
    const error = result.messages.find(message => message.kind === 'error');
    assert.ok(error, 'Every scoped public error needs visible durable content');
    assert.equal(error.content, ownerFailure.text);
    assert.equal(error.publicFailure.retry_action, 'verify_results');
    assert.equal(result.requestPresentations[identity.request_id].phase, 'failed');
    assert.equal(result.requestPresentations[identity.request_id].publicFailureReceived, true);
    assert.equal(result.isTyping, false);
    assert.equal(result.activeRequestId, null);
    assert.ok(!result.messages.some(message => message.kind === 'final' || message.kind === 'provisional'));
    const again = applyFrontendAnswerFeed(JSON.parse(JSON.stringify(result)), identity.request_id, feed({ finals: [event] }));
    assert.equal(again.messages.filter(message => message.kind === 'error').length, 1);
    const foreign = applyFrontendAnswerFeed(state(), identity.request_id, feed({ finals: [{...event, run_id:'another-run'}] }));
    assert.equal(foreign.messages.length, 0);
  }
});

test('historical terminal requests never replay old finals at the live conversation edge', () => {
  const oldRequest = {
    requestId: 'req-old',
    sessionId: identity.session_id,
    contextGeneration: identity.context_generation,
    runId: 'run-old',
    phase: 'awaiting_final',
    executionTerminal: true,
  };
  const latestRequest = {
    requestId: 'req-latest',
    sessionId: identity.session_id,
    contextGeneration: identity.context_generation,
    runId: 'run-latest',
    phase: 'awaiting_final',
    executionTerminal: true,
  };
  const pending = frontendAnswerFeedsToPoll({
    sessionId: identity.session_id,
    contextGeneration: identity.context_generation,
    messages: [],
    latestRequestId: latestRequest.requestId,
    requestPresentations: {
      [oldRequest.requestId]: oldRequest,
      [latestRequest.requestId]: latestRequest,
    },
  });

  assert.deepEqual(pending.map(item => item.requestId), ['req-latest']);
});
