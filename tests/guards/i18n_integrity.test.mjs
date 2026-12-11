import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import { getChatRuntimeText } from '../../src/features/chat-panel/chatRuntimeText.js';
import { getAgentRegistryText } from '../../src/features/agent-registry/agentRegistryText.js';
import { fileShareText } from '../../src/features/fileshare/fileShareText.js';
import { getMobileWorkbenchText } from '../../src/features/mobile-workbench/mobileWorkbenchText.js';
import { getMinatoText } from '../../src/features/minato-mode/minatoText.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ELECTRON_LOCALES_DIR = path.join(ROOT, 'electron', 'desktop', 'browser', 'renderer', 'locales');
const ACTIVE_LOCALES = ['en', 'ja', 'zh-CN', 'zh-TW'];

// ONLY explicit retired brand names and internal dev branch names are banned.
// Normal Chinese/English/Japanese words are NEVER banned, and source comments are NEVER scanned.
const BANNED_USER_COPY = [
  { label: 'retired brand Aptenra', pattern: /\bAptenra\b/i },
  { label: 'retired brand 小能', pattern: /小能/u },
  { label: 'retired brand 能智能工', pattern: /能智能工/u },
  { label: 'internal dev branch leak', pattern: /\b(?:chore|fix|feat|hotfix|refactor)\/[a-z0-9._-]+/i },
];

/**
 * Lightweight strict JSON duplicate-key scanner for flat or nested objects.
 * JSON.parse silently drops earlier duplicate keys; this catches them directly.
 */
function findDuplicateJsonKeys(raw) {
  const duplicates = [];
  const stack = [];
  let i = 0;
  const n = raw.length;
  const skipWs = () => { while (i < n && /\s/.test(raw[i])) i += 1; };
  const readString = () => {
    i += 1; // opening "
    let out = '';
    while (i < n) {
      const ch = raw[i];
      if (ch === '\\') {
        out += raw.slice(i, i + 2);
        i += 2;
      } else if (ch === '"') {
        i += 1;
        return out;
      } else {
        out += ch;
        i += 1;
      }
    }
    return out;
  };
  while (i < n) {
    skipWs();
    if (i >= n) break;
    const ch = raw[i];
    if (ch === '{') {
      stack.push({ type: 'obj', keys: new Set(), expectKey: true });
      i += 1;
    } else if (ch === '}') {
      stack.pop();
      i += 1;
    } else if (ch === '[') {
      stack.push({ type: 'arr' });
      i += 1;
    } else if (ch === ']') {
      stack.pop();
      i += 1;
    } else if (ch === ',') {
      const top = stack.at(-1);
      if (top?.type === 'obj') top.expectKey = true;
      i += 1;
    } else if (ch === ':') {
      const top = stack.at(-1);
      if (top?.type === 'obj') top.expectKey = false;
      i += 1;
    } else if (ch === '"') {
      const str = readString();
      const top = stack.at(-1);
      if (top?.type === 'obj' && top.expectKey) {
        if (top.keys.has(str)) duplicates.push(str);
        top.keys.add(str);
      }
    } else {
      i += 1;
    }
  }
  return duplicates;
}

test('Electron locale JSON catalogs have zero duplicate keys, valid JSON, and clean user-facing values', () => {
  const files = fs.readdirSync(ELECTRON_LOCALES_DIR).filter((f) => f.endsWith('.json')).sort();
  assert.ok(files.length >= 10, `expected at least 10 Electron locale files, found ${files.length}`);

  const enCatalog = JSON.parse(fs.readFileSync(path.join(ELECTRON_LOCALES_DIR, 'en.json'), 'utf8'));
  const enKeys = Object.keys(enCatalog).sort();
  const activeFiles = new Set(['en.json', 'en-AU.json', 'ja.json', 'zh-CN.json', 'zh-TW.json']);

  for (const file of files) {
    const raw = fs.readFileSync(path.join(ELECTRON_LOCALES_DIR, file), 'utf8');
    const duplicates = findDuplicateJsonKeys(raw);
    assert.deepEqual(duplicates, [], `duplicate JSON keys in ${file}: ${duplicates.join(', ')}`);

    const parsed = JSON.parse(raw);
    if (activeFiles.has(file)) {
      assert.deepEqual(Object.keys(parsed).sort(), enKeys, `key mismatch between ${file} and en.json`);
    } else {
      assert.ok(Object.keys(parsed).length > 0, `${file} must not be empty`);
    }
    for (const [key, value] of Object.entries(parsed)) {
      assert.equal(typeof value, 'string', `${file}.${key} must be a string`);
      assert.ok(value.trim().length > 0, `${file}.${key} must be non-empty`);
      for (const rule of BANNED_USER_COPY) {
        assert.doesNotMatch(value, rule.pattern, `${file}.${key} matched ${rule.label}`);
      }
    }
  }
});

test('active UI text catalogs maintain key parity, non-empty strings, and zero retired brand or branch leaks', () => {
  const catalogs = [
    { name: 'WORKBENCH_UI_TEXT', get: (loc) => WORKBENCH_UI_TEXT[loc] },
    { name: 'chatExperienceText', get: getChatExperienceText },
    { name: 'chatRuntimeText', get: getChatRuntimeText },
    { name: 'agentRegistryText', get: getAgentRegistryText },
    { name: 'fileShareText', get: fileShareText },
    { name: 'mobileWorkbenchText', get: getMobileWorkbenchText },
    { name: 'minatoText', get: getMinatoText },
  ];

  for (const catalog of catalogs) {
    const en = catalog.get('en');
    assert.ok(en && typeof en === 'object', `${catalog.name}.en missing`);
    const enKeys = Object.keys(en).sort();
    for (const locale of ACTIVE_LOCALES) {
      const table = catalog.get(locale);
      assert.deepEqual(Object.keys(table).sort(), enKeys, `${catalog.name}.${locale} key parity mismatch`);
      for (const [key, value] of Object.entries(table)) {
        if (typeof value === 'string') {
          assert.ok(value.trim().length > 0, `${catalog.name}.${locale}.${key} is empty`);
          for (const rule of BANNED_USER_COPY) {
            assert.doesNotMatch(value, rule.pattern, `${catalog.name}.${locale}.${key} matched ${rule.label}`);
          }
        }
      }
    }
  }
});

test('remote diagnostics scope and reason keys exist across all active locales', () => {
  const requiredPrefixKeys = [
    'remoteDiagnosticsScopeProcess',
    'remoteDiagnosticsScopeListener',
    'remoteDiagnosticsScopeFirewall',
    'remoteDiagnosticsScopeMdns',
    'remoteDiagnosticsScopeRoute',
    'remoteDiagnosticsScopeGateway',
    'remoteDiagnosticsScopeExternal',
    'remoteDiagnosticsRunOnTarget',
  ];
  for (const locale of ACTIVE_LOCALES) {
    const table = WORKBENCH_UI_TEXT[locale];
    for (const key of requiredPrefixKeys) {
      assert.equal(typeof table[key], 'string', `missing ${locale}.${key}`);
      assert.ok(table[key].trim().length > 0, `empty ${locale}.${key}`);
    }
  }
});
