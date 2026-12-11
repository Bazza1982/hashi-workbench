"use strict";

const target = process.argv[2];
if (!target) throw new Error("DevTools websocket URL is required");
const requestedLayout = String(process.argv[3] || "").trim();
const resourceProbeTarget = String(process.argv[4] || "").trim();
const probePanelReorder = process.argv.includes("--probe-panel-reorder");

const socket = new WebSocket(target);
const pending = new Map();
const events = [];
let sequence = 0;

function logDiagnostic(event, details = {}) {
  process.stderr.write(`${JSON.stringify({
    mode: "renderer_display_check",
    check_only: true,
    event,
    ...details,
  })}\n`);
}

function countEvents(method) {
  return events.filter((event) => event.method === method).length;
}

function relevantEvent(event) {
  if (event.method === "Runtime.exceptionThrown") {
    const detail = event.params?.exceptionDetails || {};
    return {
      method: event.method,
      text: String(detail.text || "").slice(0, 240),
      url: String(detail.url || "").slice(0, 500),
      description: String(detail.exception?.description || "").slice(0, 800),
    };
  }
  if (event.method === "Log.entryAdded" && ["error", "warning"].includes(event.params?.entry?.level)) {
    const entry = event.params.entry;
    return {
      method: event.method,
      level: entry.level,
      text: String(entry.text || "").slice(0, 240),
      url: String(entry.url || "").slice(0, 500),
    };
  }
  if (event.method === "Network.loadingFailed") {
    return {
      method: event.method,
      error: String(event.params?.errorText || "").slice(0, 240),
      canceled: Boolean(event.params?.canceled),
    };
  }
  if (event.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(event.params?.type)) {
    return { method: event.method, type: event.params.type };
  }
  return null;
}

