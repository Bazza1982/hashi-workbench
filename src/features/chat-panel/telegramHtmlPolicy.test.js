import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decodeTelegramHtmlEntities,
  parseTelegramHtml,
  telegramHtmlText,
  telegramNodesText,
} from './telegramHtmlPolicy.js';

function nodeTypes(nodes) {
  return nodes.flatMap((node) => [
    node.type,
    ...nodeTypes(node.children || []),
  ]);
}

test('Telegram HTML parser preserves HASHI command hierarchy and line breaks', () => {
  const content = [
    '<b>📊 Token Summary — All Agents</b>',
    '<b>🖥️ CLI Backends</b>',
    '  <b>codex-cli</b>',
    '    hashi_action <code>gpt-5.6-terra</code> in:967.1K out:226.5K <b>$6.2987</b>',
    '<b>All-time</b> 4 agents <b>$45.6829</b>',
  ].join('\n');

  const nodes = parseTelegramHtml(content);

  assert.deepEqual(nodeTypes(nodes).filter((type) => type !== 'text'), [
    'strong', 'break', 'strong', 'break', 'strong', 'break', 'code', 'strong', 'break', 'strong', 'strong',
  ]);
  assert.equal(
    telegramNodesText(nodes),
    [
      '📊 Token Summary — All Agents',
      '🖥️ CLI Backends',
      '  codex-cli',
      '    hashi_action gpt-5.6-terra in:967.1K out:226.5K $6.2987',
      'All-time 4 agents $45.6829',
    ].join('\n'),
  );
});

test('Telegram HTML parser decodes entities and supports the safe formatting subset', () => {
  const content = '<blockquote><u>A &amp; B</u><br><i>&lt;ready&gt;</i> <s>old</s> <a href="https://example.com?a=1&amp;b=2">open</a> <span class="tg-spoiler">hidden</span> shown</blockquote>';
  const nodes = parseTelegramHtml(content);

  assert.deepEqual(nodeTypes(nodes), [
    'blockquote', 'underline', 'text', 'break', 'emphasis', 'text', 'text', 'delete', 'text', 'text', 'link', 'text',
    'text', 'spoiler', 'text', 'text',
  ]);
  assert.equal(telegramNodesText(nodes), 'A & B\n<ready> old open hidden shown');
  assert.equal(nodes[0].children.find((node) => node.type === 'link').href, 'https://example.com?a=1&b=2');
  assert.equal(nodes[0].children.at(-1).type, 'text');
  assert.equal(decodeTelegramHtmlEntities('&#35; &#x1f338; &quot;ok&quot;'), '# 🌸 "ok"');
});

test('Telegram HTML parser never carries executable tags or event attributes', () => {
  const nodes = parseTelegramHtml(
    '<img src=x onerror="attack()"><script>attack()</script><b onclick="attack()">safe</b>',
  );

  assert.equal(telegramNodesText(nodes), 'attack()safe');
  assert.deepEqual(nodeTypes(nodes), ['text', 'strong', 'text']);
  assert.equal(JSON.stringify(nodes).includes('onclick'), false);
  assert.equal(JSON.stringify(nodes).includes('onerror'), false);
});

test('Telegram HTML plain-text projection removes presentation tags from previews', () => {
  assert.equal(telegramHtmlText('<b>Status</b>\n<code>ready</code>'), 'Status\nready');
});
