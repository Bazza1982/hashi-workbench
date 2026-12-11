import JSZip from 'jszip';

import { decodeXmlText } from './xmlText.js';

export const ATTACHMENT_SLIDES_MAX = 60;
export const ATTACHMENT_SLIDE_MAX_LINES = 40;

const SLIDE_RELATIONSHIP = /\/slide$/;
const SLIDE_PATH = /^ppt\/slides\/slide\d+\.xml$/;
// Prefixes are an authoring choice: `p:` and `r:` are only the conventional
// spellings. Read the declarations off the root element and match by namespace
// URI, so a deck that spells the same namespaces `pres:` / `rel:` still yields
// its own slide list instead of falling back to file-name order.
const NS_PRESENTATION = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function namespaceBindings(xml) {
  const root = /<[^!?][^>]*>/.exec(String(xml));
  const bindings = new Map();
  if (!root) return bindings;
  const pattern = /xmlns(?::([A-Za-z0-9_.-]+))?\s*=\s*"([^"]*)"/g;
  let match = pattern.exec(root[0]);
  while (match) {
    bindings.set(match[1] || '', match[2]);
    match = pattern.exec(root[0]);
  }
  return bindings;
}

function prefixesFor(xml, namespace) {
  const prefixes = [];
  for (const [prefix, uri] of namespaceBindings(xml)) {
    if (uri !== namespace) continue;
    if (prefix) prefixes.push(prefix);
  }
  return prefixes;
}

function elementName(prefix, local) {
  return prefix ? prefix + ':' + local : local;
}

function elementsNamed(xml, prefix, local) {
  const name = escapeRegExp(elementName(prefix, local));
  return String(xml).match(new RegExp('<' + name + '\\b[^>]*>', 'g')) || [];
}

function elementBody(xml, prefix, local) {
  const name = escapeRegExp(elementName(prefix, local));
  const match = new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)</' + name + '>').exec(String(xml));
  return match ? match[1] : '';
}

function relationshipId(tag, relPrefixes) {
  for (const prefix of relPrefixes) {
    const value = attribute(tag, prefix + ':id');
    if (value) return value;
  }
  return '';
}

function slideLines(xml) {
  const paragraphs = String(xml).split(/<a:p[\s>]/).slice(1);
  const lines = [];
  for (const paragraph of paragraphs) {
    const runs = [];
    const pattern = /<a:t>([\s\S]*?)<\/a:t>/g;
    let match = pattern.exec(paragraph);
    while (match) {
      runs.push(decodeXmlText(match[1]));
      match = pattern.exec(paragraph);
    }
    const line = runs.join('').replace(/\s+/g, ' ').trim();
    if (line) lines.push(line);
    if (lines.length >= ATTACHMENT_SLIDE_MAX_LINES) break;
  }
  return lines;
}

function slideNumber(path) {
  const match = /slide(\d+)\.xml$/.exec(path);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function attribute(tag, name) {
  const match = new RegExp(`${name}="([^"]*)"`).exec(tag);
  return match ? match[1] : '';
}

function slideTarget(target) {
  const clean = String(target || '').replace(/^\.?\//, '');
  if (!clean) return '';
  return clean.startsWith('ppt/') ? clean : `ppt/${clean}`;
}

// The deck's own order lives in presentation.xml (r:id order) plus the slide
// relationships. File names are an authoring detail: slide2.xml can be the
// first slide once the user reorders it.
async function orderedSlidePaths(zip) {
  const presentation = zip.file('ppt/presentation.xml');
  const rels = zip.file('ppt/_rels/presentation.xml.rels');
  if (!presentation || !rels) return [];
  const presentationXml = await presentation.async('string');
  const relsXml = await rels.async('string');
  const targets = new Map();
  for (const tag of relsXml.match(/<Relationship\b[^>]*>/g) || []) {
    const type = attribute(tag, 'Type');
    const id = attribute(tag, 'Id');
    const path = slideTarget(attribute(tag, 'Target'));
    if (id && path && SLIDE_RELATIONSHIP.test(type)) targets.set(id, path);
  }
  const relPrefixes = prefixesFor(presentationXml, NS_RELATIONSHIPS);
  for (const prefix of prefixesFor(presentationXml, NS_PRESENTATION)) {
    const list = elementBody(presentationXml, prefix, 'sldIdLst');
    if (!list) continue;
    const ordered = [];
    const seen = new Set();
    for (const tag of elementsNamed(list, prefix, 'sldId')) {
      const path = targets.get(relationshipId(tag, relPrefixes));
      if (!path || seen.has(path) || !SLIDE_PATH.test(path)) continue;
      seen.add(path);
      ordered.push(path);
    }
    if (ordered.length) return ordered;
  }
  return [];
}

export async function slidesFromPptx(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const available = Object.keys(zip.files).filter((path) => SLIDE_PATH.test(path));
  const declared = await orderedSlidePaths(zip);
  // The deck's own list decides what is in it: a slide part that is not listed
  // is not part of the presentation (often a leftover or a hidden master), and
  // the number a reader sees is the slide's position in the deck, not its file
  // name.
  const usingManifest = declared.length > 0;
  const paths = (usingManifest
    ? declared
    : [...available].sort((a, b) => slideNumber(a) - slideNumber(b))
  ).slice(0, ATTACHMENT_SLIDES_MAX);
  const slides = [];
  for (const path of paths) {
    const entry = zip.file(path);
    if (!entry) continue;
    const xml = await entry.async('string');
    slides.push({ number: usingManifest ? slides.length + 1 : slideNumber(path), lines: slideLines(xml) });
  }
  return slides;
}
