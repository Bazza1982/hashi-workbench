'use strict';
// The embedded browser controller publishes its real window, PIN-lock, tab and
// Agent-takeover state. The desktop projection copies those fields verbatim:
// the Settings page must never guess whether an Agent can take over a tab, and
// "the window is open" is not the same thing as "the browser is unlocked".
function browserSnapshotState(state, bridgeStatus) {
  return {
    windowOpen: state?.browser_open === true,
    locked: state?.locked === true,
    tabCount: Number.isSafeInteger(state?.tab_count) ? state.tab_count : 0,
    agentControlActive: state?.agent_control_active === true,
    // The bridge starts and stops by itself when the first information source
    // is saved or the last one is removed, and that leaves the window, PIN lock,
    // tab and takeover fields untouched. Its live running flag belongs to the
    // projection, or a page watching Settings is never told the bridge changed.
    bridgeRunning: bridgeStatus?.running === true,
  };
}

module.exports = { browserSnapshotState };