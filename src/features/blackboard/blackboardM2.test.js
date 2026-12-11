// M2 additions (card 0e7d9182): the extended library set, the stylesheet that
// KaTeX needs, and the one extra message the frame may send. Everything here is
// asserted against the *shipped* files, so a manifest entry that names a missing
// file fails the suite instead of degrading a board at runtime.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LIBRARY_LIMIT_BYTES,
  buildSrcDoc,
  libraryPlan,
  parseBridgeMessage,
} from './blackboardPolicy.js';

const REPO = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const LIB_DIR = path.join(REPO, 'public/blackboard/libs');
const manifest = JSON.parse(fs.readFileSync(path.join(LIB_DIR, 'manifest.json'), 'utf8'));

test('the manifest ships the supported offline libraries with their licences, and every file is real', () => {
  const names = manifest.libraries.map((entry) => entry.name);
  assert.ok(!manifest.libraries.some(({ name }) => name === 'p5'));
  for (const name of ['motion', 'konva', 'three', 'matter', 'echarts', 'katex']) {
    assert.ok(names.includes(name), `${name} is in the manifest`);
  }
  for (const entry of manifest.libraries) {
    assert.match(entry.version, /^\d+\.\d+\.\d+$/, `${entry.name} pins a version`);
    assert.ok(entry.global, `${entry.name} names its global`);
    assert.ok(entry.license, `${entry.name} states a licence`);
    assert.ok(entry.copyright, `${entry.name} keeps its copyright line`);
    assert.match(entry.source, /^https:\/\/(unpkg\.com|cdn\.jsdelivr\.net)\//, `${entry.name} records where it came from`);
    const file = path.join(LIB_DIR, entry.file);
    assert.ok(fs.existsSync(file), `${entry.file} is shipped`);
    const { size } = fs.statSync(file);
    assert.ok(size > 1024, `${entry.file} is not a stub`);
    assert.ok(size <= LIBRARY_LIMIT_BYTES, `${entry.file} stays inside the inline budget`);
  }
  // The licence text a redistributor needs is shipped next to the files.
  const licences = fs.readFileSync(path.join(LIB_DIR, 'LICENSES.md'), 'utf8');
  for (const entry of manifest.libraries) {
    assert.ok(licences.includes(entry.name), `${entry.name} appears in LICENSES.md`);
    assert.ok(licences.includes(entry.license), `${entry.name}'s licence id appears in LICENSES.md`);
  }
});

test('KaTeX ships a stylesheet whose fonts are inlined, because the frame has no network', () => {
  const entry = manifest.libraries.find((item) => item.name === 'katex');
  assert.equal(entry.css, 'katex-0.16.11.min.css');
  const css = fs.readFileSync(path.join(LIB_DIR, entry.css), 'utf8');
  assert.equal((css.match(/url\(fonts\//g) || []).length, 0, 'no reference to a font file survives');
  assert.ok((css.match(/@font-face/g) || []).length >= 15, 'the faces are still declared');
  assert.ok(css.includes('data:font/woff2;base64,'), 'the faces carry their own bytes');

  const plan = libraryPlan(['katex'], manifest);
  assert.equal(plan.load.length, 1);
  assert.equal(plan.load[0].css, 'katex-0.16.11.min.css');
  assert.equal(plan.load[0].cssUrl, '/blackboard/libs/katex-0.16.11.min.css');
  assert.equal(plan.load[0].license, 'MIT');
});

test('a stylesheet the manifest cannot vouch for is dropped while its script still loads', () => {
  const plan = libraryPlan(['odd'], {
    libraries: [{ name: 'odd', file: 'odd-1.0.0.min.js', version: '1.0.0', css: '../escape.css' }],
  });
  assert.equal(plan.load.length, 1, 'the script is still usable');
  assert.equal(plan.load[0].css, '', 'an out-of-directory stylesheet is not inlined');
  assert.equal(plan.load[0].cssUrl, '');
});

test('the stylesheet is inlined before the scripts, and cannot close its own element', () => {
  const html = buildSrcDoc({
    html: '<p>board</p>',
    blackboardId: 'bb-6',
    hostRuntime: 'void 0;',
    libraries: [
      { name: 'katex', source: 'var katex = 1;', cssSource: 'body{color:red}</style><script>x()</script>' },
      { name: 'three', source: 'var THREE = 1;' },
    ],
  });
  const styleAt = html.indexOf('<style data-library-css="katex">');
  const scriptAt = html.indexOf('<script data-library="katex">');
  assert.ok(styleAt > 0, 'the stylesheet is inlined');
  assert.ok(styleAt < scriptAt, 'the stylesheet arrives before the script that needs it');
  assert.ok(html.includes('body{color:red}<\\/style>'), 'a closing tag inside the CSS is neutralised');
});

test('a frame may hand back a picture, and nothing else new', () => {
  const capture = parseBridgeMessage({
    channel: 'workbench.blackboard',
    blackboard_id: 'bb-6',
    kind: 'capture',
    payload: { screenshot: 'data:image/png;base64,AAAA', width: 10, height: 10 },
  });
  assert.ok(capture, 'capture is an accepted kind');
  assert.equal(capture.kind, 'capture');
  assert.equal(parseBridgeMessage({
    channel: 'workbench.blackboard',
    blackboard_id: 'bb-6',
    kind: 'screenshot',
    payload: {},
  }), null, 'an invented kind is still refused');
});
