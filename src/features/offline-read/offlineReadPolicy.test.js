import assert from 'node:assert/strict';
import test from 'node:test';
import {
  offlineReadEnabled,
  endpointFingerprint,
  offlineDisplayConnectionScope,
  setOfflineReadEnabled,
  offlineReadScope,
  sanitizeOfflineMessage,
  makeOfflineSnapshot,
  patchOfflineSnapshotIdentity,
  resolveAgentSessionId,
  resolveConfirmedSessionId,
  OFFLINE_READ_PREF_KEY,
  OFFLINE_READ_MAX_MESSAGES_PER_AGENT,
  offlineReadConnectionMarker,
  mergeCommittedOfflineReadRows,
  offlineReadSnapshotFingerprint,
  offlineReadViewFromRows,
  selectOfflineReadRows,
} from './offlineReadPolicy.js';
import { projectAgentMembers, projectRosterSections } from '../roster/rosterPolicy.js';

test('offline local features use the original endpoint and never double-hash or switch a cached scope', () => {
  const endpoint='https://local.example', saved=endpointFingerprint(endpoint);
  assert.equal(offlineDisplayConnectionScope(endpoint, saved),endpoint);
  assert.equal(offlineDisplayConnectionScope(endpoint, ''),endpoint);
  assert.equal(offlineDisplayConnectionScope('https://other.example', saved),'');
  assert.equal(offlineDisplayConnectionScope('', saved),'');
});

test('offline read scope isolates connection endpoint agent session and generation', () => {
  const a = offlineReadScope({ accountId:'u', connectionId:'c', endpoint:'https://a/', agentId:'x', sessionId:'s', contextGeneration:1 });
  const b = offlineReadScope({ accountId:'u', connectionId:'c', endpoint:'https://b/', agentId:'x', sessionId:'s', contextGeneration:1 });
  assert.ok(a); assert.notEqual(a,b);
});

test('committed projection replaces the active scope and respects same-transaction removals', () => {
  const marker = offlineReadConnectionMarker({ accountId: 'u', connectionId: 'c', endpoint: 'https://a' });
  const make = (content, refreshedAt, endpoint = 'https://a') => makeOfflineSnapshot({
    scope: offlineReadScope({ accountId: 'u', connectionId: 'c', endpoint, agentId: 'x', sessionId: 's', contextGeneration: 1 }),
    accountId: 'u', connectionId: 'c', endpoint, agent: { id: 'x' },
    state: { sessionId: 's', contextGeneration: 1, messages: [{ role: 'assistant', content }] }, refreshedAt,
  });
  const old = make('old', 1);
  const current = make('current', 2);
  const foreign = make('foreign', 3, 'https://other');
  assert.deepEqual(
    mergeCommittedOfflineReadRows([old], { committed: [current, foreign], removedScopes: [] }, marker),
    [current],
  );
  assert.deepEqual(
    mergeCommittedOfflineReadRows([old], { committed: [current], removedScopes: [current.scope] }, marker),
    [],
  );
});

test('offline sanitizer keeps display fields but removes operational data', () => {
  const msg = sanitizeOfflineMessage({
    role:'assistant', content:'hello', messageRef:'m1', revision:2,
    attachments:[{ name:'report.pdf', path:'C:/secret/report.pdf', token:'secret', size:123 }],
    internalPath:'C:/secret', credential:'secret'
  });
  assert.equal(msg.content,'hello');
  assert.equal(msg.attachments[0].name,'report.pdf');
  assert.equal(msg.attachments[0].offlineUnavailable,true);
  assert.equal('path' in msg.attachments[0],false);
  assert.equal('credential' in msg,false);
});

test('snapshot is bounded to latest offline message limit', () => {
  const messages = Array.from({length: OFFLINE_READ_MAX_MESSAGES_PER_AGENT + 10}, (_,i)=>({role:'assistant',content:String(i),messageRef:`m${i}`}));
  const snapshot = makeOfflineSnapshot({
    scope:'scope', connectionId:'c', endpoint:'https://a', agent:{id:'x',name:'X'},
    state:{sessionId:'s',contextGeneration:1,messages}
  });
  assert.equal(snapshot.messages.length, OFFLINE_READ_MAX_MESSAGES_PER_AGENT);
  assert.equal(snapshot.messages[0].content,'10');
});

