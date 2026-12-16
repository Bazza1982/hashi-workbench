// A retryable read can still require a new binding. The stream and HTTP
// fallback must agree on which replies invalidate the current session.
const sessionErrors = new Set([
  'desktop_session_expired', 'desktop_target_changed',
  'desktop_connection_changed', 'desktop_display_changed',
]);

export const needsDesktopSession = code => sessionErrors.has(code);

// Skip isolated capture hiccups. After sustained failure the old picture
// can no longer be treated as safe to interact with.
export const CAPTURE_FAILURE_LIMIT = 3;
