import {
  useCallback,
  useEffect,
  useState,
} from 'react';

import { subscribeCanvasAgentEvent } from './canvasAgentEvents.js';

export default function useCanvasAgentActivity() {
  const [createdCanvas, setCreatedCanvas] = useState(null);

  useEffect(() => {
    const onCreated = (event) => {
      try {
        const payload = JSON.parse(event.data || '{}');
        if (payload.canvas_id) {
          setCreatedCanvas({
            canvasId: payload.canvas_id,
            principalId: payload.principal_id || null,
            revision: payload.revision,
            timestamp: payload.timestamp,
          });
        }
      } catch {
        // Event notifications are advisory; the Canvas list remains authoritative.
      }
    };
    return subscribeCanvasAgentEvent('canvas.agent.created', onCreated);
  }, []);

  const dismissCreatedCanvas = useCallback(() => setCreatedCanvas(null), []);
  return { createdCanvas, dismissCreatedCanvas };
}
