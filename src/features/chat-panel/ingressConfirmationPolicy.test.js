import assert from 'node:assert/strict';
import test from 'node:test';

import {
  mergeIngressConfirmations,
  normalizeIngressConfirmation,
} from './ingressConfirmationPolicy.js';

const confirmed = (overrides = {}) => ({
  confirmation_id: 'conf-1',
  session_id: 'session-1',
  state: 'confirmed',
  updated_at: '2026-11-26T11:00:02Z',
  ...overrides,
});

const awaiting = (overrides = {}) => ({
  confirmation_id: 'conf-1',
  session_id: 'session-1',
  state: 'awaiting_confirmation',
  updated_at: '2026-11-26T11:00:01Z',
  ...overrides,
});

function only(merged) {
  assert.equal(merged.length, 1);
  return merged[0];
}

test('a late discovery list cannot take a confirmed decision back to awaiting', () => {
  // List read and decision response overlap: the decision lands first, and the
  // list that was already in flight answers with the older state.
  const merged = only(mergeIngressConfirmations(
    [normalizeIngressConfirmation(confirmed())],
    [awaiting()],
  ));
  assert.equal(merged.state, 'confirmed');
  assert.equal(merged.sessionId, 'session-1');
});

test('the same two responses in the opposite order reach the same terminal state', () => {
  const merged = only(mergeIngressConfirmations(
    [normalizeIngressConfirmation(awaiting())],
    [confirmed()],
  ));
  assert.equal(merged.state, 'confirmed');
});

test('an older open state cannot overwrite a newer open state', () => {
  const merged = only(mergeIngressConfirmations(
    [normalizeIngressConfirmation(awaiting({ state: 'confirming', updated_at: '2026-11-26T11:00:05Z' }))],
    [awaiting({ state: 'awaiting_confirmation', updated_at: '2026-11-26T11:00:01Z' })],
  ));
  assert.equal(merged.state, 'confirming');
});

test('a stale list without timestamps still cannot reopen a terminal decision', () => {
  const merged = only(mergeIngressConfirmations(
    [normalizeIngressConfirmation(confirmed({ updated_at: undefined }))],
    [awaiting({ updated_at: undefined })],
  ));
  assert.equal(merged.state, 'confirmed');
});

test('terminal decisions never flap between different terminal states', () => {
  const merged = only(mergeIngressConfirmations(
    [normalizeIngressConfirmation(confirmed())],
    [awaiting({ state: 'expired', updated_at: '2026-11-26T11:00:09Z' })],
  ));
  assert.equal(merged.state, 'confirmed');
});

test('a repeated confirmed payload refreshes its own metadata', () => {
  const merged = only(mergeIngressConfirmations(
    [normalizeIngressConfirmation(confirmed())],
    [confirmed({ decision: 'confirm', updated_at: '2026-11-26T11:00:04Z' })],
  ));
  assert.equal(merged.state, 'confirmed');
  assert.equal(merged.decision, 'confirm');
});

test('merge keeps other confirmations and their sessions untouched', () => {
  const merged = mergeIngressConfirmations(
    [
      normalizeIngressConfirmation(confirmed()),
      normalizeIngressConfirmation(awaiting({ confirmation_id: 'conf-2', session_id: 'session-2' })),
    ],
    [awaiting({ confirmation_id: 'conf-1' })],
  );
  assert.equal(merged.length, 2);
  assert.equal(merged.find(item => item.id === 'conf-1').state, 'confirmed');
  assert.equal(merged.find(item => item.id === 'conf-2').sessionId, 'session-2');
  assert.equal(merged.find(item => item.id === 'conf-2').state, 'awaiting_confirmation');
});
