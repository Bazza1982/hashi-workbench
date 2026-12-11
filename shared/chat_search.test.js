import test from 'node:test';
import assert from 'node:assert/strict';
import { literalPattern, matchingRanges, searchSnippet, searchDateBounds, compareSearchResults } from './chat_search.js';

test('keyword search treats code, slash commands and regex punctuation literally', () => {
  for (const word of ['connection_key', '/hcc', 'C:\\example\\workspace', '[abc].*?', '棉被', '🌙']) {
    assert.ok(literalPattern(word).test(`before ${word} after`));
    const ranges = matchingRanges(`before ${word} after`, word);
    assert.equal(`before ${word} after`.slice(...ranges[0]), word);
  }
  assert.equal(literalPattern('[a]').test('a'), false);
  assert.equal(literalPattern(' '), null);
  assert.equal(literalPattern('x'.repeat(257)), null);
  assert.deepEqual(matchingRanges('HASHI hashi HaShI', 'hashi'), [[0, 5], [6, 11], [12, 17]]);
});
test('snippets center the match rather than silently clipping it from long messages', () => {
  const body = `${'before '.repeat(500)}TARGET${' after'.repeat(500)}`;
  const excerpt = searchSnippet(body, 'target');
  assert.match(excerpt, /TARGET/); assert.ok(excerpt.length < 400); assert.ok(excerpt.startsWith('…'));
  assert.equal(searchSnippet('hello', 'none'), 'hello');
  assert.ok(searchSnippet('😀'.repeat(150) + 'match' + '😀'.repeat(150), 'match').isWellFormed());
});
test('date filters use real local calendar days and reject invalid or inverted dates at the boundary', () => {
  assert.equal(searchDateBounds('2026-02-30').from_ms, NaN);
  assert.equal(searchDateBounds('', '').from_ms, null);
  const range = searchDateBounds('2026-09-17', '2026-09-17');
  assert.equal(new Date(range.from_ms).getDate(), 17); assert.equal(new Date(range.to_ms).getDate(), 18);
  const rows = [{ result_id: 'b', timestamp: null }, { result_id: 'c', timestamp: '2026-09-17T01:00:00Z' }, { result_id: 'a', timestamp: null }];
  assert.deepEqual(rows.sort(compareSearchResults).map(row => row.result_id), ['c', 'a', 'b']);
});
