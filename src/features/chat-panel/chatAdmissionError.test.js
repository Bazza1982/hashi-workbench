import assert from 'node:assert/strict';
import test from 'node:test';
import { admissionSendErrorText, chatSendErrorFromResponseBody, chatSendErrorSnapshot } from './chatSendError.js';
import { WORKBENCH_UI_TEXT } from '../workbench-shell/workbenchText.js';

const diagnosticRef = 'fcerr_' + 'a'.repeat(24);
const message = '接收入队失败：回执无法确认。请先核对会话。\n诊断编号：' + diagnosticRef;
const receipt = { ok: false, accepted: null, retry_safe: false,
  error_code: 'chat_admission_unconfirmed', diagnostic_ref: diagnosticRef, error: message };

test('a typed uncertain admission keeps the complete reason through the persisted send-error view', () => {
  const error = chatSendErrorFromResponseBody(JSON.stringify(receipt), 503);
  const saved = chatSendErrorSnapshot(error);
  assert.equal(saved.publicMessage, message);
  assert.equal(saved.diagnosticRef, diagnosticRef);
  assert.equal(admissionSendErrorText(saved, WORKBENCH_UI_TEXT['zh-CN']), message);
});

test('malformed or uncorrelated upstream details use the localized unknown-result message', () => {
  for (const body of [
    { ...receipt, diagnostic_ref: 'invalid', error: 'private-path token=private-secret' },
    { ...receipt, error: 'Uncorrelated upstream text' },
    { ...receipt, error: message + '\u0000unsafe' },
  ]) {
    const error = chatSendErrorFromResponseBody(JSON.stringify(body), 503);
    for (const locale of ['en', 'ja', 'zh-CN', 'zh-TW', 'de']) {
      assert.equal(admissionSendErrorText(error, WORKBENCH_UI_TEXT[locale]),
        WORKBENCH_UI_TEXT[locale].sendFailedGeneric);
    }
  }
});

test('an ordinary server error cannot masquerade as a typed unconfirmed admission', () => {
  for (const body of [{ ...receipt, accepted: false }, { ...receipt, retry_safe: true },
    { ...receipt, error_code: 'other_error' }]) {
    const error = chatSendErrorFromResponseBody(JSON.stringify(body), 503);
    assert.equal(admissionSendErrorText(error, WORKBENCH_UI_TEXT['zh-CN']), null);
  }
});

test('known attachment rejection preserves numeric limits through localized error snapshots', () => {
  for (const code of ['attachment_too_large', 'attachments_too_large', 'too_many_attachments', 'attachment_upload_too_large']) {
    const body = { ok: false, error_code: code, accepted: false, actual: 4, maximum: 2, error: 'private-path token=private-secret' };
    const error = chatSendErrorFromResponseBody(JSON.stringify(body), 413);
    const saved = chatSendErrorSnapshot(error);
    assert.equal(saved.code, code);
    assert.equal(saved.actual, code === 'attachment_upload_too_large' ? undefined : 4);
    assert.equal(saved.maximum, 2);
    for (const locale of ['en', 'ja', 'zh-CN', 'zh-TW', 'de']) {
      const text = admissionSendErrorText(saved, WORKBENCH_UI_TEXT[locale]);
      if (code !== 'attachment_upload_too_large') assert.match(text, /4/);
      assert.match(text, /2/);
      assert.doesNotMatch(text, /private-path|private-secret/);
      assert.notEqual(text, WORKBENCH_UI_TEXT[locale].sendFailedGeneric);
    }
  }
  for (const extra of [{ accepted: null }, { actual: -1 }, { maximum: 'private-secret' }]) {
    const error = chatSendErrorFromResponseBody(JSON.stringify({ ok: false, error_code: 'attachment_too_large', accepted: false, actual: 4, maximum: 2, ...extra }), 413);
    assert.equal(chatSendErrorSnapshot(error), null);
  }
});
