import { useEffect, useRef } from 'react';

import { NoticeDismiss } from '../shared/NoticeDismiss.jsx';

/**
 * Status copy clears itself; a failure stays until someone reads it.
 *
 * The Canvas used to paint every notice with no timeout and no close control, so
 * one routine success ("layout tidied") sat at the top of the board until the
 * page was reloaded and pushed the drawing area down for the rest of the
 * session. Status notices now expire after a few seconds and every notice
 * carries the same dismiss control.
 */
export const CANVAS_NOTICE_AUTO_DISMISS_MS = 4500;

// The Canvas status strings that describe a failure rather than a result, so a
// notice can never be announced as a success while it reads like an error.
const ALERT_STATUS = /(_failed$|_error$|conflict|unavailable|saved_only)/;

export function canvasNoticeKind(status) {
  return ALERT_STATUS.test(String(status || '')) ? 'alert' : 'status';
}

export function CanvasNotice({
  kind = 'status',
  noticeKey = '',
  noticeToken = null,
  dismissLabel,
  onDismiss = null,
  autoDismissMs = CANVAS_NOTICE_AUTO_DISMISS_MS,
  children,
}) {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const visible = children !== null && children !== undefined && children !== false;
  const auto = kind === 'status' && Boolean(onDismiss);
  useEffect(() => {
    // Nothing on screen is nothing to take away: an empty notice must not run a
    // clock, or a notice that shows up later finds the window already spent and
    // stays until someone closes it by hand.
    if (!auto || !visible) return undefined;
    // Keyed on the notice itself: a new message restarts the clock instead of
    // inheriting whatever was left of the previous one. `noticeToken` names the
    // appearance, so the same result produced again also gets its own full
    // window instead of being cleared by the previous one's timer.
    const timer = globalThis.setTimeout(() => dismissRef.current?.(), autoDismissMs);
    return () => globalThis.clearTimeout(timer);
  }, [auto, visible, noticeKey, noticeToken, autoDismissMs]);
  if (!visible) return null;
  return (
    <div className="canvas-notice-frame" data-notice-kind={kind}>
      {children}
      <NoticeDismiss
        className="canvas-notice-dismiss"
        label={dismissLabel}
        onDismiss={onDismiss}
      />
    </div>
  );
}

export default CanvasNotice;
