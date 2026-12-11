import assert from 'node:assert/strict';
import test from 'node:test';

import { WORKBENCH_UI_TEXT } from '../workbench-shell/workbenchText.js';
import {
  chatSendErrorFromResponseBody,
  chatSendErrorSnapshot,
  commandSendErrorFromFailure,
  commandSendErrorText,
  compatibilitySendErrorText,
  transferSendErrorText,
} from './chatSendError.js';

const UNKNOWN_REJECTION = {
  ok: false,
  accepted: false,
  state: 'rejected',
  error: 'Upstream wording must not be rendered.',
  error_code: 'session_transfer_outcome_unknown',
  transfer_id: 'trf-unknown-1',
  target_agent: 'target-agent',
  target_instance: 'HASHI3',
  session_id: 'ses-source',
  request_id: 'transfer_redirect_1',
  admission: {
    type: 'hashi.admission-receipt',
    version: 1,
    status: 'rejected',
    session_id: 'ses-source',
    run_id: null,
    request_id: 'transfer_redirect_1',
    replayed: false,
    reason: 'session_transfer_outcome_unknown',
  },
  canonical_result: {
    event_id: 'evt-command',
    message_id: 'msg-notice',
    message_event_id: 'evt-notice',
  },
};

const VERSION_REJECTION = {
  ok: false,
  error: 'Upstream compatibility wording must not be rendered.',
  error_code: 'message_freshness_unsupported',
};

const FRONTEND_VERSION_REJECTION = {
  ok: false,
  accepted: false,
  error: 'Upstream frontend compatibility wording must not be rendered.',
  code: 'frontend_message_protocol_incompatible',
  freshness_reason: 'timestamp_missing',
};

test('generic send uncertainty never invents a disconnected bridge diagnosis', () => {
  const expected = {
    en: /check the conversation/i,
    ja: /会話履歴を確認/,
    'zh-CN': /检查会话记录/,
    'zh-TW': /檢查會話記錄/,
  };
  for (const [locale, pattern] of Object.entries(expected)) {
    const text = WORKBENCH_UI_TEXT[locale].sendFailedGeneric;
    assert.match(text, pattern);
    assert.doesNotMatch(text, /check the connection|接続を確認|检查连接|檢查連線/i);
  }
});

test('version incompatibility stays typed without trusting upstream wording', () => {
  const error = chatSendErrorFromResponseBody(JSON.stringify(VERSION_REJECTION), 409);
  const snapshot = chatSendErrorSnapshot(error);

  assert.equal(error.name, 'ChatSendError');
  assert.equal(snapshot.code, 'message_freshness_unsupported');
  assert.equal(snapshot.status, 409);
  assert.equal(
    chatSendErrorSnapshot(chatSendErrorFromResponseBody(JSON.stringify(VERSION_REJECTION), 503)),
    null,
    'version compatibility disposition requires HTTP 409',
  );
});

test('version incompatibility text is localized and never suggests reconnecting', () => {
  const error = chatSendErrorFromResponseBody(JSON.stringify(VERSION_REJECTION), 409);
  const expected = {
    en: /connection is working/i,
    ja: /接続は正常/,
    'zh-CN': /连接正常/,
    'zh-TW': /連線正常/,
  };
  for (const [locale, pattern] of Object.entries(expected)) {
    const text = compatibilitySendErrorText(error, WORKBENCH_UI_TEXT[locale]);
    assert.match(text, pattern);
    assert.doesNotMatch(text, /Upstream compatibility wording/);
    assert.doesNotMatch(text, /check the connection|接続を確認して再試行|检查连接后重试|檢查連線後重試/i);
  }
  assert.equal(
    compatibilitySendErrorText(error, WORKBENCH_UI_TEXT.de),
    compatibilitySendErrorText(error, WORKBENCH_UI_TEXT.en),
  );
});

