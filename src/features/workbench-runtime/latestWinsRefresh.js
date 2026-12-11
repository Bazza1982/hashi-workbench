// Latest-wins refresh gate. Multiple sources (SSE push + interval polling) may
// request a refresh while another one is in flight. Only the newest request's
// result may be applied; a newer request arriving mid-flight re-runs the apply
// callback once with the latest sequence, so an older slow response can never
// overwrite newer state. No global locks; state is per-component.
export function createLatestWinsRunner(isStopped, apply) {
  if (typeof isStopped !== 'function' || typeof apply !== 'function') {
    throw new TypeError('createLatestWinsRunner requires isStopped and apply functions');
  }
  let seq = 0;
  let running = false;
  let current = null;
  const isLatest = (value) => value === seq;
  const runOnce = async () => {
    // The poller awaits request() so the next interval is scheduled with the
    // state this read just produced. A request arriving mid-flight returns
    // the active run's promise: the loop re-applies with the newest sequence
    // and that same promise only settles once the trailing apply is done.
    if (running) return current;
    running = true;
    current = (async () => {
      try {
        while (!isStopped() && seq > 0) {
          const mySeq = seq;
          try {
            await apply(mySeq, isLatest);
          } catch {
            // Consumers own read failures and their backoff.
          }
          if (isStopped() || isLatest(mySeq)) break;
        }
      } finally {
        running = false;
        current = null;
      }
    })();
    return current;
  };
  return {
    request() {
      seq += 1;
      return runOnce();
    },
    isLatest,
  };
}
