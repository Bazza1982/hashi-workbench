// Pure decisions for Blackboard mode. Everything that decides whether a link,
// a library or a sandbox message is allowed lives here, so the whole contract of
// the mode can be tested without a browser or a running Workbench.
//
// Blackboard documents are untrusted: they come from an Agent, they are rendered
// inside an opaque-origin iframe (sandbox="allow-scripts", never allow-same-origin)
// and the only way in or out is the validated postMessage bridge below.

export const BLACKBOARD_PATH = '/blackboard';
export const LIBRARY_BASE = '/blackboard/libs';
export const BRIDGE_CHANNEL = 'workbench.blackboard';

// A library is only ever read from our own static directory and inlined into the
// srcdoc, so the document never needs network access of its own.
export const LIBRARY_LIMIT_BYTES = 3 * 1024 * 1024;

// Rendering a Blackboard means running an Agent document that *tries* to reach
// the network. The sandbox and the CSP above keep it away from Workbench, but
// neither can refuse the request itself: only the host can, before it leaves.
export const BLACKBOARD_EGRESS_UNENFORCED = 'blackboard_egress_unenforced';

// Where the network really gets refused, and what a plain browser can promise.
export const BLACKBOARD_EGRESS_HOST = 'host-guard';
export const BLACKBOARD_EGRESS_BROWSER_CSP = 'browser-csp';
export const BLACKBOARD_EGRESS_HOST_REQUIRED = 'blackboard_host_required';
export const BLACKBOARD_EGRESS_HOST_UNKNOWN = 'blackboard_host_state_unknown';

// A Blackboard document is rendered inside an opaque-origin iframe
// (`sandbox="allow-scripts"`, never `allow-same-origin`) with strict
// `SRCDOC_CSP` (`default-src 'none'; connect-src 'none'; form-action 'none'`).
//
// A desktop host must prove its request guard before it runs a document.
// Ordinary web and mobile browsers use browser-csp mode. Its opaque sandbox,
// restricted resources, and frame containment are separate from host-level
// request cancellation.
export function sandboxEgressPolicy(host) {
  if (!host?.present) {
    return { enforced: true, mode: BLACKBOARD_EGRESS_BROWSER_CSP, reason: '' };
  }
  if (host.state?.blackboard?.sandboxEgressGuard === true) {
    return { enforced: true, mode: BLACKBOARD_EGRESS_HOST, reason: '' };
  }
  return { enforced: false, mode: BLACKBOARD_EGRESS_BROWSER_CSP, reason: BLACKBOARD_EGRESS_HOST_UNKNOWN };
}
const LIBRARY_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const LIBRARY_FILE = /^[a-z0-9][a-z0-9._-]{0,63}\.js$/i;
// A stylesheet is optional (KaTeX ships one). Same shape as a library file so a
// manifest cannot point the frame at anything but its own static directory.
const LIBRARY_CSS = /^[a-z0-9][a-z0-9._-]{0,63}\.css$/i;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PATH_PREFIX = /^\/blackboard\//;
const LINK_SCAN = /(?:https?:\/\/[A-Za-z0-9.-]+(?::\d+)?)?\/blackboard\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+/g;

const BRIDGE_KINDS = new Set([
  'ready', 'state', 'event', 'narration', 'resize', 'error', 'log',
  // A screenshot travels the same one-way channel as everything else: the frame
  // is the only party that can read its own pixels.
  'capture',
]);

export const SRCDOC_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

export function isSafeSegment(value) {
  return typeof value === 'string' && SEGMENT.test(value) && !value.includes('..');
}

/** Parse `/blackboard/<instance>/<blackboard_id>` (query and hash ignored). */
export function parseBlackboardPath(pathname) {
  if (typeof pathname !== 'string' || !PATH_PREFIX.test(pathname)) return null;
  const path = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '');
  const parts = path.split('/').filter(Boolean);
  if (parts.length !== 3 || parts[0] !== 'blackboard') return null;
  let instance;
  let blackboardId;
  try {
    instance = decodeURIComponent(parts[1]);
    blackboardId = decodeURIComponent(parts[2]);
  } catch {
    return null;
  }
  if (!isSafeSegment(instance) || !isSafeSegment(blackboardId)) return null;
  return { instance, blackboardId };
}

export function blackboardHref(instance, blackboardId) {
  if (!isSafeSegment(instance) || !isSafeSegment(blackboardId)) return null;
  return `${BLACKBOARD_PATH}/${encodeURIComponent(instance)}/${encodeURIComponent(blackboardId)}`;
}