test('an outdated Workbench message contract asks for a Workbench refresh and preserves the draft', () => {
  const error = chatSendErrorFromResponseBody(JSON.stringify(FRONTEND_VERSION_REJECTION), 409);
  const snapshot = chatSendErrorSnapshot(error);
  assert.equal(snapshot.code, 'frontend_message_protocol_incompatible');
  assert.equal(snapshot.status, 409);

  const expected = {
    en: [/reload Workbench/i, /draft was kept/i],
    ja: [/Workbench を再読み込み/, /下書きは保持/],
    'zh-CN': [/刷新 Workbench/, /草稿已保留/],
    'zh-TW': [/重新整理 Workbench/, /草稿已保留/],
  };
  for (const [locale, patterns] of Object.entries(expected)) {
    const text = compatibilitySendErrorText(error, WORKBENCH_UI_TEXT[locale]);
    for (const pattern of patterns) assert.match(text, pattern);
    assert.doesNotMatch(text, /Upstream frontend compatibility wording/);
    assert.doesNotMatch(text, /check the connection|reconnect|检查连接|檢查連線/i);
  }
});

test('a misspelled slash command is shown as not found with the closest valid command', () => {
  const commandLine = '/workzoen C:\\AI-Benchmark\\';
  const error = commandSendErrorFromFailure(
    'command_menu_forbidden',
    403,
    commandLine,
    [
      { name: 'workzone', enabled: true },
      { name: 'model', enabled: true },
      { name: 'restart', enabled: false },
    ],
  );
  const snapshot = chatSendErrorSnapshot(error);

  assert.equal(snapshot.code, 'command_not_found');
  assert.equal(snapshot.status, 403);
  assert.equal(snapshot.command, '/workzoen');
  assert.equal(snapshot.suggestedCommand, '/workzone C:\\AI-Benchmark\\');
  assert.equal(snapshot.reasonCode, 'command_menu_forbidden');
  for (const locale of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    const text = commandSendErrorText(error, WORKBENCH_UI_TEXT[locale]);
    assert.ok(text.includes('/workzoen'));
    assert.ok(text.includes('/workzone C:\\AI-Benchmark\\'));
    assert.doesNotMatch(text, /command_menu_forbidden|check the connection|接続を確認|检查连接|檢查連線/i);
  }
  assert.equal(
    commandSendErrorText(error, WORKBENCH_UI_TEXT['zh-CN']),
    '未执行：没有 /workzoen 这个命令。您是否想输入 /workzone C:\\AI-Benchmark\\？',
  );
});

test('a known but disabled command stays distinct from an unknown command', () => {
  const error = commandSendErrorFromFailure(
    'command_menu_forbidden',
    403,
    '/workzone C:\\private',
    [{ name: 'workzone', enabled: false }],
  );
  const snapshot = chatSendErrorSnapshot(error);

  assert.equal(snapshot.code, 'command_menu_forbidden');
  assert.equal(snapshot.command, '/workzone');
  assert.equal(snapshot.suggestedCommand, null);
  for (const locale of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    const text = commandSendErrorText(error, WORKBENCH_UI_TEXT[locale]);
    assert.ok(text.includes('/workzone'));
    assert.doesNotMatch(text, /command_menu_forbidden|check the connection|接続を確認|检查连接|檢查連線/i);
  }
});

test('an authorized command denial explains access policy instead of interface support', () => {
  const error = commandSendErrorFromFailure('command_menu_forbidden', 403, '/reboot max',
    [{ name: 'reboot', enabled: true }]);
  const english = commandSendErrorText(error, WORKBENCH_UI_TEXT.en);
  assert.match(english, /access|permission|authoriz/i);
  assert.doesNotMatch(english, /not available in this interface/i);
  assert.match(commandSendErrorText(error, WORKBENCH_UI_TEXT['zh-CN']), /权限|授权/);
});

