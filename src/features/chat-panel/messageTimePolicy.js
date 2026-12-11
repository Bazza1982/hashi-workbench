import { getChatMessageText } from './chatMessageText.js';

/** Accept instants only with a verified unit or an explicit UTC offset. */
export function normalizeInstant(value, numericUnit = null) {
  if (value === null || value === undefined || value === '') return null;
  let milliseconds;
  const numeric = typeof value === 'number'
    || (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value));
  if (numeric) {
    if (!['seconds', 'milliseconds'].includes(numericUnit)) return null;
    const number = Number(value);
    if (!Number.isFinite(number)) return null;
    milliseconds = numericUnit === 'seconds' ? number * 1000 : number;
  } else {
    if (typeof value !== 'string') return null;
    // HASHI transcript ts uses Python ISO datetimes, including six-digit
    // fractions. Date's precision is milliseconds; no browser-local parsing.
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/i.exec(value);
    if (!match) return null;
    const [, y, mo, d, h, mi, s, fraction, offset] = match;
    const year = Number(y), month = Number(mo), day = Number(d);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > days[month - 1]
      || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return null;
    if (offset.toUpperCase() !== 'Z'
      && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4)) > 59)) return null;
    const subsecond = fraction ? `.${fraction.padEnd(3, '0').slice(0, 3)}` : '';
    milliseconds = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}${subsecond}${offset.toUpperCase()}`);
  }
  if (!Number.isFinite(milliseconds) || Math.abs(milliseconds) > 8.64e15) return null;
  return new Date(milliseconds).toISOString();
}

/** Source adapter: transcript JSONL ts and Workbench's canonical ISO fields.
 * JSONL ts is the log append time, not the time a human sent the message.
 * Project logs currently emit offset-free ts: keep those unknown until their
 * source timezone is published. Never interpret them using the reader's zone.
 * created_at is deliberately not guessed from unrelated API objects.
 */
export function transcriptMessageTimes(message = {}) {
  const canonical = normalizeInstant(message.createdAt) || normalizeInstant(message.created_at);
  const recorded = normalizeInstant(message.ts);
  const createdAt = canonical || recorded || normalizeInstant(message.timestamp);
  const updatedAt = normalizeInstant(message.updatedAt) || createdAt;
  const timeKind = !createdAt ? null
    : ['source', 'recorded', 'received'].includes(message.timeKind) ? message.timeKind
      : !canonical && recorded ? 'recorded' : 'source';
  return { createdAt, updatedAt, timestamp: createdAt, timeKind };
}

/** Command responses may have no event time. Keep the observed delivery time
 * explicit so the UI cannot present it as a source/send timestamp.
 */
export function commandMessageTimes(message = {}, receivedAt = null) {
  const source = [message.ts, message.createdAt, message.timestamp]
    .map((value) => normalizeInstant(value)).find(Boolean) || null;
  const received = normalizeInstant(receivedAt);
  return { timestamp: source || received, receivedAt: received,
    timeKind: source ? 'source' : received ? 'received' : null };
}

/** RequestActivityStore serializes time.time() values in Unix seconds. */
export function requestActivityInstant(value) {
  return normalizeInstant(value, 'seconds');
}

export function deviceTimeZone() {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

const formatters = new Map();
function formatter(locale, timeZone, kind, options) {
  const key = JSON.stringify([locale, timeZone, kind]);
  if (!formatters.has(key)) {
    if (formatters.size >= 32) formatters.delete(formatters.keys().next().value);
    formatters.set(key, new Intl.DateTimeFormat(locale, { timeZone, ...options }));
  }
  return formatters.get(key);
}

export function dayKey(value, timeZone = deviceTimeZone()) {
  const iso = normalizeInstant(value);
  if (!iso) return null;
  const parts = formatter('en-US', timeZone, 'day', {
    year: 'numeric', month: '2-digit', day: '2-digit', calendar: 'gregory', numberingSystem: 'latn',
  }).formatToParts(new Date(iso));
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return `${get('year').padStart(4, '0')}-${get('month')}-${get('day')}`;
}

function previousCalendarDay(key) {
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day - 1);
  return date.toISOString().slice(0, 10);
}

export function daySeparatorLabel(value, {
  now = new Date().toISOString(), timeZone = deviceTimeZone(), locale = 'en', labels,
} = {}) {
  const iso = normalizeInstant(value);
  if (!iso) return null;
  const key = dayKey(iso, timeZone);
  const today = dayKey(now, timeZone);
  const date = formatter(locale, timeZone, 'date', {
    year: 'numeric', month: 'short', day: 'numeric',
  }).format(new Date(iso));
  if (key === today) return labels.chatToday;
  if (today && key === previousCalendarDay(today)) {
    return key.slice(0, 4) === today.slice(0, 4) ? labels.chatYesterday : `${labels.chatYesterday} · ${date}`;
  }
  return date;
}

export function messageTimePresentation(message, {
  timeZone = deviceTimeZone(), locale = 'en', labels = getChatMessageText(locale),
} = {}) {
  const iso = normalizeInstant(message?.createdAt) || normalizeInstant(message?.timestamp);
  if (!iso) return { iso: null, day: null, time: null, full: null };
  const date = new Date(iso);
  const prefix = message.timeKind === 'received' ? labels.chatTimeReceived
    : message.timeKind === 'recorded' ? labels.chatTimeRecorded : null;
  const qualify = (value) => prefix ? `${prefix} ${value}` : value;
  return {
    iso,
    day: dayKey(iso, timeZone),
    time: qualify(formatter(locale, timeZone, 'time', {
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(date)),
    full: qualify(formatter(locale, timeZone, 'full', {
      year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
      second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset',
    }).format(date)),
  };
}
