// Browser settings page status. The page reports what the desktop host says
// about the built-in browser and its Agent bridge; it must never paint a
// blanket "temporarily unavailable" over a browser that is ready, and it must
// never promise takeover while the browser is still PIN-locked or has no tab.
export const BROWSER_PAGE_STATUS = Object.freeze({
  UNAVAILABLE: 'workbench_unavailable',
  WINDOW_READY: 'workbench_device_ready',
  WINDOW_NOT_OPEN: 'workbench_browser_not_open',
  AGENT_NOT_OPEN: 'workbench_browser_agent_not_open',
  AGENT_NEEDS_WORKER: 'workbench_browser_agent_needs_worker',
  AGENT_LOCKED: 'workbench_browser_agent_locked',
  AGENT_NO_TABS: 'workbench_browser_agent_no_tabs',
  AGENT_READY: 'workbench_browser_agent_ready',
  AGENT_ACTIVE: 'workbench_browser_agent_active',
});

// The bridge starts on the first Agent takeover; "running" only means one has
// actually happened, which is what separates a ready browser from a busy one.
export const BROWSER_BRIDGE_STATUS = Object.freeze({
  ON_DEMAND: 'workbench_browser_bridge_on_demand',
  RUNNING: 'workbench_browser_bridge_running',
});

// `action` is the single next step for the person reading the page:
// 'configure-worker' | 'open-browser' | ''.
export function browserPageStatus(desktop) {
  const browser = desktop?.browser || {};
  const available = browser.available === true;
  const opened = available && browser.opened === true;
  const workerConfigured = browser.agentControlConfigured === true;
  // Unknown is not the same as locked: an unreported PIN state must not turn a
  // usable browser into a locked one (the host reports null before it knows).
  const locked = browser.locked === true;
  const tabCount = Number.isSafeInteger(browser.tabCount) ? browser.tabCount : null;

  let agentStatus = BROWSER_PAGE_STATUS.UNAVAILABLE;
  let action = '';
  let detail = '';
  if (available && !workerConfigured) {
    // Agent takeover runs through the local browser Worker, so a missing Worker
    // blocks it whether or not the browser window is open yet.
    agentStatus = BROWSER_PAGE_STATUS.AGENT_NEEDS_WORKER;
    action = 'configure-worker';
    detail = String(desktop?.worker?.validationReason || '');
  } else if (available && !opened) {
    agentStatus = BROWSER_PAGE_STATUS.AGENT_NOT_OPEN;
    action = 'open-browser';
  } else if (available && locked) {
    // An open window still shows the PIN screen: no Agent can reach a tab yet.
    agentStatus = BROWSER_PAGE_STATUS.AGENT_LOCKED;
  } else if (available && tabCount === 0) {
    agentStatus = BROWSER_PAGE_STATUS.AGENT_NO_TABS;
  } else if (available && browser.agentControlActive === true) {
    agentStatus = BROWSER_PAGE_STATUS.AGENT_ACTIVE;
  } else if (available) {
    agentStatus = BROWSER_PAGE_STATUS.AGENT_READY;
  }

  return {
    available,
    opened,
    locked,
    windowStatus: !available
      ? BROWSER_PAGE_STATUS.UNAVAILABLE
      : opened
        ? BROWSER_PAGE_STATUS.WINDOW_READY
        : BROWSER_PAGE_STATUS.WINDOW_NOT_OPEN,
    agentStatus,
    // A published descriptor is not proof the bridge is serving requests:
    // stopping the bridge rewrites it with `enabled:false` and the host still
    // publishes that copy, so only the server's own running flag may say
    // "running". Anything else is the normal on-demand state.
    bridgeStatus: browser.bridgeRunning === true
      ? BROWSER_BRIDGE_STATUS.RUNNING
      : BROWSER_BRIDGE_STATUS.ON_DEMAND,
    action,
    detail,
  };
}