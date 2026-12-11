import {
  useCallback,
  useEffect,
  useState,
} from 'react';

import {
  checkCanvasSourceStatus,
  detachCanvasSource,
  loadCanvasSourceStatus,
} from '../canvasApi.js';
import { subscribeCanvasAgentEvent } from './canvasAgentEvents.js';

const SOURCE_EVENTS = Object.freeze([
  'canvas.agent.projection.created',
  'canvas.agent.projection.stale',
  'canvas.agent.projection.detached',
  'canvas.agent.proposal.applied',
  'canvas.events.reset',
]);

export default function useCanvasSourceStatus(canvasId) {
  const [binding, setBinding] = useState(null);
  const [state, setState] = useState('loading');
  const [error, setError] = useState(null);

  const refresh = useCallback(async ({ quiet = false } = {}) => {
    if (!canvasId) return null;
    if (!quiet) setState('loading');
    try {
      const result = await loadCanvasSourceStatus(canvasId);
      setBinding(result.binding || null);
      setError(null);
      setState('ready');
      return result.binding || null;
    } catch (nextError) {
      setError(nextError);
      setState('error');
      return null;
    }
  }, [canvasId]);

  useEffect(() => {
    setBinding(null);
    void refresh();
  }, [canvasId, refresh]);

  useEffect(() => {
    if (!canvasId) return undefined;
    const onEvent = (event) => {
      try {
        const payload = JSON.parse(event.data || '{}');
        if (payload.type === 'canvas.events.reset' || payload.canvas_id === canvasId) {
          void refresh({ quiet: true });
        }
      } catch {
        void refresh({ quiet: true });
      }
    };
    return subscribeCanvasAgentEvent(SOURCE_EVENTS, onEvent);
  }, [canvasId, refresh]);

  const check = useCallback(async () => {
    setState('checking');
    try {
      const result = await checkCanvasSourceStatus(canvasId);
      setBinding(result.binding || null);
      setError(null);
      setState('ready');
      return result;
    } catch (nextError) {
      await refresh({ quiet: true });
      setError(nextError);
      setState('error');
      throw nextError;
    }
  }, [canvasId, refresh]);

  const detach = useCallback(async () => {
    setState('detaching');
    try {
      const result = await detachCanvasSource(canvasId);
      setBinding(result.binding || null);
      setError(null);
      setState('ready');
      return result;
    } catch (nextError) {
      setError(nextError);
      setState('error');
      throw nextError;
    }
  }, [canvasId]);

  return {
    binding,
    check,
    detach,
    error,
    refresh,
    state,
  };
}
