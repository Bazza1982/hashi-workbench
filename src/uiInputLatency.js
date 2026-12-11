/**
 * Segmented input-latency diagnostics for the Workbench front end.
 *
 * The browser's Event Timing API already reports how long one event took from
 * dispatch to the next paint. It does not say where that time went, so two
 * equally slow keystrokes look identical whether the main thread was busy
 * before the handler ran, the handler itself was expensive, or the frame was
 * only presented late. This module splits one input event into those three
 * parts, keeps aggregate summaries for ordinary typing, bounded detail for slow
 * cases, and attaches whatever attribution the browser gives for long tasks.
 *
 * Everything here is measurement policy plus a small recorder. The caller
 * (uiObservability) owns the DOM listeners, the telemetry queue and the
 * privacy filtering, so this module never reads input, draft or clipboard
 * content: it only borrows the element descriptor the caller passes in.
 */
import { UI_SLOW_EVENT_DELAY_THRESHOLD_MS } from './uiTelemetryPolicy.js';

/** Same 250 ms line the existing event-delay evidence already uses, so both agree. */
export const INPUT_LATENCY_SLOW_MS = UI_SLOW_EVENT_DELAY_THRESHOLD_MS;
/** Event Timing rounds to whole milliseconds; entries and events are the same clock. */
export const INPUT_ENTRY_MATCH_TOLERANCE_MS = 4;
/** A measurement that has neither an entry nor a frame by now cannot be trusted. */
export const INPUT_MEASUREMENT_TIMEOUT_MS = 1_000;
export const INPUT_PENDING_LIMIT = 64;
export const INPUT_DETAIL_WINDOW_MS = 60_000;
export const INPUT_DETAIL_LIMIT = 30;
export const INPUT_RECENT_ACTIVITY_LIMIT = 3;
export const LONG_TASK_ATTRIBUTION_LIMIT = 3;
export const LONG_ANIMATION_FRAME_SCRIPT_LIMIT = 3;
export const LONG_ANIMATION_FRAME_MIN_BLOCKING_MS = 50;
/** Phases the browser's render markers can describe: before render, render delay, style/layout/paint. */
export const LONG_ANIMATION_FRAME_PHASE_COUNT = 3;

const PROBE_SUMMARY_EVENT = 'performance.input_probe_overhead_summary';
/** Keyboard entries the segmenter owns; anything else keeps the generic event-delay path. */
const SEGMENTED_EVENT_NAMES = new Set(['input', 'keydown']);
const MODIFIER_KEYS = new Set([
  'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'OS', 'Hyper', 'Super',
]);

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Whole, non-negative milliseconds: log consumers do arithmetic on these. */
export function clampMs(value) {
  const number = finite(value);
  return number === null ? 0 : Math.max(0, Math.round(number));
}

/**
 * The probe's own cost is well under a millisecond, so rounding it to whole
 * milliseconds would always report zero; three decimals keep it measurable.
 */
export function preciseMs(value) {
  const number = finite(value);
  return number === null ? 0 : Math.max(0, Math.round(number * 1000) / 1000);
}

function text(value, limit) {
  return String(value ?? '').trim().slice(0, limit);
}

