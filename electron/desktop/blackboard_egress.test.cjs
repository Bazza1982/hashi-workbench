'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { frameIsBlackboard, installBlackboardEgressGuard } = require('./blackboard_egress.cjs');

function frame(url, parent = null) {
  return { url, parent };
}

test('a frame nested inside the sandboxed document counts as the blackboard', () => {
  const outer = frame('about:srcdoc');
  assert.equal(frameIsBlackboard(outer), true);
  assert.equal(frameIsBlackboard(frame('about:blank', outer)), true);
  assert.equal(frameIsBlackboard(frame('http://127.0.0.1:3001/', outer)), true);
  assert.equal(frameIsBlackboard(frame('http://127.0.0.1:3001/')), false);
  assert.equal(frameIsBlackboard(null), false);
});

test('every request from the sandbox is cancelled before it leaves, and only those', () => {
  const calls = [];
  let registered = null;
  const session = {
    webRequest: {
      onBeforeRequest(filter, listener) {
        calls.push(filter);
        registered = listener;
      },
    },
  };
  const blocked = [];
  const dispose = installBlackboardEgressGuard(session, { log: (event, detail) => blocked.push([event, detail]) });
  assert.equal(typeof dispose, 'function');
  assert.deepEqual(calls, [{ urls: ['<all_urls>'] }]);

  const sandbox = frame('about:srcdoc');
  const verdicts = [];
  const decide = (details) => registered(details, (value) => verdicts.push(value));

  decide({ url: 'https://example.com/', resourceType: 'subFrame', frame: sandbox });
  decide({ url: 'https://example.com/beacon', resourceType: 'ping', frame: frame('about:blank', sandbox) });
  decide({ url: 'http://127.0.0.1:3001/api/state', resourceType: 'xhr', frame: sandbox });
  assert.deepEqual(verdicts, [{ cancel: true }, { cancel: true }, { cancel: true }]);
  assert.equal(blocked.length, 3);
  assert.equal(blocked[0][0], 'blackboard_egress_blocked');

  decide({ url: 'http://127.0.0.1:3001/api/system', resourceType: 'xhr', frame: frame('http://127.0.0.1:3001/') });
  assert.deepEqual(verdicts.at(-1), {});
});

test('a host without a webRequest layer is left alone', () => {
  assert.equal(installBlackboardEgressGuard(null), null);
  assert.equal(installBlackboardEgressGuard({}), null);
});
