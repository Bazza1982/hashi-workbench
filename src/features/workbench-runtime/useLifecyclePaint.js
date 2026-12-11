import { useLayoutEffect } from 'react';
import { emitDebugUiEvent } from '../../uiObservability.js';

/** Timing only: a hidden/unpainted page never supplies visible evidence. */
export function useLifecyclePaint(element, operation) {
  const id = operation?.operation_id;
  const phase = operation?.phase;
  const status = operation?.status;
  const sequence = operation?.latest_sequence;
  const restored = operation?.connection_restored === true;
  useLayoutEffect(() => {
    if (!id) return undefined;
    const details = { operation_id: id, phase, status, sequence, connection_restored: restored };
    emitDebugUiEvent('runtime.lifecycle_banner_committed', details);
    let frame;
    const schedule = () => {
      cancelAnimationFrame(frame);
      if (document.visibilityState !== 'visible') return;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          const node = element.current;
          if (!node || document.visibilityState !== 'visible') return;
          const rect = node.getBoundingClientRect();
          if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= window.innerHeight) return;
          emitDebugUiEvent('runtime.lifecycle_banner_painted', details);
        });
      });
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [id, phase, status, sequence, restored, element]);
}