test('a relayed credential refusal keeps its own explanation after widening', () => {
  // The proxy answers 403 with `command_admin_auth_required`; the composer only
  // sees `command_failed` plus `reasonCode`. Saying "check the arguments" would
  // hide the real fix, so the refusal keeps the denial copy in every locale.
  for (const reasonCode of [
    'command_admin_auth_required',
    'command_remote_auth_required',
    'command_admin_token_transport_refused',
    'command_menu_auth_rejected',
  ]) {
    const error = commandSendErrorFromFailure(reasonCode, 403, '/hashideploy');
    const snapshot = chatSendErrorSnapshot(error);
    assert.equal(snapshot.code, 'command_failed', reasonCode);
    assert.equal(snapshot.reasonCode, reasonCode);
    assert.equal(snapshot.command, '/hashideploy');
    for (const locale of ['en', 'ja', 'zh-CN', 'zh-TW']) {
      const text = commandSendErrorText(error, WORKBENCH_UI_TEXT[locale]);
      assert.ok(text.includes('/hashideploy'), `${reasonCode} ${locale}`);
      assert.doesNotMatch(text, new RegExp(reasonCode), `${reasonCode} ${locale}`);
      assert.doesNotMatch(text, /参数|引数|arguments/i, `${reasonCode} ${locale}`);
    }
    assert.match(commandSendErrorText(error, WORKBENCH_UI_TEXT.en), /denied/i);
    assert.match(commandSendErrorText(error, WORKBENCH_UI_TEXT['zh-CN']), /拒绝/);
  }
});

test('other command failures receive safe actionable categories instead of raw internal codes', () => {
  const cases = [
    ['command_menu_outcome_unknown', 'command_outcome_unknown'],
    ['command_menu_command_invalid', 'command_submission_invalid'],
    ['private_backend_failure', 'command_failed'],
  ];
  for (const [rawCode, expectedCode] of cases) {
    const error = commandSendErrorFromFailure(rawCode, 400, '/workzone', []);
    const snapshot = chatSendErrorSnapshot(error);
    const text = commandSendErrorText(error, WORKBENCH_UI_TEXT['zh-CN']);
    assert.equal(snapshot.code, expectedCode);
    assert.doesNotMatch(text, new RegExp(rawCode));
    assert.doesNotMatch(text, /检查连接/);
  }
});

test('an unknown command outcome names the command and says it may still be running', () => {
  const error = commandSendErrorFromFailure('command_menu_outcome_unknown', 504, '/hashideploy', [], {});
  for (const locale of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    const text = commandSendErrorText(error, WORKBENCH_UI_TEXT[locale]);
    assert.ok(text.includes('/hashideploy'), `${locale} names the command`);
    assert.doesNotMatch(text, /\{command\}/u, `${locale} leaves no placeholder`);
    assert.doesNotMatch(text, /检查当前状态|檢查目前狀態|current state|現在の状態/u, `${locale} stops sending the operator to a state they cannot see`);
  }
  assert.match(commandSendErrorText(error, WORKBENCH_UI_TEXT.en), /did not answer in time|connection dropped/i);
  assert.match(commandSendErrorText(error, WORKBENCH_UI_TEXT.en), /do not send it again/i);
  assert.match(commandSendErrorText(error, WORKBENCH_UI_TEXT['zh-CN']), /命令可能仍在后台执行/);
  assert.match(commandSendErrorText(error, WORKBENCH_UI_TEXT['zh-CN']), /勿重复发送/);
  assert.match(commandSendErrorText(error, WORKBENCH_UI_TEXT['zh-TW']), /勿重複送出/);
});

test('/sys semantic failures display the validated actionable backend message', () => {
  const publicMessage = '槽位 1 已有内容。若要覆盖，请使用 /sys 1 replace <message>。';
  const error = commandSendErrorFromFailure(
    'sys_slot_occupied',
    400,
    '/sys 1 save duplicate',
    [{ name: 'sys', enabled: true }],
    { error_message: publicMessage },
  );
  const snapshot = chatSendErrorSnapshot(error);
  assert.equal(snapshot.code, 'command_failed');
  assert.equal(snapshot.reasonCode, 'sys_slot_occupied');
  assert.equal(snapshot.publicMessage, publicMessage);
  assert.equal(commandSendErrorText(error, WORKBENCH_UI_TEXT['zh-CN']), publicMessage);
});

