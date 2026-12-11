import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ChatUnreadStore } from '../../../server/chat_unread_store.js';
import {
  CHAT_UNREAD_SCHEMA_VERSION,
  createUnreadScopeToken,
  emptyUnreadLedger,
  unreadSummary,
} from '../../../shared/chat_unread_contract.js';
import {
  acknowledgeUnreadSnapshot,
  captureUnreadSnapshot,
  observeUnreadMessages,
} from './unreadPolicy.js';
import { createUnreadRemoteStorage } from './unreadRemoteStorage.js';

const scope = createUnreadScopeToken({
  connectionId: 'hashi1',
  agentId: 'zhaojun',
  sessionId: 'session-a',
  contextGeneration: 1,
});
const message = (revision) => ({
  messageRef: 'answer-a', role: 'assistant', channel: 'answer', revision,
  content: `visible version ${revision}`,
});
const baseline = (id) => observeUnreadMessages(emptyUnreadLedger(), [], {
  snapshotReady: true, baselineMessages: [], baselineId: id, replayComplete: true,
});
const observed = (ledger, revision) => observeUnreadMessages(ledger, [message(revision)]);
const read = (ledger) => acknowledgeUnreadSnapshot(
  ledger,
  captureUnreadSnapshot(ledger, scope),
  scope,
);


test('HTTP failures retain safe status/code and never expose the response body', async () => {
  for (const body of [
    {error_code:'chat_unread_store_unavailable',error:'private response content'},
    {error_code:'secret=not-a-code',error:'private response content'},
    null,
  ]) {
    const response = new Response(
      body === null ? '<html>private response content</html>' : JSON.stringify(body), {
        status: body === null ? 502 : 503,
        headers: { 'Content-Type': body === null ? 'text/html; charset=utf-8' : 'application/problem+json' },
      });
    const client = createUnreadRemoteStorage({ fetch: async () => response });
    try {
      await assert.rejects(client.sync({[scope]:baseline('failure')}),error=>{
        assert.equal(error.status,response.status);
        assert.equal(error.code,'unread_sync_failed');
        assert.equal(error.serverCode,body?.error_code==='chat_unread_store_unavailable'?body.error_code:undefined);
        assert.doesNotMatch(JSON.stringify(error)+error.message,/private response|secret=/u);
        return true;
      });
      assert.equal(response.bodyUsed, body !== null);
    } finally {client.close();}
  }
});

