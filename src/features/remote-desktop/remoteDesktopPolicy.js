export function pointInImage(x, y, rect) {
  if (!rect || rect.width <= 0 || rect.height <= 0 || x < rect.left || y < rect.top || x > rect.left + rect.width || y > rect.top + rect.height) return null;
  return { x: (x - rect.left) / rect.width, y: (y - rect.top) / rect.height };
}
export const clamp = value => Math.min(1, Math.max(0, value));
// Fit the picture to the stage box at its own aspect ratio. A picture smaller than the box
// scales past 1x, so the desktop fills the window in both windowed and fullscreen mode.
export const fitScale = (meta, box, zoom = 1) => (meta ? Math.min(box.width / meta.width, box.height / meta.height) * zoom : 1);
export const MAX_TEXT_CHARS = 4096;     // server-side per-input-event limit (UTF-16 code units)
export const MAX_TEXT_INPUT = 4096 * 8; // bounded client-side cap for the manual text box (code points)

const isHighSurrogate = code => code >= 0xD800 && code <= 0xDBFF;
const isLowSurrogate = code => code >= 0xDC00 && code <= 0xDFFF;

/**
 * Split text into server-safe chunks. The host caps each input event at
 * MAX_TEXT_CHARS UTF-16 code units (C# string.Length), so chunking counts code
 * units, not code points. Surrogate pairs and CRLF pairs are never split.
 */
export function chunkText(value) {
  if (!value) return [];
  const chunks = [];
  const n = value.length; // UTF-16 code units
  let start = 0, units = 0, i = 0;
  while (i < n) {
    const code = value.charCodeAt(i);
    let width = 1;
    if (isHighSurrogate(code) && i + 1 < n && isLowSurrogate(value.charCodeAt(i + 1))) width = 2;
    else if (code === 0x0D && i + 1 < n && value.charCodeAt(i + 1) === 0x0A) width = 2; // keep CRLF whole
    if (units + width > MAX_TEXT_CHARS) {
      chunks.push(value.slice(start, i));
      start = i;
      units = 0;
    }
    units += width;
    i += width;
  }
  if (start < n) chunks.push(value.slice(start));
  return chunks;
}
export const inputFreshnessMs = (profile, meta) => {
  const base = profile === 'ultra_smooth' ? 1500
    : profile === 'smooth' || profile === 'auto' ? 2000 : profile === 'economy' ? 2500 : 2250;
  const cadence = Number(meta?.next_poll_ms);
  if (!Number.isFinite(cadence) || cadence < 0) return base;
  // Fast-changing views get a tighter ambiguity window; static/slow views
  // retain the established safety ceiling instead of blocking valid input.
  return Math.min(base, Math.max(750, cadence * 4 + 500));
};
export function freshFrame(meta, receivedAt, now = performance.now(), maxAgeMs = 3000) {
  return Boolean(meta && Number.isFinite(meta.age_ms) && meta.age_ms + now - receivedAt < maxAgeMs);
}
/**
 * Physical keys the host can press. Mirrors orchestrator/desktop_keys.py: the
 * server rejects anything outside its table, so a name accepted here but not
 * there is a keystroke that silently disappears (OEM punctuation and the numpad
 * used to be exactly that).
 */
export const DESKTOP_KEYS = new Set([
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(letter => `Key${letter}`),
  ...'0123456789'.split('').map(digit => `Digit${digit}`),
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
  ...Array.from({ length: 10 }, (_, index) => `Numpad${index}`),
  'Enter', 'Tab', 'Escape', 'Backspace', 'Space', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash', 'Backquote',
  'IntlBackslash', 'IntlRo',
  'NumpadAdd', 'NumpadSubtract', 'NumpadMultiply', 'NumpadDivide', 'NumpadDecimal', 'NumpadEnter', 'NumpadSeparator',
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
  'CapsLock', 'NumLock', 'ScrollLock', 'PrintScreen', 'Pause', 'ContextMenu',
  'Convert', 'NonConvert', 'KanaMode', 'Lang1', 'Lang2', 'Lang3', 'Lang4', 'Lang5',
  'HanjaMode', 'HangulMode', 'JunjaMode', 'KanjiMode', 'Process',
]);

export function desktopKey(code) {
  return DESKTOP_KEYS.has(code || '');
}
/** Ordered input; only pending moves may be coalesced. Never retry side effects. */
const isTransientMoveTransportError = e => Boolean(e) && (
  ['desktop_outcome_unknown', 'desktop_stream_unavailable', 'desktop_upstream_invalid', 'desktop_connection_unavailable'].includes(e.message)
  || [502, 503, 504, 520, 522, 524, 530].includes(e.status)
);
//: Named refusals: the target answered that it will not take this input, so
//: nothing reached it. That is a definite answer - unlike a lost receipt or a
//: broken transport, which leaves the outcome unknown and must not be replayed.
//: 422 means the remote answered the request instead of executing it, so the
//: segment provably never reached the target. Any code with that status is a
//: refusal the user can retry, not an uncertain send whose text we must drop.
export const isRefusedInput = e => Boolean(e) && e.status === 422;
//: Answers that prove the segment never reached the target: it was refused,
//: throttled or rejected as text before execution. The draft stays with the
//: user instead of vanishing as an uncertain send.
const UNSENT_INPUT_CODES = new Set(['desktop_input_rate', 'desktop_worker_busy', 'desktop_input_queue_full', 'desktop_invalid_text']);
export const isUnsentInput = e => Boolean(e)
  && (isRefusedInput(e) || [400, 429].includes(e.status) || UNSENT_INPUT_CODES.has(e.message));
