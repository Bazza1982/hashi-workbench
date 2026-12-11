// The runtime injected *inside* the sandboxed document. It is plain ES5 in a
// string so the same bytes run in the iframe and are asserted by unit tests:
// one validated channel out (`postMessage`), one in (`direction: 'to-page'`).
//
// `__BLACKBOARD_ID__` is replaced with the document's id when the srcdoc is
// assembled, and every message carries it so the parent can drop traffic that
// belongs to another document.
export const HOST_RUNTIME_SOURCE = `(function () {  var ID = '__BLACKBOARD_ID__';
  var CHANNEL = 'workbench.blackboard';
  var listeners = {};
  var stateTimer = null;
  var lastState = {};

  function clone(value) {
    try { return JSON.parse(JSON.stringify(value === undefined ? null : value)); } catch (error) { return null; }
  }

  function post(kind, payload) {
    try {
      parent.postMessage({ channel: CHANNEL, blackboard_id: ID, kind: kind, payload: payload === undefined ? null : payload }, '*');
    } catch (error) {
      /* the frame is already gone */
    }
  }

  function on(kind, handler) {
    if (typeof handler !== 'function') return function () {};
    listeners[kind] = listeners[kind] || [];
    listeners[kind].push(handler);
    return function () {
      listeners[kind] = (listeners[kind] || []).filter(function (fn) { return fn !== handler; });
    };
  }

  function deliver(kind, payload) {
    (listeners[kind] || []).slice().forEach(function (fn) {
      try { fn(payload); } catch (error) { /* the page's own handler */ }
    });
  }

  // Interaction state: setState() merges, the bridge reports one snapshot per
  // 250ms and the parent coalesces those again before it tells HASHI.
  function report() {
    if (stateTimer) return;
    stateTimer = setTimeout(function () {
      stateTimer = null;
      post('state', clone(lastState));
    }, 250);
  }

  function setState(patch) {
    if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
      var next = clone(lastState) || {};
      Object.keys(patch).forEach(function (key) { next[key] = patch[key]; });
      lastState = next;
    } else {
      lastState = clone(patch) || {};
    }
    report();
  }

  // Hydration: the state HASHI stored for this board arrives right after 'ready'.
  // It replaces the local state without being echoed back as a fresh change.
  function hydrate(payload) {
    var incoming = payload && payload.state !== undefined ? payload.state : payload;
    if (incoming && typeof incoming === 'object') lastState = clone(incoming) || {};
    deliver('hydrate', { state: clone(lastState), events: (payload && payload.events) || [] });
  }

  // ---- network egress guard -------------------------------------------------
  // CSP already refuses fetch/XHR/images/media/fonts and 'form-action 'none''
  // refuses form posts, and 'sandbox' refuses popups and top navigation. What
  // CSP cannot express in Chromium today is subframe navigation itself (there is
  // no 'navigate-to'), so anchors, '<meta http-equiv=refresh>' and '<base>' are
  // refused here, before the browser acts on them.
  var REFRESH_META = /<meta[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi;
  var BASE_TAG = /<base[\s/>][^>]*>/gi;

  function scrub(markup) {
    return String(markup === undefined || markup === null ? '' : markup)
      .replace(REFRESH_META, '')
      .replace(BASE_TAG, '');
  }

  function reportBlocked(target) {
    post('event', { type: 'navigation-blocked', data: { target: String(target === undefined ? '' : target).slice(0, 200) } });
  }

  function nearestLink(node) {
    var current = node;
    while (current && current.nodeType === 1 && current.tagName !== 'A' && current.tagName !== 'AREA') {
      current = current.parentElement;
    }
    return current && current.nodeType === 1 ? current : null;
  }

  document.addEventListener('click', function (event) {
    var link = nearestLink(event.target);
    if (!link) return;
    event.preventDefault();
    event.stopPropagation();
    reportBlocked(link.getAttribute('href') || link.getAttribute('xlink:href') || '');
  }, true);

  document.addEventListener('submit', function (event) {
    event.preventDefault();
    reportBlocked('form');
  }, true);

  try {
    window.open = function (url) { reportBlocked(url || ''); return null; };
  } catch (error) { /* frozen window */ }

  function isNavigationNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.tagName === 'BASE') return true;
    return node.tagName === 'META' && String(node.httpEquiv || '').toLowerCase() === 'refresh';
  }

  ['appendChild', 'insertBefore', 'replaceChild'].forEach(function (name) {
    var original = Node.prototype[name];
    if (typeof original !== 'function') return;
    Node.prototype[name] = function (node) {
      if (isNavigationNode(node)) {
        reportBlocked(String(node.tagName || '').toLowerCase());
        return node;
      }
      return original.apply(this, arguments);
    };
  });

  function scrubSetter(holder, property, wrap) {
    try {
      var descriptor = Object.getOwnPropertyDescriptor(holder, property);
      if (!descriptor || typeof descriptor.set !== 'function') return;
      Object.defineProperty(holder, property, {
        configurable: true,
        get: descriptor.get,
        set: function (markup) { return descriptor.set.call(this, wrap(markup)); },
      });
    } catch (error) { /* not redefinable: the guards above still hold */ }
  }

  scrubSetter(Element.prototype, 'innerHTML', scrub);
  scrubSetter(Element.prototype, 'outerHTML', scrub);
  try {
    var insertAdjacent = Element.prototype.insertAdjacentHTML;
    if (typeof insertAdjacent === 'function') {
      Element.prototype.insertAdjacentHTML = function (position, markup) {
        return insertAdjacent.call(this, position, scrub(markup));
      };
    }
  } catch (error) { /* frozen prototype */ }

  // Belt and braces for nodes that arrive through a path the hooks above miss.
  try {
    new MutationObserver(function (records) {
      records.forEach(function (record) {
        Array.prototype.forEach.call(record.addedNodes || [], function (node) {
          if (isNavigationNode(node)) node.remove();
        });
      });
    }).observe(document.documentElement, { childList: true, subtree: true });
  } catch (error) { /* no observer */ }

  // ---- observations ---------------------------------------------------------
  // Capturing happens *here*, inside the frame: the parent is an opaque origin
  // and cannot read this document at all. Only a canvas or an SVG that the
  // document itself drew can be captured; a DOM-only board degrades to "null"
  // instead of pretending it produced an image.
  var CAPTURE_MAX_EDGE = 1024;
  var CAPTURE_MAX_BYTES = 1500000;

  function capabilities() {
    var webgl = false;
    try {
      var probe = document.createElement('canvas');
      webgl = !!(probe.getContext('webgl2') || probe.getContext('webgl'));
    } catch (error) { webgl = false; }
    var canvas = false;
    try { canvas = !!document.createElement('canvas').getContext; } catch (error) { canvas = false; }
    return { canvas: canvas, webgl: webgl, svg: typeof document.createElementNS === 'function' };
  }

  function largestCanvas() {
    var best = null;
    var nodes = document.getElementsByTagName('canvas');
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i];
      if (!node || !node.width || !node.height) continue;
      if (!best || node.width * node.height > best.width * best.height) best = node;
    }
    return best;
  }

  function canvasShot(canvas) {
    var widest = Math.max(canvas.width, canvas.height);
    var scale = widest > CAPTURE_MAX_EDGE ? CAPTURE_MAX_EDGE / widest : 1;
    var out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(canvas.width * scale));
    out.height = Math.max(1, Math.round(canvas.height * scale));
    var context = out.getContext('2d');
    if (!context) return null;
    context.drawImage(canvas, 0, 0, out.width, out.height);
    return { image: out.toDataURL('image/png'), width: out.width, height: out.height };
  }

  function svgShot(svg) {
    var markup = new XMLSerializer().serializeToString(svg);
    var box = svg.getBoundingClientRect ? svg.getBoundingClientRect() : { width: 0, height: 0 };
    return {
      image: 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(markup))),
      width: Math.round(box.width || 0),
      height: Math.round(box.height || 0)
    };
  }

  function takeScreenshot() {
    try {
      var canvas = largestCanvas();
      if (canvas) {
        var shot = canvasShot(canvas);
        if (!shot) return { screenshot: null, reason: 'not_capturable' };
        if (shot.image.length > CAPTURE_MAX_BYTES) return { screenshot: null, reason: 'too_large' };
        return { screenshot: shot.image, source: 'canvas', width: shot.width, height: shot.height };
      }
      var svg = document.querySelector ? document.querySelector('svg') : null;
      if (svg) {
        var drawn = svgShot(svg);
        if (drawn.image.length > CAPTURE_MAX_BYTES) return { screenshot: null, reason: 'too_large' };
        return { screenshot: drawn.image, source: 'svg', width: drawn.width, height: drawn.height };
      }
      return { screenshot: null, reason: 'not_capturable' };
    } catch (error) {
      // A tainted canvas, a detached node, an offscreen-only board: all of these
      // end the same way — no picture, and the Agent is told why.
      return { screenshot: null, reason: 'capture_failed' };
    }
  }

  // ---- bridge surface -------------------------------------------------------
  window.blackboard = {
    getState: function () { return clone(lastState) || {}; },
    setState: setState,
    emit: function (type, data) {
      var name = typeof type === 'string' && type ? type : 'event';
      if (name === 'event') { post('event', data === undefined ? null : clone(data)); return; }
      post('event', { type: name.slice(0, 64), data: data === undefined ? null : clone(data) });
    },
    speak: function (text) {
      post('narration', { action: 'speak', text: String(text === undefined || text === null ? '' : text).slice(0, 2000) });
    },
    narration: { request: function (payload) { post('narration', payload || {}); } },
    on: on,
    resize: function () { post('resize', { height: document.documentElement.scrollHeight }); },
    close: function () { post('event', { type: 'close' }); },
    // What this board can actually do, so a document can degrade instead of
    // discovering the absence of WebGL through a thrown exception.
    capabilities: function () { return capabilities(); },
    // Ask the host for one picture of this board. Returns the reason immediately;
    // the picture itself travels on the same channel as every other message.
    screenshot: function () {
      var shot = takeScreenshot();
      post('capture', shot);
      return shot.screenshot ? 'captured' : String(shot.reason || 'not_capturable');
    }
  };

  window.addEventListener('message', function (event) {
    var data = event && event.data;
    if (!data || data.channel !== CHANNEL || data.direction !== 'to-page') return;
    if (data.blackboard_id && data.blackboard_id !== ID) return;
    if (data.kind === 'hydrate') { hydrate(data.payload); return; }
    // An Agent asked for a picture while it was watching (on-demand capture).
    // The document does not have to implement anything for this: the runtime
    // takes the shot itself and answers with the request id it was given, so
    // the host can hand the picture back to whoever asked.
    if (data.kind === 'capture-request') {
      var wanted = data.payload && data.payload.request_id ? String(data.payload.request_id).slice(0, 64) : '';
      var shot = takeScreenshot();
      shot.request_id = wanted;
      post('capture', shot);
      return;
    }    deliver(data.kind, data.payload);
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { post('ready', { title: document.title }); });
  } else {
    post('ready', { title: document.title });
  }
})();`;
