const NODE_TYPE_BY_TAG = Object.freeze({
  a: 'link',
  b: 'strong',
  blockquote: 'blockquote',
  br: 'break',
  code: 'code',
  del: 'delete',
  em: 'emphasis',
  i: 'emphasis',
  ins: 'underline',
  pre: 'pre',
  s: 'delete',
  strike: 'delete',
  strong: 'strong',
  'tg-spoiler': 'spoiler',
  u: 'underline',
});

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: '\u00a0',
  quot: '"',
});

function decodedCodePoint(value, radix) {
  const codePoint = Number.parseInt(value, radix);
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return null;
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return null;
  return String.fromCodePoint(codePoint);
}

export function decodeTelegramHtmlEntities(value) {
  return String(value || '').replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/giu,
    (entity, decimal, hexadecimal, named) => {
      if (decimal) return decodedCodePoint(decimal, 10) ?? entity;
      if (hexadecimal) return decodedCodePoint(hexadecimal, 16) ?? entity;
      return NAMED_ENTITIES[String(named || '').toLowerCase()] ?? entity;
    },
  );
}

function findTagEnd(source, start) {
  let quote = '';
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '>') return index;
  }
  return -1;
}

function parseTag(value) {
  let source = String(value || '').trim();
  if (!source || source.startsWith('!') || source.startsWith('?')) return null;
  const closing = source.startsWith('/');
  if (closing) source = source.slice(1).trimStart();
  const selfClosing = source.endsWith('/');
  if (selfClosing) source = source.slice(0, -1).trimEnd();
  const match = /^([a-z][a-z0-9-]*)([\s\S]*)$/iu.exec(source);
  if (!match) return null;
  return {
    attributes: match[2] || '',
    closing,
    name: match[1].toLowerCase(),
    selfClosing,
  };
}

function attributeValue(attributes, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const expression = new RegExp(
    `(?:^|\\s)${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\u0060]+))`,
    'iu',
  );
  const match = expression.exec(attributes || '');
  return decodeTelegramHtmlEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? '');
}

function nodeTypeForTag(tag) {
  if (tag.name !== 'span') return NODE_TYPE_BY_TAG[tag.name] || null;
  const className = attributeValue(tag.attributes, 'class');
  return className.split(/\s+/u).includes('tg-spoiler') ? 'spoiler' : null;
}

function appendNode(parent, node) {
  const previous = parent.children[parent.children.length - 1];
  if (node.type === 'text' && previous?.type === 'text') {
    previous.value += node.value;
    return;
  }
  parent.children.push(node);
}

function appendText(parent, value, preserveNewlines) {
  const decoded = decodeTelegramHtmlEntities(value);
  if (!decoded) return;
  if (preserveNewlines) {
    appendNode(parent, { type: 'text', value: decoded });
    return;
  }
  const lines = decoded.replace(/\r\n?/gu, '\n').split('\n');
  lines.forEach((line, index) => {
    if (line) appendNode(parent, { type: 'text', value: line });
    if (index < lines.length - 1) appendNode(parent, { type: 'break' });
  });
}

/**
 * Parse the deliberately small Telegram HTML subset into inert display nodes.
 * Unknown tags are discarded while their text remains visible. Attributes are
 * ignored except for link href, a code language label and Telegram's spoiler class.
 */
export function parseTelegramHtml(value) {
  const source = String(value || '');
  const root = { type: 'root', children: [] };
  const stack = [root];
  let cursor = 0;

  while (cursor < source.length) {
    const tagStart = source.indexOf('<', cursor);
    if (tagStart < 0) {
      appendText(stack[stack.length - 1], source.slice(cursor), stack.some((node) => node.type === 'pre'));
      break;
    }
    if (tagStart > cursor) {
      appendText(
        stack[stack.length - 1],
        source.slice(cursor, tagStart),
        stack.some((node) => node.type === 'pre'),
      );
    }
    if (source.startsWith('<!--', tagStart)) {
      const commentEnd = source.indexOf('-->', tagStart + 4);
      cursor = commentEnd < 0 ? source.length : commentEnd + 3;
      continue;
    }
    const tagEnd = findTagEnd(source, tagStart + 1);
    if (tagEnd < 0) {
      appendText(stack[stack.length - 1], source.slice(tagStart), stack.some((node) => node.type === 'pre'));
      break;
    }

    const tag = parseTag(source.slice(tagStart + 1, tagEnd));
    cursor = tagEnd + 1;
    if (!tag) {
      appendText(stack[stack.length - 1], source.slice(tagStart, cursor), stack.some((node) => node.type === 'pre'));
      continue;
    }

    if (tag.closing) {
      const matchingIndex = stack.findLastIndex((node) => node.tag === tag.name);
      if (matchingIndex > 0) stack.length = matchingIndex;
      continue;
    }
    const type = nodeTypeForTag(tag);
    if (!type) continue;
    if (tag.name === 'br') {
      appendNode(stack[stack.length - 1], { type: 'break' });
      continue;
    }

    const node = {
      type,
      tag: tag.name,
      children: [],
    };
    if (type === 'link') node.href = attributeValue(tag.attributes, 'href');
    if (type === 'code' || type === 'pre') {
      const languageClass = attributeValue(tag.attributes, 'class').split(/\s+/u)
        .find((name) => /^language-[\w.+-]{1,64}$/u.test(name));
      if (languageClass) node.language = languageClass.slice('language-'.length);
    }
    appendNode(stack[stack.length - 1], node);
    if (!tag.selfClosing) stack.push(node);
  }

  return root.children;
}

export function telegramNodesText(value) {
  const nodes = Array.isArray(value) ? value : [value];
  return nodes.map((node) => {
    if (!node) return '';
    if (node.type === 'text') return node.value;
    if (node.type === 'break') return '\n';
    return telegramNodesText(node.children || []);
  }).join('');
}

export function telegramHtmlText(value) {
  return telegramNodesText(parseTelegramHtml(value));
}