//: A release only ever undoes something already delivered, so it must never be
//: dropped: a lost key_up strands a modifier key down on the remote desktop.
export const isReleaseEvent = event => ['up', 'key_up', 'reset'].includes(event?.kind);
//: Two cleanups for the same key or button are interchangeable only while that
//: target is not pressed again in between: the release of the second press is a
//: separate side effect, so merging it away would strand the button.
const releaseTarget = event => event?.kind === 'up' ? `up:${event.button}`
  : event?.kind === 'key_up' ? `key_up:${event.key}` : event?.kind === 'reset' ? 'reset' : '';
//: A press makes every earlier cleanup of its target unmergeable.
const pressTargets = event => event?.kind === 'down' ? [`up:${event.button}`, 'reset']
  : event?.kind === 'key_down' ? [`key_up:${event.key}`, 'reset'] : [];

export function createInputQueue(send, onError, limit = 64) {
  let queue = [], busy = false, closed = false, seq = 0;
  let retryMove = false;
  async function pump() {
    if (busy || closed) return;
    busy = true;
    try {
      while (queue.length && !closed) {
        const item = queue.shift();
        const event = { ...item.event, seq: ++seq };
        let outcome = 'unknown';
        let failure;
        // Pointer moves are idempotent on the server for the same (seq, event)
        // digest. When a receipt is lost, replay the exact same move with the
        // same seq so the server returns its cached receipt or executes once;
        // never roll back seq and never auto-replay clicks, keys, wheel or text.
        retryMove = event.kind === 'move';
        const maxAttempts = retryMove ? 3 : 1;
        for (let attempt = 1; attempt <= maxAttempts && !closed; attempt++) {
          outcome = 'unknown';
          failure = undefined;
          try {
            const result = await send(event);
            if (result.seq === seq && (result.injected === true || result.ignored === true)) {
              outcome = 'confirmed';
              break;
            }
            outcome = 'rejected';
            failure = new Error('desktop_input_unconfirmed');
            break;
          } catch (e) {
            // A refusal or a throttled request is not an uncertain outcome:
            // the segment never left. Reporting it as unknown would drop the
            // draft the user still has to be able to send.
            outcome = isUnsentInput(e) ? 'rejected' : 'unknown';
            failure = e;
            if (retryMove && attempt < maxAttempts && !closed && isTransientMoveTransportError(e)) {
              await new Promise(resolve => setTimeout(resolve, attempt === 1 ? 100 : 250));
              if (retryMove) continue;
            }
            break;
          }
        }
        item.onSettled?.(outcome, failure);
        if (outcome !== 'confirmed') throw failure;
      }
    } catch (e) {
      // Any press still waiting behind a rejected/unknown event never executed,
      // so it is dropped. A release is the cleanup for something already
      // delivered: when the caller keeps the queue open (a throttle or a named
      // refusal, never a lost session) it still has to go, or a key or button
      // stays down on the target.
      const waiting = queue;
      queue = [];
      const keepOpen = onError(e) === true;
      const kept = keepOpen ? waiting.filter(item => isReleaseEvent(item.event)) : [];
      for (const item of waiting) if (!kept.includes(item)) item.onSettled?.('rejected');
      if (keepOpen) {
        queue = kept;
        // A confirmed rejection did not execute the failed sequence. The caller
        // may keep this queue open, reuse that number for a safe reset and resume.
        seq = Math.max(0, seq - 1);
      } else closed = true;
    } finally {
      busy = false;
      if (queue.length && !closed) void pump();
    }
  }
  return {
    discardPendingInput() {
      // The current send already owns its sequence and receipt. Do not
      // retry it after a pause, even if its response arrives much later.
      retryMove = false;
      const pending = queue;
      queue = pending.filter(item => isReleaseEvent(item.event));
      for (const item of pending) if (!isReleaseEvent(item.event)) item.onSettled?.('rejected');
    },
    push(event, onSettled) {
      if (closed) { onSettled?.('rejected'); return false; }
      if (event.kind === 'move' && queue.at(-1)?.event?.kind === 'move') {
        const replaced = queue[queue.length - 1];
        replaced.onSettled?.('rejected'); // a superseded move never executes
        queue[queue.length - 1] = { event, onSettled };
      }
      else if (queue.length < limit) queue.push({ event, onSettled });
      else if (isReleaseEvent(event)) {
        // A release for something already delivered always gets through. A
        // queued cleanup only yields when it really is a duplicate: the same
        // key or button has a later cleanup and no new press in between, so
        // that later cleanup releases exactly the same thing. Merging across a
        // re-press would drop the release of the second press.
        let redundant = -1;
        const lastCleanup = new Map(), pressedAgain = new Set();
        for (let i = 0; i < queue.length; i += 1) {
          const key = releaseTarget(queue[i].event);
          if (key) {
            if (lastCleanup.has(key) && !pressedAgain.has(key)) {
              redundant = i;
            } else {
              lastCleanup.set(key, i);
              pressedAgain.delete(key);
            }
          } else for (const target of pressTargets(queue[i].event)) pressedAgain.add(target);
        }
        // Otherwise the oldest queued press goes - it never executed, so it
        // needs no cleanup - and only then the oldest cleanup, which holds the
        // pending cap at `limit`.
        const index = redundant >= 0 ? redundant : queue.findIndex(item => !isReleaseEvent(item.event));
        (index >= 0 ? queue.splice(index, 1)[0] : queue.shift())?.onSettled?.('rejected');
        queue.push({ event, onSettled });
      }
      else {
        // Queue full: reject this event only. The lease and the ordered
        // queue survive, so a busy moment never becomes a lost session.
        onSettled?.('rejected');
        return false;
      }
      void pump(); return true;
    },
    close() {
      closed = true;
      for (const item of queue) item.onSettled?.('rejected');
      queue = [];
    },
  };
}
