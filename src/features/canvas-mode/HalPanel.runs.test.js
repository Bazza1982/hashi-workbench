import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const { default: HalPanel } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from './HalPanel.jsx';",
});

const text = {
  halSection: 'HAL', halAvailable: 'available', halUnavailable: 'unavailable', halOfflineHint: 'offline',
  halEnabledCount: '{count} enabled', halWrongInstance: 'wrong instance',
  halValidateAction: 'Validate', halBusy: 'Working…',
  halEnableAction: 'Enable', halDisableAction: 'Disable', halApplyAndKeepEnabled: 'Apply and keep enabled',
  halUnappliedChanges: 'unapplied changes', halToggleFailed: 'toggle failed',
  halWorkflowLabel: 'Workflow {index}', halEntryUnavailable: 'entry unavailable',
  halValidateFailed: 'validate failed', halLineLabel: 'line', halColumnLabel: 'column',
  halRunsSection: 'Runs', halRefreshRuns: 'Refresh', halRunStage: 'stage {stage}', halNoRuns: 'no runs',
  halRunReceipts: 'Step receipts',
  halRunStateActive: 'Active', halRunStateCompleted: 'Completed', halRunStateFailed: 'Failed',
  halRunStateDisabled: 'Disabled', halRunStateUnverified: 'Unverified',
  halLegacySection: 'Legacy', halLegacyActive: '{count} active', halLegacyEnabled: 'running',
  halLegacyPaused: 'paused', halLegacyEmpty: 'none', halLegacyMigrate: 'Migrate',
  halMigrateUnsupported: 'unsupported', halMigrateNeedsConnection: 'needs connection',
  halMigrateNeedsBlankNode: 'needs blank node', halMigrateFailed: 'migrate failed',
  halMigrationDone: 'migrated', halMigrationCreatedBut: 'draft created but',
  halMigratedPrefix: 'Migrated', halSaveFailed: 'save failed', halCanvasBindingFailed: 'canvas binding failed',
  halDefaultName: 'default', halNetworkFailed: 'network failed', halRevisionUnknown: 'revision unknown',
  halRuleEnabled: 'enabled', halRuleDisabled: 'disabled',
  halEnableFailedNowDisabled: 'saved as a draft and now disabled: {reason}',
  halApplyFailedNowDisabled: 'saved as a draft and now disabled, canvas link failed: {reason}',
  halEnableStateDisabled: 'rule is disabled: {reason}',
  halEnableStateUnconfirmed: 'state unconfirmed: {reason}',
  halEnableUnclearButRunning: 'receipt failed but the rule is running: {reason}',
  halBindingBound: 'bound to this node',
  halBindingUnbound: 'not bound to this node',
  halBindingUnverified: 'binding not checked',
  halUnboundHint: 'the script and position are kept; the save action rebinds the node',
  halRefreshWorkflow: 'Refresh workflow',
  halWorkflowRefreshed: 'workflow re-read from HASHI',
};

const FAILED_RUN = {
  exec_id: 'exec-1',
  rule_id: 'r1',
  rule_name: 'watch kqs',
  stage: 0,
  state: 'failed',
  trigger_agent: '@kqs@A',
  detail: 'prompt retry limit exceeded (last error: TypeError: text must be str)',
  created_at: '2026-11-25T02:00:00Z',
};

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

function installGlobals(dom) {
  const replacements = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    location: dom.window.location, localStorage: dom.window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  };
  const saved = Object.fromEntries(Object.keys(replacements).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  return () => {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };
}

async function render(node, onCommitNodeData = async () => true, extraProps = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.example/#wb/canvas', pretendToBeVisual: true });
  const restore = installGlobals(dom);
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => {
    root.render(React.createElement(HalPanel, {
      node, onCommitNodeData, text, canvasId: 'c1', ...extraProps,
    }));
  });
  await flush();
  return { dom, root, restore };
}

function json(payload, ok = true) {
  return { ok, json: async () => payload };
}

