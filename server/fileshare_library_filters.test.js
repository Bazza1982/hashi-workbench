import test from 'node:test';
import assert from 'node:assert/strict';
import { libraryFilters } from './fileshare_library_routes.js';

const registry = (active) => ({ active: () => (active ? { id: active } : null), list: () => [], get: () => null });

test('the library follows the active instance unless the caller asks for another one', () => {
  assert.deepEqual(libraryFilters({}, registry('lab')), { connection_id: 'lab' }, 'no filter means the machine this browser is on');
  assert.deepEqual(libraryFilters({ filter: JSON.stringify({ connection_id: 'hashi4' }) }, registry('lab')),
    { connection_id: 'hashi4' }, 'an explicit source still wins');
  assert.deepEqual(libraryFilters({}, registry(null)), {}, 'without an active instance nothing is narrowed');
  assert.deepEqual(libraryFilters({ filter: JSON.stringify({ q: 'invoice', limit: 60 }) }, registry('lab')),
    { q: 'invoice', limit: 60, connection_id: 'lab' }, 'every other filter travels untouched');
});
