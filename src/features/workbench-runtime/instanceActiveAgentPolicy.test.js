import test from 'node:test';
import assert from 'node:assert/strict';

import {
  instanceActiveAgentStorageKey,
  readInstanceActiveAgent,
  resolveDisplayedActiveAgentId,
  selectInstanceActiveAgent,
  writeInstanceActiveAgent,
} from './instanceActiveAgentPolicy.js';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
  };
}

const agents = [
  { id: 'first', online: true, is_active: true },
  { id: 'recent', online: false, is_active: true },
  { id: 'stored', online: true, is_active: true },
];

test('active Agent preferences are isolated by HASHI connection', () => {
  const storage = memoryStorage();
  assert.equal(writeInstanceActiveAgent('HASHI3', 'recent', storage), true);
  assert.equal(writeInstanceActiveAgent('HASHI4', 'stored', storage), true);
  assert.equal(readInstanceActiveAgent('HASHI3', storage), 'recent');
  assert.equal(readInstanceActiveAgent('HASHI4', storage), 'stored');
  assert.notEqual(instanceActiveAgentStorageKey('HASHI3'), instanceActiveAgentStorageKey('HASHI4'));
});

test('offline first paint uses the active Agent saved for that exact connection', () => {
  const storage = memoryStorage();
  writeInstanceActiveAgent('HASHI4', 'stored', storage);
  writeInstanceActiveAgent('LAB', 'recent', storage);
  assert.equal(resolveDisplayedActiveAgentId(agents, {
    connectionId: 'HASHI4',
    presentedAgentId: 'recent',
    offline: true,
    storage,
  }), 'stored');
  assert.equal(resolveDisplayedActiveAgentId(agents, {
    connectionId: 'LAB',
    presentedAgentId: 'stored',
    offline: true,
    storage,
  }), 'recent');
  assert.equal(resolveDisplayedActiveAgentId(agents, {
    connectionId: 'HASHI4',
    presentedAgentId: 'recent',
    offline: false,
    storage,
  }), 'recent');
});

test('selection restores a saved Agent before considering recency', () => {
  assert.equal(selectInstanceActiveAgent(agents, {
    storedAgentId: 'stored',
    recency: { recent: { at: 200 } },
  }), 'stored');
});

test('first entry selects the most recent conversation across cache and previews', () => {
  assert.equal(selectInstanceActiveAgent(agents, {
    recency: { first: { at: 100 }, recent: { at: 200 } },
    previews: { stored: { time: 300 } },
  }), 'stored');
});

test('selection falls back to the first online Agent and then the first available Agent', () => {
  assert.equal(selectInstanceActiveAgent(agents), 'first');
  assert.equal(selectInstanceActiveAgent([
    { id: 'inactive', online: false, is_active: false },
    { id: 'offline', online: false, is_active: true },
  ]), 'offline');
  assert.equal(selectInstanceActiveAgent([
    { id: 'inactive', online: false, is_active: false },
  ]), 'inactive');
});

test('missing saved Agents and malformed activity times are ignored', () => {
  assert.equal(selectInstanceActiveAgent(agents, {
    storedAgentId: 'deleted',
    recency: { recent: { at: Number.NaN } },
    previews: { stored: { time: -1 } },
  }), 'first');
});
