import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(directory, extension, out = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full, extension, out);
    else if (full.endsWith(extension)) out.push(full);
  }
  return out;
}

const cssFiles = walk(sourceRoot, '.css').sort();
const relative = (file) => path.relative(sourceRoot, file).replaceAll('\\', '/');

function declarations(block) {
  const normalized = block.replace(/\s+/g, ' ').trim();
  return new Map([...normalized.matchAll(/([a-z-]+)\s*:\s*([^;]+)(?:;|$)/g)]
    .map((match) => [match[1].trim(), match[2].trim()]));
}

function blockFor(file, selector) {
  const source = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(source);
  assert.ok(match, `selector ${selector} not found in ${relative(file)}`);
  return declarations(match[1]);
}

const NEUTRAL_TRANSFORM = [
  /^translate[XYZ]?\(\s*0(?:px|%|rem|em)?\s*\)$/,
  /^scale\(\s*1\s*\)$/,
  /^rotate\(\s*0(?:deg)?\s*\)$/,
];

test('animations that fill forwards must end with transform: none', () => {
  const offenders = [];
  for (const file of cssFiles) {
    const source = fs.readFileSync(file, 'utf8');
    for (const keyframe of source.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\n\}/g)) {
      const toBlock = /to\s*\{([^}]*)\}/.exec(keyframe[2]);
      if (!toBlock) continue;
      const value = /transform\s*:\s*([^;]+)/.exec(toBlock[1])?.[1]?.trim();
      if (!value) continue;
      const tokens = value.split(/\s+/).filter(Boolean);
      const neutral = tokens.length > 0 && tokens.every((token) => NEUTRAL_TRANSFORM.some((rule) => rule.test(token)));
      if (neutral && value !== 'none') {
        offenders.push(`${relative(file)} @keyframes ${keyframe[1]} -> transform: ${value}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'A residual transform on a forwards-filled animation keeps a containing block alive, so descendant position: fixed overlays are clipped into it',
  );
});

// Ending a keyframe with `transform: none` is not enough on its own: with a
// forwards fill the animated value is an interpolated identity matrix, which
// still creates a containing block. The browser regression lives in
// tests/overlay_containment_browser.test.mjs; this keeps the source honest.
test('shell entry animations never fill forwards', () => {
  const files = [
    path.join(sourceRoot, 'design-system/patterns/experience-feedback.css'),
    path.join(sourceRoot, 'features/live-call/liveCall.css'),
  ];
  const offenders = [];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const declaration of source.matchAll(/animation\s*:\s*([^;]+);/g)) {
      const parts = declaration[1].trim().split(/\s+/);
      const name = parts[0];
      if (!/^live-call-enter$|^experience-(content-in|compact-forward|compact-back|peer-switch)$/.test(name)) continue;
      const fill = parts.reverse().find((part) => ['none', 'forwards', 'backwards', 'both'].includes(part));
      if (fill === 'forwards' || fill === 'both') {
        offenders.push(`${relative(file)} animation ${name} fills ${fill}`);
      }
    }
  }
  assert.deepEqual(offenders, [],
    'A forwards fill leaves an identity matrix on the shell, capturing descendant position: fixed overlays');
});

test('the fixed-overlay keyframes used by the shell are explicitly neutral at the end', () => {
  const file = path.join(sourceRoot, 'design-system/patterns/experience-feedback.css');
  const source = fs.readFileSync(file, 'utf8');
  for (const name of [
    'experience-content-in',
    'experience-compact-forward',
    'experience-compact-back',
    'experience-peer-switch',
    'experience-detail-in',
    'experience-simple-conversation-in',
  ]) {
    const block = new RegExp(`@keyframes\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(source);
    assert.ok(block, `missing @keyframes ${name}`);
    const toBlock = /to\s*\{([^}]*)\}/.exec(block[1]);
    assert.ok(toBlock, `missing to block in @keyframes ${name}`);
    assert.match(toBlock[1], /transform\s*:\s*none/, `${name} must end with transform: none`);
  }
});

test('the control panel drawer body grows to fill the drawer', () => {
  const file = path.join(sourceRoot, 'features/control-panel/control-panel.css');
  const body = blockFor(file, '.control-panel-drawer-body');
  assert.equal(body.get('flex'), '1 1 auto');
  assert.equal(body.get('min-height'), '0');
  assert.equal(body.get('overflow'), 'auto');
});

test('no stylesheet stacks a raw z-index above the design-system layers', () => {
  const offenders = [];
  for (const file of cssFiles) {
    const source = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    source.split('\n').forEach((line, index) => {
      for (const match of line.matchAll(/z-index\s*:\s*(-?\d+)/g)) {
        if (Number(match[1]) >= 1000) offenders.push(`${relative(file)}:${index + 1} z-index: ${match[1]}`);
      }
    });
  }
  assert.deepEqual(offenders, [], 'Global overlays must use var(--ui-z-index-*) instead of ad-hoc numbers');
});

test('global overlays use the shared stacking tokens', () => {
  const expectations = [
    ['design-system/patterns/agent-registry.css', '.agent-delete-dialog-backdrop', 'var(--ui-z-index-modal)'],
    ['features/roster/roster.css', '.roster-modal-backdrop', 'var(--ui-z-index-modal)'],
    ['features/user-profile/user-profile.css', '.user-profile-picker-backdrop', 'var(--ui-z-index-modal)'],
    ['features/simple-mode/simpleUpgrade.css', '.simple-settings-scrim', 'var(--ui-z-index-modal)'],
    ['features/workbench-shell/remote-diagnostics.css', '.hashi-diagnostics-panel', 'var(--ui-z-index-popover)'],
    ['features/offline-read/offline-read.css', '.offline-read-banner', 'var(--ui-z-index-sticky)'],
  ];
  for (const [relativeFile, selector, expected] of expectations) {
    const block = blockFor(path.join(sourceRoot, relativeFile), selector);
    assert.equal(block.get('z-index'), expected, `${selector} in ${relativeFile}`);
  }
});

test('the stacking tokens keep a sane ordering', () => {
  const source = fs.readFileSync(path.join(sourceRoot, 'design-system/tokens.generated.css'), 'utf8');
  const value = (name) => {
    const match = new RegExp(`${name}\\s*:\\s*(\\d+)`).exec(source);
    assert.ok(match, `missing ${name}`);
    return Number(match[1]);
  };
  const base = value('--ui-z-index-base');
  const sticky = value('--ui-z-index-sticky');
  const drawer = value('--ui-z-index-drawer');
  const popover = value('--ui-z-index-popover');
  const modal = value('--ui-z-index-modal');
  const toast = value('--ui-z-index-toast');
  const critical = value('--ui-z-index-critical');
  assert.ok(base < sticky, 'sticky above base');
  assert.ok(sticky < drawer, 'drawer above sticky chrome');
  assert.ok(drawer < popover, 'popover above the drawer');
  assert.ok(popover < modal, 'modal above popover');
  assert.ok(modal < toast, 'toast above modal');
  assert.ok(toast < critical, 'critical alerts on top');
});
