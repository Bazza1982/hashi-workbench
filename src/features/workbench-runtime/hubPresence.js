// The Hub gateway answers even after the guest has stopped. Never infer
// a pause from a disconnected event stream or a failed message submission.
export function watchHubPresence({ onState, home, win = window, doc = document, fetcher = fetch }) {
  let stopped = false;
  let generation;
  let pending;
  let timer;
  let deadline;
  const cancel = () => {
    clearTimeout(timer);
    clearTimeout(deadline);
    pending?.abort();
    pending = null;
  };
  function retry(state, ms) {
    onState(state);
    timer = setTimeout(() => check(false), ms);
  }
  async function check(wait) {
    if (stopped) return;
    cancel();
    const current = new AbortController();
    pending = current;
    deadline = setTimeout(() => current.abort(), wait ? 27000 : 7000);
    try {
      const response = await fetcher('/__hub/presence' + (wait ? '?wait=1' : ''), {
        credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: current.signal,
      });
      if (pending !== current) return;
      // A pre-upgrade gateway has no lifecycle endpoint.
      if (response.status === 404 && generation === undefined) {
        onState(null);
        stop();
        return;
      }
      if (!response.ok) throw Error('presence unavailable');
      const answer = await response.json();
      if (pending !== current) return;
      switch (answer.state) {
        case 'running':
          if (!Number.isSafeInteger(answer.generation) || answer.generation < 1) throw Error('invalid run');
          if (generation !== undefined && answer.generation !== generation) {
            onState('changed');
            stop();
            return;
          }
          generation = answer.generation;
          onState(null);
          timer = setTimeout(() => check(true), 0);
          break;
        case 'pausing':
          retry('pausing', 1000);
          break;
        case 'paused':
          onState('paused');
          stop();
          try { home(); } catch { /* The return link remains available. */ }
          break;
        case 'empty':
        case 'signed-out':
          onState(answer.state);
          stop();
          break;
        case 'unavailable':
          retry('unavailable', 3000);
          break;
        default: throw Error('invalid presence');
      }
    } catch {
      if (pending === current) retry('reconnecting', 2500);
    } finally {
      if (pending === current) clearTimeout(deadline);
    }
  }
  function hide() {
    cancel();
    onState('checking');
  }
  function wake() {
    if (doc.hidden || stopped) return;
    onState('checking');
    check(false);
  }
  function visibility() { if (doc.hidden) hide(); else wake(); }
  function offline() { cancel(); onState('reconnecting'); }
  function restored(event) { if (event.persisted) wake(); }
  const listeners = [
    [doc,'visibilitychange',visibility], [win,'offline',offline], [win,'online',wake],
    [win,'pagehide',hide], [win,'pageshow',restored],
  ];
  function stop() {
    stopped = true;
    cancel();
    for (const [target,type,fn] of listeners) target.removeEventListener(type,fn);
  }
  for (const [target,type,fn] of listeners) target.addEventListener(type,fn);
  check(false);
  return stop;
}