/** Accepts a relative path or an absolute URL and returns the canonical target. */
export function blackboardTargetFromHref(href) {
  if (typeof href !== 'string') return null;
  const raw = href.trim();
  if (!raw) return null;
  let pathname = raw;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      pathname = new URL(raw).pathname;
    } catch {
      return null;
    }
  }
  const entry = parseBlackboardPath(pathname);
  if (!entry) return null;
  return { ...entry, href: blackboardHref(entry.instance, entry.blackboardId) };
}

/** Deep links an Agent wrote in a chat message: chat text stays plain text. */
export function findBlackboardLinks(text) {
  if (typeof text !== 'string' || !text.includes(BLACKBOARD_PATH)) return [];
  const seen = new Set();
  const found = [];
  for (const match of text.match(LINK_SCAN) || []) {
    // Sentence punctuation hugs the link; it is not part of the id.
    const target = blackboardTargetFromHref(match.replace(/[.,;:!?)\]]+$/, ''));
    if (!target || seen.has(target.href)) continue;
    seen.add(target.href);
    found.push(target);
  }
  return found;
}

/**
 * Decide which requested libraries can actually be inlined. A library the
 * manifest does not carry is reported as unavailable instead of silently
 * degrading the document (the page then says so in its status strip).
 */
export function libraryPlan(requested, manifest) {
  const known = new Map();
  const files = manifest && Array.isArray(manifest.libraries) ? manifest.libraries : [];
  for (const entry of files) {
    if (!entry || typeof entry !== 'object') continue;
    const name = typeof entry.name === 'string' ? entry.name.trim().toLowerCase() : '';
    const file = typeof entry.file === 'string' ? entry.file.trim() : '';
    if (!LIBRARY_NAME.test(name) || !LIBRARY_FILE.test(file)) continue;
    const css = typeof entry.css === 'string' ? entry.css.trim() : '';
    known.set(name, {
      name,
      file,
      version: typeof entry.version === 'string' ? entry.version.slice(0, 40) : '',
      license: typeof entry.license === 'string' ? entry.license.slice(0, 40) : '',
      url: `${LIBRARY_BASE}/${file}`,
      css: LIBRARY_CSS.test(css) ? css : '',
      cssUrl: LIBRARY_CSS.test(css) ? `${LIBRARY_BASE}/${css}` : '',
    });
  }
  const load = [];
  const unavailable = [];
  const seen = new Set();
  const wanted = Array.isArray(requested) ? requested : [];
  for (const raw of wanted) {
    const name = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const entry = known.get(name);
    if (entry) load.push(entry);
    else unavailable.push(name);
  }
  return { load, unavailable };
}

// Parse-time navigation cannot be undone by a later script: Chromium acts on a
// `<meta http-equiv=refresh>` the moment it parses it and has no `navigate-to`
// to refuse it, so these two tags are removed from the Agent markup *before*
// the frame is built. The injected runtime guards the same tags for anything
// the document adds afterwards.
export function stripNavigationMarkup(html) {
  return String(html === undefined || html === null ? '' : html)
    .replace(/<meta[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')
    .replace(/<base[\s/>][^>]*>/gi, '');
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"]/g, (char) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]
  ));
}

// `</script` inside an inlined library would close the script element early.
function neutralizeScriptEnd(source) {
  return String(source || '').replace(/<\/script/gi, '<\\/script');
}

// `</style` would do the same to an inlined stylesheet (KaTeX ships one).
function neutralizeStyleEnd(source) {
  return String(source || '').replace(/<\/style/gi, '<\\/style');
}

/**
 * Assemble the iframe document. The host runtime goes first so the page sees
 * `window.blackboard` as soon as it runs; libraries follow it; the Agent markup
 * is inert until then.
 */
