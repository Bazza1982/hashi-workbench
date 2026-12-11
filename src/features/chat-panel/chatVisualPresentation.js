const SIMPLE_ASSISTANT_CHANNELS = new Set(['', 'assistant', 'final', 'herv2']);

export function chatIdentityInitial(value, fallback = '?') {
  const source = String(value || '').trim();
  if (!source) return fallback;
  let initial;
  try {
    const segmenter = typeof Intl?.Segmenter === 'function'
      ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
    initial = segmenter ? segmenter.segment(source)[Symbol.iterator]().next().value?.segment : null;
  } catch {}
  initial ||= Array.from(source)[0];
  return /^[a-z]$/i.test(initial) ? initial.toLocaleUpperCase() : initial;
}

export function chatMessageGroupKey(message) {
  if (!message || message.activityTransient || message.activityDigest || message.commandDeleted) return null;
  if (message.role === 'user') return 'user';
  if (message.role !== 'assistant') return null;
  const channel = String(message.channel || message.activityChannel || '').toLowerCase();
  return SIMPLE_ASSISTANT_CHANNELS.has(channel) ? 'assistant' : null;
}

export function chatMessageGroupPosition(messages, index, dayKeys = []) {
  const key = chatMessageGroupKey(messages?.[index]);
  if (!key) return 'single';
  const currentDay = dayKeys[index] || '';
  const sameAs = (otherIndex) => {
    if (otherIndex < 0 || otherIndex >= messages.length) return false;
    if (chatMessageGroupKey(messages[otherIndex]) !== key) return false;
    const otherDay = dayKeys[otherIndex] || '';
    return !currentDay || !otherDay || currentDay === otherDay;
  };
  const joinsPrevious = sameAs(index - 1);
  const joinsNext = sameAs(index + 1);
  if (!joinsPrevious && !joinsNext) return 'single';
  if (!joinsPrevious) return 'start';
  if (!joinsNext) return 'end';
  return 'middle';
}

export function chatMessageGroupClass(position) {
  return position === 'single' ? '' : ` is-grouped is-group-${position}`;
}