function send(method, params = {}) {
  sequence += 1;
  const id = sequence;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP command timed out: ${method}`));
    }, 10000);
    pending.set(id, {
      resolve(value) {
        clearTimeout(timeout);
        resolve(value);
      },
      reject(error) {
        clearTimeout(timeout);
        reject(error);
      },
    });
  });
}

async function inspectPanelReorder() {
  logDiagnostic("panel_reorder.inspect_started");
  const original = await send("Runtime.evaluate", {
    returnByValue: true,
    expression: `(() => {
      const panels = [...document.querySelectorAll('.sortable-wrapper')];
      const handles = panels.map((panel) => panel.querySelector('.drag-handle'));
      const label = (panel) => String(panel.dataset.agentId || '').slice(0, 160);
      return {
        order: panels.map(label),
        storedOrder: localStorage.getItem('workbench-order'),
        handles: handles.map((handle) => {
          const rect = handle?.getBoundingClientRect();
          return rect ? {
            x: rect.left + (rect.width / 2),
            y: rect.top + (rect.height / 2),
            width: rect.width,
            height: rect.height,
          } : null;
        }),
      };
    })()`,
  });
  const before = original.result?.value || {};
  const [source, target] = before.handles || [];
  if (!source || !target || before.order?.length < 2) {
    return { ok: false, reason: "two_visible_drag_handles_required", before };
  }

  logDiagnostic("panel_reorder.input_started", {
    panel_count: before.order.length,
    mouse_move_count: 1,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: source.x,
    y: source.y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  // Exercise the sparse/coalesced movement sequence produced by native
  // Windows input. One delivered move must be sufficient to change targets.
  await send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: target.x,
    y: target.y,
    button: "left",
    buttons: 1,
  });
  await new Promise((resolve) => setTimeout(resolve, 120));
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: target.x,
    y: target.y,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
  await new Promise((resolve) => setTimeout(resolve, 750));

  logDiagnostic("panel_reorder.input_completed");
  const inspected = await send("Runtime.evaluate", {
    returnByValue: true,
    expression: `(() => ({
      order: [...document.querySelectorAll('.sortable-wrapper')]
        .map((panel) => String(panel.dataset.agentId || '').slice(0, 160)),
      storedOrder: localStorage.getItem('workbench-order'),
      draggingCount: document.querySelectorAll('.sortable-wrapper.dragging').length,
    }))()`,
  });
  const after = inspected.result?.value || {};
  const reordered = before.order.length === after.order?.length
    && before.order.some((value, index) => value !== after.order[index]);

  await send("Runtime.evaluate", {
    expression: before.storedOrder === null
      ? "localStorage.removeItem('workbench-order')"
      : `localStorage.setItem('workbench-order', ${JSON.stringify(before.storedOrder)})`,
  });
  await send("Page.reload", { ignoreCache: false });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  logDiagnostic("panel_reorder.restored", { reordered });
  return { ok: reordered, before, after, restored: true };
}

socket.addEventListener("message", (message) => {
  const payload = JSON.parse(String(message.data));
  if (payload.id) {
    const waiter = pending.get(payload.id);
    if (!waiter) return;
    pending.delete(payload.id);
    if (payload.error) waiter.reject(new Error(payload.error.message));
    else waiter.resolve(payload.result || {});
    return;
  }
  if ([
    "Runtime.exceptionThrown",
    "Runtime.consoleAPICalled",
    "Log.entryAdded",
    "Network.loadingFailed",
  ].includes(payload.method)) {
    events.push({ method: payload.method, params: payload.params });
  }
});

async function main() {
  let resourceProbe = null;
  let panelReorder = null;
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  logDiagnostic("connected", {
    requested_layout: requestedLayout || null,
    panel_reorder_probe: probePanelReorder,
  });
  await Promise.all([
    send("Runtime.enable"),
    send("Log.enable"),
    send("Page.enable"),
    send("Network.enable"),
  ]);
  await send("Page.reload", { ignoreCache: true });
  await new Promise((resolve) => setTimeout(resolve, 5000));
  if (requestedLayout) {
    await send("Runtime.evaluate", {
      awaitPromise: true,
      expression: `(() => {
        const select = document.querySelector('#layout-select');
        if (!select) throw new Error('layout selector missing');
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(select, ${JSON.stringify(requestedLayout)});
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`,
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await send("Page.bringToFront");
  }
  if (requestedLayout === "canvas") {
    await send("Runtime.evaluate", {
      expression: `(() => {
        const button = document.querySelector('.canvas-toolbar button[aria-expanded]');
        if (!button) throw new Error('Canvas shelf control missing');
        if (button.getAttribute('aria-expanded') !== 'true') button.click();
      })()`,
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (resourceProbeTarget) {
    const probe = await send("Runtime.evaluate", {
      awaitPromise: true,
      returnByValue: true,
      expression: `window.hashiWorkbench.openChatResource({ target: ${JSON.stringify(resourceProbeTarget)} })`,
    });
    resourceProbe = probe.result?.value || null;
  }
  if (probePanelReorder) {
    panelReorder = await inspectPanelReorder();
  }
  const evaluated = await send("Runtime.evaluate", {
    awaitPromise: true,
    returnByValue: true,
    expression: `(() => {
      const root = document.querySelector('#root');
      const overlay = document.querySelector('vite-error-overlay');
      const style = getComputedStyle(document.documentElement);
      return {
        readyState: document.readyState,
        title: document.title,
        url: location.href,
        rootExists: Boolean(root),
        rootChildCount: root?.children?.length || 0,
        overlayText: String(overlay?.shadowRoot?.textContent || overlay?.textContent || '').slice(0, 800),
        background: style.backgroundColor,
        preloadBridge: typeof window.hashiWorkbench,
        scripts: Array.from(document.scripts).map((item) => item.src || 'inline'),
        layout: document.querySelector('#layout-select')?.value || '',
        panelCount: document.querySelectorAll('.panel').length,
        composerCount: document.querySelectorAll('.panel textarea').length,
        sendButtonCount: document.querySelectorAll('.panel button.send').length,
        canvasLayoutCount: document.querySelectorAll('.canvas-layout').length,
        canvasSurfaceCount: document.querySelectorAll('.canvas-surface .react-flow').length,
        canvasNodeCount: document.querySelectorAll('.canvas-surface .react-flow__node').length,
        canvasToolbarButtonCount: document.querySelectorAll('.canvas-toolbar button').length,
        canvasOutlineIconCount: document.querySelectorAll('.canvas-layout svg').length,
        canvasShelfCount: document.querySelectorAll('.canvas-shelf').length,
        kasumiCreateButtonCount: document.querySelectorAll('.canvas-artefact-create button').length,
        kasumiEditorFrameCount: document.querySelectorAll('.canvas-kasumi-frame').length,
        halPanelCount: document.querySelectorAll('[data-testid="canvas-hal-panel"]').length,
        dragHandleLabels: Array.from(document.querySelectorAll('.drag-handle'))
          .map((item) => String(item.getAttribute('aria-label') || '').slice(0, 240)),
        effortLabels: Array.from(document.querySelectorAll('.effort-buttons button'))
          .map((item) => String(item.textContent || '').trim().slice(0, 80)),
        tickerAnimationDuration: getComputedStyle(document.querySelector('.ticker-track')).animationDuration,
        laidOutComposerCount: Array.from(document.querySelectorAll('.panel textarea')).filter((item) => {
          const box = item.getBoundingClientRect();
          return box.width > 0 && box.height > 0;
        }).length,
      };
    })()`,
  });
  const page = evaluated.result?.value || {};
  const failures = [];
  if (page.readyState !== "complete") failures.push("document_not_complete");
  if (!page.rootExists || page.rootChildCount < 1) failures.push("react_root_empty");
  if (page.overlayText) failures.push("vite_error_overlay_present");
  if (page.preloadBridge !== "object") failures.push("preload_bridge_missing");
  if (requestedLayout && page.layout !== requestedLayout) failures.push("layout_not_applied");
  if (requestedLayout === "workspace") {
    if (page.composerCount !== page.panelCount) failures.push("composer_count_mismatch");
    if (page.sendButtonCount !== page.panelCount) failures.push("send_button_count_mismatch");
    if (page.laidOutComposerCount !== page.composerCount) failures.push("composer_not_laid_out");
  }
  if (requestedLayout === "canvas") {
    if (page.canvasLayoutCount !== 1) failures.push("canvas_layout_missing");
    if (page.canvasSurfaceCount !== 1) failures.push("canvas_surface_missing");
    if (page.canvasToolbarButtonCount < 1) failures.push("canvas_toolbar_missing");
    if (page.canvasOutlineIconCount < 1) failures.push("canvas_outline_icons_missing");
    if (page.canvasShelfCount !== 1) failures.push("canvas_shelf_missing");
    // Kasumi retired from Canvas: no create controls and no editor frames may
    // remain mounted. HAL panel renders only when a HAL node is selected.
    if (page.kasumiCreateButtonCount !== 0) failures.push("kasumi_create_controls_still_mounted");
    if (page.kasumiEditorFrameCount !== 0) failures.push("kasumi_editor_still_mounted");
    if (page.halPanelCount > 1) failures.push("multiple_hal_panels_mounted");
  }
  if (countEvents("Runtime.exceptionThrown") > 0) failures.push("runtime_exception");
  if (resourceProbeTarget && (!resourceProbe || typeof resourceProbe.ok !== "boolean")) {
    failures.push("resource_probe_no_result");
  }
  if (probePanelReorder && !panelReorder?.ok) failures.push("panel_reorder_failed");

  const result = {
    schema_version: 1,
    mode: "renderer_display_check",
    check_only: true,
    ok: failures.length === 0,
    requested_layout: requestedLayout || null,
    resource_probe_enabled: Boolean(resourceProbeTarget),
    panel_reorder_probe_enabled: probePanelReorder,
    page,
    resource_probe: resourceProbe,
    panel_reorder: panelReorder,
    event_counts: {
      runtime_exceptions: countEvents("Runtime.exceptionThrown"),
      console: countEvents("Runtime.consoleAPICalled"),
      log_entries: countEvents("Log.entryAdded"),
      network_failures: countEvents("Network.loadingFailed"),
    },
    relevant_events: events.map(relevantEvent).filter(Boolean),
    failures,
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  logDiagnostic("completed", { ok: result.ok, failure_count: failures.length });
  if (!result.ok) process.exitCode = 1;
}

main()
  .then(() => socket.close())
  .catch((error) => {
    process.stderr.write(`${error.stack || error}\n`);
    process.exitCode = 1;
    socket.close();
  });