test('offline restore selects only the remembered connection and projects a read-only view', () => {
  const selected = makeOfflineSnapshot({
    scope: offlineReadScope({ accountId: 'u', connectionId: 'c', endpoint: 'https://a', agentId: 'x', sessionId: 's' }),
    accountId: 'u', connectionId: 'c', endpoint: 'https://a', agent: { id: 'x', name: 'X', active: false },
    session: { label: 'Cached session' }, state: { sessionId: 's', messages: [{ role: 'assistant', content: 'cached', messageRef: 'm1' }] }, refreshedAt: 20,
  });
  const wrongEndpoint = makeOfflineSnapshot({
    scope: offlineReadScope({ accountId: 'u', connectionId: 'c', endpoint: 'https://b', agentId: 'x', sessionId: 's' }),
    accountId: 'u', connectionId: 'c', endpoint: 'https://b', agent: { id: 'x', name: 'Wrong' },
    state: { sessionId: 's', messages: [{ role: 'assistant', content: 'wrong', messageRef: 'm2' }] }, refreshedAt: 30,
  });
  const marker = offlineReadConnectionMarker({ accountId: 'u', connectionId: 'c', endpoint: 'https://a' });
  const rows = selectOfflineReadRows([selected, wrongEndpoint], marker);
  assert.deepEqual(rows, [selected]);
  const view = offlineReadViewFromRows(rows);
  assert.deepEqual(view.agents.map((agent) => ({ id: agent.id, isActive: agent.isActive, status: agent.status })), [{ id: 'x', isActive: false, status: 'offline' }]);
  assert.equal(view.sessions.x.label, 'Cached session');
  assert.equal(view.stateMap.x.historyStatus, 'offline');
  assert.equal(view.stateMap.x.messages[0].content, 'cached');
  assert.equal(view.stateMap.x.messages[0].source, 'offline-cache');
});

test('offline snapshot fingerprint ignores refresh time but changes displayed content', () => {
  const base = makeOfflineSnapshot({ scope: 'scope', connectionId: 'c', endpoint: 'https://a', agent: { id: 'x' }, state: { sessionId: 's', messages: [{ content: 'one' }] }, refreshedAt: 1 });
  const later = { ...base, refreshedAt: 2 };
  const changed = { ...base, messages: [{ ...base.messages[0], content: 'two' }] };
  assert.equal(offlineReadSnapshotFingerprint(base), offlineReadSnapshotFingerprint(later));
  assert.notEqual(offlineReadSnapshotFingerprint(base), offlineReadSnapshotFingerprint(changed));
});

test('offline projection accepts a fresh generation cursor reset and rejects a later old generation', () => {
  const make = (contextGeneration, content, refreshedAt) => makeOfflineSnapshot({
    scope: offlineReadScope({ connectionId: 'c', endpoint: 'https://a', agentId: 'x',
      sessionId: 's', contextGeneration }),
    connectionId: 'c', endpoint: 'https://a', agent: { id: 'x' },
    state: { sessionId: 's', contextGeneration,
      messages: [{ role: 'assistant', content, messageCursor: contextGeneration === 10 ? 0 : 13 }] },
    refreshedAt,
  });
  const fresh = make(10, 'fresh generation cursor zero', 200);
  const lateOld = make(9, 'late old generation cursor thirteen', 300);
  const view = offlineReadViewFromRows([fresh, lateOld]);
  assert.equal(view.sessions.x.contextGeneration, 10);
  assert.equal(view.stateMap.x.messages[0].content, 'fresh generation cursor zero');
});

test('offline reading defaults ON unless explicitly opted out (W01, W25)', () => {
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  assert.equal(offlineReadEnabled(storage), true);
  assert.equal(setOfflineReadEnabled(false, storage), true);
  assert.equal(map.get(OFFLINE_READ_PREF_KEY), '0');
  assert.equal(offlineReadEnabled(storage), false);
  assert.equal(setOfflineReadEnabled(true, storage), true);
  assert.equal(offlineReadEnabled(storage), true);
});