// A tiny HAL backend stand-in: it keeps one rule (or none), records every
// request in order, and lets a test decide how a sync/validate/enable answers.
// A rule created by a Canvas is bound to that Canvas and node. Unless a test
// deliberately models a legacy/unbound rule, read the stored rule back the way
// HASHI actually holds it, so these tests exercise enable/disable, not binding.
function boundRule(rule, options) {
  if (!rule || options.unboundRule) return rule;
  return {
    ...(rule.canvas_id === undefined ? { canvas_id: 'c1' } : {}),
    ...(rule.node_id === undefined ? { node_id: 'n1' } : {}),
    ...rule,
  };
}

function makeWorld(options = {}) {
  const world = {
    rule: options.rule === undefined
      ? { rule_id: 'r1', revision: 1, enabled: true, name: 'default', script: '' }
      : options.rule,
    runs: options.runs ?? { ok: true, runs: [] },
    detail: options.detail ?? null,
    unavailable: options.unavailable ?? '',
    onRulesPost: options.onRulesPost ?? null,
    onValidate: options.onValidate ?? null,
    onEnable: options.onEnable ?? null,
    sequence: [],
    rulesPosts: [],
    rulesGets: 0,
    onRulesGet: options.onRulesGet ?? null,
    enablePosts: [],
    disablePosts: [],
    validatePosts: 0,
    runsCount: 0,
    runUrls: [],
    detailUrls: [],
    failRulesGet: false,
  };
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(url, 'https://x');
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    if (parsed.pathname === '/api/hal/status') {
      return world.unavailable
        ? json({ ok: false, error_code: world.unavailable })
        : json({ ok: true, enabled_rule_count: 1 });
    }
    if (parsed.pathname === '/api/hal/connection') {
      return world.unavailable
        ? json({ ok: false, error_code: world.unavailable })
        : json({ ok: true, instance_id: 'A' });
    }
    if (parsed.pathname === '/api/hal/rules' && method === 'GET') {
      if (world.failRulesGet) throw new Error('Failed to fetch');
      world.rulesGets += 1;
      if (world.onRulesGet) return world.onRulesGet(world.rulesGets, world);
      return json({ ok: true, rules: world.rule ? [boundRule(world.rule, options)] : [] });
    }
    if (parsed.pathname === '/api/hal/rules' && method === 'POST') {
      world.rulesPosts.push(body);
      world.sequence.push('rules');
      if (world.onRulesPost) return world.onRulesPost(body, world);
      return json({ ok: true, created: false, rule: world.rule, hal_instance_id: 'A' });
    }
    const toggle = parsed.pathname.match(/^\/api\/hal\/rules\/([^/]+)\/(enable|disable)$/);
    if (toggle) {
      const entry = { ruleId: decodeURIComponent(toggle[1]), body };
      if (toggle[2] === 'enable') {
        world.enablePosts.push(entry);
        world.sequence.push('enable');
        if (world.onEnable) return world.onEnable(entry, world);
        if (world.rule) world.rule = { ...world.rule, enabled: true };
      } else {
        world.disablePosts.push(entry);
        world.sequence.push('disable');
        if (world.rule) world.rule = { ...world.rule, enabled: false };
      }
      return json({ ok: true, rule: world.rule });
    }
    if (parsed.pathname === '/api/hal/validate') {
      world.validatePosts += 1;
      if (world.onValidate) return world.onValidate(body, world);
      return json({ ok: true, workflows: [] });
    }
    if (parsed.pathname === '/api/hal/runs') {
      world.runsCount += 1;
      world.runUrls.push(parsed);
      const runs = typeof world.runs === 'function' ? world.runs() : world.runs;
      return json(runs);
    }
    if (parsed.pathname === '/api/hal/runs/exec-1' && world.detail) {
      world.detailUrls.push(parsed);
      return json({ ok: true, run: world.detail });
    }
    if (parsed.pathname.startsWith('/api/event-automations')) return json({ ok: true, rules: [] });
    return json({ ok: true });
  };
  return world;
}

function actionLabels(dom) {
  return [...dom.window.document.querySelectorAll('.canvas-hal-actions button')]
    .map((button) => button.textContent.trim());
}

function clickAction(dom, label) {
  const button = [...dom.window.document.querySelectorAll('.canvas-hal-actions button')]
    .find((candidate) => candidate.textContent.trim() === label);
  assert.ok(button, `expected an action button labelled ${label}`);
  return button;
}