export function buildSrcDoc({ html = '', blackboardId = '', hostRuntime = '', libraries = [], title = '' } = {}) {
  const safeId = String(blackboardId).replace(/[^A-Za-z0-9._-]/g, '');
  const runtime = neutralizeScriptEnd(String(hostRuntime).replace(/__BLACKBOARD_ID__/g, safeId));
  const inline = libraries
    .filter((entry) => entry && typeof entry.source === 'string' && entry.source)
    .map((entry) => `<script data-library="${escapeHtml(entry.name)}">${neutralizeScriptEnd(entry.source)}</script>`)
    .join('');
  // Stylesheets go before the scripts: a library that renders on load must find
  // its rules already applied, and CSS cannot arrive after the first paint.
  const styles = libraries
    .filter((entry) => entry && typeof entry.cssSource === 'string' && entry.cssSource)
    .map((entry) => `<style data-library-css="${escapeHtml(entry.name)}">${neutralizeStyleEnd(entry.cssSource)}</style>`)
    .join('');
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${SRCDOC_CSP}">`,
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapeHtml(title || 'Blackboard')}</title>`,
    '<style>html,body{margin:0;min-height:100%;background:#0b1210;color:#e8f1ec;'
      + 'font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}'
      + '#blackboard-root{min-height:100vh}</style>',
    '</head><body>',
    // The bridge must exist before any Agent markup runs, and libraries must be
    // present before the document's own scripts use them.
    styles,
    `<script data-blackboard-host>${runtime}</script>`,
    inline,
    '<div id="blackboard-root">',
    stripNavigationMarkup(html),
    '</div>',
    '</body></html>',
  ].join('');
}

/** Only messages this mode understands, from the document it is showing. */
export function parseBridgeMessage(raw, { blackboardId = '', channel = BRIDGE_CHANNEL } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.channel !== channel) return null;
  if (blackboardId && raw.blackboard_id !== blackboardId) return null;
  const kind = typeof raw.kind === 'string' ? raw.kind.trim() : '';
  if (!BRIDGE_KINDS.has(kind)) return null;
  const payload = raw.payload && typeof raw.payload === 'object' ? raw.payload : null;
  return { kind, payload };
}

/**
 * Reports are throttled and coalesced: the document may emit on every
 * interaction, the Agent should hear the latest state at most once per
 * interval, and never twice for the same snapshot.
 *
 * Named events schedule a report by themselves, so a board that only emits —
 * never calls setState — still reaches HASHI. Such a report carries no state:
 * this page's copy of it is older than whatever HASHI holds (another viewer may
 * have saved since), and sending it would overwrite that newer save. Only a
 * setState made by this document puts a state on the wire. Ordinary events stay
 * data-only: nothing here starts an Agent turn.
 */
export function createStateCoalescer({ intervalMs = 2000, now = Date.now, onSend } = {}) {
  let pending = null;
  let events = [];
  let timer = null;
  let lastSentAt = 0;
  let lastSentKey = '';

  const take = () => {
    const hasState = pending !== null;
    if (!hasState && events.length === 0) return null;
    const outgoing = events.splice(0);
    let state = null;
    if (hasState) {
      state = pending;
      pending = null;
      const key = JSON.stringify(state);
      // An unchanged snapshot is not repeated — unless it carries events, which
      // must never be lost.
      if (outgoing.length === 0 && key === lastSentKey) return null;
      lastSentKey = key;
    }
    lastSentAt = now();
    return { state, events: outgoing };
  };

  const send = () => {
    const report = take();
    if (report) onSend?.(report.state, report.events);
    return report;
  };

  const schedule = () => {
    if (timer) return;
    if (pending === null && events.length === 0) return;
    const wait = Math.max(0, intervalMs - (now() - lastSentAt));
    timer = setTimeout(() => {
      timer = null;
      // Re-arm only after real progress: a report that cannot go out must not
      // spin the timer.
      if (send() && (pending !== null || events.length)) schedule();
    }, wait);
  };

  return {
    offer(snapshot) {
      pending = snapshot;
      schedule();
      return true;
    },
    /** A named event schedules its own report; the batch is capped like the contract. */
    offerEvent(event) {
      events.push(event);
      if (events.length > 20) events.splice(0, events.length - 20);
      schedule();
      return true;
    },
    /** Send whatever is pending right now (used on exit / unmount). */
    flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      const report = send();
      return report ? report.state : null;
    },
    pending() {
      return pending;
    },
    pendingEvents() {
      return events.length;
    },
  };
}

/** Narration is a script with captions; M1 speaks one segment at a time. */
// The bar above the board used to render for every status, so an empty board
// spent a full strip of height on a title and nothing else. It now appears only
// when it can carry something: a loaded document (title plus actions), an error
// that names the instance, or the exit the phone and standalone surfaces rely on.
export function blackboardBarVisible({ doc = null, status = 'loading', standalone = false, onExit = null } = {}) {
  if (doc) return true;
  if (status === 'error') return true;
  return Boolean(standalone && onExit);
}

export function narrationSegments(narration) {
  if (!narration || typeof narration !== 'object') return [];
  const list = Array.isArray(narration.segments) ? narration.segments : null;
  if (list) {
    return list
      .map((entry, index) => {
        const text = typeof entry === 'string' ? entry : (entry && typeof entry.text === 'string' ? entry.text : '');
        const caption = entry && typeof entry.caption === 'string' ? entry.caption : text;
        return { index, text: text.trim(), caption: String(caption || '').trim() };
      })
      .filter((entry) => entry.text);
  }
  const script = typeof narration.script === 'string' ? narration.script : '';
  return script
    .split(/(?<=[.!?。！？])\s*/)
    .map((text) => text.trim())
    .filter(Boolean)
    .map((text, index) => ({ index, text, caption: text }));
}
