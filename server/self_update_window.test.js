import test from 'node:test';
import assert from 'node:assert/strict';

import {
  autoWindowContains,
  autoWindowOccurrence,
  describeAutoWindow,
  formatHhmm,
  normalizeHhmmInput,
  parseHhmm,
  parseWindowTimeInput,
  readAutoWindow,
} from './self_update_window.js';

// Local wall clock, because the window is defined in local time.
function at(iso) {
  return new Date(iso).getTime();
}

test('parseHhmm accepts only real 24h values', () => {
  assert.equal(parseHhmm('0000'), 0);
  assert.equal(parseHhmm('2330'), 23 * 60 + 30);
  assert.equal(parseHhmm(' 0130 '), 90);
  assert.equal(parseHhmm('2400'), null);
  assert.equal(parseHhmm('2360'), null);
  assert.equal(parseHhmm('01:30'), null);
  assert.equal(parseHhmm(''), null);
  assert.equal(parseHhmm(undefined), null);
  assert.equal(formatHhmm(0), '0000');
  assert.equal(formatHhmm(1439), '2359');
  assert.equal(formatHhmm(1440), '');
  assert.equal(normalizeHhmmInput('0130'), '0130');
  assert.equal(normalizeHhmmInput('bad'), '');
});

test('a switched-off window is not an error, an unparsable one is', () => {
  const off = readAutoWindow({});
  assert.equal(off.enabled, false);
  assert.equal(off.invalid, false);
  assert.equal(off.usable, false);
  assert.equal(off.unusableReason, 'disabled');

  const halfTyped = readAutoWindow({ autoEnabled: true, autoStart: '2330', autoEnd: '' });
  assert.equal(halfTyped.invalid, true);
  assert.equal(halfTyped.usable, false);

  const garbage = readAutoWindow({ autoEnabled: false, autoStart: '9am', autoEnd: '0130' });
  assert.equal(garbage.invalid, true);

  const zeroLength = readAutoWindow({ autoEnabled: true, autoStart: '1200', autoEnd: '1200' });
  assert.equal(zeroLength.invalid, true);
  assert.equal(zeroLength.unusableReason, 'empty_window');

  const good = readAutoWindow({ autoEnabled: true, autoStart: '2330', autoEnd: '0130' });
  assert.equal(good.valid === undefined || good.valid === true, true);
  assert.equal(good.usable, true);
  assert.equal(good.start, '2330');
  assert.equal(good.end, '0130');
  assert.equal(describeAutoWindow(good), '2330-0130');
});

test('a same-day window covers [start, end) only', () => {
  const window = readAutoWindow({ autoEnabled: true, autoStart: '0900', autoEnd: '1700' });
  assert.equal(autoWindowContains(window, parseHhmm('0859')), false);
  assert.equal(autoWindowContains(window, parseHhmm('0900')), true);
  assert.equal(autoWindowContains(window, parseHhmm('1659')), true);
  assert.equal(autoWindowContains(window, parseHhmm('1700')), false);
});

test('a cross-midnight window wraps around midnight', () => {
  const window = readAutoWindow({ autoEnabled: true, autoStart: '2330', autoEnd: '0130' });
  assert.equal(autoWindowContains(window, parseHhmm('2330')), true);
  assert.equal(autoWindowContains(window, parseHhmm('2359')), true);
  assert.equal(autoWindowContains(window, parseHhmm('0000')), true);
  assert.equal(autoWindowContains(window, parseHhmm('0129')), true);
  assert.equal(autoWindowContains(window, parseHhmm('0130')), false);
  assert.equal(autoWindowContains(window, parseHhmm('1200')), false);
});

test('the occurrence key follows the start of the window across midnight', () => {
  const window = readAutoWindow({ autoEnabled: true, autoStart: '2330', autoEnd: '0130' });
  const beforeMidnight = autoWindowOccurrence(window, at('2026-12-01T23:45:00'));
  const afterMidnight = autoWindowOccurrence(window, at('2026-12-02T01:00:00'));
  // Both belong to the window that STARTED on 2026-12-01: one attempt only.
  assert.equal(beforeMidnight, '2026-12-01');
  assert.equal(afterMidnight, '2026-12-01');
  // The next evening starts a new occurrence.
  assert.equal(autoWindowOccurrence(window, at('2026-12-02T23:35:00')), '2026-12-02');
  // Outside the window there is no occurrence at all.
  assert.equal(autoWindowOccurrence(window, at('2026-12-02T12:00:00')), null);
});

test('a client may send HH:MM or HHMM; anything else is refused', () => {
  assert.equal(parseWindowTimeInput('23:30'), 23 * 60 + 30);
  assert.equal(parseWindowTimeInput('9:05'), 9 * 60 + 5);
  assert.equal(parseWindowTimeInput('2330'), 23 * 60 + 30);
  assert.equal(parseWindowTimeInput('24:00'), null);
  assert.equal(parseWindowTimeInput('12:75'), null);
  assert.equal(parseWindowTimeInput('noon'), null);
  assert.equal(normalizeHhmmInput('01:30'), '0130');
  assert.equal(normalizeHhmmInput('0130'), '0130');
});

test('a same-day window occurrence is the local date', () => {
  const window = readAutoWindow({ autoEnabled: true, autoStart: '0900', autoEnd: '1700' });
  assert.equal(autoWindowOccurrence(window, at('2026-12-01T10:00:00')), '2026-12-01');
  assert.equal(autoWindowOccurrence(window, at('2026-12-01T18:00:00')), null);
});
