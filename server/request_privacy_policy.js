/**
 * Request bodies that may contain private user or workspace content.
 *
 * This policy is deliberately independent from the debug logger so routes
 * cannot accidentally opt in to body logging while adding a new feature.
 */
export function containsPrivateRequestContent(pathname) {
  const path = String(pathname || '');
  return path.startsWith('/api/fileshare') || path.startsWith('/api/remotedesktop/') || path.startsWith('/api/desktop/') || path === '/api/call/operation' || path === '/api/live-voice/operation'
    || path === '/api/media-services/operation' || path === '/api/translate/operation'
    || path === '/api/canvases'
    || path.startsWith('/api/canvases/')
    || path === '/api/artefacts'
    || path.startsWith('/api/artefacts/')
    || path.startsWith('/api/artefact-imports/')
    || path.startsWith('/api/canvas-agent/')
    || path.startsWith('/api/chat/unread-state')
    || path.startsWith('/api/chat/drafts')
    // Auto Draft Reply carries the recent conversation to the local Workbench
    // server (and the key to a model endpoint): never a debug body capture.
    || path.startsWith('/api/chat/auto-draft-reply')
    || path.startsWith('/api/chat/notepad')
    || path.startsWith('/api/chat/search')
    || path.startsWith('/api/roster/')
    || /^\/api\/agents\/[^/]+\/(?:telegram-credential|telegram-activation|telegram-access|telegram-disconnect)$/u.test(path)
    || path === '/api/chat/voice-decision'
    || path === '/api/chat/voice-status'
    || /^\/api\/agents\/[^/]+\/speech$/u.test(path)
    || path.startsWith('/api/minato/')
    || path.startsWith('/api/hashi/shared-token')
    || path.startsWith('/api/self-update');
}

export function containsPrivateUpstreamContent(target) {
  try {
    const path = new URL(String(target || ''), 'http://workbench.invalid').pathname;
    return /\/api\/v1\/agents\/[^/]+\/history\/search$/.test(path) || /\/api\/v1\/(?:file-content|attachment-catalogue)(?:\/|$)/.test(path) || /\/api\/v1\/desktop(?:\/|$)/.test(path) || path.endsWith('/api/v1/call/operation') || /\/api\/v1\/(?:live-voice|translate|media-services)(?:\/|$)/.test(path)
      || /\/(?:workbench\/v1\/proxy\/)?api\/admin\/agents\/[^/]+\/(?:telegram-credential|telegram-activation|telegram-access|telegram-disconnect)$/u.test(path)
      || /\/api\/v1\/sessions\/[^/]+\/(?:events|voice-transcripts)(?:\/|$)/u.test(path);
  } catch {
    return false;
  }
}
