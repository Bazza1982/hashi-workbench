import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { blackboardBarVisible } from './blackboardPolicy.js';

// Card d574b8a3 (round 2): an empty board still spent a 51px strip on a bar that
// held nothing but the title. The rule below is the whole decision, so it is
// tested directly; the render cases then prove the component really consults it.
test('the bar is absent while an empty board has nothing to act on', () => {
  assert.equal(blackboardBarVisible({}), false, 'initial loading state');
  assert.equal(blackboardBarVisible({ status: 'ready' }), false, 'empty ready board');
  assert.equal(blackboardBarVisible({ status: 'idle' }), false, 'idle board');
  assert.equal(blackboardBarVisible({ status: 'readonly' }), false, 'readonly empty board');
});

test('the bar returns as soon as it carries a document or an error', () => {
  assert.equal(blackboardBarVisible({ doc: { title: 'Plan' } }), true, 'document title and actions');
  assert.equal(blackboardBarVisible({ status: 'error' }), true, 'the error names the instance');
});

test('the phone and standalone surfaces keep their exit even when the board is empty', () => {
  assert.equal(
    blackboardBarVisible({ standalone: true, onExit: () => {} }),
    true,
    'standalone board with an exit',
  );
  assert.equal(
    blackboardBarVisible({ standalone: false, onExit: () => {} }),
    false,
    'desktop shell hands no exit, so nothing is drawn',
  );
  assert.equal(
    blackboardBarVisible({ standalone: true, onExit: null }),
    false,
    'a standalone board without an exit has nothing to show',
  );
});

test('an empty board renders no bar at all, and keeps its document area', async () => {
  const { default: BlackboardMode } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export { default } from './BlackboardMode.jsx';",
  });
  const html = renderToStaticMarkup(
    createElement(BlackboardMode, {
      instance: 'msi',
      blackboardId: 'bb_empty000000000000',
      language: 'en',
      client: { load: async () => null, save: async () => null },
    }),
  );
  assert.match(html, /data-blackboard-mode="true"/, 'the board itself still renders');
  assert.doesNotMatch(html, /blackboard-bar/, 'no empty strip above the board');
  assert.doesNotMatch(html, /<h1>/, 'and no stray title-only heading');
});

test('a standalone empty board keeps the bar for its exit', () => {
  // Rendered through the same module so the guard cannot drift from the rule.
  return loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export { default } from './BlackboardMode.jsx';",
  }).then(({ default: BlackboardMode }) => {
    const html = renderToStaticMarkup(
      createElement(BlackboardMode, {
        instance: 'msi',
        blackboardId: 'bb_empty000000000000',
        language: 'en',
        standalone: true,
        onExit: () => {},
        client: { load: async () => null, save: async () => null },
      }),
    );
    assert.match(html, /blackboard-bar/, 'the exit needs its bar');
    assert.match(html, /blackboard-back/, 'and the exit button inside it');
  });
});
