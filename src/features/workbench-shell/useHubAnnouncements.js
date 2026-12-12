import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_HUB_REFRESH_SECONDS, fetchHubAnnouncements } from './hubAnnouncements.js';
import { startVisibleTaskPolling } from '../workbench-runtime/visiblePolling.js';

/**
 * Mirrors the Hub's footer broadcast into the local ticker.
 *
 * A page served by a standalone Workbench answers 404: we latch "not a Hub" once
 * and never ask again, which keeps the open-source build quiet (no polling, no
 * console noise, no setting to turn it off). Switching the interface language asks
 * again immediately, so the Hub can answer in the language the reader chose.
 *
 * The Hub owns the cadence through refresh_seconds; the poller is only re-armed
 * with the new interval, never asked for a second copy on mount.
 */
export default function useHubAnnouncements({ language, enabled = true } = {}) {
  const [messages, setMessages] = useState([]);
  const [absent, setAbsent] = useState(false);
  const [cadence, setCadence] = useState(DEFAULT_HUB_REFRESH_SECONDS);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const read = useCallback(async () => {
    const result = await fetchHubAnnouncements({ language });
    if (!mounted.current) return;
    if (!result) {
      setAbsent(true);
      setMessages([]);
      return;
    }
    setCadence(result.refreshSeconds);
    setMessages(result.messages);
  }, [language]);

  useEffect(() => {
    if (!enabled || absent) return;
    void read();
  }, [absent, enabled, read]);

  useEffect(() => {
    if (!enabled || absent) return undefined;
    // The first read is already in flight; this only arms the next one.
    return startVisibleTaskPolling(read, cadence * 1000, { immediate: false });
  }, [absent, cadence, enabled, read]);

  return { messages, absent };
}