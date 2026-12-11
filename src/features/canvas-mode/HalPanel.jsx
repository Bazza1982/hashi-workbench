import { useCallback, useEffect, useRef, useState } from 'react';

import { formatCanvasText } from './canvasText.js';
import { halRuleBinding } from './canvasHalBinding.js';
import { halNodeScriptState } from '../../../shared/canvas_hal_workflow.js';

const HEA_EVENT_TO_HAL = Object.freeze({
  'agent.run.completed': '#turn_finish',
  'agent.run.failed': '#turn_error',
});

function heaRuleToHalScript(rule) {
  const instanceId = String(rule.instance_id || '').trim();
  const source = instanceId
    ? `@${String(rule.source_agent_id || '').trim()}@${instanceId}`
    : `@${String(rule.source_agent_id || '').trim()}`;
  const eventName = HEA_EVENT_TO_HAL[rule.event_type];
  const target = String(rule.target_agent_id || '').trim() ? `@${String(rule.target_agent_id).trim()}` : '@agent_trigger';
  // Preserve the prompt verbatim: never silently rewrite double quotes (or any
  // other character) during migration. If the prompt cannot be represented in
  // HAL v0.1, validation fails honestly and the original HEA rule is kept.
  const prompt = String(rule.prompt || '').trim();
  if (!eventName || !prompt) return null;
  return `if ${source} ${eventName} then ${target} $prompt "${prompt}".`;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return { ok: false, error_code: 'invalid_response' };
  }
}

// Surface the server's own diagnosis instead of a generic sentence. HAL answers
// with {error,line,column}; the Workbench proxy answers with {error_code} or
// {detail} (for example hal_hashi_unavailable, or the store's real refusal).
function failureReason(body, fallback) {
  if (body && typeof body === 'object') {
    if (typeof body.error === 'string' && body.error.trim()) return body.error.trim();
    if (typeof body.detail === 'string' && body.detail.trim()) return body.detail.trim();
    if (body.detail && typeof body.detail === 'object') {
      if (typeof body.detail.error === 'string' && body.detail.error.trim()) return body.detail.error.trim();
      if (typeof body.detail.message === 'string' && body.detail.message.trim()) return body.detail.message.trim();
    }
    if (typeof body.error_code === 'string' && body.error_code.trim()) return body.error_code.trim();
  }
  return fallback;
}

// A thrown fetch carries the only explanation of a transport failure (refused
// connection, DNS, aborted request). Keep that text next to the localized
// sentence rather than discarding it.
function thrownReason(error, fallback) {
  const message = error && typeof error.message === 'string' ? error.message.trim() : '';
  return message ? `${fallback} (${message})` : fallback;
}

// Execution records are the only thing that changes without this panel doing
// anything, so they get a bounded poll while the inspector is open. Everything
// else stays user-triggered (initial one-shot loads + buttons).
const HAL_RUNS_POLL_MS = 5000;

const HAL_BINDING_LABEL_KEY = Object.freeze({
  bound: 'halBindingBound',
  unbound: 'halBindingUnbound',
  unverified: 'halBindingUnverified',
});

function formatRunTime(value) {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return parsed.toLocaleString();
}

/**
 * HAL inspector panel: validate / enable / status against the connected HASHI
 * instance's HAL API, plus explicit legacy-HEA rule migration. Enabling syncs
 * the Canvas script first, so HASHI never runs an older draft than the one on
 * screen. Workbench itself implements no execution engine.
 *
 * Network activity is user-triggered (initial one-shot loads + buttons) plus
 * one bounded poll of the execution list while a bound rule's panel is open,
 * so a fresh trigger shows up without pressing "refresh".
 */
