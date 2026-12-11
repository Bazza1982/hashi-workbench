import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyDocumentWrite,
  documentEffectState,
  documentFailureCode,
  documentFailureMessage,
  isConnectionChanged,
} from './agent_document_failure_contract.js';

test('an accepted save is reported as saved', () => {
  assert.equal(classifyDocumentWrite({ accepted: true, status: 200, code: '' }), 'saved');
});

test('a revision conflict keeps the review-and-overwrite flow', () => {
  assert.equal(classifyDocumentWrite({ status: 409, code: 'pcm_conflict' }), 'conflict');
});

test('a locally rejected body stays invalid', () => {
  assert.equal(classifyDocumentWrite({ status: 400, code: 'invalid_action' }), 'invalid');
  assert.equal(classifyDocumentWrite({ status: 413, code: '' }), 'invalid');
});

test('a changed connection is not treated as a refusal or an unknown outcome', () => {
  assert.equal(classifyDocumentWrite({ status: 409, code: 'hashi_connection_changed' }), 'connection_changed');
  assert.equal(classifyDocumentWrite({ status: 409, code: 'connection_changed' }), 'connection_changed');
  assert.equal(isConnectionChanged('hashi_connection_changed'), true);
  assert.equal(isConnectionChanged(''), false);
});

test('an explicit instance refusal is presented, not read back', () => {
  const refusals = [
    { status: 401, code: 'not_authenticated' },
    { status: 401, code: '' },
    { status: 403, code: 'management_required' },
    { status: 404, code: 'agent_not_found' },
    { status: 405, code: '' },
    { status: 409, code: 'pcm_symlink_forbidden' },
    { status: 422, code: '' },
    { status: 503, code: 'hashi_connection_unavailable' },
    { status: 503, code: 'hashi_shared_token_missing' },
    { status: 404, code: 'hashi_connection_not_found' },
  ];
  for (const item of refusals) {
    assert.equal(classifyDocumentWrite(item), 'rejected', `${item.status} ${item.code}`);
  }
});

test('a gateway-declared effect state outranks the status', () => {
  // A 503 that proves the write never reached the instance is not unknown.
  assert.equal(classifyDocumentWrite({ status: 503, code: 'local_workbench_unavailable', effect: 'not_started' }), 'not_started');
  assert.equal(classifyDocumentWrite({ status: 502, code: 'outcome_unknown', effect: 'unconfirmed' }), 'uncertain');
  // An unrecognised string is not evidence of anything, so the status decides.
  assert.equal(classifyDocumentWrite({ status: 503, code: 'outcome_unknown', effect: 'started' }), 'uncertain');
  assert.equal(documentEffectState('not_started'), 'not_started');
  assert.equal(documentEffectState(''), '');
  assert.equal(documentEffectState(undefined), '');
});

test('only an unknown outcome asks for a read back', () => {
  const uncertain = [
    { status: 502, code: 'outcome_unknown' },
    { status: 504, code: 'hashi_gateway_timeout' },
    { status: 502, code: 'upstream_body_timeout' },
    { status: 500, code: '' },
    { status: 200, code: '' },
    { status: 0, code: '' },
  ];
  for (const item of uncertain) {
    assert.equal(classifyDocumentWrite(item), 'uncertain', `${item.status} ${item.code}`);
  }
});

test('a failure names the instance, the Agent and the reason', () => {
  assert.equal(documentFailureMessage({
    code: 'agent_not_found', status: 404, instanceId: 'hashi9', agentId: 'hashiko_1_1', unavailable: 'Could not open',
    reasonText: 'the instance has no such Agent',
  }), 'Could not open (hashi9 · hashiko_1_1 · the instance has no such Agent)');
});

test('a failure without a reason still says which HTTP status refused it', () => {
  assert.equal(documentFailureMessage({ status: 403, instanceId: 'hashi9', agentId: 'momo', unavailable: 'Could not open' }),
    'Could not open (hashi9 · momo · HTTP 403)');
});

test('an unknown code is shown instead of hidden', () => {
  assert.equal(documentFailureMessage({ code: 'pcm_unreadable', instanceId: 'hashi9', agentId: 'momo', unavailable: 'Could not open' }),
    'Could not open (hashi9 · momo · pcm_unreadable)');
});

test('a failure that carries nothing stays a plain sentence', () => {
  assert.equal(documentFailureMessage({ unavailable: 'Could not open' }), 'Could not open');
  assert.equal(documentFailureMessage(), '');
});

test('a malformed code is not echoed into the dialog', () => {
  assert.equal(documentFailureCode('<script>'), '');
  assert.equal(documentFailureMessage({ code: '<script>', instanceId: 'hashi9', agentId: 'momo', unavailable: 'x' }),
    'x (hashi9 · momo)');
});