test('the inspector offers exactly Validate and Enable (or Disable); saving is part of enabling', async () => {
  const disabled = makeWorld({ rule: { rule_id: 'r1', revision: 1, enabled: false, name: 'default', script: '' } });
  const first = await render({ id: 'n1', data: { hal_rule_id: 'r1' } });
  try {
    assert.deepEqual(actionLabels(first.dom), ['Validate', 'Enable']);
  } finally {
    await act(async () => first.root.unmount());
    first.restore();
  }

  makeWorld({ rule: { rule_id: 'r1', revision: 1, enabled: true, name: 'default', script: '' } });
  const second = await render({ id: 'n1', data: { hal_rule_id: 'r1' } });
  try {
    assert.deepEqual(actionLabels(second.dom), ['Validate', 'Disable']);
  } finally {
    await act(async () => second.root.unmount());
    second.restore();
  }
  assert.equal(disabled.disablePosts.length, 0);
});

test('enabling a bound rule syncs the Canvas script first, then enables that revision', async () => {
  const world = makeWorld({
    rule: { rule_id: 'r1', revision: 2, enabled: false, name: 'default', script: 'old script' },
    onRulesPost: (body, current) => {
      current.rule = { rule_id: 'r1', revision: 3, enabled: false, name: body.name, script: body.script };
      return json({ ok: true, created: false, rule: current.rule, hal_instance_id: 'A' });
    },
  });
  const commits = [];
  const { dom, root, restore } = await render(
    { id: 'n1', data: { hal_rule_id: 'r1', text: 'new script', hal_saved_text: 'old script' } },
    async (id, patch) => { commits.push({ id, patch }); return true; },
  );
  try {
    await act(async () => { clickAction(dom, 'Enable').click(); });
    await flush();
    assert.equal(world.rulesPosts.length, 1, 'the Canvas script is written before enabling');
    assert.equal(world.rulesPosts[0].script, 'new script');
    assert.equal(world.rulesPosts[0].rule_id, 'r1');
    assert.equal(world.rulesPosts[0].expected_revision, 2);
    assert.equal(world.enablePosts.length, 1);
    assert.equal(world.enablePosts[0].ruleId, 'r1');
    assert.equal(world.enablePosts[0].body.expected_revision, 3, 'the enable targets the revision the sync just wrote');
    assert.deepEqual(world.sequence, ['rules', 'enable']);
    assert.equal(commits[0].patch.hal_revision, 3);
    assert.match(dom.window.document.body.textContent, /enabled/);
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('enabling a new node creates and binds the rule before enabling it', async () => {
  const world = makeWorld({
    rule: null,
    onRulesPost: (body, current) => {
      current.rule = { rule_id: 'r-new', revision: 1, enabled: false, name: body.name, script: body.script };
      return json({ ok: true, created: true, rule: current.rule, hal_instance_id: 'A' });
    },
  });
  const commits = [];
  const { dom, root, restore } = await render(
    { id: 'n1', data: { text: 'if @a #turn_finish then @b $prompt "go".' } },
    async (id, patch) => { commits.push({ id, patch }); return true; },
  );
  try {
    await act(async () => { clickAction(dom, 'Enable').click(); });
    await flush();
    assert.equal(world.rulesPosts.length, 1);
    assert.equal(world.rulesPosts[0].migration_key, 'canvas:c1:n1');
    assert.equal(world.rulesPosts[0].canvas_id, 'c1');
    assert.equal(world.rulesPosts[0].node_id, 'n1');
    assert.equal(world.rulesPosts[0].rule_id, undefined, 'a first enable creates the rule');
    assert.equal(world.enablePosts[0].ruleId, 'r-new');
    assert.equal(world.enablePosts[0].body.expected_revision, 1);
    assert.equal(world.enablePosts[0].body.hal_instance_id, 'A');
    assert.equal(commits[0].patch.hal_rule_id, 'r-new');
    assert.match(dom.window.document.body.textContent, /enabled/);
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('editing a running rule is surfaced and applied instead of silently ignored', async () => {
  const world = makeWorld({
    rule: { rule_id: 'r1', revision: 4, enabled: true, name: 'default', script: 'old script' },
    onRulesPost: (body, current) => {
      current.rule = { rule_id: 'r1', revision: 5, enabled: false, name: body.name, script: body.script };
      return json({ ok: true, created: false, rule: current.rule, hal_instance_id: 'A' });
    },
  });
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1', text: 'new script', hal_saved_text: 'old script' } });
  try {
    const note = dom.window.document.querySelector('[data-testid="hal-unapplied-changes"]');
    assert.ok(note, 'a running rule with Canvas edits is flagged');
    assert.match(note.textContent, /unapplied changes/);
    assert.deepEqual(actionLabels(dom), ['Validate', 'Apply and keep enabled', 'Disable']);

    await act(async () => { clickAction(dom, 'Apply and keep enabled').click(); });
    await flush();
    assert.equal(world.rulesPosts[0].script, 'new script');
    assert.equal(world.rulesPosts[0].expected_revision, 4);
    assert.equal(world.enablePosts[0].body.expected_revision, 5);
    assert.match(dom.window.document.body.textContent, /enabled/);
    assert.equal(dom.window.document.querySelector('[data-testid="hal-unapplied-changes"]'), null,
      'the flag clears once HASHI runs the edited script');
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('a running rule with unapplied edits can still be disabled without applying them', async () => {
  const world = makeWorld({
    rule: { rule_id: 'r1', revision: 4, enabled: true, name: 'default', script: 'old script' },
  });
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1', text: 'new script', hal_saved_text: 'old script' } });
  try {
    await act(async () => { clickAction(dom, 'Disable').click(); });
    await flush();
    assert.equal(world.rulesPosts.length, 0, 'disabling never rewrites the pending script');
    assert.equal(world.disablePosts.length, 1);
    assert.equal(world.disablePosts[0].body.expected_revision, 4);
    assert.deepEqual(actionLabels(dom), ['Validate', 'Enable']);
    assert.match(dom.window.document.body.textContent, /disabled/);
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('enabling an unchanged draft reuses the stored revision instead of writing a copy', async () => {
  const world = makeWorld({
    rule: { rule_id: 'r1', revision: 2, enabled: false, name: 'default', script: 'same script' },
  });
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1', text: 'same script' } });
  try {
    await act(async () => { clickAction(dom, 'Enable').click(); });
    await flush();
    assert.equal(world.rulesPosts.length, 0, 'no new revision for content HASHI already stores');
    assert.equal(world.enablePosts.length, 1);
    assert.equal(world.enablePosts[0].body.expected_revision, 2);
    assert.deepEqual(world.sequence, ['enable']);
    assert.match(dom.window.document.body.textContent, /enabled/);
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('Enable saves a restored binding before enabling its rule', async () => {
  const world = makeWorld({
    rule: {
      rule_id: 'r1', revision: 2, enabled: false, node_verified: false,
      name: 'default', script: 'same script',
    },
    onRulesPost: (body, current) => {
      current.rule = { ...current.rule, revision: 3, node_verified: true };
      return json({ ok: true, rule: current.rule, hal_instance_id: 'A' });
    },
  });
  const { dom, root, restore } = await render({
    id: 'n1', data: { hal_rule_id: 'r1', text: 'same script' },
  });
  try {
    await act(async () => { clickAction(dom, 'Enable').click(); });
    await flush();
    assert.deepEqual(world.sequence, ['rules', 'enable']);
    assert.equal(world.rulesPosts[0].node_id, 'n1');
    assert.equal(world.enablePosts[0].body.expected_revision, 3);
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('a failed apply on a running rule reports that it is now disabled', async () => {
  const world = makeWorld({
    rule: { rule_id: 'r1', revision: 4, enabled: true, name: 'default', script: 'old script' },
    onRulesPost: (body, current) => {
      current.rule = { rule_id: 'r1', revision: 5, enabled: false, name: body.name, script: body.script };
      return json({ ok: true, created: false, rule: current.rule, hal_instance_id: 'A' });
    },
    onEnable: () => json({
      ok: false,
      error_code: 'hal_store_error',
      detail: 'cannot establish whiteboard enable baseline',
    }, false),
  });
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1', text: 'new script', hal_saved_text: 'old script' } });
  try {
    await act(async () => { clickAction(dom, 'Apply and keep enabled').click(); });
    await flush();
    const visible = dom.window.document.body.textContent;
    assert.match(visible, /saved as a draft and now disabled/);
    assert.match(visible, /cannot establish whiteboard enable baseline/);
    assert.deepEqual(actionLabels(dom), ['Validate', 'Enable'], 'the rule is a disabled draft and can be retried');
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('validation failure shows the compiler message with its line and column', async () => {
  makeWorld({
    onValidate: () => json({ ok: false, error: 'unexpected token "then"', line: 3, column: 9 }),
  });
  const { dom, root, restore } = await render({ id: 'n1', data: { text: 'broken' } });
  try {
    await act(async () => { clickAction(dom, 'Validate').click(); });
    await flush();
    const visible = dom.window.document.querySelector('[data-testid="hal-validation-error"]');
    assert.ok(visible, 'the failure is shown where validation results appear');
    assert.match(visible.textContent, /unexpected token "then"/);
    assert.match(visible.textContent, /line 3/);
    assert.match(visible.textContent, /column 9/);
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('a validation transport failure keeps the underlying reason', async () => {
  makeWorld({
    onValidate: () => { throw new Error('Failed to fetch'); },
  });
  const { dom, root, restore } = await render({ id: 'n1', data: { text: 'broken' } });
  try {
    await act(async () => { clickAction(dom, 'Validate').click(); });
    await flush();
    const visible = dom.window.document.body.textContent;
    assert.match(visible, /Failed to fetch/);
    assert.equal(dom.window.document.querySelector('[data-testid="hal-validation-error"]'), null,
      'a transport failure is reported as a request failure, not as a compile result');
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('an enable failure shows the backend detail and leaves the rule as a draft', async () => {
  const world = makeWorld({
    rule: { rule_id: 'r1', revision: 2, enabled: false, name: 'default', script: 'old script' },
    onRulesPost: (body, current) => {
      current.rule = { rule_id: 'r1', revision: 3, enabled: false, name: body.name, script: body.script };
      return json({ ok: true, created: false, rule: current.rule, hal_instance_id: 'A' });
    },
    onEnable: () => json({
      ok: false,
      error_code: 'hal_store_error',
      detail: 'entry event has no real source yet; #whiteboard_stage waits for the board',
    }, false),
  });
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1', text: 'new script', hal_saved_text: 'old script' } });
  try {
    await act(async () => { clickAction(dom, 'Enable').click(); });
    await flush();
    const visible = dom.window.document.body.textContent;
    assert.match(visible, /entry event has no real source yet/);
    assert.deepEqual(actionLabels(dom), ['Validate', 'Enable'], 'the stored draft stays disabled and retryable');
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('a proxy 502 after HASHI committed the enable reports the rule as running', async () => {
  const world = makeWorld({
    rule: { rule_id: 'r1', revision: 2, enabled: false, name: 'default', script: '' },
    onEnable: (entry, current) => {
      // HASHI committed the enable; only the proxy lost the upstream response.
      current.rule = { ...current.rule, enabled: true, revision: current.rule.revision + 1 };
      return json({ ok: false, error_code: 'hal_gateway_unreachable' }, false);
    },
  });
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1' } });
  try {
    await act(async () => { clickAction(dom, 'Enable').click(); });
    await flush();
    const visible = dom.window.document.body.textContent;
    assert.match(visible, /receipt failed but the rule is running/);
    assert.match(visible, /hal_gateway_unreachable/);
    assert.doesNotMatch(visible, /now disabled/, 'never claim it stopped when the server says it runs');
    assert.deepEqual(actionLabels(dom), ['Validate', 'Disable'], 'the panel reflects the running rule');
    assert.ok(world.rule.enabled, 'the rule really is running on the server');
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('a dropped connection after saving a running rule says the rule is now disabled', async () => {
  const world = makeWorld({
    rule: { rule_id: 'r1', revision: 4, enabled: true, name: 'default', script: 'old script' },
    onRulesPost: (body, current) => {
      current.rule = { rule_id: 'r1', revision: 5, enabled: false, name: body.name, script: body.script };
      return json({ ok: true, created: false, rule: current.rule, hal_instance_id: 'A' });
    },
    onEnable: () => { throw new Error('Failed to fetch'); },
  });
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1', text: 'new script', hal_saved_text: 'old script' } });
  try {
    await act(async () => { clickAction(dom, 'Apply and keep enabled').click(); });
    await flush();
    const visible = dom.window.document.body.textContent;
    assert.match(visible, /saved as a draft and now disabled/);
    assert.match(visible, /Failed to fetch/);
    assert.equal(world.rule.enabled, false);
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('when the rule state cannot be read back the panel says the result is unconfirmed', async () => {
  const world = makeWorld({
    rule: { rule_id: 'r1', revision: 2, enabled: false, name: 'default', script: '' },
    onEnable: (entry, current) => {
      // The enable receipt is lost and so is the read-back: report a gap, not a guess.
      current.failRulesGet = true;
      return json({ ok: false, error_code: 'hal_gateway_unreachable' }, false);
    },
  });
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1' } });
  try {
    await act(async () => { clickAction(dom, 'Enable').click(); });
    await flush();
    const visible = dom.window.document.body.textContent;
    assert.match(visible, /state unconfirmed/);
    assert.match(visible, /hal_gateway_unreachable/);
    assert.doesNotMatch(visible, /now disabled/, 'an unreadable state is never reported as stopped');
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('one read-back settles both the notice and the action, so they cannot disagree', async () => {
  const world = makeWorld({
    rule: { rule_id: 'r1', revision: 2, enabled: false, name: 'default', script: '' },
    onEnable: (entry, current) => {
      // The enable receipt is lost. Reading afterwards reports the rule as
      // stopped on the first read and running on a second one (a late commit,
      // or another window enabling it). A second read must not be able to give
      // the button a different state than the notice.
      current.getsAtEnable = current.rulesGets;
      return json({ ok: false, error_code: 'hal_gateway_unreachable' }, false);
    },
    onRulesGet: (count, current) => {
      const enabled = count - (current.getsAtEnable ?? 0) >= 2;
      return json({ ok: true, rules: [{ ...current.rule, enabled }] });
    },
  });
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1' } });
  try {
    await act(async () => { clickAction(dom, 'Enable').click(); });
    await flush();
    const visible = dom.window.document.body.textContent;
    assert.match(visible, /rule is disabled: hal_gateway_unreachable/);
    assert.doesNotMatch(visible, /receipt failed but the rule is running/);
    assert.deepEqual(actionLabels(dom), ['Validate', 'Enable'],
      'the action must describe the same read as the notice, never a later one');
    assert.equal(world.rulesGets - (world.getsAtEnable ?? 0), 1,
      'a failed enable settles from exactly one read-back');
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('enabling a new rule warns when the Canvas binding was not persisted', async () => {
  const world = makeWorld({
    rule: null,
    onRulesPost: (body, current) => {
      current.rule = { rule_id: 'r-new', revision: 1, enabled: false, name: body.name, script: body.script };
      return json({ ok: true, created: true, rule: current.rule, hal_instance_id: 'A' });
    },
  });
  const { dom, root, restore } = await render(
    { id: 'n1', data: { text: 'if @a #turn_finish then @b $prompt "go".' } },
    async () => false,
  );
  try {
    await act(async () => { clickAction(dom, 'Enable').click(); });
    await flush();
    const visible = dom.window.document.body.textContent;
    assert.match(visible, /canvas binding failed/);
    assert.equal(world.enablePosts.length, 0, 'nothing is enabled while the Canvas cannot link the rule');
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('execution records load without pressing refresh and show state, time and failure detail', async () => {
  const world = makeWorld({ runs: { ok: true, runs: [FAILED_RUN] } });
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1' } });
  try {
    assert.equal(world.runsCount, 1, 'a bound rule pulls its execution list on open');
    const requested = world.runUrls[0];
    assert.equal(requested.searchParams.get('limit'), '8');
    assert.equal(
      requested.searchParams.get('rule_id'),
      'r1',
      "the inspector asks for this rule's own runs, so other rules' runs cannot crowd them out",
    );
    const body = dom.window.document.body.textContent;
    // The state label comes from canvasText now, so assert the visible label.
    assert.match(body, /Failed/);
    assert.match(body, /last error: TypeError/);
    assert.match(body, /stage 0/);
    assert.match(body, /2026/, 'created_at is shown next to the state');
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

for (const unavailable of ['hal_gateway_unreachable', 'hal_hashi_unavailable']) {
test(`bound step receipts remain readable with ${unavailable} for the active connection`, async () => {
  const world = makeWorld({
    runs: { ok: true, runs: [FAILED_RUN] },
    detail: {
      ...FAILED_RUN,
      receipts: [
        { stage: 0, target_instance: 'test-b', idempotency_key: 'hal:exec-1:0' },
        { stage: 1, target_instance: 'test-a', idempotency_key: 'hal:exec-1:1' },
      ],
    },
    unavailable,
  });
  const { dom, root, restore } = await render({
    id: 'n1', data: { hal_rule_id: 'r1', hal_instance_id: 'test-a' },
  });
  try {
    assert.equal(world.detailUrls.length, 0);
    const details = dom.window.document.querySelector('details');
    assert.ok(details, 'the bound rule shows its receipts without the active connection');
    assert.equal(details.querySelector('summary').textContent, 'Step receipts');
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new dom.window.Event('toggle'));
    });
    await flush();
    assert.equal(world.detailUrls[0].searchParams.get('instance_id'), 'test-a');
    assert.match(details.textContent, /stage 0 · TEST-Bhal:exec-1:0/);
    assert.match(details.textContent, /stage 1 · TEST-Ahal:exec-1:1/);
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});
}

test('a later trigger appears from the background poll without a manual refresh', async () => {
  makeWorld({ runs: { ok: true, runs: [] } });
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1' } });
  try {
    assert.match(dom.window.document.body.textContent, /no runs/);
    // The poll re-reads the list on its own schedule; the second read is what
    // the user would previously have had to request by clicking "Refresh".
    const polled = makeWorld({ runs: { ok: true, runs: [FAILED_RUN] } });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5200)); });
    assert.ok(polled.runsCount > 0, 'the panel polls the execution list while open');
    assert.match(dom.window.document.body.textContent, /last error: TypeError/);
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('a failed manual refresh keeps the last known runs instead of reporting none', async () => {
  let offline = false;
  makeWorld({ runs: () => {
    if (offline) throw new Error('network down');
    return { ok: true, runs: [FAILED_RUN] };
  } });
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1' } });
  try {
    assert.match(dom.window.document.body.textContent, /last error: TypeError/);
    offline = true;
    const refresh = [...dom.window.document.querySelectorAll('button')]
      .find((button) => button.textContent.trim() === 'Refresh');
    await act(async () => { refresh.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    await flush();
    const body = dom.window.document.body.textContent;
    assert.match(body, /last error: TypeError/, 'a transport error is not "no runs"');
    assert.doesNotMatch(body, /no runs/);
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('action buttons use the compact action style, never the full-width list-row button', async () => {
  makeWorld();
  const { dom, root, restore } = await render({ id: 'n1', data: { hal_rule_id: 'r1' } });
  try {
    const buttons = [...dom.window.document.querySelectorAll('button')];
    const actions = buttons.filter((button) => ['Validate', 'Disable', 'Refresh'].includes(button.textContent.trim()));
    assert.equal(actions.length, 3, 'the inspector actions rendered');
    for (const button of actions) {
      assert.ok(button.classList.contains('canvas-hal-action'), `${button.textContent} uses the compact action class`);
      assert.equal(button.classList.contains('canvas-inspector-list-button'), false, 'the list-row class is not reused for actions');
    }
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

// --- Canvas ownership: unbound nodes, foreign rules, refresh ----------------

const LEGACY_SCRIPT = 'if @a #turn_finish then @b $prompt "go".';

test('a legacy rule with no Canvas binding is shown as unbound and is rebound by the existing save action', async () => {
  const world = makeWorld({
    unboundRule: true,
    rule: { rule_id: 'r1', revision: 2, enabled: false, name: 'default', script: LEGACY_SCRIPT },
    onRulesPost: (body, current) => {
      current.rule = {
        rule_id: 'r1', revision: 3, enabled: false, name: body.name,
        script: body.script, canvas_id: body.canvas_id, node_id: body.node_id,
      };
      return json({ ok: true, created: false, rule: current.rule, hal_instance_id: 'A' });
    },
  });
  const commits = [];
  const { dom, root, restore } = await render(
    { id: 'n1', data: { hal_rule_id: 'r1', text: LEGACY_SCRIPT } },
    async (id, patch) => { commits.push({ id, patch }); return true; },
  );
  try {
    const badge = dom.window.document.querySelector('[data-testid="hal-node-binding"]');
    assert.equal(badge.getAttribute('data-binding-state'), 'unbound');
    assert.match(badge.textContent, /not bound to this node/);
    assert.ok(dom.window.document.querySelector('[data-testid="hal-unbound-hint"]'),
      'the user is told the script and layout survive the repair');
    // Never offered as if it were this node's own running rule.
    assert.deepEqual(actionLabels(dom), ['Validate', 'Enable']);

    await act(async () => { clickAction(dom, 'Enable').click(); });
    await flush();
    assert.equal(world.rulesPosts.length, 1, 'the unbound node is saved before it is enabled');
    assert.equal(world.rulesPosts[0].rule_id, 'r1');
    assert.equal(world.rulesPosts[0].canvas_id, 'c1');
    assert.equal(world.rulesPosts[0].node_id, 'n1');
    assert.equal(world.rulesPosts[0].expected_revision, 2);
    assert.deepEqual(world.sequence, ['rules', 'enable']);
    assert.equal(world.enablePosts[0].body.expected_revision, 3);
    assert.equal(commits[0].patch.hal_rule_id, 'r1');
    const settled = dom.window.document.querySelector('[data-testid="hal-node-binding"]');
    assert.equal(settled.getAttribute('data-binding-state'), 'bound');
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('a rule already bound to another Canvas gets this node its own rule instead of failing', async () => {
  const world = makeWorld({
    rule: {
      rule_id: 'r1', revision: 2, enabled: false, name: 'default',
      script: 'same script', canvas_id: 'c-other', node_id: 'n-other',
    },
    onRulesPost: (body, current) => {
      current.rule = {
        rule_id: 'r-new', revision: 1, enabled: false, name: body.name,
        script: body.script, canvas_id: body.canvas_id, node_id: body.node_id,
      };
      return json({ ok: true, created: true, rule: current.rule, hal_instance_id: 'A' });
    },
  });
  const commits = [];
  const { dom, root, restore } = await render(
    { id: 'n1', data: { hal_rule_id: 'r1', text: 'same script' } },
    async (id, patch) => { commits.push({ id, patch }); return true; },
  );
  try {
    assert.equal(
      dom.window.document.querySelector('[data-testid="hal-node-binding"]').getAttribute('data-binding-state'),
      'unbound',
    );
    await act(async () => { clickAction(dom, 'Enable').click(); });
    await flush();
    assert.equal(world.rulesPosts[0].rule_id, undefined, 'a foreign rule is never re-pointed');
    assert.equal(world.rulesPosts[0].migration_key, 'canvas:c1:n1');
    assert.equal(world.rulesPosts[0].node_id, 'n1');
    assert.equal(world.enablePosts[0].ruleId, 'r-new');
    assert.equal(commits[0].patch.hal_rule_id, 'r-new');
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('Refresh workflow re-reads HASHI without saving, enabling or disabling anything', async () => {
  const world = makeWorld({
    rule: { rule_id: 'r1', revision: 2, enabled: true, name: 'default', script: 'same script' },
  });
  let refreshCalls = 0;
  const { dom, root, restore } = await render(
    { id: 'n1', data: { hal_rule_id: 'r1', text: 'same script' } },
    async () => true,
    { onRefreshWorkflow: async () => { refreshCalls += 1; } },
  );
  try {
    const before = world.rulesGets;
    const button = dom.window.document.querySelector('[data-testid="hal-refresh-workflow"]');
    assert.ok(button, 'the refresh action is available on an ordinary open Canvas');
    await act(async () => { button.click(); });
    await flush();
    assert.ok(world.rulesGets > before, 'the rule list is re-read');
    assert.equal(refreshCalls, 1, 'the Canvas is asked to re-read its own document');
    assert.equal(world.rulesPosts.length, 0, 'refresh never writes a rule');
    assert.equal(world.enablePosts.length, 0);
    assert.equal(world.disablePosts.length, 0);
    assert.match(dom.window.document.body.textContent, /workflow re-read from HASHI/);
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});