export default function HalPanel({
  node, onCommitNodeData, onRefreshWorkflow = null, halWorkflowRevision = 0, text, canvasId,
}) {
  const script = String(node.data?.text || '');
  const ruleId = node.data?.hal_rule_id || null;
  const [status, setStatus] = useState(null);
  const [rules, setRules] = useState(null);
  const [validation, setValidation] = useState(null);
  const [validatedScript, setValidatedScript] = useState(null);
  const [runs, setRuns] = useState(null);
  const [runReceipts, setRunReceipts] = useState({});
  const [connection, setConnection] = useState(null);
  const [legacy, setLegacy] = useState(null);
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const setSafe = useCallback((setter, value) => {
    if (mountedRef.current) setter(value);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const response = await fetch('/api/hal/status', { headers: { Accept: 'application/json' } });
      setSafe(setStatus, await readJson(response));
    } catch {
      setSafe(setStatus, { ok: false, error_code: 'hal_workbench_unreachable' });
    }
  }, [setSafe]);

  const refreshConnection = useCallback(async () => {
    try {
      const response = await fetch('/api/hal/connection', { headers: { Accept: 'application/json' } });
      setSafe(setConnection, await readJson(response));
    } catch {
      setSafe(setConnection, { ok: false, error_code: 'hal_workbench_unreachable' });
    }
  }, [setSafe]);

  // Hand the rule list back to the caller so it can verify the server's actual
  // state instead of inferring it from a failed receipt.
  const loadRules = useCallback(async () => {
    try {
      const response = await fetch('/api/hal/rules', { headers: { Accept: 'application/json' } });
      return await readJson(response);
    } catch {
      return null;
    }
  }, []);

  const refreshRules = useCallback(async () => {
    setSafe(setRules, await loadRules());
  }, [setSafe, loadRules]);

  // A failed enable receipt does not prove the rule stayed off: the Workbench
  // proxy answers 502 hal_gateway_unreachable when the upstream response is cut
  // off even though HASHI may have committed the enable, and editing a running
  // rule stops it before the enable is attempted. Read the same rule back from
  // the same instance and report what it actually says; if that read fails too,
  // say the state is unconfirmed rather than guessing.
  const readBackRuleState = useCallback(async (targetId) => {
    const body = await loadRules();
    setSafe(setRules, body);
    if (!body || body.ok === false || !Array.isArray(body.rules) || !targetId) return 'unknown';
    const match = body.rules.find((item) => item.rule_id === targetId) || null;
    if (!match) return 'unknown';
    return match.enabled ? 'enabled' : 'disabled';
  }, [loadRules, setSafe]);

  const enableFailureNotice = useCallback((observed, reason, turnedOff) => {
    if (observed === 'enabled') return formatCanvasText(text.halEnableUnclearButRunning, { reason });
    if (observed === 'unknown') return formatCanvasText(text.halEnableStateUnconfirmed, { reason });
    return turnedOff
      ? formatCanvasText(text.halEnableFailedNowDisabled, { reason })
      : formatCanvasText(text.halEnableStateDisabled, { reason });
  }, [text]);

  const refreshLegacy = useCallback(async () => {
    // Clear the previous Canvas's rules immediately so a slow (or failed)
    // reload never shows stale HEA rules from the last-selected Canvas.
    setSafe(setLegacy, null);
    if (!canvasId) return;
    try {
      const response = await fetch(
        `/api/event-automations?canvas_id=${encodeURIComponent(canvasId)}`,
        { headers: { Accept: 'application/json' } },
      );
      setSafe(setLegacy, await readJson(response));
    } catch {
      setSafe(setLegacy, null);
    }
  }, [canvasId, setSafe]);

  useEffect(() => {
    void refreshStatus();
    void refreshConnection();
    void refreshRules();
    void refreshLegacy();
  }, [refreshStatus, refreshConnection, refreshRules, refreshLegacy]);

  // The Canvas reconciles HAL state on its own cadence (open, reconnect, change
  // events, bounded poll). When its picture changes, this inspector re-reads the
  // same rules instead of keeping the state it saw when the node was selected.
  const seenWorkflowRevisionRef = useRef(halWorkflowRevision);
  useEffect(() => {
    if (halWorkflowRevision === seenWorkflowRevisionRef.current) return;
    seenWorkflowRevisionRef.current = halWorkflowRevision;
    void refreshRules();
    void refreshStatus();
  }, [halWorkflowRevision, refreshRules, refreshStatus]);

  const runValidate = useCallback(async () => {
    setBusy('validate');
    setNotice(null);
    try {
      const response = await fetch('/api/hal/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ script }),
      });
      setSafe(setValidation, await readJson(response));
      setSafe(setValidatedScript, script);
    } catch (error) {
      // A transport failure invalidates any earlier successful validation of
      // the same script: never show a stale "compiles" result after a failed
      // request.
      setSafe(setValidation, null);
      setSafe(setValidatedScript, null);
      setSafe(setNotice, { kind: 'error', text: thrownReason(error, text.halNetworkFailed) });
    } finally {
      setBusy(null);
    }
  }, [script, setSafe, text.halNetworkFailed]);

  const savedRule = rules?.rules?.find((rule) => rule.rule_id === ruleId) || null;
  // A rule id on the node is not proof of a binding: the rule may be gone, may
  // belong to another Canvas or node, or may never have been confirmed against
  // the Canvas's real node list. Only an exact binding may be reused as-is.
  const rulesReadable = Array.isArray(rules?.rules);
  const binding = halRuleBinding({ node, rule: savedRule, canvasId });
  const bindingState = rulesReadable ? binding.state : 'unverified';
  const currentInstanceId = connection?.ok ? (connection.instance_id ?? null) : null;
  const boundInstanceId = node.data?.hal_instance_id || null;
  const instanceMismatch = Boolean(
    boundInstanceId
    && currentInstanceId
    && String(currentInstanceId).toLowerCase() !== String(boundInstanceId).toLowerCase(),
  );
  const runsForRule = Array.isArray(runs?.runs)
    ? runs.runs.filter((run) => run.rule_id === ruleId)
    : [];
  const validationFresh = validation && validatedScript === script;
  // Only this node's own, exactly bound rule may be reported as running: a
  // legacy or foreign rule that happens to be enabled is not this node's
  // automation, and offering "Disable" for it would stop someone else's work.
  const ruleEnabled = Boolean(savedRule?.enabled) && bindingState === 'bound';
  const nodeTitle = String(node.data?.title || '').trim();
  // Which script this panel treats as current. A Canvas copy that merely
  // predates a HAL-side save is NOT an edit: saving it back would overwrite
  // the newer rule with older text. Only a proven local draft is an edit.
  const scriptState = halNodeScriptState({
    node,
    rule: rulesReadable ? savedRule : null,
  });
  const localScriptDraft = scriptState.mode === 'draft';
  const halScriptAhead = scriptState.mode === 'hal'
    && Boolean(savedRule) && typeof savedRule.script === 'string' && savedRule.script !== script;
  const effectiveScript = scriptState.mode === 'hal' && typeof savedRule?.script === 'string'
    ? savedRule.script
    : script;
  const scriptChanged = Boolean(savedRule) && typeof savedRule.script === 'string'
    && localScriptDraft && savedRule.script !== script;
  // Only an explicit Canvas title can differ from what HASHI stores: the
  // fallback name is localized, so comparing it would flag a false "unapplied"
  // change after an interface-language switch.
  const nameChanged = Boolean(savedRule) && nodeTitle !== ''
    && typeof savedRule.name === 'string' && savedRule.name !== nodeTitle;
  // While a rule runs, an edited Canvas script would otherwise look active even
  // though HASHI still executes the old draft. Surface it and make applying it
  // explicit.
  const hasUnappliedChanges = ruleEnabled && (scriptChanged || nameChanged);

  // One sync path for the single "Enable" action: create the draft when this
  // node has no rule yet, otherwise PATCH the current script/title against the
  // revision last seen. Returns the server-verified rule + instance, or null
  // after showing the real reason.
  const syncRule = useCallback(async () => {
    if (instanceMismatch) {
      setSafe(setNotice, { kind: 'error', text: text.halWrongInstance });
      return null;
    }
    // An existing rule must be synced revision-aware. While the rule list has
    // not loaded, its revision cannot be determined, so refuse rather than
    // silently overwriting another window's change. Once the list HAS loaded
    // and the bound rule is absent, the rule was deleted with its node (or via
    // the Canvas); saving recreates it under the same id and Canvas binding.
    if (ruleId && !savedRule && !Array.isArray(rules?.rules)) {
      setSafe(setNotice, { kind: 'error', text: text.halRevisionUnknown });
      return null;
    }
    const name = String(node.data?.title || '').trim() || text.halDefaultName;
    // A rule already bound to another Canvas or node cannot be re-pointed at
    // this one — HAL refuses the cross-binding, which used to make every save
    // fail. Such a node gets its own rule instead; every other unbound shape
    // (legacy rule without a canvas/node, or an unconfirmed node) is repaired
    // in place by the same save that carries the Canvas binding.
    const foreignBinding = Boolean(savedRule)
      && (binding.reason === 'other_canvas' || binding.reason === 'other_node');
    const attachable = savedRule && !foreignBinding ? savedRule : null;
    const targetRuleId = foreignBinding ? null : ruleId;
    // Nothing differs from the revision HASHI already stores AND the binding is
    // already exact: enabling must reuse that exact revision. Re-writing
    // identical content would only bump the revision and turn a running rule
    // into a draft for no reason. An unbound node never takes this path — its
    // save is what creates or repairs the binding.
    if (attachable && bindingState === 'bound' && !scriptChanged && !nameChanged) {
      return { rule: savedRule, instanceId: boundInstanceId, turnedOff: false };
    }
    const ruleWasEnabled = Boolean(attachable?.enabled);
    const payload = {
      name,
      // Never send a stale Canvas copy over a newer HAL save: when there is no
      // local draft, the script HAL already holds is the one to keep.
      script: effectiveScript,
      enabled: false,
      hal_instance_id: boundInstanceId,
      // Canvas ownership travels with every save: HASHI refuses to enable a
      // rule that is not visibly bound to an open, active Canvas.
      ...(canvasId ? { canvas_id: canvasId, node_id: node.id } : {}),
      ...(targetRuleId ? { rule_id: targetRuleId } : {}),
      ...(attachable ? { expected_revision: attachable.revision } : {}),
      ...(!targetRuleId && canvasId ? { migration_key: `canvas:${canvasId}:${node.id}` } : {}),
    };
    async function saveRule(rule) {
      const response = await fetch('/api/hal/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(rule),
      });
      return { response, body: await readJson(response) };
    }
    try {
      let { response, body } = await saveRule(payload);
      if (response.ok && body?.ok && !ruleId && body.created === false
          && (body.rule?.script !== effectiveScript || body.rule?.name !== name)) {
        // Retry a failed Canvas binding against the same backend draft, and
        // pick up Canvas edits made while this node was still unbound.
        ({ response, body } = await saveRule({
          name, script: effectiveScript, enabled: false, rule_id: body.rule.rule_id,
          expected_revision: body.rule.revision,
          hal_instance_id: body.hal_instance_id || body.instance_id,
          ...(canvasId ? { canvas_id: canvasId, node_id: node.id } : {}),
        }));
      }
      if (!response.ok || !body?.ok) {
        setSafe(setNotice, { kind: 'error', text: failureReason(body, text.halSaveFailed) });
        return null;
      }
      // Persist the server-verified instance identity, never a stale Inspector
      // cache value.
      const verifiedInstanceId = body.hal_instance_id || body.instance_id || null;
      const bound = await onCommitNodeData(node.id, {
        hal_rule_id: body.rule.rule_id,
        hal_revision: body.rule.revision,
        // Baseline: the exact script HAL now holds. A later edit in this panel
        // or in the Canvas editor is a draft relative to this text; anything
        // HAL changes afterwards is not.
        hal_saved_text: typeof body.rule?.script === 'string' ? body.rule.script : effectiveScript,
        ...(verifiedInstanceId ? { hal_instance_id: verifiedInstanceId } : {}),
      });
      if (bound !== true) {
        // HASHI stores any modification as a new draft, so saving this edit
        // already stopped a running rule. The failure must say that instead of
        // only reporting the Canvas link problem.
        setSafe(setNotice, {
          kind: 'error',
          text: ruleWasEnabled
            ? formatCanvasText(text.halApplyFailedNowDisabled, {
              reason: text.halCanvasBindingFailed || text.halSaveFailed,
            })
            : (text.halCanvasBindingFailed || text.halSaveFailed),
        });
        return null;
      }
      return {
        rule: body.rule,
        instanceId: verifiedInstanceId || boundInstanceId,
        turnedOff: ruleWasEnabled,
      };
    } catch (error) {
      setSafe(setNotice, { kind: 'error', text: thrownReason(error, text.halNetworkFailed) });
      return null;
    }
  }, [script, effectiveScript, ruleId, savedRule, rules, binding.reason, bindingState, scriptChanged, nameChanged, node, canvasId, onCommitNodeData, setSafe, text, instanceMismatch, boundInstanceId]);

  // "Enable" is the only state-changing action besides "Disable": it syncs the
  // Canvas script first (so HASHI never enables an older draft than the one on
  // screen), then enables that exact revision.
  const runEnable = useCallback(async () => {
    setBusy('enable');
    setNotice(null);
    // The state we report must come from the server, not from the request that
    // just failed; keep the sync outcome reachable from the failure paths.
    let targetRuleId = ruleId;
    let turnedOff = false;
    // Set once a read-back has refreshed the rule list from the very same read
    // that decides the notice. Reading again afterwards could flip the action
    // button to the opposite state while the notice still describes the first
    // read (e.g. "stopped" plus a "Disable" button for a running rule).
    let settledByReadBack = false;
    try {
      const synced = await syncRule();
      if (!synced) return;
      const rule = synced.rule || {};
      targetRuleId = rule.rule_id || ruleId;
      turnedOff = Boolean(synced.turnedOff);
      if (!targetRuleId) {
        setSafe(setNotice, { kind: 'error', text: text.halSaveFailed });
        return;
      }
      const response = await fetch(`/api/hal/rules/${encodeURIComponent(targetRuleId)}/enable`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          hal_instance_id: synced.instanceId || boundInstanceId,
          ...(rule.revision != null ? { expected_revision: rule.revision } : {}),
        }),
      });
      const body = await readJson(response);
      if (!response.ok || !body?.ok) {
        const reason = failureReason(body, text.halToggleFailed);
        // One read, used for both the notice and the button below.
        settledByReadBack = true;
        const observed = await readBackRuleState(targetRuleId);
        setSafe(setNotice, { kind: 'error', text: enableFailureNotice(observed, reason, turnedOff) });
        return;
      }
      setSafe(setNotice, { kind: 'ok', text: text.halRuleEnabled });
    } catch (error) {
      // The request may have reached HASHI before the transport failed, so the
      // rule's own state decides the message, with the real cause attached.
      const reason = thrownReason(error, text.halNetworkFailed);
      settledByReadBack = true;
      const observed = await readBackRuleState(targetRuleId);
      setSafe(setNotice, { kind: 'error', text: enableFailureNotice(observed, reason, turnedOff) });
    } finally {
      // Only re-read when no read-back happened (a successful enable, or a sync
      // that never reached the toggle). After a read-back the list already holds
      // that exact answer, so the notice and the action agree.
      if (!settledByReadBack) await refreshRules();
      setBusy(null);
    }
  }, [syncRule, ruleId, boundInstanceId, setSafe, text, refreshRules, readBackRuleState, enableFailureNotice]);

  const runDisable = useCallback(async () => {
    if (!ruleId) return;
    setBusy('disable');
    setNotice(null);
    if (instanceMismatch) {
      setSafe(setNotice, { kind: 'error', text: text.halWrongInstance });
      setBusy(null);
      return;
    }
    // Disabling must never silently address a rule that is not this node's own
    // binding (a legacy id, another Canvas's rule, or an unconfirmed node), nor
    // one whose current revision cannot be determined (for example while the
    // rules list is still loading, or after a concurrent edit elsewhere).
    if (!savedRule || bindingState !== 'bound') {
      setSafe(setNotice, { kind: 'error', text: text.halRevisionUnknown });
      setBusy(null);
      return;
    }
    try {
      const response = await fetch(`/api/hal/rules/${encodeURIComponent(ruleId)}/disable`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          hal_instance_id: boundInstanceId,
          ...(savedRule ? { expected_revision: savedRule.revision } : {}),
        }),
      });
      const body = await readJson(response);
      if (!response.ok || !body?.ok) {
        setSafe(setNotice, { kind: 'error', text: failureReason(body, text.halToggleFailed) });
        return;
      }
      setSafe(setNotice, { kind: 'ok', text: text.halRuleDisabled });
      await refreshRules();
    } catch (error) {
      setSafe(setNotice, { kind: 'error', text: thrownReason(error, text.halNetworkFailed) });
    } finally {
      setBusy(null);
    }
  }, [ruleId, savedRule, bindingState, setSafe, text, refreshRules, instanceMismatch, boundInstanceId]);

  // "Refresh workflow" only re-reads and reconciles: it never writes a rule,
  // never changes enable state, and the Canvas reload it triggers keeps every
  // unsaved node edit.
  const runRefreshWorkflow = useCallback(async () => {
    setBusy('workflow');
    setNotice(null);
    try {
      await refreshStatus();
      await refreshConnection();
      await refreshRules();
      await refreshLegacy();
      await onRefreshWorkflow?.();
      setSafe(setNotice, { kind: 'ok', text: text.halWorkflowRefreshed });
    } catch {
      setSafe(setNotice, { kind: 'error', text: text.halNetworkFailed });
    } finally {
      setBusy(null);
    }
  }, [
    onRefreshWorkflow, refreshStatus, refreshConnection, refreshRules, refreshLegacy,
    setSafe, text.halWorkflowRefreshed, text.halNetworkFailed,
  ]);

  const loadRuns = useCallback(async () => {
    try {
      // Ask for this rule's own latest runs. Filtering happens in HASHI's query
      // before the limit, so newer runs of other rules cannot hide them.
      const params = new URLSearchParams({ limit: '8' });
      if (ruleId) params.set('rule_id', ruleId);
      if (boundInstanceId) params.set('instance_id', boundInstanceId);
      const response = await fetch(`/api/hal/runs?${params.toString()}`, { headers: { Accept: 'application/json' } });
      const body = await readJson(response);
      return body && Array.isArray(body.runs) ? body : null;
    } catch {
      return null;
    }
  }, [boundInstanceId, ruleId]);

  const loadRunReceipts = useCallback(async (execId) => {
    try {
      const query = boundInstanceId ? `?instance_id=${encodeURIComponent(boundInstanceId)}` : '';
      const response = await fetch(`/api/hal/runs/${encodeURIComponent(execId)}${query}`, {
        headers: { Accept: 'application/json' },
      });
      const body = await readJson(response);
      const run = body?.run;
      const receipts = response.ok && run?.rule_id === ruleId && Array.isArray(run.receipts)
        ? run.receipts : null;
      setSafe(setRunReceipts, (current) => ({ ...current, [execId]: receipts }));
    } catch {
      setSafe(setRunReceipts, (current) => ({ ...current, [execId]: null }));
    }
  }, [boundInstanceId, ruleId, setSafe]);

  const runRefreshRuns = useCallback(async () => {
    setBusy('runs');
    try {
      // A failed read is not evidence that nothing ran: keep the last known
      // list rather than showing "no runs" for a transport error.
      const body = await loadRuns();
      if (body) setSafe(setRuns, body);
      else setSafe(setRuns, (current) => current || { unavailable: true });
    } finally {
      setBusy(null);
    }
  }, [loadRuns, setSafe]);

  // Execution records change while the panel sits open, so keep them fresh
  // without asking the user to press "refresh". Bounded to 8 rows, 5s apart.
  useEffect(() => {
    if (!ruleId || (!status?.ok && !boundInstanceId)) return undefined;
    let cancelled = false;
    let timer = null;
    const tick = async () => {
      const body = await loadRuns();
      if (cancelled) return;
      // A transient read failure keeps the last visible list rather than
      // flashing "no runs" every time a poll misses.
      if (body) setSafe(setRuns, body);
      else setSafe(setRuns, (current) => current || { unavailable: true });
      timer = setTimeout(tick, HAL_RUNS_POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [status?.ok, boundInstanceId, ruleId, loadRuns, setSafe]);

  const runMigrate = useCallback(async (rule) => {
    setBusy(`migrate-${rule.rule_id}`);
    setNotice(null);
    const scriptText = heaRuleToHalScript(rule);
    if (!scriptText) {
      setSafe(setNotice, { kind: 'error', text: text.halMigrateUnsupported });
      setBusy(null);
      return;
    }
    // The legacy rule must belong to the same HASHI instance this Canvas is
    // connected to; migrating/pausing a rule from another instance is refused.
    const ruleInstance = String(rule.instance_id || '').trim().toLowerCase();
    const connectionInstance = currentInstanceId ? String(currentInstanceId).trim() : '';
    if (ruleInstance && !connectionInstance) {
      setSafe(setNotice, { kind: 'error', text: text.halMigrateNeedsConnection });
      setBusy(null);
      return;
    }
    if (ruleInstance && connectionInstance && ruleInstance !== connectionInstance.toLowerCase()) {
      setSafe(setNotice, { kind: 'error', text: text.halWrongInstance });
      setBusy(null);
      return;
    }
    // Idempotency key is the durable per-rule mapping on this node, never the
    // localized display name. A retry after a partial failure reuses the exact
    // draft id instead of creating a duplicate.
    const halRuleId = node.data?.hal_migrated_hea?.[rule.rule_id] || null;
    // A node already bound to a DIFFERENT rule is rejected before any write:
    // migrating from it would create an orphan draft (or pause a legacy rule the
    // user can no longer see or edit). Use a blank HAL node instead.
    const existingRuleId = node.data?.hal_rule_id || null;
    if (existingRuleId && String(existingRuleId) !== String(halRuleId)) {
      setSafe(setNotice, { kind: 'error', text: text.halMigrateNeedsBlankNode });
      setBusy(null);
      return;
    }
    try {
      // A blank node may migrate without first creating an unrelated rule: the
      // first-time create lets the server establish the authoritative instance
      // identity from the verified connection and returns it in the response.
      let verifiedInstance = boundInstanceId || connectionInstance || null;
      let newRevision = null;
      let draftId = halRuleId;
      // Preserve any local script edits by default; a server-returned rule
      // script (when present) overrides this below.
      let boundScript = typeof node.data?.text === 'string' && node.data.text.length
        ? node.data.text
        : scriptText;
      if (!draftId) {
        const createResponse = await fetch('/api/hal/rules', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            name: `${text.halMigratedPrefix} ${rule.rule_id}`,
            script: scriptText,
            // Stable migration identity: the source HEA rule id + target
            // instance. A repeated create (retry after a Canvas save failure,
            // or after a lost HTTP response) returns the SAME draft instead of
            // a duplicate, without ever overwriting or disabling an edited rule.
            migration_key: `hea:${rule.rule_id}@${rule.instance_id || ''}`,
            // A migrated draft lives on this Canvas too: bind it now so it can
            // be enabled later instead of becoming an invisible draft.
            ...(canvasId ? { canvas_id: canvasId, node_id: node.id } : {}),
            // Target the legacy rule's OWN instance, never the Inspector's
            // possibly-stale cache: the server verifies this against its real
            // active connection before creating anything, so switching to a
            // different HASHI cannot silently create or pause on the wrong one.
            ...(rule.instance_id ? { hal_instance_id: rule.instance_id } : {}),
          }),
        });
        const created = await readJson(createResponse);
        if (!createResponse.ok || !created?.ok) {
          setSafe(setNotice, { kind: 'error', text: created?.detail || text.halMigrateFailed });
          return;
        }
        draftId = created.rule.rule_id;
        newRevision = created.rule?.revision ?? null;
        verifiedInstance = created.hal_instance_id || created.instance_id || verifiedInstance;
        // When the migration_key returns an EXISTING rule (created:false), bind
        // its ACTUAL script and revision — never replace a user-edited rule with
        // the freshly generated HEA script.
        const returnedScript = created?.rule?.script;
        if (typeof returnedScript === 'string' && returnedScript.length) {
          boundScript = returnedScript;
        }
      }
      // Bind the node to the draft BEFORE pausing, so the draft is visible and
      // editable, and so a later pause failure leaves a recoverable bound draft
      // rather than an orphan. The hal_migrated_hea mapping is persisted here
      // too, so a retry reuses this exact draft id (never a duplicate).
      const committed = await onCommitNodeData(node.id, {
        text: boundScript,
        hal_saved_text: boundScript,
        hal_rule_id: draftId,
        hal_migrated_hea: { ...(node.data?.hal_migrated_hea || {}), [rule.rule_id]: draftId },
        ...(verifiedInstance ? { hal_instance_id: verifiedInstance } : {}),
        ...(newRevision != null ? { hal_revision: newRevision } : {}),
      });
      if (!committed) {
        // The draft is created on HASHI but the Canvas binding could not be
        // persisted: keep the legacy rule in its real (still enabled) state and
        // surface the failure. The created draft stays recoverable on retry.
        setSafe(setNotice, {
          kind: 'error',
          text: text.halMigrationCreatedBut,
        });
        await refreshRules();
        await refreshLegacy();
        return;
      }
      // Pause the legacy rule (idempotent) so the two engines never both run it.
      // A pause failure leaves the draft bound + disabled and the legacy rule in
      // its real (still enabled) state; nothing is lost and a retry reuses the
      // bound draft.
      const pauseResponse = await fetch(
        `/api/event-automations/${encodeURIComponent(rule.rule_id)}/enabled`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            enabled: false,
            ...(verifiedInstance ? { target_instance_id: verifiedInstance } : {}),
          }),
        },
      );
      const paused = await readJson(pauseResponse);
      if (!pauseResponse.ok || !paused?.ok) {
        setSafe(setNotice, {
          kind: 'error',
          text: text.halMigrationCreatedBut,
        });
        await refreshRules();
        await refreshLegacy();
        return;
      }
      setSafe(setNotice, { kind: 'ok', text: text.halMigrationDone });
      await refreshRules();
      await refreshLegacy();
    } catch {
      setSafe(setNotice, { kind: 'error', text: text.halNetworkFailed });
    } finally {
      setBusy(null);
    }
  }, [setSafe, text, refreshRules, refreshLegacy, node, onCommitNodeData, boundInstanceId, currentInstanceId]);

  const statusUnavailable = !status?.ok;
  // Count only this Canvas's enabled rules: another Canvas's automation is
  // not visible here and must not look like it belongs to this document.
  // Legacy responses without any canvas binding fall back to the server count.
  const ruleList = Array.isArray(rules?.rules) ? rules.rules : null;
  const scopedRuleList = Boolean(ruleList?.some((rule) => rule.canvas_id));
  const enabledCount = scopedRuleList
    ? ruleList.filter((rule) => rule.canvas_id === canvasId && rule.enabled).length
    : (status?.ok ? Number(status.enabled_rule_count || 0) : 0);
  const legacyRules = Array.isArray(legacy?.rules) ? legacy.rules : [];
  const legacyEnabled = legacyRules.filter((rule) => rule.enabled).length;

  return (
    <div className="canvas-hal-panel" data-testid="canvas-hal-panel">
      <section className="canvas-hal-section">
        <header className="canvas-hal-header">
          <span className="canvas-hal-title">{text.halSection}</span>
          {statusUnavailable ? (
            <span className="canvas-hal-state canvas-hal-state-off" data-testid="hal-status-offline">
              {text.halUnavailable}
            </span>
          ) : (
            <span className="canvas-hal-state canvas-hal-state-on" data-testid="hal-status-online">
              {text.halAvailable}
            </span>
          )}
          <button
            type="button"
            className="canvas-hal-action canvas-hal-refresh"
            data-testid="hal-refresh-workflow"
            onClick={() => void runRefreshWorkflow()}
            disabled={busy !== null}
          >
            {busy === 'workflow' ? text.halBusy : text.halRefreshWorkflow}
          </button>
        </header>
        {status?.ok ? (
          <p className="canvas-hal-note">{formatCanvasText(text.halEnabledCount, { count: enabledCount })}</p>
        ) : (
          <p className="canvas-hal-note">{text.halOfflineHint}</p>
        )}
        <p
          className={`canvas-hal-note canvas-hal-binding canvas-hal-binding-${bindingState}`}
          data-testid="hal-node-binding"
          data-binding-state={bindingState}
        >
          {text[HAL_BINDING_LABEL_KEY[bindingState]] || text.halBindingUnverified}
        </p>
        {bindingState === 'unbound' && ruleId ? (
          <p className="canvas-hal-note canvas-hal-warn" data-testid="hal-unbound-hint">
            {text.halUnboundHint}
          </p>
        ) : null}
        {instanceMismatch ? (
          <p className="canvas-hal-note canvas-hal-warn" data-testid="hal-wrong-instance">{text.halWrongInstance}</p>
        ) : null}
      </section>

      <section className="canvas-hal-section">
        <div className="canvas-hal-actions">
          <button type="button" className="canvas-hal-action" onClick={() => void runValidate()} disabled={busy !== null || statusUnavailable}>
            {busy === 'validate' ? text.halBusy : text.halValidateAction}
          </button>
          {ruleEnabled ? (
            <>
              {hasUnappliedChanges ? (
                <button type="button" className="canvas-hal-action is-hal-primary" onClick={() => void runEnable()} disabled={busy !== null || statusUnavailable || instanceMismatch}>
                  {busy === 'enable' ? text.halBusy : text.halApplyAndKeepEnabled}
                </button>
              ) : null}
              {/* A running rule can always be stopped, even mid-edit: applying
                  pending changes must never be the only way out. */}
              <button type="button" className="canvas-hal-action" onClick={() => void runDisable()} disabled={busy !== null || statusUnavailable || instanceMismatch}>
                {busy === 'disable' ? text.halBusy : text.halDisableAction}
              </button>
            </>
          ) : (
            <button type="button" className="canvas-hal-action is-hal-primary" onClick={() => void runEnable()} disabled={busy !== null || statusUnavailable || instanceMismatch}>
              {busy === 'enable' ? text.halBusy : text.halEnableAction}
            </button>
          )}
        </div>
        {hasUnappliedChanges ? (
          <p className="canvas-hal-note canvas-hal-warn" data-testid="hal-unapplied-changes">{text.halUnappliedChanges}</p>
        ) : null}
        {halScriptAhead ? (
          <p className="canvas-hal-note canvas-hal-warn" data-testid="hal-script-ahead">{text.halScriptAhead}</p>
        ) : null}
        {validationFresh && validation?.ok ? (
          <div className="canvas-hal-validation" data-testid="hal-validation-ok">
            {validation.workflows.map((workflow) => (
              <div key={workflow.index} className="canvas-hal-workflow">
                <span className="canvas-hal-workflow-head">
                  {formatCanvasText(text.halWorkflowLabel, { index: workflow.index + 1 })}
                  {workflow.entry_available ? null : (
                    <span className="canvas-hal-badge canvas-hal-badge-off">{text.halEntryUnavailable}</span>
                  )}
                </span>
                <ul className="canvas-hal-stages">
                  {workflow.stages.map((stage) => (
                    <li key={stage.stage} className={stage.event_available ? 'canvas-hal-stage-ok' : 'canvas-hal-stage-off'}>
                      {stage.event}{stage.source_agent ? ` ${stage.source_agent}` : ''}
                      {' '}→ {stage.action_kind}
                      {!stage.event_available ? (
                        <small className="canvas-hal-reason">{stage.event_source}</small>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ) : null}
        {validationFresh && validation && !validation.ok ? (
          <div className="canvas-hal-validation canvas-hal-validation-error" data-testid="hal-validation-error">
            {failureReason(validation, text.halValidateFailed)}
            {validation.line || validation.column ? ` (${[
              validation.line ? `${text.halLineLabel} ${validation.line}` : null,
              validation.column ? `${text.halColumnLabel} ${validation.column}` : null,
            ].filter(Boolean).join(', ')})` : ''}
          </div>
        ) : null}
        {notice ? (
          <p className={`canvas-hal-notice canvas-hal-notice-${notice.kind}`} role="status">{notice.text}</p>
        ) : null}
      </section>

      {ruleId && (boundInstanceId || status?.ok) ? (
        <section className="canvas-hal-section">
          <header className="canvas-hal-header">
            <span className="canvas-hal-title">{text.halRunsSection}</span>
            <button type="button" className="canvas-hal-action canvas-hal-refresh" onClick={() => void runRefreshRuns()} disabled={busy !== null}>
              {busy === 'runs' ? text.halBusy : text.halRefreshRuns}
            </button>
          </header>
          {runsForRule.length ? (
            <ul className="canvas-hal-runs" data-testid="hal-runs">
              {runsForRule.map((run) => (
                <li key={run.exec_id} className="canvas-hal-run">
                  <span className={`canvas-hal-run-state canvas-hal-run-${run.state}`}>{text[`halRunState${run.state.charAt(0).toUpperCase()}${run.state.slice(1)}`] || '—'}</span>
                  <span className="canvas-hal-run-meta">
                    {formatCanvasText(text.halRunStage, { stage: run.stage })}{run.trigger_agent ? ` · ${run.trigger_agent}` : ''}
                    {run.created_at ? ` · ${formatRunTime(run.created_at)}` : ''}
                  </span>
                  {run.detail ? <small className="canvas-hal-reason">{run.detail}</small> : null}
                  <details onToggle={(event) => {
                    if (event.currentTarget.open) void loadRunReceipts(run.exec_id);
                  }}>
                    <summary>{text.halRunReceipts}</summary>
                    {Array.isArray(runReceipts[run.exec_id]) ? (
                      <ul>
                        {runReceipts[run.exec_id].map((receipt) => (
                          <li key={receipt.stage}>
                            {formatCanvasText(text.halRunStage, { stage: receipt.stage })}
                            {receipt.target_instance ? ` · ${receipt.target_instance.toUpperCase()}` : ''}
                            {receipt.detail ? ` · ${receipt.detail}` : ''}
                            <small className="canvas-hal-reason">{receipt.idempotency_key}</small>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <small role="status">{runReceipts[run.exec_id] === null ? text.halNetworkFailed : text.halBusy}</small>
                    )}
                  </details>
                </li>
              ))}
            </ul>
          ) : (
            <p className="canvas-hal-note">{runs?.unavailable ? text.halNetworkFailed : runs ? text.halNoRuns : text.halBusy}</p>
          )}
        </section>
      ) : null}

      <section className="canvas-hal-section" data-testid="hal-legacy-section">
        <header className="canvas-hal-header">
          <span className="canvas-hal-title">{text.halLegacySection}</span>
          {legacyEnabled > 0 ? (
            <span className="canvas-hal-badge canvas-hal-badge-warn">{formatCanvasText(text.halLegacyActive, { count: legacyEnabled })}</span>
          ) : null}
        </header>
        {legacyRules.length ? (
          <ul className="canvas-hal-legacy">
            {legacyRules.map((rule) => (
              <li key={rule.rule_id} className="canvas-hal-legacy-rule">
                <span className="canvas-hal-legacy-meta">
                  <span className={`canvas-hal-legacy-state ${rule.enabled ? 'canvas-hal-legacy-on' : 'canvas-hal-legacy-off'}`}>
                    {rule.enabled ? text.halLegacyEnabled : text.halLegacyPaused}
                  </span>
                  {`${rule.source_agent_id || '?'} · ${rule.event_type || '?'} → ${rule.target_agent_id || '?'}`}
                </span>
                {rule.enabled ? (
                  <button
                    type="button"
                    className="canvas-hal-action"
                    onClick={() => void runMigrate(rule)}
                    disabled={busy !== null}
                  >
                    {busy === `migrate-${rule.rule_id}` ? text.halBusy : text.halLegacyMigrate}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="canvas-hal-note">{text.halLegacyEmpty}</p>
        )}
      </section>
    </div>
  );
}
