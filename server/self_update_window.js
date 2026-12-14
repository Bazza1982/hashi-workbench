/**
 * Daily auto-update window arithmetic.
 *
 * The window is a pair of local wall-clock times ("HHMM"). It is stored in the
 * same private self-update config the token lives in, and every decision below
 * is a pure function of that config plus a timestamp, so the rules can be
 * tested without a server, a filesystem or a real clock.
 *
 * Cross-midnight windows (e.g. 2330 -> 0130) are ordinary: the occurrence that
 * contains 01:00 belongs to the previous day's start, which is what keeps
 * "at most one deployment per occurrence" honest across midnight.
 */

const HHMM = /^([01]\d|2[0-3])([0-5]\d)$/u;

/** 'HHMM' -> minutes-of-day (0..1439), or null when the value is not HHMM. */
export function parseHhmm(value) {
  const raw = String(value ?? '').trim();
  if (!HHMM.test(raw)) return null;
  return Number(raw.slice(0, 2)) * 60 + Number(raw.slice(2));
}

/** minutes-of-day -> 'HHMM' ('' when out of range). */
export function formatHhmm(minutes) {
  const value = Number(minutes);
  if (!Number.isInteger(value) || value < 0 || value > 1439) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(Math.floor(value / 60))}${pad(value % 60)}`;
}

function localDateKey(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * The persisted window as the server and the panel both see it.
 *
 * `invalid` is deliberately separate from `usable`: a half-typed value must be
 * reported to the user, while "switched off" is not an error at all.
 */
export function readAutoWindow(config = {}) {
  const enabled = config?.autoEnabled === true;
  const startRaw = String(config?.autoStart ?? '');
  const endRaw = String(config?.autoEnd ?? '');
  const startMinutes = parseHhmm(startRaw);
  const endMinutes = parseHhmm(endRaw);
  const timesGiven = Boolean(startRaw || endRaw);
  const timesComplete = startMinutes !== null && endMinutes !== null;
  // A zero-length window would never run and is always a typo: 0000-0000 and
  // 1200-1200 are refused instead of silently covering 24 hours or nothing.
  const emptyWindow = timesComplete && startMinutes === endMinutes;
  const invalid = timesGiven && (!timesComplete || emptyWindow);
  const usable = enabled && timesComplete && !emptyWindow;
  return {
    enabled,
    start: timesComplete ? formatHhmm(startMinutes) : startRaw,
    end: timesComplete ? formatHhmm(endMinutes) : endRaw,
    startMinutes,
    endMinutes,
    timesGiven,
    invalid,
    unusableReason: !enabled
      ? 'disabled'
      : invalid
        ? (emptyWindow ? 'empty_window' : 'malformed_window')
        : '',
    usable,
  };
}

/** True when `minutes` (local wall clock) falls inside the window. */
export function autoWindowContains(window, minutes) {
  const start = window?.startMinutes;
  const end = window?.endMinutes;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start === end) return false;
  const value = Number(minutes);
  if (!Number.isFinite(value)) return false;
  if (start < end) return value >= start && value < end;
  // Cross-midnight: [start..24:00) plus [00:00..end).
  return value >= start || value < end;
}

/**
 * Identity of the window occurrence containing `now`. Two ticks of the same
 * occurrence return the same key; the next day's occurrence returns a new one.
 * Null when `now` is outside the window.
 */
export function autoWindowOccurrence(window, now = Date.now()) {
  const date = new Date(now);
  if (Number.isNaN(date.getTime())) return null;
  const minutes = date.getHours() * 60 + date.getMinutes();
  if (!autoWindowContains(window, minutes)) return null;
  const start = window.startMinutes;
  const end = window.endMinutes;
  if (start < end) return localDateKey(date);
  // Cross-midnight: before the end time we are still inside yesterday's start.
  if (minutes >= start) return localDateKey(date);
  const previous = new Date(date.getTime());
  previous.setDate(previous.getDate() - 1);
  return localDateKey(previous);
}

/** Human readable window, in the same 'HHMM-HHMM' shape the config uses. */
export function describeAutoWindow(window) {
  if (!window || !Number.isInteger(window.startMinutes) || !Number.isInteger(window.endMinutes)) return '';
  return `${formatHhmm(window.startMinutes)}-${formatHhmm(window.endMinutes)}`;
}

/**
 * Time as a client may send it: the stored 'HHMM' shape, or the 'HH:MM' a
 * `<input type="time">` produces. Anything else is unparsable (null).
 */
export function parseWindowTimeInput(value) {
  const raw = String(value ?? '').trim();
  const colon = /^(\d{1,2}):(\d{2})$/u.exec(raw);
  if (colon) {
    const hours = Number(colon[1]);
    const minutes = Number(colon[2]);
    if (!Number.isInteger(hours) || hours > 23 || minutes > 59) return null;
    return hours * 60 + minutes;
  }
  return parseHhmm(raw);
}

/** 'HHMM' normalisation used when saving; returns '' for anything unparsable. */
export function normalizeHhmmInput(value) {
  const minutes = parseWindowTimeInput(value);
  return minutes === null ? '' : formatHhmm(minutes);
}