test('two isolated clients merge received/read high-water through the Workbench service', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-unread-client-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ChatUnreadStore({ stateDir: root });
  let requests = 0;
  const fetchImpl = async (_url, options) => {
    requests += 1;
    return new Response(JSON.stringify(store.sync(JSON.parse(options.body))), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const desktop = createUnreadRemoteStorage({ fetch: fetchImpl });
  const mobile = createUnreadRemoteStorage({ fetch: fetchImpl });
  try {
    const desktopUnread = observed(baseline('desktop-baseline'), 1);
    const first = await desktop.sync({ [scope]: desktopUnread });
    assert.equal(unreadSummary(first.ledgers[scope]).count, 1);

    const mobileLateBaseline = observeUnreadMessages(emptyUnreadLedger(), [message(1)], {
      snapshotReady: true,
      baselineMessages: [message(1)],
      baselineId: 'mobile-baseline',
      replayComplete: true,
    });
    const joined = await mobile.sync({ [scope]: mobileLateBaseline });
    assert.equal(joined.ledgers[scope].baselineId, 'desktop-baseline');
    assert.equal(unreadSummary(joined.ledgers[scope]).count, 1);

    await mobile.sync({ [scope]: read(joined.ledgers[scope]) });
    const desktopAfterRead = await desktop.sync({ [scope]: desktopUnread }, { poll: true });
    assert.equal(unreadSummary(desktopAfterRead.ledgers[scope]).count, 0);

    const nextVersion = observed(desktopAfterRead.ledgers[scope], 2);
    await desktop.sync({ [scope]: nextVersion });
    const mobileAfterReply = await mobile.sync({ [scope]: joined.ledgers[scope] }, { poll: true });
    assert.equal(unreadSummary(mobileAfterReply.ledgers[scope]).count, 1);

    const beforeNoop = requests;
    await mobile.sync({ [scope]: mobileAfterReply.ledgers[scope] });
    assert.equal(requests, beforeNoop, 'unchanged state does not poll without an invalidation');
    const persisted = fs.readdirSync(store.scopeDir)
      .map(name => fs.readFileSync(path.join(store.scopeDir, name), 'utf8')).join('');
    assert.doesNotMatch(persisted, /visible version|https?:\/\//u);
  } finally {
    desktop.close();
    mobile.close();
  }
});

test('a merged server ledger does not make the same local candidate upload forever', async () => {
  let requests = 0;
  const remote = createUnreadRemoteStorage({
    fetch: async (_url, options) => {
      requests += 1;
      const body = JSON.parse(options.body);
      return new Response(JSON.stringify({
        schema_version: CHAT_UNREAD_SCHEMA_VERSION,
        committed: true,
        revision: 7,
        scopes: body.scopes.map((item) => ({
          scope_token: item.scope_token,
          revision: 7,
          ledger: emptyUnreadLedger(),
        })),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  const candidate = observed(baseline('candidate-baseline'), 1);
  await remote.sync({ [scope]: candidate });
  await remote.sync({ [scope]: candidate });
  assert.equal(requests, 1);
  remote.close();
});

test('a response without an explicit durable commit never acknowledges the upload', async () => {
  let requests = 0;
  const candidate = observed(baseline('candidate-baseline'), 1);
  const remote = createUnreadRemoteStorage({
    fetch: async (_url, options) => {
      requests += 1;
      const body = JSON.parse(options.body);
      return new Response(JSON.stringify({
        schema_version: CHAT_UNREAD_SCHEMA_VERSION,
        ...(requests > 1 ? { committed: true } : {}),
        revision: requests,
        scopes: body.scopes.map((item) => ({
          scope_token: item.scope_token,
          revision: requests,
          ledger: item.ledger || emptyUnreadLedger(),
        })),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  await assert.rejects(
    remote.sync({ [scope]: candidate }),
    (error) => error?.code === 'unread_sync_response_invalid',
  );
  await remote.sync({ [scope]: candidate });
  await remote.sync({ [scope]: candidate });
  assert.equal(requests, 2, 'the first uncommitted response was retried, then acknowledged');
  remote.close();
});

test('rejected multi-scope responses cannot advance revisions or partially acknowledge writes', async () => {
  const other = createUnreadScopeToken({ sessionId: 'session-b', contextGeneration: 1 });
  const first = observed(baseline('first'), 1), second = baseline('second');
  for (const mode of ['invalid-row', 'missing-write-ack']) {
    const requests = [];
    const remote = createUnreadRemoteStorage({ fetch: async (_url, options) => {
      const payload = JSON.parse(options.body); requests.push(payload);
      const rows = payload.scopes.map(item => ({ scope_token: item.scope_token,
        revision: 7, ledger: item.ledger || emptyUnreadLedger() }));
      if (requests.length === 1) {
        if (mode === 'invalid-row') rows[1].revision = -1;
        else rows.pop();
      }
      return Response.json({ schema_version: CHAT_UNREAD_SCHEMA_VERSION,
        committed: true, revision: 7, scopes: rows });
    } });
    await assert.rejects(remote.sync({ [scope]: first, [other]: second }),
      error => error.code === 'unread_sync_response_invalid');
    await remote.sync({ [scope]: first, [other]: second }, { poll: true });
    assert.deepEqual(requests[1].scopes.map(item => item.known_revision), [0, 0], mode);
    assert.deepEqual(requests[1].scopes.map(item => item.ledger), [first, second], mode);
    await remote.sync({ [scope]: first, [other]: second });
    assert.equal(requests.length, 2, 'only a fully validated successful receipt acknowledges candidates');
    remote.close();
  }
});

test('initial pull never uploads a local candidate and the next dirty sync still can', async () => {
  const requests = [];
  const remote = createUnreadRemoteStorage({
    fetch: async (_url, options) => {
      const body = JSON.parse(options.body);
      requests.push(body);
      return new Response(JSON.stringify({
        schema_version: CHAT_UNREAD_SCHEMA_VERSION,
        committed: true,
        revision: requests.length,
        scopes: body.scopes.map((item) => ({
          scope_token: item.scope_token,
          revision: requests.length,
          ledger: emptyUnreadLedger(),
        })),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  const candidate = observed(baseline('candidate-baseline'), 1);
  await remote.sync({ [scope]: candidate }, { pullOnly: true });
  await remote.sync({ [scope]: candidate });
  assert.equal(Object.hasOwn(requests[0].scopes[0], 'ledger'), false);
  assert.deepEqual(requests[1].scopes[0].ledger, candidate);
  remote.close();
});

test('local changes upload only dirty scopes while an explicit poll reconciles every active scope', async () => {
  const secondScope = createUnreadScopeToken({
    connectionId: 'hashi1',
    agentId: 'ling',
    sessionId: 'session-b',
    contextGeneration: 1,
  });
  const requests = [];
  const remote = createUnreadRemoteStorage({
    fetch: async (_url, options) => {
      const body = JSON.parse(options.body);
      requests.push(body);
      return new Response(JSON.stringify({
        schema_version: CHAT_UNREAD_SCHEMA_VERSION,
        committed: true,
        revision: requests.length,
        scopes: body.scopes.map((item) => ({
          scope_token: item.scope_token,
          revision: requests.length,
          ledger: item.ledger || emptyUnreadLedger(),
        })),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  const first = observed(baseline('first'), 1);
  const second = baseline('second');
  await remote.sync({ [scope]: first, [secondScope]: second });
  await remote.sync({ [scope]: observed(first, 2), [secondScope]: second });
  await remote.sync({ [scope]: observed(first, 2), [secondScope]: second }, { poll: true });
  assert.equal(requests[0].scopes.length, 2);
  assert.deepEqual(requests[1].scopes.map(item => item.scope_token), [scope]);
  assert.equal(requests[2].scopes.length, 2);
  remote.close();

});

// One user action that outgrows a single request commits as a logical group. A
// group whose publish could not be undone, or whose receipt never came back,
// must still tell the page exactly what the service holds.
const groupScopes = (count) => Array.from({ length: count }, (_, index) => createUnreadScopeToken({
  connectionId: 'hashi1', agentId: 'zhaojun', sessionId: `session-group-${index}`, contextGeneration: 1,
}));
const readCandidate = (scopeToken, id) => {
  const base = observed(baseline(id), 1);
  return acknowledgeUnreadSnapshot(base, captureUnreadSnapshot(base, scopeToken), scopeToken);
};
const groupCandidates = (tokens) => Object.fromEntries(
  tokens.map((token, index) => [token, readCandidate(token, `group-baseline-${index}`)]),
);
function groupCommitTransport(onPublish, onPull) {
  const phases = [];
  const fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    const phase = body.logical_commit?.phase;
    phases.push(phase || 'sync');
    if (phase === 'begin') {
      return Response.json({ schema_version: CHAT_UNREAD_SCHEMA_VERSION, logical_commit: { id: 'commit-1', max_scopes: 2048 } });
    }
    if (phase === 'stage') {
      return Response.json({
        schema_version: CHAT_UNREAD_SCHEMA_VERSION, committed: false, staged: true,
        logical_commit: { id: 'commit-1', staged_scopes: body.scopes.length },
      });
    }
    if (phase === 'publish') return onPublish(body);
    if (phase === 'abort') {
      return Response.json({ schema_version: CHAT_UNREAD_SCHEMA_VERSION, committed: false, aborted: true });
    }
    return onPull(body);
  };
  return { fetch, phases };
}

test('a group publish that could not be undone reports the records it kept', async () => {
  const tokens = groupScopes(129);
  const candidates = groupCandidates(tokens);
  const durable = tokens[0];
  const { fetch, phases } = groupCommitTransport(
    () => Response.json({
      ok: false,
      error_code: 'chat_unread_commit_partial',
      durable_scopes: [{ scope_token: durable, revision: 9, ledger: candidates[durable] }],
    }, { status: 503 }),
    () => { throw new Error('a named receipt needs no verification read'); },
  );
  const remote = createUnreadRemoteStorage({ fetch });
  let failure = null;
  try { await remote.sync(candidates, { atomic: true }); } catch (error) { failure = error; }
  assert.deepEqual(failure?.partialResult?.committedScopes, [durable],
    'the record the service kept reaches the page');
  assert.equal(failure.partialResult.failedScopes.length, 128);
  assert.deepEqual(failure.partialResult.unverifiedScopes, []);
  assert.ok(!phases.includes('sync'), 'the receipt already named the durable records');
  remote.close();
});

test('a group publish whose receipt never arrived is proven by reading the records back', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-unread-verify-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // The service itself answers the verification read, so the per-request bound
  // is the real one: a 129-member group can only be proven by reading it back
  // in as many requests as it took to write.
  const service = new ChatUnreadStore({ stateDir: root });
  const tokens = groupScopes(129);
  const candidates = groupCandidates(tokens);
  const seed = (batch) => service.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: batch.map((token) => ({ scope_token: token, known_revision: 0, ledger: candidates[token] })),
  });
  seed(tokens.slice(0, 128));
  seed(tokens.slice(128));
  const pulls = [];
  const { fetch, phases } = groupCommitTransport(
    () => { throw new TypeError('connection dropped after the request was sent'); },
    (body) => {
      pulls.push(body.scopes.length);
      try {
        return Response.json(service.sync(body));
      } catch (error) {
        return Response.json(
          { ok: false, error_code: error.code || 'chat_unread_sync_failed' },
          { status: error.status || 500 },
        );
      }
    },
  );
  const remote = createUnreadRemoteStorage({ fetch });
  let failure = null;
  try { await remote.sync(candidates, { atomic: true }); } catch (error) { failure = error; }
  assert.equal(failure?.code, 'unread_sync_unavailable');
  assert.equal(failure.partialResult.committedScopes.length, 129,
    'a record the verification read proves is settled, not guessed');
  assert.deepEqual(failure.partialResult.failedScopes, []);
  assert.deepEqual(failure.partialResult.unverifiedScopes, []);
  assert.ok(phases.includes('sync'), 'the client verified instead of assuming');
  assert.deepEqual(pulls, [128, 1],
    'a group larger than one request is read back in requests the service accepts');
  remote.close();
});

// A receipt that mixes "these records are durable" with "these are unknown" is
// only partly good news: a row that still sits at an older watermark proves the
// group did not land there, and must never be reported as read.
test('a mixed receipt only counts records whose ledger really covers the write', async () => {
  const tokens = groupScopes(129);
  const candidates = groupCandidates(tokens);
  const staleLedger = baseline('stale-watermark');
  const { fetch } = groupCommitTransport(
    () => Response.json({
      ok: false,
      error_code: 'chat_unread_commit_partial',
      durable_scopes: [{ scope_token: tokens[0], revision: 9, ledger: staleLedger }],
      unverified_scopes: [tokens[1]],
    }, { status: 503 }),
    () => { throw new Error('a mixed receipt names what it holds'); },
  );
  const remote = createUnreadRemoteStorage({ fetch });
  let failure = null;
  try { await remote.sync(candidates, { atomic: true }); } catch (error) { failure = error; }
  assert.deepEqual(failure?.partialResult?.committedScopes, [],
    'an older record is not this write landing');
  assert.ok(failure.partialResult.failedScopes.includes(tokens[0]),
    'the record that stayed behind is a failure, not a success');
  assert.deepEqual(failure?.partialResult?.unverifiedScopes, [tokens[1]],
    'the record the service could not establish is still reported as unknown');
  remote.close();
});

test('a group publish that cannot be verified is reported as undetermined', async () => {
  const tokens = groupScopes(129);
  const candidates = groupCandidates(tokens);
  const { fetch } = groupCommitTransport(
    () => { throw new TypeError('connection dropped after the request was sent'); },
    () => { throw new TypeError('the verification read failed too'); },
  );
  const remote = createUnreadRemoteStorage({ fetch });
  let failure = null;
  try { await remote.sync(candidates, { atomic: true }); } catch (error) { failure = error; }
  assert.equal(failure?.partialResult?.unverifiedScopes?.length, 129,
    'every record whose fate is unknown is named');
  assert.deepEqual(failure.partialResult.committedScopes, []);
  assert.deepEqual(failure.partialResult.failedScopes, [],
    'an unknown outcome is never reported as a plain failure');
  remote.close();
});

// The poll is the highest-frequency caller (tens of thousands a day). Listing a
// scope is cheap; re-sending its whole ledger is not. Once a candidate has been
// acknowledged, the next polls must list the scope without uploading it again.
test('a poll of unchanged unread state lists scopes without re-uploading their ledgers', async () => {
  const bodies = [];
  const remote = createUnreadRemoteStorage({
    fetch: async (_url, options) => {
      const body = JSON.parse(options.body);
      bodies.push(body);
      return Response.json({
        schema_version: CHAT_UNREAD_SCHEMA_VERSION,
        committed: true,
        revision: 4,
        scopes: body.scopes.map((item) => ({
          scope_token: item.scope_token,
          revision: 4,
          ledger: item.ledger || emptyUnreadLedger(),
        })),
      });
    },
  });
  const candidate = observed(baseline('poll-baseline'), 1);
  await remote.sync({ [scope]: candidate });
  for (let index = 0; index < 4; index += 1) await remote.sync({ [scope]: candidate }, { poll: true });
  assert.equal(bodies.length, 5, 'the poll still reconciles with the service');
  assert.equal(bodies[0].scopes[0].ledger === undefined, false, 'the first exchange carries the write');
  for (const body of bodies.slice(1)) {
    assert.equal(body.scopes[0].scope_token, scope, 'the unchanged scope is still listed');
    assert.equal(body.scopes[0].ledger, undefined, 'an unchanged ledger is never uploaded again');
  }
  remote.close();
});

test('a ledger the service stores in a different key order is not uploaded again', async () => {
  const reorder = (value) => {
    if (Array.isArray(value)) return value.map(reorder);
    if (!value || typeof value !== 'object') return value;
    const keys = Object.keys(value).reverse();
    return Object.fromEntries(keys.map((key) => [key, reorder(value[key])]));
  };
  const bodies = [];
  const remote = createUnreadRemoteStorage({
    fetch: async (_url, options) => {
      const body = JSON.parse(options.body);
      bodies.push(body);
      return Response.json({
        schema_version: CHAT_UNREAD_SCHEMA_VERSION,
        committed: true,
        revision: 9,
        scopes: body.scopes.map((item) => ({
          scope_token: item.scope_token,
          revision: 9,
          // Same content, different property order: the merge on the service
          // rebuilt the record, which used to read as new content.
          ledger: reorder(item.ledger || emptyUnreadLedger()),
        })),
      });
    },
  });
  const candidate = observed(observed(baseline('order-baseline'), 1), 2);
  await remote.sync({ [scope]: candidate });
  await remote.sync({ [scope]: candidate }, { poll: true });
  await remote.sync({ [scope]: candidate }, { poll: true });
  assert.equal(bodies.length, 3);
  assert.equal(bodies[0].scopes[0].ledger === undefined, false);
  assert.equal(bodies[1].scopes[0].ledger, undefined,
    'a reordered but identical ledger is not a change');
  assert.equal(bodies[2].scopes[0].ledger, undefined);
  remote.close();
});

test('a ledger that really changed is still uploaded', async () => {
  const bodies = [];
  const remote = createUnreadRemoteStorage({
    fetch: async (_url, options) => {
      const body = JSON.parse(options.body);
      bodies.push(body);
      return Response.json({
        schema_version: CHAT_UNREAD_SCHEMA_VERSION,
        committed: true,
        revision: 5,
        scopes: body.scopes.map((item) => ({
          scope_token: item.scope_token,
          revision: 5,
          ledger: item.ledger || emptyUnreadLedger(),
        })),
      });
    },
  });
  const first = observed(baseline('change-baseline'), 1);
  await remote.sync({ [scope]: first });
  const second = observed(first, 2);
  await remote.sync({ [scope]: second }, { poll: true });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].scopes[0].ledger === undefined, false,
    'a scope that gained an unread message still uploads');
  remote.close();
});

// A page load reads its unread state back before it writes anything. Re-uploading
// every scope after that read is the same 62KB round trip twice for no change.
test('state read back from the service is not uploaded again as if it were new', async () => {
  const stored = observed(observed(baseline('hydrate-baseline'), 1), 2);
  const bodies = [];
  const remote = createUnreadRemoteStorage({
    fetch: async (_url, options) => {
      const body = JSON.parse(options.body);
      bodies.push(body);
      return Response.json({
        schema_version: CHAT_UNREAD_SCHEMA_VERSION,
        committed: true,
        revision: 3,
        scopes: body.scopes.map((item) => ({
          scope_token: item.scope_token,
          revision: 3,
          ledger: stored,
        })),
      });
    },
  });
  await remote.sync({ [scope]: emptyUnreadLedger() }, { poll: true, pullOnly: true });
  assert.equal(bodies[0].scopes[0].ledger, undefined, 'the hydration read is read-only');
  const uploaded = await remote.sync({ [scope]: stored }, { poll: true });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].scopes[0].ledger, undefined,
    'the ledger the service just reported is not pushed back');
  remote.close();
});
