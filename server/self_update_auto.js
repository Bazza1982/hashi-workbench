/**
 * Scheduler for the daily auto-update window.
 *
 * It owns no timer and no HTTP surface: the caller ticks it and can inject
 * every side effect (clock, remote check, update start, result
 * storage). That keeps the whole decision chain — already up to
 * date, refused, started, one deployment per window occurrence — testable without
 * git, without a network and without a restart.
 *
 * The update itself is NEVER performed here: `startUpdate` is the existing
 * POST /start handler, so there is exactly one update entry point.
 */

import { autoWindowOccurrence, readAutoWindow } from './self_update_window.js';

const RESULT_RUNNING = 'running';
const CHECK_INTERVAL_MS = 60 * 60 * 1000;

export function createAutoUpdateController({
  readConfig,
  writeConfig,
  checkForUpdate,
  startUpdate,
  // Optional: re-asks the caller's eligibility right before the check's own
  // fetch, so a window that closed while this attempt waited never buys a
  // network round trip it is no longer allowed to make.
  stillEligible = null,
  isUpdateRunning = () => false,
  now = () => Date.now(),
}) {
  let inFlight = null;
  let lastDecision = { at: null, action: 'idle', reason: 'not_started' };

  const readLast = () => {
    const last = readConfig()?.autoLast;
    if (!last || typeof last !== 'object' || Array.isArray(last)) return null;
    return last;
  };

  const record = (patch) => {
    writeConfig({ autoLast: patch });
  };

  const decide = () => {
    const config = readConfig() || {};
    const window = readAutoWindow(config);
    if (!window.enabled) return { action: 'idle', reason: 'disabled', window };
    if (!window.usable) return { action: 'idle', reason: window.unusableReason || 'invalid_window', window };
    const at = now();
    const occurrence = autoWindowOccurrence(window, at);
    if (!occurrence) return { action: 'idle', reason: 'outside_window', window, at };
    const last = readLast();
    if (last && last.windowKey === occurrence) {
      // Only a completed no-op can reopen the window. A persisted claim,
      // failure or real deployment stays final even across process restarts.
      const finished = Date.parse(last.finishedAt);
      if (last.result !== 'up_to_date' || !Number.isFinite(finished) || at - finished < CHECK_INTERVAL_MS) {
        return { action: 'idle', reason: 'already_attempted', window, at, occurrence, last };
      }
    }
    return { action: 'due', reason: 'in_window', window, at, occurrence };
  };

  const finish = (occurrence, startedAt, result, detail = '', extra = {}) => {
    record({
      windowKey: occurrence,
      at: new Date(startedAt).toISOString(),
      finishedAt: new Date(now()).toISOString(),
      result,
      detail: String(detail || '').slice(0, 400),
      ...extra,
    });
  };

  const tick = async () => {
    if (inFlight) return { action: 'idle', reason: 'in_flight' };
    const decision = decide();
    lastDecision = { at: decision.at ? new Date(decision.at).toISOString() : null, action: decision.action, reason: decision.reason };
    if (decision.action !== 'due') return decision;

    // An update already running (manual or a previous automatic attempt whose
    // sidecar is still working) must never be started twice, and must not
    // consume this window's single attempt either: simply wait.
    if (isUpdateRunning()) {
      lastDecision = { at: new Date(decision.at).toISOString(), action: 'idle', reason: 'update_in_progress' };
      return { action: 'idle', reason: 'update_in_progress' };
    }

    const run = (async () => {
      const { occurrence, at } = decision;
      // Claim the occurrence BEFORE anything can restart this process: a
      // crash or the update's own restart must not turn into a retry loop.
      record({
        windowKey: occurrence,
        at: new Date(at).toISOString(),
        finishedAt: '',
        result: RESULT_RUNNING,
        detail: '',
      });
      // The window may have closed while this attempt waited (or while the
      // previous work was finishing). Nothing below may start a fetch the
      // window no longer covers, so eligibility is re-asked right here and a
      // lost window is reported as "not run" - never as a failed upgrade.
      if (typeof stillEligible === 'function') {
        const still = stillEligible(occurrence);
        if (still && still.ok === false) {
          const reason = still.reason || 'window_closed';
          finish(occurrence, at, 'not_run', reason);
          return { action: 'done', reason: 'not_run', detail: reason };
        }
      }
      let check = null;
      try {
        // The occurrence travels with the check too: the fetch inside it may
        // only run while this window is still open.
        check = await checkForUpdate({ windowKey: occurrence });
      } catch (error) {
        finish(occurrence, at, 'failed', error?.message || 'update check failed');
        return { action: 'done', reason: 'failed', detail: error?.message || '' };
      }
      if (!check || check.ok !== true) {
        const code = check?.code || '';
        // The window closed while the check was preparing its fetch: nothing
        // was executed, so it is reported as such - never as a failure.
        if (String(code).startsWith('auto_window_')) {
          const reason = check?.reason || code;
          finish(occurrence, at, 'not_run', reason);
          return { action: 'done', reason: 'not_run', detail: reason };
        }
        finish(occurrence, at, 'failed', check?.detail || code || 'update check failed');
        return { action: 'done', reason: 'failed', detail: check?.detail || code || '' };
      }
      if (check.behind === 0) {
        // No new commits: report "already up to date" and do NOT restart.
        finish(occurrence, at, 'up_to_date', check.target ? `HEAD is ${String(check.target).slice(0, 7)}` : '');
        return { action: 'done', reason: 'up_to_date', target: check.target || '' };
      }
      let started = null;
      try {
        // The occurrence travels with the call: the shared handler re-checks it
        // right before it commits, and stamps it on the queued record so the
        // terminal state of THIS attempt can be told apart later.
        started = await startUpdate({ windowKey: occurrence });
      } catch (error) {
        finish(occurrence, at, 'failed', error?.message || 'update start failed');
        return { action: 'done', reason: 'failed', detail: error?.message || '' };
      }
      if (started?.status !== 202 || started?.body?.ok !== true) {
        const code = started?.body?.error_code || `self_update_${started?.status || 0}`;
        // The window closed between the decision and the
        // commit: the attempt was NOT executed, so it is reported as such and
        // never as a failure of an update that never started.
        if (String(code).startsWith('auto_window_')) {
          finish(occurrence, at, 'not_run', started?.body?.reason || code);
          return { action: 'done', reason: 'not_run', detail: started?.body?.reason || code };
        }
        finish(occurrence, at, 'failed', code);
        return { action: 'done', reason: 'failed', detail: code };
      }
      finish(occurrence, at, 'started', '', {
        from: started.body.from || '',
        to: started.body.to || '',
      });
      return { action: 'done', reason: 'started', from: started.body.from || '', to: started.body.to || '' };
    })();

    inFlight = run.finally(() => { inFlight = null; });
    return inFlight;
  };

  return {
    tick,
    decide,
    lastDecision: () => lastDecision,
    isRunning: () => Boolean(inFlight),
  };
}