/** Script/style sources are logged as the served file, never as a full URL. */
export function diagnosticSource(value) {
  const raw = text(value, 400);
  if (!raw) return '';
  // An inline or object URL has no path that names a served file, and its tail
  // can be the payload itself, so nothing is logged for it.
  if (/^(?:data|blob|javascript):/iu.test(raw)) return '';
  // Query and fragment come off first: their values can contain slashes, and
  // taking the basename first would keep whatever follows the last slash
  // (`/assets/main.js?v=feature/branch` would be logged as `branch`).
  const path = raw.replace(/[?#][\s\S]*$/u, '');
  const name = path.split(/[\\/]/u).pop().trim();
  return name.slice(0, 120);
}

/**
 * Split one Event Timing entry for an input event into the three questions the
 * log has to answer: how long the event waited before a handler could run, how
 * long the handler took, and how long the frame took to be presented after
 * that. `total_ms` is the browser's own duration and always equals the sum of
 * the three parts, so a reader never has to reconcile two totals.
 */
export function inputSegmentsFromEventTiming(entry) {
  const start = finite(entry?.startTime);
  const processingStart = finite(entry?.processingStart);
  const processingEnd = finite(entry?.processingEnd);
  const duration = finite(entry?.duration);
  if (start === null || processingStart === null || processingEnd === null || duration === null) return null;
  const queue = clampMs(processingStart - start);
  const handling = clampMs(processingEnd - processingStart);
  const total = Math.max(queue + handling, clampMs(duration));
  return {
    queue_wait_ms: queue,
    handling_ms: handling,
    presentation_wait_ms: total - queue - handling,
    total_ms: total,
    timing_source: 'event_timing',
    presentation_source: 'event_timing_duration',
    unknown_segment_count: 0,
  };
}

/**
 * Fallback when Event Timing never reported the entry: only the total is
 * measurable, from the event timestamp to the next animation frame. The three
 * parts stay absent instead of being filled with a confident zero.
 */
export function inputFallbackSegments(frameAt) {
  const total = clampMs(frameAt);
  return {
    total_ms: total,
    frame_wait_ms: total,
    timing_source: 'raf_fallback',
    presentation_source: 'raf_frame_callback',
    unknown_segment_count: 3,
  };
}

function attributionLabel(item) {
  const type = text(item?.containerType, 40);
  const name = text(item?.containerName, 80);
  const id = text(item?.containerId, 80);
  const source = diagnosticSource(item?.containerSrc);
  const where = name || id;
  if (type === 'script') {
    const script = source || name;
    return script ? `script:${script}` : '';
  }
  if (type) return where ? `${type}:${where}` : type;
  return source ? `script:${source}` : '';
}

/**
 * Long-task facts as the browser reports them. Chromium names the container
 * that owned the task (window, iframe, script, frame) which is the only
 * attribution a longtask entry carries; with none, the record says unknown
 * rather than guessing at Workbench code.
 */
export function longTaskFacts(entry) {
  const attributions = Array.isArray(entry?.attribution) ? entry.attribution : [];
  const names = [];
  for (const item of attributions) {
    const label = attributionLabel(item);
    if (label && !names.includes(label)) names.push(label);
    if (names.length >= LONG_TASK_ATTRIBUTION_LIMIT) break;
  }
  return {
    duration_ms: clampMs(entry?.duration),
    start_ms: clampMs(entry?.startTime),
    entry_type: 'longtask',
    attribution_status: names.length ? 'reported' : 'unknown',
    attribution_count: attributions.length,
    ...(names.length ? { attribution_names: names } : {}),
  };
}

/**
 * A render marker is only usable when the browser actually recorded it.
 * Chromium leaves `renderStart` and `styleAndLayoutStart` at 0 when the frame
 * had no rendering phase (a script-only frame does), so 0 is a sentinel rather
 * than a timestamp: read as an absolute time it makes a phase longer than the
 * frame itself. A marker outside its own frame is equally unusable.
 */
function renderMarker(value, frameStart, frameEnd) {
  const number = finite(value);
  if (number === null || number <= 0) return null;
  if (number < frameStart - 1 || number > frameEnd + 1) return null;
  return number;
}

/**
 * Long animation frames (Chromium 123+) are the frames that actually stalled:
 * they carry the browser's own render markers and the scripts that ran inside
 * the frame, bounded to three by their own duration so one record stays small.
 *
 * The phases are named after those markers, not after a guess about what ran
 * inside them: `pre_render_ms` (frame start to renderStart), `render_delay_ms`
 * (renderStart to styleAndLayoutStart) and `style_layout_paint_ms`
 * (styleAndLayoutStart to the end of the frame) — the last one is a single
 * total because the browser reports no separate paint timestamp. A phase whose
 * marker was not recorded is omitted and counted instead of being reported as
 * a confident zero.
 */
export function longAnimationFrameFacts(entry) {
  const rawStart = finite(entry?.startTime) ?? 0;
  const rawDuration = finite(entry?.duration) ?? 0;
  const duration = clampMs(rawDuration);
  const end = rawStart + Math.max(0, rawDuration);
  const blocking = clampMs(entry?.blockingDuration);
  const renderStart = renderMarker(entry?.renderStart, rawStart, end);
  const styleStart = renderMarker(entry?.styleAndLayoutStart, rawStart, end);
  const phases = {};
  if (renderStart !== null) phases.pre_render_ms = clampMs(renderStart - rawStart);
  if (renderStart !== null && styleStart !== null && styleStart >= renderStart) {
    phases.render_delay_ms = clampMs(styleStart - renderStart);
  }
  if (styleStart !== null) phases.style_layout_paint_ms = clampMs(end - styleStart);
  const knownPhases = Object.keys(phases).length;
  const scripts = (Array.isArray(entry?.scripts) ? entry.scripts : [])
    .map((script) => ({
      duration: clampMs(script?.duration),
      source: diagnosticSource(script?.sourceURL),
      functionName: text(script?.sourceFunctionName, 80),
      invoker: text(script?.invoker, 40),
      invokerType: text(script?.invokerType, 40),
      forced: clampMs(script?.forcedStyleAndLayoutDuration),
    }))
    .sort((left, right) => right.duration - left.duration)
    .slice(0, LONG_ANIMATION_FRAME_SCRIPT_LIMIT);
  const facts = {
    duration_ms: duration,
    blocking_duration_ms: blocking,
    ...phases,
    render_phase_status: knownPhases === LONG_ANIMATION_FRAME_PHASE_COUNT
      ? 'reported'
      : (knownPhases ? 'partial' : 'unknown'),
    unknown_render_phase_count: LONG_ANIMATION_FRAME_PHASE_COUNT - knownPhases,
    script_count: Array.isArray(entry?.scripts) ? entry.scripts.length : 0,
    forced_style_layout_ms: scripts.reduce((total, script) => total + script.forced, 0),
  };
  const attributed = scripts.filter((script) => script.source || script.functionName || script.invoker);
  if (attributed.length) {
    facts.attribution_status = 'reported';
    facts.script_sources = attributed.map((script) => script.source || script.invoker).slice(0, LONG_ANIMATION_FRAME_SCRIPT_LIMIT);
    facts.script_functions = attributed.map((script) => script.functionName).slice(0, LONG_ANIMATION_FRAME_SCRIPT_LIMIT);
    facts.script_invoker_types = attributed.map((script) => script.invokerType || script.invoker).slice(0, LONG_ANIMATION_FRAME_SCRIPT_LIMIT);
  } else {
    facts.attribution_status = 'unknown';
  }
  return facts;
}

function isTrackedInput(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable === true;
}

function elementSignature(element = {}) {
  return text(element.element_id || element.test_id || element.accessible_label || element.tag, 120);
}

function shortIdentifier(value) {
  return text(value, 64);
}

/**
 * Records typing latency without owning the transport.
 *
 * `emitDetail` receives slow, individual records; `recordSummary` receives
 * every measurement, so ordinary typing costs one aggregated event per window
 * instead of one event per key. Both are the caller's existing telemetry
 * functions, which already enforce the delivery and privacy rules.
 */
export function createInputLatencyRecorder(options = {}) {
  const now = options.now || (() => globalThis.performance?.now?.() ?? Date.now());
  const schedule = options.schedule || ((callback, delay) => globalThis.setTimeout?.(callback, delay));
  const cancel = options.cancel || ((handle) => globalThis.clearTimeout?.(handle));
  const frame = options.frame || ((callback) => globalThis.requestAnimationFrame?.(callback));
  const describeElement = options.describeElement || (() => ({}));
  const describeInteraction = options.describeInteraction || (() => null);
  const describeRecentActivity = options.describeRecentActivity || (() => []);
  const emitDetail = options.emitDetail;
  const recordSummary = options.recordSummary;
  const pending = [];
  const lastKeydown = new Map();
  let detailWindowStartedAt = 0;
  let detailWindowCount = 0;
  let suppressedCount = 0;
  let droppedCount = 0;

  function allowDetail(at) {
    if (at - detailWindowStartedAt >= INPUT_DETAIL_WINDOW_MS) {
      detailWindowStartedAt = at;
      detailWindowCount = 0;
    }
    if (detailWindowCount >= INPUT_DETAIL_LIMIT) return false;
    detailWindowCount += 1;
    return true;
  }

  function prunePending(at) {
    while (pending.length && at - pending[0].at > INPUT_MEASUREMENT_TIMEOUT_MS * 2) {
      const stale = pending.shift();
      stale.settled = true;
      if (stale.timer !== null) cancel(stale.timer);
    }
  }

  function report(record, segments) {
    const total = clampMs(segments.total_ms);
    recordSummary('performance.input_latency_summary', {
      event_type: record.kind,
      tag: text(record.element.tag, 40),
      element_id: shortIdentifier(record.element.element_id),
      input_type: text(record.element.input_type, 40),
      timing_source: segments.timing_source,
    }, total);
    if (total < INPUT_LATENCY_SLOW_MS) return;
    if (!allowDetail(now())) {
      suppressedCount += 1;
      recordSummary('performance.input_latency_suppressed', { timing_source: segments.timing_source }, total);
      return;
    }
    const element = record.element;
    emitDetail('performance.input_latency', {
      interaction_id: record.interactionId,
      trace_id: record.traceId,
      event_type: record.kind,
      tag: text(element.tag, 40),
      element_id: shortIdentifier(element.element_id),
      class_name: text(element.class_name, 120),
      test_id: text(element.test_id, 80),
      input_type: text(element.input_type, 40),
      accessible_label: text(element.accessible_label, 200),
      value_length: Number.isFinite(Number(element.value_length)) ? Number(element.value_length) : undefined,
      composing: record.composing === true,
      ...(record.keydownToInputMs === null ? {} : { keydown_to_input_ms: record.keydownToInputMs }),
      start_ms: clampMs(record.at),
      duration_ms: total,
      ...segments,
      ...(suppressedCount ? { detail_suppressed_count: suppressedCount } : {}),
      ...(droppedCount ? { dropped_measurement_count: droppedCount } : {}),
      recent_event_names: describeRecentActivity(record.at),
    });
    suppressedCount = 0;
    droppedCount = 0;
  }

  function settle(record, entry) {
    if (!record || record.settled) return;
    record.settled = true;
    if (record.timer !== null) {
      cancel(record.timer);
      record.timer = null;
    }
    const index = pending.indexOf(record);
    if (index >= 0) pending.splice(index, 1);
    const segments = entry ? inputSegmentsFromEventTiming(entry) : null;
    if (segments) return report(record, segments);
    if (record.frameAt !== null && record.frameAt >= record.at) {
      return report(record, inputFallbackSegments(record.frameAt - record.at));
    }
    // Neither a frame nor an entry arrived: the page was hidden or busy beyond
    // the measurement window. Say so by counting it, not by inventing a total.
    droppedCount += 1;
    recordSummary('performance.input_latency_unmeasured', { reason: 'no_frame_within_window' }, 0);
    return undefined;
  }

  function measure(event, kind, keydownToInput) {
    const started = now();
    const at = finite(event?.timeStamp) ?? started;
    const element = describeElement(event.target) || {};
    const interaction = describeInteraction() || {};
    prunePending(at);
    const record = {
      at,
      kind,
      element,
      composing: event?.isComposing === true,
      interactionId: interaction.interactionId || null,
      traceId: interaction.traceId || null,
      keydownToInputMs: keydownToInput !== null && keydownToInput <= 2_000 ? keydownToInput : null,
      frameAt: null,
      timer: null,
      settled: false,
    };
    pending.push(record);
    while (pending.length > INPUT_PENDING_LIMIT) {
      pending.shift();
      droppedCount += 1;
    }
    if (typeof frame === 'function') {
      // A frame that began before the event was dispatched is not the frame that
      // shows it; wait for the next one instead of recording a negative wait.
      const onFrame = (timestamp) => {
        if (record.settled) return;
        const at = finite(timestamp) ?? now();
        if (at < record.at) {
          frame(onFrame);
          return;
        }
        record.frameAt = at;
      };
      frame(onFrame);
    }
    record.timer = schedule(() => settle(record, null), INPUT_MEASUREMENT_TIMEOUT_MS) ?? null;
    recordSummary(PROBE_SUMMARY_EVENT, { probe_phase: kind === 'keydown' ? 'keydown_event' : 'input_event' },
      preciseMs(now() - started));
    return record;
  }

  /** Text reaching the field: the second half of a keystroke, measured on its own. */
  function handleInputEvent(event) {
    if (typeof emitDetail !== 'function' || typeof recordSummary !== 'function') return;
    if (!isTrackedInput(event?.target)) return;
    const at = finite(event?.timeStamp);
    const signature = elementSignature(describeElement(event.target) || {});
    const keydownAt = lastKeydown.get(signature);
    lastKeydown.delete(signature);
    const gap = keydownAt === undefined || at === null ? null : clampMs(at - keydownAt);
    measure(event, 'input', gap);
  }

  /**
   * The keystroke itself. Chrome runs a text field's editing work inside this
   * task, so a stalled keydown is where a "slow key" usually shows up; it is
   * measured separately from the input event that follows it.
   */
  function noteKeydown(event) {
    if (typeof emitDetail !== 'function' || typeof recordSummary !== 'function') return;
    if (!isTrackedInput(event?.target)) return;
    const at = finite(event?.timeStamp);
    if (at === null) return;
    const signature = elementSignature(describeElement(event.target) || {});
    lastKeydown.set(signature, at);
    while (lastKeydown.size > 16) lastKeydown.delete(lastKeydown.keys().next().value);
    if (MODIFIER_KEYS.has(String(event.key || ''))) return;
    measure(event, 'keydown', null);
  }

  /**
   * Called for each Event Timing entry for a segmented event. Returns true when
   * the entry belonged to a measurement this recorder started, so the generic
   * event-delay path can leave it alone instead of describing it twice.
   */
  function handleEventTimingEntry(entry) {
    if (!entry || !SEGMENTED_EVENT_NAMES.has(String(entry.name || ''))) return false;
    const start = finite(entry.startTime);
    if (start === null) return false;
    const match = pending.find((record) => !record.settled && record.kind === entry.name
      && Math.abs(record.at - start) <= INPUT_ENTRY_MATCH_TOLERANCE_MS);
    if (!match) return false;
    const started = now();
    settle(match, entry);
    recordSummary(PROBE_SUMMARY_EVENT, { probe_phase: 'event_timing_entry' }, preciseMs(now() - started));
    return true;
  }

  function flush() {
    for (const record of [...pending]) settle(record, null);
  }

  function stats() {
    return { pending: pending.length, suppressed: suppressedCount, dropped: droppedCount };
  }

  return { handleInputEvent, noteKeydown, handleEventTimingEntry, flush, stats };
}
