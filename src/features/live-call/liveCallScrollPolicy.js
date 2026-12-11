export function isLiveTranscriptNearLatest(element, threshold = 32) {
  if (!element) return true;
  const scrollHeight = Number(element.scrollHeight) || 0;
  const clientHeight = Number(element.clientHeight) || 0;
  const scrollTop = Number(element.scrollTop) || 0;
  return scrollHeight - clientHeight - scrollTop <= threshold;
}

export function scrollLiveTranscriptToLatest(element) {
  if (!element) return false;
  const scrollHeight = Number(element.scrollHeight) || 0;
  const clientHeight = Number(element.clientHeight) || 0;
  element.scrollTop = Math.max(0, scrollHeight - clientHeight);
  return true;
}
