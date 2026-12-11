import { useEffect, useMemo, useState } from 'react';
import { monitorPreviewResult } from '../../../shared/remote_desktop_preview_contract.js';

const retryable = new Set(['desktop_preview_busy', 'desktop_capture_busy', 'desktop_connection_unavailable']);
/** Pictures belong to one open picker and one exact desktop session/layout. */
export function useMonitorPreviews(client, { open, enabled, sessionId, displayRevision, displayIds }) {
  const idsKey = JSON.stringify(displayIds.slice(0, 16));
  const scope = useMemo(() => ({ client, sessionId, displayRevision, idsKey }),
    [client, sessionId, displayRevision, idsKey]);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    const changed = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);
  useEffect(() => {
    setSnapshot(null);
    if (!open || !enabled || !visible || !sessionId || !displayRevision) return undefined;
    const abort = new AbortController();
    let timer, offset = 0;
    const ids = JSON.parse(idsKey);
    if (!ids.length) return undefined;
    const poll = async () => {
      const requested = ids.slice(offset, offset + 4);
      const options = { display_ids: requested, display_revision: displayRevision };
      let again = true;
      try {
        const raw = await client.api('previews', { session_id: sessionId, options }, { signal: abort.signal });
        if (abort.signal.aborted) return;
        const result = monitorPreviewResult(raw, options), now = performance.now();
        offset = (offset + requested.length) % ids.length;
        setSnapshot(previous => ({
          scope, error: false,
          pictures: {
            ...Object.fromEntries(Object.entries(previous?.scope === scope ? previous.pictures : {})
              .filter(([, picture]) => picture.expires > now)),
            ...Object.fromEntries(result.previews.map(item => [item.display_id, {
              ...item, receivedAt:now, expires: now + result.ttl_ms,
            }])),
          },
        }));
      } catch (error) {
        if (abort.signal.aborted) return;
        setSnapshot({ scope, error:{code:error.message,detail:{layer:error.layer,...error.failureDetail}}, pictures: {} });
        again = error.retryable === true || retryable.has(error.message);
      }
      if (again && !abort.signal.aborted) timer = setTimeout(poll, 2200);
    };
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [scope, client, open, enabled, visible, sessionId, displayRevision, idsKey]);
  if (!open || !enabled || !visible || snapshot?.scope !== scope) return { pictures: {}, error: false };
  return {
    pictures: Object.fromEntries(Object.entries(snapshot.pictures).filter(([, item]) => item.expires > performance.now())),
    error: snapshot.error,
  };
}
