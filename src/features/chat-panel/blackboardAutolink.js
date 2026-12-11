// Bare /blackboard/<instance>/<id> paths an Agent writes into chat text become the
// very anchors a hand-written markdown link produces, so the existing document-level
// interception (blackboardNavigation.js) opens the board. Path rules stay in
// blackboardPolicy: this module only decides where a path starts and stops.
import { blackboardHref, parseBlackboardPath } from '../blackboard/blackboardPolicy.js';

// The segment character set the policy accepts. A trailing "." or "-" belongs to the
// sentence around the path ("see /blackboard/a/b."), not to the id.
// The whole candidate is matched first, every segment included: a path the policy
// refuses (/blackboard/<instance>/<id>/archive) has to stay literal rather than link
// its prefix. Only a trailing "." can belong to the sentence; a trailing "-" is a
// legal id character and stays inside the link. Percent escapes are part of the path
// (the policy decodes them), so /blackboard/<i>/<id>%2Dnext is <id>-next and not a
// shorter id cut off at the "%".
const SEGMENT_CHARS = '[A-Za-z0-9._-]|%[0-9A-Fa-f]{2}';
const CANDIDATE = new RegExp(
  '/blackboard/(?:' + SEGMENT_CHARS + ')+(?:/(?:' + SEGMENT_CHARS + ')+)*',
  'gu',
);
const TRAILING_PUNCTUATION = /\.+$/u;
// A match only counts when both ends are the real ends of the path: a path character
// right after it means the scan stopped early (an unfinished percent escape), and one
// right before means /blackboard/ sits inside a longer path (/docs/blackboard/...).
const AFTER_PATH = /[A-Za-z0-9._~%+-]/u;
const BEFORE_PATH = /[A-Za-z0-9._~%/+-]/u;
// Characters that may follow the single trailing slash the policy lets a board path
// carry. Anything else means the path goes on, and a longer path is not a board.
const SENTENCE_END = /[\s，。、；：！？,.;:!?)）\]】}"'”’»]/u;

function linkNode(href, label) {
  return {
    type: 'link',
    url: href,
    children: [{ type: 'text', value: label }],
    data: { hProperties: { 'data-blackboard-link': '' } },
  };
}

function hrefFor(value) {
  const entry = parseBlackboardPath(value);
  return entry ? blackboardHref(entry.instance, entry.blackboardId) : null;
}

/** Splits one text run into text and link nodes, or null when it holds no path. */
export function bareBlackboardParts(text) {
  if (typeof text !== 'string' || !text.includes('/blackboard/')) return null;
  const parts = [];
  let last = 0;
  let found = false;
  for (const match of text.matchAll(CANDIDATE)) {
    const start = match.index ?? 0;
    let end = start + match[0].length;
    if (start > 0 && BEFORE_PATH.test(text[start - 1])) continue;
    // A slash right after the match either closes the path (the policy allows a
    // trailing slash) or means the path goes on. Only the first kind may be linked:
    // /blackboard/<instance>/<id>/archive -- and the same with a non-ASCII segment or
    // an empty one from a doubled slash -- is not a board, so the prefix stays literal.
    if (text[end] === '/') {
      let afterSlash = end;
      while (afterSlash < text.length && text[afterSlash] === '/') afterSlash += 1;
      if (afterSlash < text.length && !SENTENCE_END.test(text[afterSlash])) continue;
      end = afterSlash;
    }
    if (end < text.length && AFTER_PATH.test(text[end])) continue;
    const value = text.slice(start, end).replace(TRAILING_PUNCTUATION, '');
    const href = hrefFor(value);
    if (!href) continue;
    if (start > last) parts.push({ type: 'text', value: text.slice(last, start) });
    parts.push(linkNode(href, value));
    last = start + value.length;
    found = true;
  }
  if (!found) return null;
  if (last < text.length) parts.push({ type: 'text', value: text.slice(last) });
  return parts;
}

/** An inline code span whose whole value is the path is a link too. */
function inlineCodeLink(node) {
  const value = typeof node.value === 'string' ? node.value.trim() : '';
  const href = hrefFor(value);
  return href ? linkNode(href, value) : null;
}

export function linkifyBareBlackboardPaths() {
  return (tree) => {
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      // Fenced or indented code is an example someone pasted: leave it literal.
      if (node.type === 'code' || node.type === 'html') return;
      // An existing link (or reference) is never wrapped a second time.
      if (node.type === 'link' || node.type === 'linkReference') return;
      const children = Array.isArray(node.children) ? node.children : null;
      if (!children) return;
      const next = [];
      for (const child of children) {
        if (child && child.type === 'text') {
          const parts = bareBlackboardParts(child.value);
          if (parts) { next.push(...parts); continue; }
          next.push(child);
          continue;
        }
        if (child && child.type === 'inlineCode') {
          const link = inlineCodeLink(child);
          if (link) { next.push(link); continue; }
          next.push(child);
          continue;
        }
        walk(child);
        next.push(child);
      }
      node.children = next;
    };
    walk(tree);
  };
}