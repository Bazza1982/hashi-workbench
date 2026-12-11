import assert from 'node:assert/strict';
import test from 'node:test';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { linkifyBareBlackboardPaths } from './blackboardAutolink.js';

// The real markdown parser, the real plugin: no fake tree is checked in.
function transform(markdown) {
  const processor = unified().use(remarkParse).use(remarkGfm).use(linkifyBareBlackboardPaths);
  const tree = processor.parse(markdown);
  processor.runSync(tree);
  return tree;
}

function collect(node, type, found = []) {
  if (node.type === type) found.push(node);
  for (const child of node.children || []) collect(child, type, found);
  return found;
}

test('a bare path in a sentence becomes the same anchor a markdown link makes', () => {
  const tree = transform('已生成：/blackboard/hashi4/bb_0b6bf35989b04695 打开看看。');
  const links = collect(tree, 'link');
  assert.equal(links.length, 1);
  assert.equal(links[0].url, '/blackboard/hashi4/bb_0b6bf35989b04695');
  assert.equal(links[0].children[0].value, '/blackboard/hashi4/bb_0b6bf35989b04695');
  // The instance the Agent named is kept verbatim: no local name is substituted.
  assert.match(links[0].url, /^\/blackboard\/hashi4\//);
  const text = JSON.stringify(tree);
  assert.ok(text.includes('打开看看'), 'the sentence around the path survives');
});

test('trailing punctuation stays in the prose, not in the id', () => {
  const tree = transform('see /blackboard/inst-a/bb-1.');
  const links = collect(tree, 'link');
  assert.equal(links.length, 1);
  assert.equal(links[0].url, '/blackboard/inst-a/bb-1');
});

test('a markdown link is never wrapped a second time', () => {
  const tree = transform('[打开黑板](/blackboard/inst-a/bb-2)');
  const links = collect(tree, 'link');
  assert.equal(links.length, 1);
  assert.equal(collect(links[0], 'link').length, 1, 'no link inside a link');
  assert.equal(links[0].children[0].value, '打开黑板');
});

test('fenced code is an example and stays literal', () => {
  const tree = transform('```\ncurl /blackboard/inst-a/bb-3\n```');
  assert.equal(collect(tree, 'link').length, 0);
  assert.equal(collect(tree, 'code').length, 1);
});

test('an inline code span that is only the path becomes a link', () => {
  const tree = transform('`/blackboard/inst-a/bb-4` 与 `npm run x /blackboard/inst-a/bb-5`');
  const links = collect(tree, 'link');
  assert.equal(links.length, 1);
  assert.equal(links[0].url, '/blackboard/inst-a/bb-4');
  assert.equal(collect(tree, 'inlineCode').length, 1, 'the longer span keeps its code style');
});

test('a path the policy rejects stays plain text', () => {
  const tree = transform('/blackboard/../bb 与 /blackboard//bb 与 /blackboard/a/' + 'b'.repeat(65));
  assert.equal(collect(tree, 'link').length, 0);
});

test('an id that ends with a dash keeps the dash', () => {
  // A trailing "-" is a legal id character, not sentence punctuation.
  const tree = transform('board: /blackboard/inst-a/board-');
  const links = collect(tree, 'link');
  assert.equal(links.length, 1);
  assert.equal(links[0].url, '/blackboard/inst-a/board-');
});

test('a path the policy refuses stays literal instead of linking its prefix', () => {
  const tree = transform('see /blackboard/inst-a/board/archive for details');
  assert.equal(collect(tree, 'link').length, 0);
  assert.ok(JSON.stringify(tree).includes('/blackboard/inst-a/board/archive'), 'the path is left as written');
});

test('an inline code span holding a refused path is not linked', () => {
  const tree = transform('`/blackboard/inst-a/board/archive`');
  assert.equal(collect(tree, 'link').length, 0);
});

test('a bare path keeps its percent escape and links the decoded id', () => {
  const tree = transform('打开 /blackboard/review/board%2Dnext 看看');
  const links = collect(tree, 'link');
  assert.equal(links.length, 1);
  assert.equal(links[0].url, '/blackboard/review/board-next');
});

test('a blackboard route inside a longer path is left alone', () => {
  const tree = transform('见 /docs/blackboard/review/board 说明');
  assert.equal(collect(tree, 'link').length, 0);
});

test('an unfinished percent escape leaves the sentence alone', () => {
  const tree = transform('见 /blackboard/review/board%2 说明');
  assert.equal(collect(tree, 'link').length, 0);
});

test('the same escaped path inside inline code links the decoded id too', () => {
  const tree = transform('`/blackboard/review/board%2Dnext`');
  const links = collect(tree, 'link');
  assert.equal(links.length, 1);
  assert.equal(links[0].url, '/blackboard/review/board-next');
});

test('a path with a non-ASCII segment stays literal instead of linking its prefix', () => {
  const tree = transform('已生成：/blackboard/hashi4/bb_0b6bf35989b04695/说明');
  assert.equal(collect(tree, 'link').length, 0);
});

test('a doubled slash stays literal instead of linking its prefix', () => {
  const tree = transform('已生成：/blackboard/hashi4/bb_0b6bf35989b04695//archive');
  assert.equal(collect(tree, 'link').length, 0);
});

test('the single trailing slash the policy allows still links the board', () => {
  const tree = transform('已生成：/blackboard/hashi4/bb_0b6bf35989b04695/ 然后');
  const links = collect(tree, 'link');
  assert.equal(links.length, 1);
  assert.equal(links[0].url, '/blackboard/hashi4/bb_0b6bf35989b04695');
});