test('W06/W07: offline snapshot flags truncated history and oversized message bodies explicitly', () => {
  const longText = 'x'.repeat(200050);
  const msgs = Array.from({ length: OFFLINE_READ_MAX_MESSAGES_PER_AGENT + 5 }, (_, i) => ({
    role: 'assistant',
    content: i === OFFLINE_READ_MAX_MESSAGES_PER_AGENT + 4 ? longText : `msg-${i}`,
    messageRef: `ref-${i}`,
  }));
  const row = makeOfflineSnapshot({
    scope: 'scope',
    connectionId: 'c',
    endpoint: 'https://a',
    agent: { id: 'x', name: 'X' },
    state: { sessionId: 's', contextGeneration: 1, messages: msgs },
  });
  assert.equal(row.historyTruncated, true);
  assert.equal(row.retainedMessageCount, OFFLINE_READ_MAX_MESSAGES_PER_AGENT);
  assert.equal(row.totalMessageCount, OFFLINE_READ_MAX_MESSAGES_PER_AGENT + 5);
  assert.equal(row.hasTruncatedContent, true);
  assert.equal(row.messages.at(-1).offlineContentTruncated, true);
  assert.equal(row.messages.at(-1).originalContentLength, 200050);
  assert.equal(row.messages.at(-1).content.length, 200000);

  const view = offlineReadViewFromRows([row]);
  assert.equal(view.stateMap.x.olderHistoryComplete, false);
  assert.equal(view.stateMap.x.olderHistoryStatus, 'incomplete');
  assert.equal(view.stateMap.x.offlineSnapshotIncomplete, true);
  assert.equal(view.stateMap.x.offlineHasTruncatedContent, true);
});

test('offline history completeness changes update the snapshot and unknown history is not presented as complete', () => {
  const make = olderHistoryComplete => makeOfflineSnapshot({
    scope: 'scope', connectionId: 'c', agent: {id: 'x'},
    state: {sessionId: 's', olderHistoryComplete, messages: [{role:'assistant',content:'same'}]},
  });
  const complete = make(true);
  const incomplete = make(false);
  const unknown = make(undefined);
  assert.notEqual(offlineReadSnapshotFingerprint(complete), offlineReadSnapshotFingerprint(incomplete));
  assert.equal(offlineReadViewFromRows([incomplete]).stateMap.x.olderHistoryStatus, 'incomplete');
  assert.equal(offlineReadViewFromRows([unknown]).stateMap.x.olderHistoryStatus, 'incomplete');
  const legacy = {...complete}; delete legacy.historyTruncated;
  assert.equal(offlineReadViewFromRows([legacy]).stateMap.x.olderHistoryStatus, 'incomplete');
  assert.equal(offlineReadViewFromRows([complete]).stateMap.x.olderHistoryComplete, true);
});

test('an offline snapshot keeps the creation identity so members stay in their saved groups', () => {
  const lifecycle = { kqs: 'a'.repeat(32), may: 'b'.repeat(32) };
  const agents = [
    { id: 'kqs', name: 'kqs', displayName: 'KQS', isActive: true, online: true, agent_lifecycle_id: lifecycle.kqs },
    { id: 'may', name: 'may', displayName: 'MAY', isActive: true, online: true, agent_lifecycle_id: lifecycle.may },
  ];
  const scopeId = 'hashi-scope';
  const saved = projectAgentMembers(agents, scopeId);
  const layout = { scope_id: scopeId, revision: 7,
    groups: [{ id: 'engineering', name: 'Engineering', member_ids: [saved[0].id] }],
    ungrouped_member_ids: [saved[1].id] };
  const rows = agents.map((agent) => makeOfflineSnapshot({
    scope: offlineReadScope({ connectionId: 'c', endpoint: 'https://a', agentId: agent.id, sessionId: 's-' + agent.id }),
    connectionId: 'c', endpoint: 'https://a', agent, session: { label: agent.id },
    state: { sessionId: 's-' + agent.id, messages: [{ role: 'assistant', content: 'cached' }] },
  }));
  const view = offlineReadViewFromRows(rows);
  const cached = new Map(view.agents.map((agent) => [agent.id, agent]));
  assert.equal(cached.get('kqs').agent_lifecycle_id, lifecycle.kqs);
  assert.equal(cached.get('may').agent_lifecycle_id, lifecycle.may);

  const members = projectAgentMembers(view.agents, scopeId);
  assert.deepEqual(members.map((member) => member.id).sort(), saved.map((member) => member.id).sort());
  assert.ok(members.every((member) => member.identityVerified));
  const sections = projectRosterSections(layout, members).sections;
  const engineering = sections.find((section) => section.id === 'engineering');
  assert.equal(engineering.missingCount, 0);
  assert.deepEqual(engineering.members.map((member) => member.subjectId), ['kqs']);
  assert.deepEqual(sections.at(-1).all.map((member) => member.subjectId), ['may']);
  assert.deepEqual(sections.at(-1).member_ids, [saved[1].id]);
});

