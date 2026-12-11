// Real stylesheets + the real placement module, in a real browser.
// The markup mirrors what AgentRegistry.jsx renders inside the control panel
// drawer (hint, toolbar, then agent cards with the full "Manage" menu); every
// number asserted by the test is measured, never assumed.
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/patterns/experience-feedback.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/features/control-panel/control-panel.css';
import '../../src/design-system/patterns/agent-registry.css';
import '../../src/features/user-profile/user-profile.css';
import * as placement from '../../src/features/agent-registry/managedMenuPlacement.js';

const AGENT_IDS = ['alpha', 'omega'];

function agentCard(id) {
  const card = document.createElement('div');
  card.className = 'agent-selector';
  card.dataset.agentId = id;
  card.innerHTML = `
    <span class="identity-avatar" aria-hidden="true"></span>
    <div class="agent-registry-identity"><span class="agent-identity-name">${id}</span></div>
    <span class="agent-registry-state"><span class="status-dot green"></span></span>
    <div class="agent-actions">
      <button type="button" class="agent-actions-trigger" aria-expanded="false">Manage</button>
    </div>`;
  return card;
}

// Same rows, classes and order as the drawer's "Manage" menu.
function menuMarkup() {
  const menu = document.createElement('div');
  menu.className = 'agent-actions-menu';
  menu.innerHTML = `
    <button type="button" class="agent-toggle-btn activate">Activate</button>
    <button type="button" class="agent-avatar-btn">Avatar management</button>
    <button type="button" class="agent-telegram-btn">Telegram setup</button>
    <span class="agent-actions-divider" role="separator"></span>
    <span class="agent-actions-section-label">Advanced actions</span>
    <button type="button" class="agent-telegram-btn">Agent document</button>
    <button type="button" class="agent-delete-btn">Delete agent</button>`;
  return menu;
}

function build() {
  const app = document.createElement('div');
  app.className = 'app is-wide theme-bright';
  app.innerHTML = `<header class="workbench-header" style="flex:0 0 91px;height:91px"><h1>Workbench</h1></header>`;
  const screen = document.createElement('div');
  screen.className = 'workbench-screen';
  screen.innerHTML = `
    <div class="probe" style="background:var(--ui-surface-card);width:1px;height:1px"></div>
    <div class="user-profile-card" id="profile-card"><h2>Profile</h2></div>`;
  const backdrop = document.createElement('div');
  backdrop.className = 'control-panel-drawer-backdrop';
  backdrop.innerHTML = `
    <div class="control-panel-drawer">
      <div class="control-panel-drawer-heading"><h2>Manage Agents</h2></div>
      <div class="control-panel-drawer-body">
        <p class="control-panel-drawer-hint">Agents on this connection</p>
        <div class="agent-registry-toolbar"><h3 class="agent-registry-heading">Agents</h3></div>
        <div class="agent-registry is-drawer"></div>
      </div>
    </div>`;
  const body = backdrop.querySelector('.control-panel-drawer-body');
  const registry = backdrop.querySelector('.agent-registry');
  for (const id of AGENT_IDS) registry.append(agentCard(id));
  screen.append(backdrop);
  app.append(screen);
  document.getElementById('root').append(app);
  return { app, screen, backdrop, body, registry };
}

const dom = build();
const state = { openAgent: null, placement: 'below', maxHeight: null };

function lastCard() {
  return dom.registry.querySelector('.agent-selector:last-of-type');
}

function measure() {
  const card = lastCard();
  const args = {
    cardRect: card.getBoundingClientRect(),
    scrollerRect: placement.scrollContainerRect(card),
    viewportHeight: window.innerHeight,
    viewportTop: 0,
  };
  // resolveManagedMenuFit is the clamped policy; while the module only chooses
  // a direction, `maxHeight` stays null — the exact state the review measured.
  return typeof placement.resolveManagedMenuFit === 'function'
    ? placement.resolveManagedMenuFit(args)
    : { placement: placement.resolveManagedMenuPlacement(args), maxHeight: null };
}

function applyMenu() {
  const card = lastCard();
  const actions = card.querySelector('.agent-actions');
  const existing = actions.querySelector('.agent-actions-menu');
  if (existing) existing.remove();
  actions.querySelector('.agent-actions-trigger').setAttribute('aria-expanded', 'false');
  if (!state.openAgent) return;
  const fit = measure();
  state.placement = fit.placement;
  state.maxHeight = fit.maxHeight ?? null;
  const menu = menuMarkup();
  menu.classList.add('is-' + fit.placement);
  if (state.maxHeight) {
    menu.classList.add('is-clamped');
    menu.style.maxHeight = state.maxHeight + 'px';
  }
  actions.append(menu);
  actions.querySelector('.agent-actions-trigger').setAttribute('aria-expanded', 'true');
}

function rect(el) {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height };
}

function snapshot() {
  const bodyRect = dom.body.getBoundingClientRect();
  const menu = dom.registry.querySelector('.agent-actions-menu');
  const band = { top: Math.max(0, bodyRect.top), bottom: Math.min(window.innerHeight, bodyRect.bottom) };
  const buttons = menu ? Array.from(menu.querySelectorAll('button')).map(rect) : [];
  return {
    viewport: { width: window.innerWidth, height: window.innerHeight },
    band,
    body: { ...rect(dom.body), scrollTop: dom.body.scrollTop, scrollHeight: dom.body.scrollHeight, clientHeight: dom.body.clientHeight },
    card: rect(lastCard()),
    backdrop: rect(dom.backdrop),
    screenTransform: getComputedStyle(dom.screen).transform,
    appTransform: getComputedStyle(dom.app).transform,
    menu: rect(menu),
    menuPlacement: state.placement,
    menuMaxHeight: state.maxHeight,
    buttons,
    lastButton: buttons.length ? buttons[buttons.length - 1] : null,
    topElementAtTopEdge: (document.elementFromPoint(20, 4) || {}).className || null,
  };
}

window.harness = {
  /** Scroll so the last agent card sits in the middle of the visible band. */
  centerLastCard() {
    const card = lastCard();
    const bodyRect = dom.body.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const wanted = bodyRect.top + (bodyRect.height - cardRect.height) / 2;
    dom.body.scrollTop += cardRect.top - wanted;
    return snapshot();
  },
  /** Bring each action into view inside the menu and report where it lands. */
  revealActions() {
    const menu = dom.registry.querySelector('.agent-actions-menu');
    if (!menu) return [];
    const bodyRect = dom.body.getBoundingClientRect();
    const band = { top: Math.max(0, bodyRect.top), bottom: Math.min(window.innerHeight, bodyRect.bottom) };
    return Array.from(menu.querySelectorAll('button')).map(button => {
      button.scrollIntoView({ block: 'nearest' });
      const r = button.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, band, text: button.textContent };
    });
  },
  openLastMenu() { state.openAgent = AGENT_IDS[AGENT_IDS.length - 1]; applyMenu(); return snapshot(); },
  closeMenu() { state.openAgent = null; applyMenu(); return snapshot(); },
  setTheme(theme) { dom.app.className = 'app is-wide theme-' + theme; return snapshot(); },
  snapshot,
  themeProbe() {
    const probe = document.querySelector('.probe');
    const card = document.getElementById('profile-card');
    return {
      appClass: dom.app.className,
      probeBackground: getComputedStyle(probe).backgroundColor,
      profileBackground: getComputedStyle(card).backgroundColor,
    };
  },
};

window.harnessReady = true;
