'use strict';

// The Blackboard document is adversarial HTML that runs with scripts enabled, so
// its network reach has to be closed by something the document cannot influence.
// Chromium offers no CSP directive that refuses a sandboxed frame navigating
// itself (`navigate-to` is unimplemented), so the only layer that can refuse the
// request *before* it leaves is the network stack. In the packaged desktop host
// that layer is ours: the renderer session.
//
// Every request whose frame is the sandboxed document (or lives inside it) is
// cancelled. The document loads nothing anyway (its own CSP is `default-src
// 'none'`), so in practice this turns "no CSP-covered resource loads" into
// "no request at all", including the navigation attempts CSP cannot stop.

const SANDBOX_FRAME_URL = 'about:srcdoc';
const MAX_DEPTH = 8;

function frameIsBlackboard(frame) {
  let current = frame;
  for (let depth = 0; current && depth < MAX_DEPTH; depth += 1) {
    if (current.url === SANDBOX_FRAME_URL) return true;
    current = current.parent || null;
  }
  return false;
}

function installBlackboardEgressGuard(session, { log = () => {}, urls = ['<all_urls>'] } = {}) {
  const webRequest = session && session.webRequest;
  if (!webRequest || typeof webRequest.onBeforeRequest !== 'function') return null;
  const listener = (details, callback) => {
    if (details && frameIsBlackboard(details.frame)) {
      log('blackboard_egress_blocked', { url: String(details.url || ''), type: String(details.resourceType || '') });
      callback({ cancel: true });
      return;
    }
    callback({});
  };
  webRequest.onBeforeRequest({ urls }, listener);
  return () => webRequest.onBeforeRequest(null);
}

module.exports = { installBlackboardEgressGuard, frameIsBlackboard };