test('a cached conversation gains the creation only while it is still that Agent\'s conversation', () => {
  const lifecycle = 'c'.repeat(32);
  const legacy = makeOfflineSnapshot({
    scope: 'scope-legacy', connectionId: 'c', endpoint: 'https://a',
    agent: { id: 'kqs', name: 'kqs', displayName: 'KQS' },
    state: { sessionId: 's-kqs', messages: [{ role: 'assistant', content: 'cached' }] },
  });
  assert.equal(legacy.agent.agent_lifecycle_id, undefined, 'the pre-upgrade cache stored no creation.');

  const identity = new Map([['kqs', { lifecycle, sessionId: 's-kqs' }]]);
  const patched = patchOfflineSnapshotIdentity(legacy, identity);
  assert.equal(patched.agent.agent_lifecycle_id, lifecycle);
  assert.deepEqual(patched.messages, legacy.messages, 'only the identity is repaired.');
  assert.equal(offlineReadViewFromRows([patched]).agents[0].agent_lifecycle_id, lifecycle);
  assert.equal(patchOfflineSnapshotIdentity(patched, identity), null, 'repairing twice is a no-op.');

  // The Agent id is a reusable route: a rebuilt Agent keeps it and the name but
  // reports a new conversation, so the stored snapshot is a different history.
  const rebuiltIdentity = new Map([['kqs', { lifecycle, sessionId: 's-replacement' }]]);
  assert.equal(patchOfflineSnapshotIdentity(legacy, rebuiltIdentity), null,
    'a rebuilt Agent inherits the route, never the previous conversation.');
  assert.equal(patchOfflineSnapshotIdentity(legacy, new Map([['kqs', { lifecycle }]])), null,
    'a creation without its conversation is not evidence.');
  assert.equal(patchOfflineSnapshotIdentity({ ...legacy, session: {} }, identity), null,
    'a snapshot with no conversation cannot be matched.');

  // A rebuilt Agent reuses the id and the name, never the creation.
  const rebuilt = { ...legacy, agent: { ...legacy.agent, agent_lifecycle_id: 'd'.repeat(32) } };
  assert.equal(patchOfflineSnapshotIdentity(rebuilt, identity), null,
    'a snapshot that already names another creation keeps its own identity.');
  const renamed = { ...legacy, agent: { ...legacy.agent, id: 'other' } };
  assert.equal(patchOfflineSnapshotIdentity(renamed, identity), null,
    'a reusable name is not an identity.');
  assert.equal(patchOfflineSnapshotIdentity(legacy, new Map()), null);
});

// The Agent list and the session list are published separately, so the reports
// of an Agent's current conversation can disagree for a moment. Only agreement
// is evidence: a stale list must not vouch for the conversation it replaced.
test('a session id counts as evidence only when every report agrees on it', () => {
  assert.equal(resolveConfirmedSessionId(['session-may', 'session-may', undefined]), 'session-may',
    'agreeing reports name one conversation.');
  assert.equal(resolveConfirmedSessionId([undefined, '', '  session-may  ']), 'session-may',
    'blank reports abstain instead of competing.');
  assert.equal(resolveConfirmedSessionId(['old-conversation', 'new-conversation']), '',
    'a disagreement is not evidence either way.');
  assert.equal(resolveConfirmedSessionId([]), '');
  assert.equal(resolveConfirmedSessionId([null, undefined, '']), '');
  // The snapshot write and the identity repair ask the same helper, so the
  // conversation on screen and the conversation the repair reasons about can
  // never be judged by different evidence.
  assert.equal(resolveAgentSessionId({ frontend_session_id: 'session-may' },
    { sessionId: 'session-may' }, { session_id: 'session-may' }), 'session-may',
  'agreeing reports are evidence for either caller.');
  assert.equal(resolveAgentSessionId({ frontend_session_id: 'new-conversation' },
    { sessionId: 'old-conversation' }, { session_id: 'new-conversation' }), '',
  'an Agent that already moved on cannot vouch for the conversation still on screen.');
});
