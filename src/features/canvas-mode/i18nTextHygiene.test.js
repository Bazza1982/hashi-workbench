import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getAgentRegistryText } from '../agent-registry/agentRegistryText.js';
import { getControlPanelText } from '../control-panel/controlPanelText.js';

const featureRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = [
  path.join(featureRoot, 'agent-registry/agentRegistryText.js'),
  path.join(featureRoot, 'canvas-mode/canvasText.js'),
];
const relative = (file) => path.relative(featureRoot, file).replaceAll('\\', '/');

/** Strip string literals so key detection cannot trip over values. */
function withoutStrings(source) {
  return source.replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""');
}

/**
 * Locale blocks in these files are written as `  <key>: {` ... `  },` at a
 * fixed indent, which makes an indent-based split reliable without evaluating
 * the module.
 */
function localeBlocks(source) {
  const lines = source.split(/\r?\n/);
  const blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    const opener = /^ {2}'?([A-Za-z-]+)'?:\s*\{$/.exec(lines[index]);
    if (!opener) continue;
    let end = index + 1;
    while (end < lines.length && !/^ {2}\},?$/.test(lines[end])) end += 1;
    blocks.push({
      language: opener[1],
      startLine: index + 1,
      text: lines.slice(index + 1, end).join('\n'),
    });
    index = end;
  }
  return blocks;
}

function keysOf(blockText) {
  const plain = withoutStrings(blockText);
  const keys = [];
  for (const line of plain.split('\n')) {
    for (const match of line.matchAll(/(?:^|,)\s*([A-Za-z_$][\w$]*)\s*:/g)) keys.push(match[1]);
  }
  return keys;
}

for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  const blocks = localeBlocks(source);

  test(`${relative(file)} locale blocks parse into language sections`, () => {
    assert.ok(blocks.length >= 4, `expected several locale blocks, found ${blocks.length}`);
    // Some translation tables are intentionally empty placeholders, so only the
    // structural shape is asserted here.
    for (const block of blocks) {
      assert.match(block.language, /^(?:en|ja|ko|de|fr|ru|ar|zh(?:-(?:CN|TW|cn|tw))?)$/);
    }
  });

  test(`${relative(file)} has no duplicate key inside any locale block`, () => {
    const duplicates = [];
    for (const block of blocks) {
      const seen = new Set();
      for (const key of keysOf(block.text)) {
        if (seen.has(key)) duplicates.push(`${block.language} (from line ${block.startLine}): ${key}`);
        seen.add(key);
      }
    }
    assert.deepEqual(
      [...new Set(duplicates)],
      [],
      'A duplicate key silently overrides the earlier string and makes bundlers warn',
    );
  });

}

test('the agent drawer title follows the agreed term in each Chinese script', () => {
  assert.equal(getAgentRegistryText('zh-CN').showRegistry, '管理智能体');
  assert.equal(getAgentRegistryText('zh-TW').showRegistry, '管理智慧體');
  // The drawer's outer frame is drawn from the control panel copy, not the registry,
  // so both must agree when the drawer is open.
  assert.equal(getControlPanelText('zh-CN').manageAgents, '管理智能体');
  assert.equal(getControlPanelText('zh-TW').manageAgents, '管理智慧體');
  assert.equal(getControlPanelText('zh-CN').addAgent, '添加智能体');
  assert.equal(getControlPanelText('zh-TW').addAgent, '新增智慧體');
  assert.equal(getControlPanelText('zh-CN').identity, '智能体详情');
  assert.equal(getControlPanelText('zh-TW').identity, '智慧體詳情');
});