test('unknown transfer rejection stays typed without inventing acceptance or redirect', () => {
  const error = chatSendErrorFromResponseBody(JSON.stringify(UNKNOWN_REJECTION), 409);
  const snapshot = chatSendErrorSnapshot(error);

  assert.equal(snapshot.code, 'session_transfer_outcome_unknown');
  assert.equal(snapshot.status, 409);
  assert.equal(snapshot.accepted, false);
  assert.equal(snapshot.transferId, 'trf-unknown-1');
  assert.equal(snapshot.targetAgent, 'target-agent');
  assert.equal(snapshot.targetInstance, 'HASHI3');
  assert.equal(snapshot.runId, null);
  assert.equal(snapshot.redirect, null);
  assert.equal(snapshot.canonicalResult.messageId, 'msg-notice');

  for (const invalid of [
    [JSON.stringify({ ...UNKNOWN_REJECTION, accepted: true }), 409],
    [JSON.stringify(UNKNOWN_REJECTION), 202],
  ]) {
    assert.equal(
      chatSendErrorSnapshot(chatSendErrorFromResponseBody(...invalid)),
      null,
      'transfer disposition requires HTTP 409 and accepted=false',
    );
  }
});

test('transfer rejection text is localized for active locales with English frozen-locale fallback', () => {
  const unknown = chatSendErrorFromResponseBody(JSON.stringify(UNKNOWN_REJECTION), 409);
  for (const locale of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    const text = transferSendErrorText(unknown, WORKBENCH_UI_TEXT[locale]);
    assert.ok(text);
    assert.match(text, /trf-unknown-1/);
    assert.doesNotMatch(text, /Upstream wording/);
    assert.doesNotMatch(text, /check the connection|接続を確認して再試行|检查连接后重试|檢查連線後重試/i);
  }
  assert.equal(
    transferSendErrorText(unknown, WORKBENCH_UI_TEXT.de),
    transferSendErrorText(unknown, WORKBENCH_UI_TEXT.en),
  );

  const transferred = chatSendErrorFromResponseBody(JSON.stringify({
    ...UNKNOWN_REJECTION,
    error_code: 'session_transferred',
    transfer_id: 'trf-accepted-1',
    admission: { ...UNKNOWN_REJECTION.admission, reason: 'session_transferred' },
    redirect: {
      transfer_id: 'trf-accepted-1',
      target_agent: 'target-agent',
      target_instance: 'HASHI3',
    },
  }), 409);
  const text = transferSendErrorText(transferred, WORKBENCH_UI_TEXT.en);
  assert.match(text, /target-agent/);
  assert.match(text, /HASHI3/);
  assert.doesNotMatch(text, /check the connection|try again/i);
});

test('a refusal made before dispatch reads as not run, never as unknown', () => {
  // command_ui_proxy answers 503 command_menu_remote_required before it
  // forwards anything, so the operator must be told the command did not run —
  // the unknown-outcome line would send them hunting for a run that never
  // started, and would hide that the draft is retryable.
  const refusal = commandSendErrorFromFailure(
    'command_menu_remote_required', 503, '/hashideploy', null, null);
  for (const locale of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    const text = commandSendErrorText(refusal, WORKBENCH_UI_TEXT[locale]);
    assert.ok(text, locale);
    const unknown = commandSendErrorText(
      commandSendErrorFromFailure('command_menu_outcome_unknown', 502, '/hashideploy'), WORKBENCH_UI_TEXT[locale]);
    assert.notEqual(text, unknown, locale);
  }
  assert.match(commandSendErrorText(refusal, WORKBENCH_UI_TEXT.en), /could not submit/i);
  // A client-side refusal has no typed response at all: the bare code still
  // has to produce the same "not run" sentence.
  assert.match(commandSendErrorText('chat_session_changed', WORKBENCH_UI_TEXT.en), /could not submit/i);
  assert.equal(
    commandSendErrorText('chat_session_changed', WORKBENCH_UI_TEXT.de),
    commandSendErrorText('chat_session_changed', WORKBENCH_UI_TEXT.en),
  );
  // The generic failure wording ("check the command and its arguments") is the
  // wrong fix for a refusal that never left Workbench.
  assert.doesNotMatch(commandSendErrorText(refusal, WORKBENCH_UI_TEXT.en), /arguments/i);
});
