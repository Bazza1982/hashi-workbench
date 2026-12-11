"use strict";

const api = window.WorkbenchBrowser.v1;
const pinValidation = window.WorkbenchBrowserPinValidation;
const elements = {
  chrome: document.getElementById("browser-chrome"),
  tabStrip: document.getElementById("browser-tab-strip"),
  menuButton: document.getElementById("browser-menu-button"),
  overflowMenu: document.getElementById("browser-overflow-menu"),
  overflowScrim: document.getElementById("browser-overflow-scrim"),
  overflowSnapshot: document.getElementById("browser-overflow-snapshot"),
  moreTools: document.getElementById("browser-more-tools"),
  moreToolsLabel: document.getElementById("browser-more-tools-label"),
  moreToolsGroup: document.getElementById("browser-more-tools-group"),
  agentMenuSep: document.querySelector(".browser-menu-agent-sep"),
  gate: document.getElementById("browser-gate"),
  setupForm: document.getElementById("browser-setup-form"),
  unlockForm: document.getElementById("browser-unlock-form"),
  newPin: document.getElementById("browser-pin-new"),
  confirmPin: document.getElementById("browser-pin-confirm"),
  pin: document.getElementById("browser-pin"),
  message: document.getElementById("browser-gate-message"),
  addressForm: document.getElementById("browser-address-form"),
  address: document.getElementById("browser-address"),
  addressSecurity: document.getElementById("browser-address-security"),
  back: document.getElementById("browser-back"),
  forward: document.getElementById("browser-forward"),
  reload: document.getElementById("browser-reload"),
  newTab: document.getElementById("browser-new-tab"),
  menuNewTab: document.getElementById("browser-menu-new-tab"),
  menuNewTabLabel: document.getElementById("browser-menu-new-tab-label"),
  newPrivateTab: document.getElementById("browser-new-private-tab"),
  reopenClosedTab: document.getElementById("browser-reopen-closed-tab"),
  reopenClosedTabLabel: document.getElementById("browser-reopen-closed-tab-label"),
  zoomLabel: document.getElementById("browser-zoom-label"),
  zoomOut: document.getElementById("browser-zoom-out"),
  zoomReset: document.getElementById("browser-zoom-reset"),
  zoomIn: document.getElementById("browser-zoom-in"),
  findToggle: document.getElementById("browser-find-toggle"),
  findToggleLabel: document.getElementById("browser-find-toggle-label"),
  findBar: document.getElementById("browser-find-bar"),
  findInput: document.getElementById("browser-find-input"),
  findCount: document.getElementById("browser-find-count"),
  findPrev: document.getElementById("browser-find-prev"),
  findNext: document.getElementById("browser-find-next"),
  findClose: document.getElementById("browser-find-close"),
  downloadShelf: document.getElementById("browser-download-shelf"),
  downloadShelfList: document.getElementById("browser-download-shelf-list"),
  downloadShelfOpen: document.getElementById("browser-download-shelf-open"),
  downloadShelfOpenLabel: document.getElementById("browser-download-shelf-open-label"),
  downloadsButton: document.getElementById("browser-downloads"),
  downloadsLabel: document.getElementById("browser-downloads-label"),
  downloadsPanel: document.getElementById("browser-downloads-panel"),
  downloadsTitle: document.getElementById("browser-downloads-title"),
  downloadsClose: document.getElementById("browser-downloads-close"),
  downloadsCloseLabel: document.getElementById("browser-downloads-close-label"),
  downloadsClear: document.getElementById("browser-downloads-clear"),
  downloadsClearLabel: document.getElementById("browser-downloads-clear-label"),
  downloadsList: document.getElementById("browser-downloads-list"),
  downloadsEmpty: document.getElementById("browser-downloads-empty"),
  permissionsButton: document.getElementById("browser-permissions"),
  permissionsLabel: document.getElementById("browser-permissions-label"),
  permissionsPanel: document.getElementById("browser-permissions-panel"),
  permissionsTitle: document.getElementById("browser-permissions-title"),
  permissionsClose: document.getElementById("browser-permissions-close"),
  permissionsCloseLabel: document.getElementById("browser-permissions-close-label"),
  permissionsClearAll: document.getElementById("browser-permissions-clear-all"),
  permissionsClearAllLabel: document.getElementById("browser-permissions-clear-all-label"),
  permissionsDenials: document.getElementById("browser-permissions-denials"),
  permissionsList: document.getElementById("browser-permissions-list"),
  permissionsEmpty: document.getElementById("browser-permissions-empty"),
  permissionsRecentTitle: document.getElementById("browser-permissions-recent-title"),
  permissionsOriginsTitle: document.getElementById("browser-permissions-origins-title"),
  passwordsButton: document.getElementById("browser-passwords"),
  auditButton: document.getElementById("browser-audit"),
  auditPanel: document.getElementById("browser-audit-panel"),
  auditList: document.getElementById("browser-audit-list"),
  auditEmpty: document.getElementById("browser-audit-empty"),
  auditClose: document.getElementById("browser-audit-close"),
  auditClear: document.getElementById("browser-audit-clear"),
  policyButton: document.getElementById("browser-policy"),
  policyPanel: document.getElementById("browser-policy-panel"),
  policyClose: document.getElementById("browser-policy-close"),
  policyModeOpen: document.getElementById("browser-policy-mode-open"),
  policyModeAllowlist: document.getElementById("browser-policy-mode-allowlist"),
  policyHost: document.getElementById("browser-policy-host"),
  policyAddDeny: document.getElementById("browser-policy-add-deny"),
  policyAddAllow: document.getElementById("browser-policy-add-allow"),
  policyDenyList: document.getElementById("browser-policy-deny-list"),
  policyAllowList: document.getElementById("browser-policy-allow-list"),
  pageSummaryButton: document.getElementById("browser-page-summary"),
  exportPdfButton: document.getElementById("browser-export-pdf"),
  handoffButton: document.getElementById("browser-handoff"),
  handoffLabel: document.getElementById("browser-handoff-label"),
  menuHandoffButton: document.getElementById("browser-menu-handoff"),
  menuHandoffLabel: document.getElementById("browser-menu-handoff-label"),
  handoffPanel: document.getElementById("browser-handoff-panel"),
  handoffClose: document.getElementById("browser-handoff-close"),
  handoffForm: document.getElementById("browser-handoff-form"),
  handoffAgent: document.getElementById("browser-handoff-agent"),
  handoffTask: document.getElementById("browser-handoff-task"),
  handoffConfirmImpact: document.getElementById("browser-handoff-confirm-impact"),
  handoffStart: document.getElementById("browser-handoff-start"),
  handoffPageTitle: document.getElementById("browser-handoff-page-title"),
  handoffPageUrl: document.getElementById("browser-handoff-page-url"),
  handoffActive: document.getElementById("browser-handoff-active"),
  handoffActiveTitle: document.getElementById("browser-handoff-active-title"),
  handoffActiveDetail: document.getElementById("browser-handoff-active-detail"),
  handoffPause: document.getElementById("browser-handoff-pause"),
  handoffStop: document.getElementById("browser-handoff-stop"),
  handoffApproval: document.getElementById("browser-handoff-approval"),
  handoffApprovalTitle: document.getElementById("browser-handoff-approval-title"),
  handoffApprovalText: document.getElementById("browser-handoff-approval-text"),
  handoffApprove: document.getElementById("browser-handoff-approve"),
  handoffDeny: document.getElementById("browser-handoff-deny"),
  sourcesButton: document.getElementById("browser-sources"),
  sourcesIcon: document.getElementById("browser-sources-icon"),
  sourcesLabel: document.getElementById("browser-sources-label"),
  menuSourcesButton: document.getElementById("browser-menu-sources"),
  menuSourcesIcon: document.getElementById("browser-menu-sources-icon"),
  menuSourcesLabel: document.getElementById("browser-menu-sources-label"),
  sourcesPanel: document.getElementById("browser-sources-panel"),
  sourcesClose: document.getElementById("browser-sources-close"),
  sourcesPrivateNote: document.getElementById("browser-sources-private-note"),
  sourceForm: document.getElementById("browser-source-form"),
  sourceId: document.getElementById("browser-source-id"),
  sourceName: document.getElementById("browser-source-name"),
  sourceAlias: document.getElementById("browser-source-alias"),
  sourceInstructions: document.getElementById("browser-source-instructions"),
  sourceFreshness: document.getElementById("browser-source-freshness"),
  sourceAgent: document.getElementById("browser-source-agent"),
  sourceRefresh: document.getElementById("browser-source-refresh"),
  sourceNavigation: document.getElementById("browser-source-navigation"),
  sourceSave: document.getElementById("browser-source-save"),
  sourcesList: document.getElementById("browser-sources-list"),
  sourcesEmpty: document.getElementById("browser-sources-empty"),
  takeoverButton: document.getElementById("browser-takeover"),
  takeoverSeparator: document.getElementById("browser-takeover-separator"),
  occupancyBanner: document.getElementById("browser-agent-occupancy"),
  occupancyText: document.getElementById("browser-agent-occupancy-text"),
  occupancyPause: document.getElementById("browser-occupancy-pause"),
  occupancyTakeover: document.getElementById("browser-occupancy-takeover"),
  occupancyStop: document.getElementById("browser-occupancy-stop"),
  passwordsPanel: document.getElementById("browser-passwords-panel"),
  passwordsList: document.getElementById("browser-passwords-list"),
  passwordsEmpty: document.getElementById("browser-passwords-empty"),
  passwordsNote: document.getElementById("browser-passwords-note"),
  passwordUsername: document.getElementById("browser-password-username"),
  passwordSecret: document.getElementById("browser-password-secret"),
  passwordGenerate: document.getElementById("browser-password-generate"),
  passwordSave: document.getElementById("browser-password-save"),
  passwordExport: document.getElementById("browser-password-export"),
  vaultFillButton: document.getElementById("browser-vault-fill"),
  vaultApproval: document.getElementById("browser-vault-approval"),
  vaultApprovalText: document.getElementById("browser-vault-approval-text"),
  vaultApprove: document.getElementById("browser-vault-approve"),
  vaultDeny: document.getElementById("browser-vault-deny"),
  star: document.getElementById("browser-star"),
  feedback: document.getElementById("browser-feedback"),
  bookmarksButton: document.getElementById("browser-bookmarks"),
  bookmarksLabel: document.getElementById("browser-bookmarks-label"),
  bookmarkBar: document.getElementById("browser-bookmark-bar"),
  bookmarksPanel: document.getElementById("browser-bookmarks-panel"),
  bookmarksTitle: document.getElementById("browser-bookmarks-title"),
  bookmarksClose: document.getElementById("browser-bookmarks-close"),
  bookmarksCloseLabel: document.getElementById("browser-bookmarks-close-label"),
  bookmarksSearch: document.getElementById("browser-bookmarks-search"),
  bookmarksSearchLabel: document.getElementById("browser-bookmarks-search-label"),
  bookmarksFolder: document.getElementById("browser-bookmarks-folder"),
  bookmarksFolderLabel: document.getElementById("browser-bookmarks-folder-label"),
  bookmarksNewFolder: document.getElementById("browser-bookmarks-new-folder"),
  bookmarksNewFolderLabel: document.getElementById("browser-bookmarks-new-folder-label"),
  bookmarksToggleBar: document.getElementById("browser-bookmarks-toggle-bar"),
  bookmarksToggleBarLabel: document.getElementById("browser-bookmarks-toggle-bar-label"),
  bookmarksExport: document.getElementById("browser-bookmarks-export"),
  bookmarksExportLabel: document.getElementById("browser-bookmarks-export-label"),
  bookmarksImport: document.getElementById("browser-bookmarks-import"),
  bookmarksImportLabel: document.getElementById("browser-bookmarks-import-label"),
  bookmarksImportFile: document.getElementById("browser-bookmarks-import-file"),
  bookmarksList: document.getElementById("browser-bookmarks-list"),
  bookmarksEmpty: document.getElementById("browser-bookmarks-empty"),
  bookmarkEditor: document.getElementById("browser-bookmark-editor"),
  bookmarkEditorTitle: document.getElementById("browser-bookmark-editor-title"),
  bookmarkName: document.getElementById("browser-bookmark-name"),
  bookmarkNameLabel: document.getElementById("browser-bookmark-name-label"),
  bookmarkLocationField: document.getElementById("browser-bookmark-location-field"),
  bookmarkLocation: document.getElementById("browser-bookmark-location"),
  bookmarkLocationLabel: document.getElementById("browser-bookmark-location-label"),
  bookmarkUrlField: document.getElementById("browser-bookmark-url-field"),
  bookmarkUrl: document.getElementById("browser-bookmark-url"),
  bookmarkUrlLabel: document.getElementById("browser-bookmark-url-label"),
  bookmarkSave: document.getElementById("browser-bookmark-save"),
  bookmarkSaveLabel: document.getElementById("browser-bookmark-save-label"),
  bookmarkCancel: document.getElementById("browser-bookmark-cancel"),
  bookmarkCancelLabel: document.getElementById("browser-bookmark-cancel-label"),
  omniboxList: document.getElementById("browser-omnibox-list"),
  historyButton: document.getElementById("browser-history"),
  historyLabel: document.getElementById("browser-history-label"),
  historyPanel: document.getElementById("browser-history-panel"),
  historyTitle: document.getElementById("browser-history-title"),
  historyClose: document.getElementById("browser-history-close"),
  historyCloseLabel: document.getElementById("browser-history-close-label"),
  historySearch: document.getElementById("browser-history-search"),
  historySearchLabel: document.getElementById("browser-history-search-label"),
  historyClear: document.getElementById("browser-history-clear"),
  historyClearLabel: document.getElementById("browser-history-clear-label"),
  historyList: document.getElementById("browser-history-list"),
  historyClosedList: document.getElementById("browser-history-closed-list"),
  historyClosedTitle: document.getElementById("browser-history-closed-title"),
  historyEmpty: document.getElementById("browser-history-empty"),
  summaryPanel: document.getElementById("browser-summary-panel"),
  summaryTitle: document.getElementById("browser-summary-title"),
  summaryClose: document.getElementById("browser-summary-close"),
  summaryCloseLabel: document.getElementById("browser-summary-close-label"),
  summaryCopy: document.getElementById("browser-summary-copy"),
  summaryCopyLabel: document.getElementById("browser-summary-copy-label"),
  summaryContent: document.getElementById("browser-summary-content"),
  summaryPageTitle: document.getElementById("browser-summary-page-title"),
  summaryUrl: document.getElementById("browser-summary-url"),
  summaryDetails: document.getElementById("browser-summary-details"),
  summaryHeadingsSection: document.getElementById("browser-summary-headings-section"),
  summaryHeadingsTitle: document.getElementById("browser-summary-headings-title"),
  summaryHeadings: document.getElementById("browser-summary-headings"),
  summaryExcerptSection: document.getElementById("browser-summary-excerpt-section"),
  summaryExcerptTitle: document.getElementById("browser-summary-excerpt-title"),
  summaryExcerpt: document.getElementById("browser-summary-excerpt"),
  summaryEmpty: document.getElementById("browser-summary-empty"),
  lock: document.getElementById("browser-lock"),
  reset: document.getElementById("browser-reset"),
  pageStatus: document.getElementById("browser-page-status"),
  agentRow: document.getElementById("browser-agent-control-row"),
  agentToggle: document.getElementById("browser-agent-control"),
  agentState: document.getElementById("browser-agent-state"),
};

let currentState = {};
let strings = {};
let historyQuery = "";
let historyEntries = [];
let recentlyClosed = [];
let historyLoadToken = 0;
let historySearchTimer = null;
let bookmarksQuery = "";
let bookmarkItems = [];
let bookmarkFolders = [];
let bookmarksFolderId = "folder_other";
let bookmarkEditorState = null;
let bookmarksLoadToken = 0;
let bookmarksSearchTimer = null;
let omniboxTimer = null;
let summaryPayload = null;
let summarySourceText = "";
let feedbackTimer = null;
let lastFeedbackError = "";
let draggedTabId = "";
let menuReturnFocus = null;
let handoffAgents = [];
let handoffAgentsLoaded = false;
let handoffBusy = false;
let sourceBusy = false;
let sourceFormContextKey = "";
let sourceAliasEdited = false;
const pinFields = {
  newPin: elements.newPin,
  confirmPin: elements.confirmPin,
  pin: elements.pin,
};
const persistentPinErrors = new Set([
  "pin_already_configured",
  "pin_cooldown",
  "pin_not_configured",
]);

function text(key, fallback = "") {
  const value = strings[key];
  return value && value !== key ? value : fallback || key;
}

function setText(id, key, fallback) {
  const element = document.getElementById(id);
  if (element) element.textContent = text(key, fallback);
}

function mountIcons() {
  document.querySelectorAll("[data-icon]").forEach((element) => {
    const name = element.getAttribute("data-icon");
    if (!name || !window.WorkbenchIcons?.has(name)) return;
    window.WorkbenchIcons.mount(element, name);
  });
}

function applyStrings() {
  document.documentElement.lang = String(currentState.locale || "en");
  document.documentElement.dir = currentState.locale === "ar" ? "rtl" : "ltr";
  document.title = text("browser_window_title", "Workbench Browser");
  setText("browser-setup-title", "browser_pin_setup_title", "Create browser PIN");
  setText("browser-setup-note", "browser_pin_setup_note", "Protect this browser and its signed-in sessions.");
  setText("browser-pin-new-label", "browser_pin_label", "PIN");
  setText("browser-pin-confirm-label", "browser_pin_confirm_label", "Confirm PIN");
  setText("browser-set-pin", "browser_set_pin", "Set PIN");
  setText("browser-unlock-title", "browser_pin_unlock_title", "Unlock browser");
  setText("browser-unlock-note", "browser_pin_unlock_note", "Enter your PIN to access this browser.");
  setText("browser-pin-label", "browser_pin_label", "PIN");
  setText("browser-unlock", "browser_unlock", "Unlock");
  setText("browser-lock-label", "browser_lock", "Lock");
  setText("browser-reset", "browser_reset", "Reset browser");
  setText("browser-address-label", "browser_address_label", "Address");
  setText("browser-menu-new-tab-label", "browser_new_tab", "New tab");
  setText(
    "browser-reopen-closed-tab-label",
    "browser_reopen_closed_tab",
    "Reopen closed tab"
  );
  setText("browser-zoom-label", "browser_zoom", "Zoom");
  setText("browser-more-tools-label", "browser_more_tools", "More tools");
  setText("browser-agent-control-label", "browser_agent_control", "Allow Agent control");
  elements.agentToggle.setAttribute(
    "aria-label",
    text("browser_agent_control", "Allow Agent control")
  );
  setText("browser-history-label", "browser_history", "History");
  setText("browser-history-title", "browser_history_title", "History");
  setText("browser-history-close-label", "browser_history_close_panel", "Close");
  setText("browser-history-clear-label", "browser_history_clear", "Clear history");
  setText("browser-history-closed-title", "browser_history_recently_closed", "Recently closed");
  setText("browser-history-search-label", "browser_history_search", "Search history");
  setText("browser-bookmarks-label", "browser_bookmarks", "Bookmarks");
  setText("browser-bookmarks-title", "browser_bookmarks_title", "Bookmarks");
  setText("browser-bookmarks-close-label", "browser_bookmarks_close_panel", "Close");
  const bookmarkBarVisible = currentState.bookmark_bar_visible === true;
  elements.bookmarksToggleBarLabel.textContent = bookmarkBarVisible
    ? text("browser_bookmarks_hide_bar", "Hide bookmarks bar")
    : text("browser_bookmarks_show_bar", "Show bookmarks bar");
  elements.bookmarksToggleBar.setAttribute(
    "aria-pressed",
    bookmarkBarVisible ? "true" : "false"
  );
  setText("browser-bookmarks-export-label", "browser_bookmarks_export", "Export");
  setText("browser-bookmarks-import-label", "browser_bookmarks_import", "Import");
  setText("browser-bookmarks-search-label", "browser_bookmarks_search", "Search bookmarks");
  setText("browser-bookmarks-folder-label", "browser_bookmarks_view_folder", "View folder");
  setText("browser-bookmarks-new-folder-label", "browser_bookmarks_new_folder", "New folder");
  setText("browser-bookmark-name-label", "browser_bookmarks_name", "Name");
  setText("browser-bookmark-location-label", "browser_bookmarks_location", "Folder");
  setText("browser-bookmark-url-label", "browser_bookmarks_url", "URL");
  setText("browser-bookmark-save-label", "browser_bookmarks_save", "Save");
  setText("browser-bookmark-cancel-label", "browser_bookmarks_cancel", "Cancel");
  if (bookmarkEditorState) {
    elements.bookmarkEditorTitle.textContent =
      bookmarkEditorState.mode === "new-folder"
        ? text("browser_bookmarks_new_folder_title", "Create folder")
        : bookmarkEditorState.type === "folder"
          ? text("browser_bookmarks_edit_folder", "Edit folder")
          : text("browser_bookmarks_edit_title", "Edit bookmark");
  }
  setText("browser-find-toggle-label", "browser_find", "Find");
  setText("browser-find-label", "browser_find", "Find in page");
  setText("browser-downloads-label", "browser_downloads", "Downloads");
  setText("browser-downloads-title", "browser_downloads_title", "Downloads");
  setText("browser-downloads-close-label", "browser_downloads_close_panel", "Close");
  setText("browser-downloads-clear-label", "browser_downloads_clear", "Clear completed");
  setText("browser-download-shelf-open-label", "browser_downloads", "Downloads");
  setText("browser-permissions-label", "browser_permissions", "Permissions");
  setText("browser-passwords-label", "browser_passwords", "Passwords");
  setText("browser-new-private-tab-label", "browser_new_private_tab", "New private tab");
  setText("browser-audit-label", "browser_audit", "Audit");
  setText("browser-audit-title", "browser_audit_title", "Action audit");
  setText("browser-audit-close-label", "browser_audit_close_panel", "Close");
  setText("browser-audit-clear-label", "browser_audit_clear", "Clear");
  setText("browser-policy-label", "browser_policy", "Policy");
  setText("browser-policy-title", "browser_policy_title", "Domain policy");
  setText("browser-policy-close-label", "browser_policy_close_panel", "Close");
  setText("browser-policy-mode-open-label", "browser_policy_mode_open", "Open");
  setText("browser-policy-mode-allowlist-label", "browser_policy_mode_allowlist", "Allowlist");
  setText("browser-policy-add-deny-label", "browser_policy_deny", "Deny host");
  setText("browser-policy-add-allow-label", "browser_policy_allow", "Allow host");
  setText("browser-policy-deny-title", "browser_policy_deny", "Deny");
  setText("browser-policy-allow-title", "browser_policy_allow", "Allow");
  setText("browser-page-summary-label", "browser_page_summary", "Summarise page");
  setText("browser-export-pdf-label", "browser_export_pdf", "Save page as PDF");
  setText("browser-handoff-label", "browser_handoff", "Hand to Agent");
  setText("browser-menu-handoff-label", "browser_handoff", "Hand to Agent");
  setText("browser-handoff-title", "browser_handoff_title", "Hand this tab to an Agent");
  setText(
    "browser-handoff-note",
    "browser_handoff_note",
    "The same live tab, sign-in session, and in-progress form state stay in place."
  );
  setText("browser-handoff-agent-label", "browser_handoff_agent", "Agent");
  setText("browser-handoff-task-label", "browser_handoff_task", "Task");
  setText("browser-handoff-permission-label", "browser_handoff_permission", "Permission");
  setText("browser-handoff-read-label", "browser_handoff_permission_read", "Read only");
  setText("browser-handoff-fill-label", "browser_handoff_permission_fill", "Fill fields");
  setText("browser-handoff-operate-label", "browser_handoff_permission_operate", "Operate page");
  setText(
    "browser-handoff-confirm-impact-label",
    "browser_handoff_confirm_high_impact",
    "Ask before submitting, sending, paying, deleting, or publishing"
  );
  setText("browser-handoff-start-label", "browser_handoff_start", "Start handoff");
  setText("browser-handoff-pause-label", "browser_handoff_pause", "Pause");
  setText("browser-handoff-stop-label", "browser_handoff_stop", "Stop");
  setText("browser-handoff-close-label", "browser_handoff_close_panel", "Close");
  setText(
    "browser-handoff-approval-title",
    "browser_handoff_confirmation_title",
    "Confirmation required"
  );
  setText(
    "browser-handoff-approve-label",
    "browser_handoff_confirmation_approve",
    "Approve once"
  );
  setText(
    "browser-handoff-deny-label",
    "browser_handoff_confirmation_deny",
    "Deny"
  );
  setText("browser-occupancy-pause-label", "browser_handoff_pause", "Pause");
  setText("browser-occupancy-stop-label", "browser_handoff_stop", "Stop");
  setText("browser-sources-label", "browser_sources_set", "Set as source");
  setText("browser-menu-sources-label", "browser_sources_set", "Set as source");
  setText("browser-sources-title", "browser_sources_title", "Information sources");
  setText(
    "browser-sources-note",
    "browser_sources_note",
    "Save this signed-in page as a precise #source that Workbench can check again."
  );
  setText("browser-source-name-label", "browser_sources_name", "Name");
  setText("browser-source-alias-label", "browser_sources_alias", "Reference");
  setText(
    "browser-source-alias-note",
    "browser_sources_alias_note",
    "Type this reference in Chat."
  );
  setText(
    "browser-source-instructions-label",
    "browser_sources_instructions",
    "What should Workbench extract?"
  );
  setText("browser-source-freshness-label", "browser_sources_freshness", "Fresh for (minutes)");
  setText("browser-source-agent-label", "browser_sources_allowed_agent", "Available to");
  setText("browser-source-refresh-label", "browser_sources_allow_refresh", "Allow future refreshes");
  setText(
    "browser-source-navigation-label",
    "browser_sources_allow_navigation",
    "Allow same-site navigation while checking"
  );
  setText("browser-source-save-label", "browser_sources_save", "Set as information source");
  setText("browser-sources-close-label", "browser_sources_close_panel", "Close");
  setText("browser-sources-empty", "browser_sources_empty", "No browser information sources yet.");
  setText(
    "browser-sources-private-note",
    "browser_sources_private_blocked",
    "Private tabs cannot become persistent information sources."
  );
  setText("browser-takeover-label", "browser_agent_takeover", "Take over");
  setText("browser-occupancy-takeover-label", "browser_agent_takeover", "Take over");

  setText("browser-passwords-title", "browser_passwords_title", "Passwords");
  setText("browser-passwords-close-label", "browser_passwords_close_panel", "Close");
  setText("browser-password-generate-label", "browser_passwords_generate", "Generate");
  setText("browser-password-save-label", "browser_passwords_save", "Save");
  setText("browser-password-export-label", "browser_passwords_export", "Export");
  setText("browser-vault-fill-label", "browser_passwords_fill", "Fill login");
  setText("browser-vault-approve-label", "browser_passwords_approve_fill", "Approve fill");
  setText("browser-vault-deny-label", "browser_passwords_deny_fill", "Deny");
  setText("browser-summary-title", "browser_page_summary_title", "Page summary");
  setText("browser-summary-copy-label", "browser_page_summary_copy", "Copy summary");
  setText("browser-summary-close-label", "browser_page_summary_close", "Close");
  setText("browser-summary-headings-title", "browser_page_summary_headings", "Page outline");
  setText("browser-summary-excerpt-title", "browser_page_summary_excerpt", "Excerpt");
  if (elements.passwordUsername) elements.passwordUsername.placeholder = text("browser_passwords_username", "Username");
  if (elements.passwordSecret) elements.passwordSecret.placeholder = text("browser_passwords_password", "Password");
  if (elements.handoffTask) {
    elements.handoffTask.placeholder = text(
      "browser_handoff_task_placeholder",
      "Continue this work, but ask before submitting."
    );
  }
  if (elements.sourceInstructions) {
    elements.sourceInstructions.placeholder = text(
      "browser_sources_instructions_placeholder",
      "For example: unread messages, sender, subject, and urgency."
    );
  }

  setText("browser-permissions-title", "browser_permissions_title", "Site permissions");
  setText("browser-permissions-close-label", "browser_permissions_close_panel", "Close");
  setText("browser-permissions-clear-all-label", "browser_permissions_clear_all", "Clear all");
  setText("browser-permissions-recent-title", "browser_permissions_recent", "Recent denials");
  setText("browser-permissions-origins-title", "browser_permissions_title", "Saved decisions");
  elements.historySearch.placeholder = text("browser_history_search", "Search history");
  elements.bookmarksSearch.placeholder = text("browser_bookmarks_search", "Search bookmarks");
  elements.findInput.placeholder = text("browser_find_placeholder", "Find in page");
  elements.address.placeholder = text(
    "browser_address_placeholder",
    "Search or enter address"
  );
  elements.back.setAttribute("aria-label", text("browser_back", "Back"));
  elements.back.title = text("browser_back", "Back");
  elements.forward.setAttribute("aria-label", text("browser_forward", "Forward"));
  elements.forward.title = text("browser_forward", "Forward");
  const reloadLabel = currentState.loading
    ? text("browser_stop_loading", "Stop loading")
    : text("browser_reload", "Reload");
  elements.reload.setAttribute("aria-label", reloadLabel);
  elements.reload.title = reloadLabel;
  elements.newTab.setAttribute("aria-label", text("browser_new_tab", "New tab"));
  elements.newTab.title = text("browser_new_tab", "New tab");
  elements.newPrivateTab.setAttribute(
    "aria-label",
    text("browser_new_private_tab", "New private tab")
  );
  elements.newPrivateTab.title = text("browser_new_private_tab", "New private tab");
  elements.menuNewTab.setAttribute("aria-label", text("browser_new_tab", "New tab"));
  elements.reopenClosedTab.setAttribute(
    "aria-label",
    text("browser_reopen_closed_tab", "Reopen closed tab")
  );
  elements.zoomOut.setAttribute("aria-label", text("browser_zoom_out", "Zoom out"));
  elements.zoomOut.title = text("browser_zoom_out", "Zoom out");
  elements.zoomIn.setAttribute("aria-label", text("browser_zoom_in", "Zoom in"));
  elements.zoomIn.title = text("browser_zoom_in", "Zoom in");
  elements.zoomReset.setAttribute("aria-label", text("browser_zoom_reset", "Reset zoom"));
  elements.zoomReset.title = text("browser_zoom_reset", "Reset zoom");
  elements.historyButton.setAttribute("aria-label", text("browser_history", "History"));
  elements.historyButton.title = text("browser_history", "History");
  elements.bookmarksButton.setAttribute("aria-label", text("browser_bookmarks", "Bookmarks"));
  elements.bookmarksButton.title = text("browser_bookmarks", "Bookmarks");
  elements.downloadsButton.setAttribute("aria-label", text("browser_downloads", "Downloads"));
  elements.downloadsButton.title = text("browser_downloads", "Downloads");
  elements.permissionsButton.setAttribute(
    "aria-label",
    text("browser_permissions", "Permissions")
  );
  elements.permissionsButton.title = text("browser_permissions", "Permissions");
  elements.findToggle.setAttribute("aria-label", text("browser_find", "Find"));
  elements.findPrev.setAttribute("aria-label", text("browser_find_previous", "Previous"));
  elements.findNext.setAttribute("aria-label", text("browser_find_next", "Next"));
  elements.findClose.setAttribute("aria-label", text("browser_find_close", "Close"));
  const starLabel = currentState.page_bookmarked
    ? text("browser_bookmarks_unstar", "Remove bookmark")
    : text("browser_bookmarks_star", "Bookmark this page");
  elements.star.setAttribute("aria-label", starLabel);
  elements.star.title = starLabel;
  if (elements.menuButton) {
    elements.menuButton.setAttribute("aria-label", text("browser_menu", "Menu"));
    elements.menuButton.title = text("browser_menu", "Menu");
  }
  if (elements.handoffButton) {
    const label = text("browser_handoff", "Hand to Agent");
    elements.handoffButton.setAttribute("aria-label", label);
    elements.handoffButton.title = label;
  }
  if (elements.menuHandoffButton) {
    elements.menuHandoffButton.setAttribute(
      "aria-label",
      text("browser_handoff", "Hand to Agent")
    );
  }
  if (elements.sourcesButton) {
    const label = text("browser_sources_set", "Set as source");
    elements.sourcesButton.setAttribute("aria-label", label);
    elements.sourcesButton.title = label;
  }
  if (elements.menuSourcesButton) {
    elements.menuSourcesButton.setAttribute(
      "aria-label",
      text("browser_sources_set", "Set as source")
    );
  }
  if (elements.takeoverButton) {
    const label = text("browser_agent_takeover", "Take over");
    elements.takeoverButton.setAttribute("aria-label", label);
    elements.takeoverButton.title = label;
  }
  if (elements.lock) {
    elements.lock.setAttribute("aria-label", text("browser_lock", "Lock"));
  }
  elements.tabStrip.setAttribute(
    "aria-label",
    text("browser_tabs_label", "Browser tabs")
  );
  elements.bookmarkBar.setAttribute(
    "aria-label",
    text("browser_bookmarks_bar_label", "Bookmarks bar")
  );
}

function errorMessage(state) {
  return pinValidation.errorMessage(state, text);
}

function pinErrorField(state) {
  const requested = String(state && state.error_field || "");
  if (pinFields[requested]) return requested;
  const errorCode = String(state && state.error_code || "");
  if (["pin_incorrect", "pin_cooldown"].includes(errorCode)) return "pin";
  if (errorCode === "pin_mismatch") return "confirmPin";
  if (["pin_required", "pin_format_invalid"].includes(errorCode)) {
    return state && state.configured === true ? "pin" : "newPin";
  }
  return "";
}

function applyPinErrorState(state) {
  const invalidField = pinErrorField(state);
  Object.entries(pinFields).forEach(([field, input]) => {
    if (field === invalidField) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  });
  return invalidField;
}

function clearPinError() {
  const errorCode = String(currentState.error_code || "");
  if (!errorCode || persistentPinErrors.has(errorCode)) return;
  currentState = { ...currentState, error_code: "", error_field: "" };
  elements.message.textContent = "";
  applyPinErrorState(currentState);
}

function validatedPin(input, errorField) {
  const result = pinValidation.validatePin(input.value);
  if (!result.ok) {
    render({
      ...currentState,
      error_code: result.error_code,
      error_field: errorField,
    });
    return null;
  }
  return result.pin;
}

async function requestState(operation) {
  try {
    const state = await operation();
    if (!state || typeof state !== "object") throw new Error("invalid browser response");
    return Object.prototype.hasOwnProperty.call(state, "locked")
      ? state
      : { ...currentState, ...state };
  } catch (_error) {
    return {
      ...currentState,
      ok: false,
      error_code: "browser_request_failed",
      error_field: "",
    };
  }
}

function showFeedback(message, { tone = "information", timeout = 3600 } = {}) {
  const value = String(message || "").trim();
  if (!elements.feedback || !value) return;
  if (feedbackTimer) clearTimeout(feedbackTimer);
  elements.feedback.textContent = value;
  elements.feedback.dataset.tone = tone;
  elements.feedback.hidden = false;
  feedbackTimer = setTimeout(() => {
    hideFeedback();
  }, timeout);
}

function hideFeedback() {
  if (feedbackTimer) clearTimeout(feedbackTimer);
  feedbackTimer = null;
  if (!elements.feedback) return;
  elements.feedback.hidden = true;
  elements.feedback.textContent = "";
  delete elements.feedback.dataset.tone;
}

function showStateError(state) {
  const errorCode = String(state && state.error_code || "").trim();
  if (!errorCode || state.locked !== false) {
    lastFeedbackError = "";
    if (
      state &&
      state.event &&
      elements.feedback &&
      elements.feedback.dataset.tone === "danger"
    ) {
      hideFeedback();
    }
    return;
  }
  if (errorCode === lastFeedbackError) return;
  lastFeedbackError = errorCode;
  showFeedback(
    text(
      errorCode === "browser_tab_limit"
        ? "browser_tab_limit_message"
        : "browser_action_failed",
      errorCode === "browser_tab_limit"
        ? "The tab limit has been reached. Close a tab and try again."
        : "That browser action could not be completed. Try again."
    ),
    { tone: "danger", timeout: 5200 }
  );
}

function parseSummaryPayload(payload) {
  if (!payload || payload.ok === false) return null;
  const source = typeof payload.summary === "string"
    ? payload.summary
    : JSON.stringify(payload.summary || {});
  summarySourceText = source;
  try {
    const parsed = JSON.parse(source);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (_error) {
    return source ? { text_snippet: source } : null;
  }
}

function renderSummaryPanel() {
  if (!elements.summaryPanel) return;
  const summary = summaryPayload && typeof summaryPayload === "object"
    ? summaryPayload
    : null;
  const hasContent = Boolean(
    summary &&
      (
        summary.title ||
        summary.url ||
        summary.text_snippet ||
        (Array.isArray(summary.headings) && summary.headings.length) ||
        (Array.isArray(summary.forms) && summary.forms.length) ||
        Number(summary.link_count)
      )
  );
  elements.summaryContent.hidden = !hasContent;
  elements.summaryEmpty.hidden = hasContent;
  elements.summaryEmpty.textContent = text(
    "browser_page_summary_empty",
    "No readable page summary is available."
  );
  elements.summaryCopy.disabled = !hasContent;
  if (!hasContent) return;

  elements.summaryPageTitle.textContent =
    String(summary.title || "").trim() ||
    text("browser_page_summary_title", "Page summary");
  elements.summaryUrl.textContent = String(summary.url || "");

  const links = Math.max(0, Number(summary.link_count) || 0);
  const forms = Array.isArray(summary.forms) ? summary.forms.length : 0;
  const detailText = text(
    "browser_page_summary_details",
    "{links} links · {forms} forms"
  )
    .replace("{links}", String(links))
    .replace("{forms}", String(forms));
  elements.summaryDetails.replaceChildren();
  const detail = document.createElement("div");
  const detailTerm = document.createElement("dt");
  detailTerm.textContent = text("browser_page_summary_details_label", "Page details");
  const detailValue = document.createElement("dd");
  detailValue.textContent = detailText;
  detail.appendChild(detailTerm);
  detail.appendChild(detailValue);
  elements.summaryDetails.appendChild(detail);

  const headings = Array.isArray(summary.headings)
    ? summary.headings.map((item) => String(item || "").trim()).filter(Boolean)
    : [];
  elements.summaryHeadings.replaceChildren();
  headings.forEach((heading) => {
    const item = document.createElement("li");
    item.textContent = heading;
    elements.summaryHeadings.appendChild(item);
  });
  elements.summaryHeadingsSection.hidden = headings.length === 0;

  const excerpt = String(summary.text_snippet || "").trim();
  elements.summaryExcerpt.textContent = excerpt;
  elements.summaryExcerptSection.hidden = !excerpt;
}

function tabLabel(tab) {
  const title = String(tab && tab.title || "").trim();
  if (title) return title;
  try {
    return new URL(String(tab && tab.url || "")).hostname || text("browser_tab_untitled", "New tab");
  } catch (_error) {
    return text("browser_tab_untitled", "New tab");
  }
}

function formatVisitedAt(value) {
  const ms = Date.parse(String(value || ""));
  if (!Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat(String(currentState.locale || undefined), {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(ms));
  } catch (_error) {
    return new Date(ms).toLocaleString();
  }
}

function historyItemTitle(entry) {
  const title = String(entry && entry.title || "").trim();
  if (title) return title;
  try {
    return new URL(String(entry && entry.url || "")).hostname || entry.url || "";
  } catch (_error) {
    return String(entry && entry.url || "");
  }
}

function focusRenderedTab(tabId) {
  queueMicrotask(() => {
    const selector = `.browser-tab-title[data-tab-id="${CSS.escape(String(tabId || ""))}"]`;
    const target = elements.tabStrip.querySelector(selector);
    if (target instanceof HTMLElement) {
      target.focus();
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });
}

async function switchTabAndFocus(tabId) {
  render(await requestState(() => api.switchTab(tabId)));
  focusRenderedTab(tabId);
}

function renderTabs(state) {
  if (!elements.tabStrip) return;
  const tabs = Array.isArray(state.tabs) ? state.tabs : [];
  const activeId = String(state.active_tab_id || "");
  const closeLabel = text("browser_close_tab", "Close tab");
  elements.tabStrip.replaceChildren();
  tabs.forEach((tab, tabIndex) => {
    const tabId = String(tab.tab_id || "");
    const row = document.createElement("div");
    row.className = "browser-tab";
    row.setAttribute("role", "presentation");
    row.dataset.tabId = tabId;
    row.dataset.private = tab.private === true ? "true" : "false";
    row.dataset.loading = tab.loading === true ? "true" : "false";
    row.draggable = true;
    row.title = tabLabel(tab);

    const title = document.createElement("button");
    title.type = "button";
    title.className = "browser-tab-title";
    title.dataset.tabId = tabId;
    title.setAttribute("role", "tab");
    const selected = tabId === activeId || tab.active === true;
    row.dataset.selected = selected ? "true" : "false";
    title.setAttribute("aria-selected", selected ? "true" : "false");
    title.tabIndex = selected ? 0 : -1;
    title.setAttribute("aria-label",
      tab.private === true
        ? `${text("browser_tab_private", "Private")} · ${tabLabel(tab)}`
        : tabLabel(tab)
    );
    const status = document.createElement("span");
    status.className = "browser-tab-status";
    status.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "browser-tab-label";
    label.textContent =
      tab.private === true
        ? `${text("browser_tab_private", "Private")} · ${tabLabel(tab)}`
        : tabLabel(tab);
    title.appendChild(status);
    title.appendChild(label);
    title.addEventListener("click", async () => {
      await switchTabAndFocus(tabId);
    });
    title.addEventListener("keydown", async (event) => {
      const rtl = document.documentElement.dir === "rtl";
      let targetIndex = -1;
      if (event.key === "ArrowLeft") {
        targetIndex = (tabIndex + (rtl ? 1 : -1) + tabs.length) % tabs.length;
      } else if (event.key === "ArrowRight") {
        targetIndex = (tabIndex + (rtl ? -1 : 1) + tabs.length) % tabs.length;
      } else if (event.key === "Home") {
        targetIndex = 0;
      } else if (event.key === "End") {
        targetIndex = tabs.length - 1;
      } else if (event.key === "Delete") {
        event.preventDefault();
        render(await requestState(() => api.closeTab(tabId)));
        return;
      } else {
        return;
      }
      event.preventDefault();
      const targetId = String(tabs[targetIndex] && tabs[targetIndex].tab_id || "");
      if (targetId) await switchTabAndFocus(targetId);
    });
    row.appendChild(title);

    const close = document.createElement("button");
    close.type = "button";
    close.className = "browser-tab-close";
    close.dataset.tabId = tabId;
    close.setAttribute("aria-label", closeLabel);
    close.title = closeLabel;
    close.tabIndex = -1;
    window.WorkbenchIcons.mount(close, "close", { size: "small" });
    close.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      render(await requestState(() => api.closeTab(tabId)));
    });
    row.appendChild(close);
    row.addEventListener("auxclick", async (event) => {
      if (event.button !== 1) return;
      event.preventDefault();
      render(await requestState(() => api.closeTab(tabId)));
    });
    row.addEventListener("dragstart", (event) => {
      draggedTabId = tabId;
      row.dataset.dragging = "true";
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", tabId);
      }
    });
    row.addEventListener("dragover", (event) => {
      if (!draggedTabId || draggedTabId === tabId) return;
      event.preventDefault();
      const bounds = row.getBoundingClientRect();
      const after = event.clientX >= bounds.left + bounds.width / 2;
      row.dataset.drop = after ? "after" : "before";
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    });
    row.addEventListener("dragleave", () => {
      delete row.dataset.drop;
    });
    row.addEventListener("drop", async (event) => {
      if (!draggedTabId || draggedTabId === tabId) return;
      event.preventDefault();
      const order = tabs.map((item) => String(item.tab_id || ""));
      const fromIndex = order.indexOf(draggedTabId);
      const targetIndex = order.indexOf(tabId);
      const after = row.dataset.drop === "after";
      let toIndex = targetIndex + (after ? 1 : 0);
      if (fromIndex >= 0 && fromIndex < toIndex) toIndex -= 1;
      delete row.dataset.drop;
      const movingId = draggedTabId;
      draggedTabId = "";
      render(await requestState(() => api.moveTab(movingId, toIndex)));
      focusRenderedTab(movingId);
    });
    row.addEventListener("dragend", () => {
      draggedTabId = "";
      elements.tabStrip
        .querySelectorAll(".browser-tab")
        .forEach((item) => {
          delete item.dataset.dragging;
          delete item.dataset.drop;
        });
    });
    elements.tabStrip.appendChild(row);
  });
}

function applyHistoryPayload(payload) {
  historyEntries = Array.isArray(payload && payload.entries) ? payload.entries : [];
  recentlyClosed = Array.isArray(payload && payload.recently_closed)
    ? payload.recently_closed
    : [];
}

function renderHistoryLists() {
  if (!elements.historyList || !elements.historyClosedList) return;
  const openLabel = text("browser_history_open", "Open");
  const deleteLabel = text("browser_history_delete", "Delete");
  const restoreLabel = text("browser_history_restore", "Restore");

  elements.historyClosedList.replaceChildren();
  recentlyClosed.forEach((item) => {
    const li = document.createElement("li");
    li.className = "browser-history-item";
    const main = document.createElement("button");
    main.type = "button";
    main.className = "browser-history-item-main";
    main.innerHTML = `<span class="browser-history-item-title"></span><span class="browser-history-item-meta"></span>`;
    main.querySelector(".browser-history-item-title").textContent = historyItemTitle(item);
    main.querySelector(".browser-history-item-meta").textContent = [
      item.url,
      formatVisitedAt(item.closed_at),
    ]
      .filter(Boolean)
      .join(" · ");
    main.addEventListener("click", async () => {
      render(await requestState(() => api.historyRestoreClosed(item.id)));
    });
    const actions = document.createElement("div");
    actions.className = "browser-history-item-actions";
    const restore = document.createElement("button");
    restore.type = "button";
    restore.textContent = restoreLabel;
    restore.addEventListener("click", async () => {
      render(await requestState(() => api.historyRestoreClosed(item.id)));
    });
    actions.appendChild(restore);
    li.appendChild(main);
    li.appendChild(actions);
    elements.historyClosedList.appendChild(li);
  });
  elements.historyClosedTitle.hidden = recentlyClosed.length === 0;

  elements.historyList.replaceChildren();
  historyEntries.forEach((entry) => {
    const li = document.createElement("li");
    li.className = "browser-history-item";
    const main = document.createElement("button");
    main.type = "button";
    main.className = "browser-history-item-main";
    main.innerHTML = `<span class="browser-history-item-title"></span><span class="browser-history-item-meta"></span>`;
    main.querySelector(".browser-history-item-title").textContent = historyItemTitle(entry);
    main.querySelector(".browser-history-item-meta").textContent = [
      entry.url,
      formatVisitedAt(entry.visited_at),
    ]
      .filter(Boolean)
      .join(" · ");
    main.addEventListener("click", async () => {
      render(await requestState(() => api.navigate(entry.url)));
    });
    const actions = document.createElement("div");
    actions.className = "browser-history-item-actions";
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = openLabel;
    open.addEventListener("click", async () => {
      render(await requestState(() => api.navigate(entry.url)));
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = deleteLabel;
    remove.addEventListener("click", async () => {
      const payload = await api.historyDelete({
        id: entry.id,
        query: historyQuery,
        limit: 100,
      });
      if (payload && payload.ok !== false) {
        applyHistoryPayload(payload);
        renderHistoryLists();
      }
    });
    actions.appendChild(open);
    actions.appendChild(remove);
    li.appendChild(main);
    li.appendChild(actions);
    elements.historyList.appendChild(li);
  });

  const empty =
    historyEntries.length === 0
      ? historyQuery
        ? text("browser_history_no_results", "No matching history.")
        : text("browser_history_empty", "No browsing history yet.")
      : "";
  elements.historyEmpty.hidden = !empty;
  elements.historyEmpty.textContent = empty;
}

async function loadHistory(query = historyQuery) {
  const token = ++historyLoadToken;
  const payload = await api.historyQuery({ query, limit: 100 });
  if (token !== historyLoadToken) return;
  if (!payload || payload.ok === false) {
    historyEntries = [];
    recentlyClosed = [];
    renderHistoryLists();
    return;
  }
  applyHistoryPayload(payload);
  renderHistoryLists();
}

function scheduleHistorySearch(value) {
  historyQuery = String(value || "");
  if (historySearchTimer) clearTimeout(historySearchTimer);
  historySearchTimer = setTimeout(() => {
    historySearchTimer = null;
    void loadHistory(historyQuery);
  }, 180);
}

function renderBookmarkBar(state) {
  if (!elements.bookmarkBar) return;
  const items = Array.isArray(state.bookmark_bar) ? state.bookmark_bar : [];
  const visible = state.bookmark_bar_visible === true && items.length > 0;
  elements.bookmarkBar.hidden = !visible;
  elements.chrome.dataset.bookmarkBar = visible ? "true" : "false";
  document.body.dataset.bookmarkBar = visible ? "true" : "false";
  elements.bookmarkBar.replaceChildren();
  if (!visible) return;
  items.forEach((item) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "browser-bookmark-chip";
    button.dataset.type = item.type === "folder" ? "folder" : "url";
    const label = String(item.title || item.url || "Bookmark");
    const labelSpan = document.createElement("span");
    labelSpan.className = "browser-bookmark-chip-label";
    labelSpan.textContent = label;
    button.appendChild(labelSpan);
    button.setAttribute("aria-label", label);
    button.title =
      item.type === "folder" || !item.url
        ? label
        : `${label}\n${String(item.url)}`;
    button.addEventListener("click", async () => {
      if (item.type === "folder") {
        bookmarksFolderId = String(item.id || "folder_other");
        bookmarksQuery = "";
        elements.bookmarksSearch.value = "";
        closeBookmarkEditor();
        render(await requestState(() => api.setPanel("bookmarks")));
        return;
      }
      if (item.url) render(await requestState(() => api.navigate(item.url)));
    });
    elements.bookmarkBar.appendChild(button);
  });
}

function bookmarkFolderPath(folder) {
  if (!folder) return "";
  const rootTitle =
    folder.root === "bar"
      ? text("browser_bookmarks_bar_folder", "Bookmarks bar")
      : text("browser_bookmarks_other_folder", "Other bookmarks");
  const pathTitles = Array.isArray(folder.path_titles)
    ? folder.path_titles.slice(1).map((title) => String(title || "").trim()).filter(Boolean)
    : [];
  return [rootTitle, ...pathTitles].join(" / ");
}

function fillBookmarkFolderSelect(select, selectedId) {
  if (!select) return;
  select.replaceChildren();
  bookmarkFolders.forEach((folder) => {
    const option = document.createElement("option");
    option.value = String(folder.id || "");
    option.textContent = bookmarkFolderPath(folder);
    select.appendChild(option);
  });
  if (bookmarkFolders.some((folder) => folder.id === selectedId)) {
    select.value = selectedId;
  }
}

function renderBookmarkFolderOptions() {
  const availableIds = new Set(bookmarkFolders.map((folder) => folder.id));
  if (!availableIds.has(bookmarksFolderId)) {
    bookmarksFolderId = availableIds.has("folder_other")
      ? "folder_other"
      : String(bookmarkFolders[0]?.id || "");
  }
  fillBookmarkFolderSelect(elements.bookmarksFolder, bookmarksFolderId);
  const editorFolderId =
    String(bookmarkEditorState && bookmarkEditorState.parent_id || "") ||
    bookmarksFolderId;
  fillBookmarkFolderSelect(elements.bookmarkLocation, editorFolderId);
}

function closeBookmarkEditor() {
  bookmarkEditorState = null;
  elements.bookmarkEditor.hidden = true;
  elements.bookmarkEditor.reset();
}

function openBookmarkEditor(item = null, { newFolder = false } = {}) {
  if (newFolder) {
    bookmarkEditorState = {
      mode: "new-folder",
      id: "",
      type: "folder",
      title: "",
      url: "",
      parent_id: bookmarksFolderId || "folder_other",
    };
  } else if (item) {
    bookmarkEditorState = {
      mode: "edit",
      id: String(item.id || ""),
      type: item.type === "folder" ? "folder" : "url",
      title: String(item.title || item.url || ""),
      url: String(item.url || ""),
      parent_id: String(item.parent_id || ""),
    };
  } else {
    return;
  }
  const creatingFolder = bookmarkEditorState.mode === "new-folder";
  const editingFolder =
    bookmarkEditorState.mode === "edit" && bookmarkEditorState.type === "folder";
  elements.bookmarkEditorTitle.textContent = creatingFolder
    ? text("browser_bookmarks_new_folder_title", "Create folder")
    : editingFolder
      ? text("browser_bookmarks_edit_folder", "Edit folder")
      : text("browser_bookmarks_edit_title", "Edit bookmark");
  elements.bookmarkName.value = bookmarkEditorState.title;
  elements.bookmarkLocationField.hidden = editingFolder;
  elements.bookmarkUrlField.hidden = bookmarkEditorState.type !== "url";
  elements.bookmarkUrl.textContent = bookmarkEditorState.url;
  elements.bookmarkEditor.hidden = false;
  renderBookmarkFolderOptions();
  queueMicrotask(() => {
    elements.bookmarkName.focus();
    elements.bookmarkName.select();
  });
}

function applyBookmarksPayload(payload, { fromLoad = false } = {}) {
  if (!payload || payload.ok === false) {
    if (!fromLoad) {
      showFeedback(
        text(
          "browser_action_failed",
          "That browser action could not be completed. Try again."
        ),
        { tone: "danger", timeout: 5200 }
      );
    }
    return false;
  }
  if (!fromLoad) bookmarksLoadToken += 1;
  bookmarkItems = Array.isArray(payload.items) ? payload.items : [];
  bookmarkFolders = Array.isArray(payload.folders) ? payload.folders : bookmarkFolders;
  if (payload.bar) {
    currentState = {
      ...currentState,
      bookmark_bar: Array.isArray(payload.bar) ? payload.bar : [],
      bookmark_bar_visible: payload.bar_visible,
    };
  }
  renderBookmarkFolderOptions();
  renderBookmarksList();
  renderBookmarkBar(currentState);
  return true;
}

function renderBookmarksList() {
  if (!elements.bookmarksList) return;
  const openLabel = text("browser_bookmarks_open", "Open");
  const editLabel = text("browser_bookmarks_edit", "Edit");
  const deleteLabel = text("browser_bookmarks_delete", "Delete");
  elements.bookmarksList.replaceChildren();
  bookmarkItems.forEach((item) => {
    const li = document.createElement("li");
    li.className = "browser-history-item";
    li.dataset.bookmarkId = String(item.id || "");
    const main = document.createElement("button");
    main.type = "button";
    main.className = "browser-history-item-main";
    main.innerHTML =
      '<span class="browser-history-item-title"></span><span class="browser-history-item-meta"></span>';
    main.querySelector(".browser-history-item-title").textContent =
      item.type === "folder" ? `📁 ${item.title || "Folder"}` : item.title || item.url || "";
    main.querySelector(".browser-history-item-meta").textContent =
      item.type === "folder"
        ? text("browser_bookmarks_items", "{count} items").replace(
            "{count}",
            String(Number(item.child_count) || 0)
          )
        : item.url || "";
    main.addEventListener("click", async () => {
      if (item.type === "folder") {
        bookmarksFolderId = String(item.id || "folder_other");
        bookmarksQuery = "";
        elements.bookmarksSearch.value = "";
        closeBookmarkEditor();
        await loadBookmarks("");
      } else if (item.url) {
        render(await requestState(() => api.navigate(item.url)));
      }
    });
    const actions = document.createElement("div");
    actions.className = "browser-history-item-actions";
    if (item.type === "url") {
      const open = document.createElement("button");
      open.type = "button";
      open.dataset.action = "open";
      open.textContent = openLabel;
      open.addEventListener("click", async () => {
        render(await requestState(() => api.navigate(item.url)));
      });
      actions.appendChild(open);
    }
    const edit = document.createElement("button");
    edit.type = "button";
    edit.dataset.action = "edit";
    edit.textContent = editLabel;
    edit.addEventListener("click", () => {
      openBookmarkEditor(item);
    });
    actions.appendChild(edit);
    if (item.type === "url") {
      const pinned = item.in_bar === true;
      const pin = document.createElement("button");
      pin.type = "button";
      pin.dataset.action = "pin";
      pin.textContent = pinned
        ? text("browser_bookmarks_unpin_from_bar", "Remove from bookmarks bar")
        : text("browser_bookmarks_pin_to_bar", "Pin to bookmarks bar");
      pin.setAttribute("aria-pressed", pinned ? "true" : "false");
      pin.addEventListener("click", async () => {
        const payload = await api.bookmarkSetBar({
          id: item.id,
          pinned: !pinned,
          query: bookmarksQuery,
          parent_id: bookmarksQuery ? "" : bookmarksFolderId,
          limit: 100,
        });
        applyBookmarksPayload(payload);
      });
      actions.appendChild(pin);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.dataset.action = "delete";
    remove.textContent = deleteLabel;
    remove.addEventListener("click", async () => {
      if (
        item.type === "folder" &&
        !window.confirm(
          text(
            "browser_bookmarks_delete_folder_confirm",
            "Delete the folder “{name}” and all bookmarks inside it?"
          ).replace("{name}", String(item.title || "Folder"))
        )
      ) {
        return;
      }
      const payload = await api.bookmarkRemove({
        id: item.id,
        query: bookmarksQuery,
        parent_id: bookmarksQuery ? "" : bookmarksFolderId,
        limit: 100,
      });
      if (applyBookmarksPayload(payload)) {
        if (bookmarkEditorState && bookmarkEditorState.id === item.id) {
          closeBookmarkEditor();
        }
      }
    });
    actions.appendChild(remove);
    li.appendChild(main);
    li.appendChild(actions);
    elements.bookmarksList.appendChild(li);
  });
  const empty =
    bookmarkItems.length === 0
      ? bookmarksQuery
        ? text("browser_bookmarks_no_results", "No matching bookmarks.")
        : bookmarkFolders.length <= 2 && bookmarksFolderId === "folder_other"
          ? text("browser_bookmarks_empty", "No bookmarks yet. Star a page to save it.")
          : text("browser_bookmarks_folder_empty", "This folder is empty.")
      : "";
  elements.bookmarksEmpty.hidden = !empty;
  elements.bookmarksEmpty.textContent = empty;
}

async function loadBookmarks(query = bookmarksQuery) {
  const token = ++bookmarksLoadToken;
  const payload = await api.bookmarkQuery({
    query,
    parent_id: query ? "" : bookmarksFolderId,
    limit: 100,
  });
  if (token !== bookmarksLoadToken) return;
  if (!payload || payload.ok === false) {
    bookmarkItems = [];
    renderBookmarksList();
    return;
  }
  applyBookmarksPayload(payload, { fromLoad: true });
}

function scheduleBookmarksSearch(value) {
  bookmarksQuery = String(value || "");
  if (bookmarksSearchTimer) clearTimeout(bookmarksSearchTimer);
  bookmarksSearchTimer = setTimeout(() => {
    bookmarksSearchTimer = null;
    void loadBookmarks(bookmarksQuery);
  }, 180);
}

function scheduleOmnibox(value) {
  if (omniboxTimer) clearTimeout(omniboxTimer);
  omniboxTimer = setTimeout(async () => {
    omniboxTimer = null;
    const query = String(value || "").trim();
    if (!elements.omniboxList) return;
    if (query.length < 2) {
      elements.omniboxList.replaceChildren();
      return;
    }
    const payload = await api.omniboxSuggest(query);
    elements.omniboxList.replaceChildren();
    const suggestions = Array.isArray(payload && payload.suggestions) ? payload.suggestions : [];
    suggestions.forEach((item) => {
      const option = document.createElement("option");
      option.value = item.url || "";
      option.label = `${item.title || item.url || ""} (${item.source || ""})`;
      elements.omniboxList.appendChild(option);
    });
  }, 160);
}

function renderFindBar(state) {
  const open = state.find_open === true;
  elements.findBar.hidden = !open;
  elements.chrome.dataset.findBar = open ? "true" : "false";
  document.body.dataset.findBar = open ? "true" : "false";
  if (open && document.activeElement !== elements.findInput) {
    if (state.find_query != null && elements.findInput.value !== state.find_query) {
      elements.findInput.value = String(state.find_query || "");
    }
  }
  const result = state.find_result || {};
  const matches = Number(result.matches) || 0;
  const active = Number(result.activeMatchOrdinal) || 0;
  elements.findCount.textContent =
    open && elements.findInput.value
      ? text("browser_find_matches", "{active} of {total}")
          .replace("{active}", String(active))
          .replace("{total}", String(matches))
      : "";
}

function renderDownloadShelf(state) {
  const items = Array.isArray(state.downloads) ? state.downloads : [];
  const active = items.filter((item) => item.state === "progressing");
  const show = active.length > 0 || state.panel === "downloads";
  elements.downloadShelf.hidden = !show;
  document.body.dataset.shelf = show ? "true" : "false";
  elements.downloadShelfList.replaceChildren();
  active.slice(0, 6).forEach((item) => {
    const li = document.createElement("li");
    li.className = "browser-download-chip";
    const percent = item.percent == null ? "…" : `${item.percent}%`;
    li.textContent = `${item.filename || "download"} · ${percent}`;
    elements.downloadShelfList.appendChild(li);
  });
}

function renderDownloadsPanel(items) {
  if (!elements.downloadsList) return;
  elements.downloadsList.replaceChildren();
  const openLabel = text("browser_downloads_open", "Open");
  const showLabel = text("browser_downloads_show", "Show");
  const cancelLabel = text("browser_downloads_cancel", "Cancel");
  (items || []).forEach((item) => {
    const li = document.createElement("li");
    li.className = "browser-history-item";
    const main = document.createElement("div");
    main.className = "browser-history-item-main";
    main.innerHTML =
      '<span class="browser-history-item-title"></span><span class="browser-history-item-meta"></span>';
    main.querySelector(".browser-history-item-title").textContent = item.filename || item.url || "";
    main.querySelector(".browser-history-item-meta").textContent = [
      item.state,
      item.percent != null ? `${item.percent}%` : "",
      item.save_path || item.url || "",
    ]
      .filter(Boolean)
      .join(" · ");
    const actions = document.createElement("div");
    actions.className = "browser-history-item-actions";
    if (item.state === "progressing") {
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = cancelLabel;
      cancel.addEventListener("click", async () => {
        render(await requestState(() => api.downloadCancel(item.id)));
      });
      actions.appendChild(cancel);
    } else if (item.state === "completed") {
      const open = document.createElement("button");
      open.type = "button";
      open.textContent = openLabel;
      open.addEventListener("click", async () => {
        await api.downloadOpen(item.id);
      });
      const show = document.createElement("button");
      show.type = "button";
      show.textContent = showLabel;
      show.addEventListener("click", async () => {
        await api.downloadShow(item.id);
      });
      actions.appendChild(open);
      actions.appendChild(show);
    }
    li.appendChild(main);
    li.appendChild(actions);
    elements.downloadsList.appendChild(li);
  });
  const empty = !items || items.length === 0;
  elements.downloadsEmpty.hidden = !empty;
  elements.downloadsEmpty.textContent = text(
    "browser_downloads_empty",
    "No downloads yet."
  );
}

async function loadDownloadsPanel() {
  const payload = await api.downloadsQuery({ limit: 50 });
  if (payload && payload.ok !== false) {
    renderDownloadsPanel(payload.items || []);
  }
}

async function loadPermissionsPanel() {
  const payload = await api.permissionsQuery();
  if (!payload || payload.ok === false) return;
  elements.permissionsDenials.replaceChildren();
  (payload.recent_denials || []).forEach((item) => {
    const li = document.createElement("li");
    li.className = "browser-history-item";
    li.innerHTML =
      '<div class="browser-history-item-main"><span class="browser-history-item-title"></span><span class="browser-history-item-meta"></span></div>';
    li.querySelector(".browser-history-item-title").textContent =
      `${item.origin} · ${item.permission}`;
    li.querySelector(".browser-history-item-meta").textContent = item.at || "";
    const actions = document.createElement("div");
    actions.className = "browser-history-item-actions";
    const allow = document.createElement("button");
    allow.type = "button";
    allow.textContent = text("browser_permissions_allow", "Allow");
    allow.addEventListener("click", async () => {
      await api.permissionSet({
        origin: item.origin,
        permission: item.permission,
        decision: "allow",
      });
      await loadPermissionsPanel();
    });
    actions.appendChild(allow);
    li.appendChild(actions);
    elements.permissionsDenials.appendChild(li);
  });

  elements.permissionsList.replaceChildren();
  const origins = payload.origins || [];
  origins.forEach((entry) => {
    Object.entries(entry.grants || {}).forEach(([permission, decision]) => {
      const li = document.createElement("li");
      li.className = "browser-history-item";
      li.innerHTML =
        '<div class="browser-history-item-main"><span class="browser-history-item-title"></span><span class="browser-history-item-meta"></span></div>';
      li.querySelector(".browser-history-item-title").textContent =
        `${entry.origin} · ${permission}`;
      li.querySelector(".browser-history-item-meta").textContent = decision;
      const actions = document.createElement("div");
      actions.className = "browser-history-item-actions";
      const flip = document.createElement("button");
      flip.type = "button";
      flip.textContent =
        decision === "allow"
          ? text("browser_permissions_deny", "Deny")
          : text("browser_permissions_allow", "Allow");
      flip.addEventListener("click", async () => {
        await api.permissionSet({
          origin: entry.origin,
          permission,
          decision: decision === "allow" ? "deny" : "allow",
        });
        await loadPermissionsPanel();
      });
      const clear = document.createElement("button");
      clear.type = "button";
      clear.textContent = text("browser_permissions_clear_origin", "Clear site");
      clear.addEventListener("click", async () => {
        await api.permissionClear({ origin: entry.origin });
        await loadPermissionsPanel();
      });
      actions.appendChild(flip);
      actions.appendChild(clear);
      li.appendChild(actions);
      elements.permissionsList.appendChild(li);
    });
  });
  const empty = origins.length === 0 && (payload.recent_denials || []).length === 0;
  elements.permissionsEmpty.hidden = !empty;
  elements.permissionsEmpty.textContent = text(
    "browser_permissions_empty",
    "No site permission decisions yet. Requests are denied by default."
  );
}


async function loadPasswordsPanel() {
  if (!elements.passwordsList) return;
  const payload = await api.vaultList();
  elements.passwordsList.replaceChildren();
  if (!payload || payload.ok === false) {
    elements.passwordsEmpty.hidden = false;
    elements.passwordsEmpty.textContent = text(
      "browser_passwords_locked_note",
      "Unlock the browser to use the password vault."
    );
    return;
  }
  const entries = Array.isArray(payload.entries) ? payload.entries : [];
  const fillLabel = text("browser_passwords_fill", "Fill");
  const deleteLabel = text("browser_passwords_delete", "Delete");
  entries.forEach((entry) => {
    const li = document.createElement("li");
    li.className = "browser-history-item";
    const main = document.createElement("div");
    main.className = "browser-history-item-main";
    main.innerHTML =
      '<span class="browser-history-item-title"></span><span class="browser-history-item-meta"></span>';
    main.querySelector(".browser-history-item-title").textContent =
      entry.username || entry.label || entry.origin || "";
    main.querySelector(".browser-history-item-meta").textContent = entry.origin || "";
    const actions = document.createElement("div");
    actions.className = "browser-history-item-actions";
    const fill = document.createElement("button");
    fill.type = "button";
    fill.textContent = fillLabel;
    fill.addEventListener("click", async () => {
      render(await requestState(() => api.vaultFill({ id: entry.id })));
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = deleteLabel;
    remove.addEventListener("click", async () => {
      render(await requestState(() => api.vaultRemove(entry.id)));
      await loadPasswordsPanel();
    });
    actions.appendChild(fill);
    actions.appendChild(remove);
    li.appendChild(main);
    li.appendChild(actions);
    elements.passwordsList.appendChild(li);
  });
  elements.passwordsEmpty.hidden = entries.length > 0;
  elements.passwordsEmpty.textContent = text("browser_passwords_empty", "No saved passwords yet.");
}

function renderVaultChrome(state) {
  if (!elements.vaultFillButton) return;
  const vault = state.vault && typeof state.vault === "object" ? state.vault : {};
  const pending = Array.isArray(vault.pending_fills) ? vault.pending_fills : [];
  elements.vaultFillButton.hidden = vault.page_has_login !== true;
  if (pending.length) {
    const first = pending[0];
    elements.vaultApproval.hidden = false;
    elements.vaultApproval.dataset.approvalId = first.id;
    elements.vaultApprovalText.textContent = text(
      "browser_passwords_pending_fill",
      "Agent requests password fill for {origin}"
    ).replace("{origin}", first.origin || "");
  } else {
    elements.vaultApproval.hidden = true;
    elements.vaultApproval.dataset.approvalId = "";
  }
  if (elements.passwordsNote) {
    elements.passwordsNote.textContent = vault.unlocked
      ? ""
      : text("browser_passwords_locked_note", "Unlock the browser to use the password vault.");
  }
}


async function loadAuditPanel() {
  if (!elements.auditList) return;
  const payload = await api.auditQuery({ limit: 100 });
  elements.auditList.replaceChildren();
  const entries = payload && Array.isArray(payload.entries) ? payload.entries : [];
  entries.forEach((entry) => {
    const li = document.createElement("li");
    li.className = "browser-history-item";
    li.innerHTML = '<div class="browser-history-item-main"><span class="browser-history-item-title"></span><span class="browser-history-item-meta"></span></div>';
    li.querySelector(".browser-history-item-title").textContent =
      `${entry.actor || ""}${entry.agent_name ? " · " + entry.agent_name : ""} · ${entry.action || ""}`;
    li.querySelector(".browser-history-item-meta").textContent = [
      entry.origin,
      entry.outcome,
      entry.at,
      entry.detail,
    ].filter(Boolean).join(" · ");
    elements.auditList.appendChild(li);
  });
  elements.auditEmpty.hidden = entries.length > 0;
  elements.auditEmpty.textContent = text("browser_audit_empty", "No actions recorded yet.");
}

async function loadPolicyPanel() {
  if (!elements.policyDenyList) return;
  const payload = await api.domainPolicyGet();
  const policy = payload && payload.policy ? payload.policy : { mode: "open", allow: [], deny: [] };
  if (elements.policyModeOpen) elements.policyModeOpen.checked = policy.mode !== "allowlist";
  if (elements.policyModeAllowlist) elements.policyModeAllowlist.checked = policy.mode === "allowlist";
  const renderHosts = (listEl, hosts, listName) => {
    listEl.replaceChildren();
    (hosts || []).forEach((host) => {
      const li = document.createElement("li");
      li.className = "browser-history-item";
      const main = document.createElement("div");
      main.className = "browser-history-item-main";
      main.innerHTML = '<span class="browser-history-item-title"></span>';
      main.querySelector(".browser-history-item-title").textContent = host;
      const actions = document.createElement("div");
      actions.className = "browser-history-item-actions";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = text("browser_policy_remove", "Remove");
      remove.addEventListener("click", async () => {
        const body = listName === "deny" ? { remove_deny: host } : { remove_allow: host };
        render(await requestState(() => api.domainPolicySet(body)));
        await loadPolicyPanel();
      });
      actions.appendChild(remove);
      li.appendChild(main);
      li.appendChild(actions);
      listEl.appendChild(li);
    });
  };
  renderHosts(elements.policyDenyList, policy.deny, "deny");
  renderHosts(elements.policyAllowList, policy.allow, "allow");
}

function renderOccupancy(state) {
  if (!elements.occupancyBanner) return;
  if (state && state.handoff_approval) {
    elements.occupancyBanner.hidden = true;
    return;
  }
  const handoff = currentTabHandoff(state);
  const occ = Array.isArray(state.agent_occupancy) ? state.agent_occupancy : [];
  const active = occ.find((item) => item.active) || occ[0];
  const hold = state.agent_takeover_hold === true;
  const retainedHandoffs = Array.isArray(state.live_handoffs)
    ? state.live_handoffs
    : [];
  const takeoverAvailable =
    !hold && (occ.length > 0 || retainedHandoffs.length > 0);
  if (elements.takeoverButton) {
    elements.takeoverButton.hidden = !takeoverAvailable;
  }
  if (elements.takeoverSeparator) {
    elements.takeoverSeparator.hidden = !takeoverAvailable;
  }
  if (handoff) {
    elements.occupancyBanner.hidden = false;
    const status = handoffStatusLabel(handoff.status);
    elements.occupancyText.textContent = text(
      "browser_handoff_active",
      "{agent} has this live tab · {status}"
    )
      .replace("{agent}", handoff.agent_name || "Agent")
      .replace("{status}", status);
    if (elements.occupancyPause) {
      elements.occupancyPause.hidden = !["active", "paused"].includes(handoff.status);
      elements.occupancyPause.dataset.handoffId = handoff.id || "";
      const paused = handoff.status === "paused";
      const label = paused
        ? text("browser_handoff_resume", "Resume")
        : text("browser_handoff_pause", "Pause");
      const labelElement = document.getElementById("browser-occupancy-pause-label");
      if (labelElement) labelElement.textContent = label;
    }
    if (elements.occupancyStop) {
      elements.occupancyStop.hidden = false;
      elements.occupancyStop.dataset.handoffId = handoff.id || "";
    }
    if (elements.occupancyTakeover) {
      elements.occupancyTakeover.hidden = handoff.status === "paused";
    }
    return;
  }
  if (elements.occupancyPause) elements.occupancyPause.hidden = true;
  if (elements.occupancyStop) elements.occupancyStop.hidden = true;
  if (elements.occupancyTakeover) elements.occupancyTakeover.hidden = false;
  if (!active && !hold) {
    elements.occupancyBanner.hidden = true;
    return;
  }
  elements.occupancyBanner.hidden = false;
  if (hold) {
    elements.occupancyText.textContent = text(
      "browser_agent_takeover_done",
      "Human takeover active. Re-enable Agent control to resume."
    );
  } else {
    elements.occupancyText.textContent = text(
      "browser_agent_occupancy",
      "Agent {agent} is controlling tab ({action})"
    )
      .replace("{agent}", active.agent_name || "Agent")
      .replace("{action}", active.action || "");
  }
}

function normaliseSourceAlias(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/\s+/gu, "-")
    .replace(/[^\p{L}\p{N}_-]+/gu, "")
    .replace(/[-_]{2,}/gu, "-")
    .replace(/^[-_]+|[-_]+$/gu, "")
    .slice(0, 48);
}

function currentTabHandoff(state) {
  const tabId = String(state && state.active_tab_id || "");
  const handoffs = Array.isArray(state && state.live_handoffs)
    ? state.live_handoffs
    : [];
  return handoffs.find(
    (item) =>
      item &&
      item.tab_id === tabId &&
      !["stopped", "completed", "failed", "expired"].includes(String(item.status || ""))
  ) || null;
}

function handoffStatusLabel(status) {
  const value = String(status || "");
  if (value === "paused") return text("browser_handoff_status_paused", "Paused");
  if (value === "dispatching") {
    return text("browser_handoff_status_starting", "Starting…");
  }
  return text("browser_handoff_status_active", "Active");
}

function sourceStatusLabel(source) {
  const status = String(source && source.status || "");
  if (status === "ready") {
    return text("browser_sources_status_ready", "Ready");
  }
  if (status === "checking") {
    return text("browser_sources_status_checking", "Checking…");
  }
  if (status === "login_required") {
    return text("browser_sources_status_login_required", "Sign-in required");
  }
  if (status === "never_checked") {
    return text("browser_sources_status_never_checked", "Not checked yet");
  }
  if (status === "blocked") {
    return text("browser_sources_status_blocked", "Blocked");
  }
  if (status === "page_changed") {
    return text("browser_sources_status_page_changed", "Page changed");
  }
  return text("browser_sources_status_error", "Needs attention");
}

function renderAgentOptions() {
  const handoffValue = String(elements.handoffAgent && elements.handoffAgent.value || "");
  const sourceValue = String(elements.sourceAgent && elements.sourceAgent.value || "");
  if (elements.handoffAgent) {
    elements.handoffAgent.replaceChildren();
    handoffAgents
      .filter((item) => item && item.online !== false && item.name)
      .forEach((agent) => {
        const option = document.createElement("option");
        option.value = agent.name;
        option.textContent = agent.label || agent.name;
        elements.handoffAgent.appendChild(option);
      });
    if (
      handoffValue &&
      [...elements.handoffAgent.options].some((option) => option.value === handoffValue)
    ) {
      elements.handoffAgent.value = handoffValue;
    }
  }
  if (elements.sourceAgent) {
    elements.sourceAgent.replaceChildren();
    const all = document.createElement("option");
    all.value = "";
    all.textContent = text("browser_sources_all_agents", "All Agents");
    elements.sourceAgent.appendChild(all);
    handoffAgents
      .filter((item) => item && item.online !== false && item.name)
      .forEach((agent) => {
        const option = document.createElement("option");
        option.value = agent.name;
        option.textContent = agent.label || agent.name;
        elements.sourceAgent.appendChild(option);
      });
    if (
      sourceValue &&
      ![...elements.sourceAgent.options].some((option) => option.value === sourceValue)
    ) {
      const retained = document.createElement("option");
      retained.value = sourceValue;
      retained.textContent = sourceValue;
      elements.sourceAgent.appendChild(retained);
    }
    if (sourceValue) {
      elements.sourceAgent.value = sourceValue;
    }
  }
}

async function loadHandoffAgents({ force = false } = {}) {
  if ((handoffAgentsLoaded && !force) || !api.handoffAgents) {
    renderAgentOptions();
    return;
  }
  const payload = await requestState(() => api.handoffAgents());
  if (payload && payload.ok !== false && Array.isArray(payload.agents)) {
    handoffAgents = payload.agents;
    handoffAgentsLoaded = true;
  } else {
    handoffAgents = [];
  }
  renderAgentOptions();
  if (currentState.panel === "sources") {
    syncSourceForm(currentState, { force: true });
  }
  renderHandoff(currentState);
  renderSources(currentState);
}

function syncSourceForm(state, { force = false } = {}) {
  if (!elements.sourceForm) return;
  const pageSource = state.page_information_source || null;
  const key = `${String(state.active_tab_id || "")}:${String(pageSource && pageSource.id || "")}`;
  if (!force && sourceFormContextKey === key) return;
  sourceFormContextKey = key;
  sourceAliasEdited = Boolean(pageSource);
  elements.sourceId.value = String(pageSource && pageSource.id || "");
  elements.sourceName.value = String(
    pageSource && pageSource.name || state.title || ""
  ).slice(0, 120);
  elements.sourceAlias.value = String(
    pageSource && pageSource.alias || normaliseSourceAlias(state.title || "")
  );
  elements.sourceInstructions.value = String(pageSource && pageSource.instructions || "");
  elements.sourceFreshness.value = String(
    Math.max(1, Number(pageSource && pageSource.freshness_minutes) || 60)
  );
  const allowedAgent = String(
    pageSource &&
    Array.isArray(pageSource.allowed_agents) &&
    pageSource.allowed_agents.length === 1
      ? pageSource.allowed_agents[0]
      : !pageSource
        ? (
          handoffAgents.find(
            (item) => item && item.primary === true && item.online !== false
          )?.name ||
          handoffAgents.find((item) => item && item.online !== false)?.name ||
          ""
        )
        : ""
  );
  if (
    allowedAgent &&
    ![...elements.sourceAgent.options].some((option) => option.value === allowedAgent)
  ) {
    const retained = document.createElement("option");
    retained.value = allowedAgent;
    retained.textContent = allowedAgent;
    elements.sourceAgent.appendChild(retained);
  }
  elements.sourceAgent.value = allowedAgent;
  const permissions = pageSource && pageSource.permissions || {};
  elements.sourceRefresh.checked = permissions.refresh !== false;
  elements.sourceNavigation.checked = permissions.same_origin_navigation !== false;
}

function renderHandoff(state) {
  if (!elements.handoffPanel) return;
  const open = state.panel === "handoff";
  const privateTab = Boolean(
    Array.isArray(state.tabs) &&
    state.tabs.find((item) => item.tab_id === state.active_tab_id)?.private
  );
  const handoff = currentTabHandoff(state);
  const occupancy = Array.isArray(state.agent_occupancy)
    ? state.agent_occupancy.find(
      (item) =>
        item &&
        (
          item.active === true ||
          item.tab_id === state.active_tab_id
        )
    )
    : null;
  const paused = Boolean(handoff && handoff.status === "paused");
  const agentControlsTab = Boolean(handoff || occupancy);
  const actionLabel = paused
    ? text("browser_handoff_paused_action", "Agent paused")
    : agentControlsTab
      ? text("browser_handoff_controlling", "Agent controlling")
      : text("browser_handoff", "Hand to Agent");
  elements.handoffPanel.hidden = !open;
  elements.handoffButton.setAttribute("aria-pressed", open ? "true" : "false");
  elements.handoffButton.dataset.state = paused
    ? "paused"
    : agentControlsTab
      ? "active"
      : "idle";
  elements.handoffButton.setAttribute("aria-label", actionLabel);
  elements.handoffButton.title = actionLabel;
  if (elements.handoffLabel) elements.handoffLabel.textContent = actionLabel;
  if (elements.menuHandoffButton) {
    elements.menuHandoffButton.setAttribute("aria-pressed", open ? "true" : "false");
    elements.menuHandoffButton.setAttribute("aria-label", actionLabel);
    elements.menuHandoffButton.dataset.state = elements.handoffButton.dataset.state;
  }
  if (elements.menuHandoffLabel) {
    elements.menuHandoffLabel.textContent = actionLabel;
  }
  const actionDisabled =
    privateTab || !String(state.url || "").startsWith("http");
  elements.handoffButton.disabled = actionDisabled;
  if (elements.menuHandoffButton) {
    elements.menuHandoffButton.disabled = actionDisabled;
  }
  elements.handoffPageTitle.textContent = String(state.title || state.url || "");
  elements.handoffPageUrl.textContent = String(state.url || "");
  elements.handoffActive.hidden = !handoff;
  elements.handoffForm.hidden = Boolean(handoff);
  if (handoff) {
    elements.handoffActiveTitle.textContent = text(
      "browser_handoff_active",
      "{agent} has this live tab · {status}"
    )
      .replace("{agent}", handoff.agent_name || "Agent")
      .replace("{status}", handoffStatusLabel(handoff.status));
    const snapshot = handoff.snapshot || {};
    elements.handoffActiveDetail.textContent = text(
      "browser_handoff_preserved",
      "Same tab preserved · {filled} filled fields · {permission} access"
    )
      .replace("{filled}", String(Number(snapshot.filled_field_count) || 0))
      .replace("{permission}", String(handoff.permission || "read"));
    elements.handoffPause.dataset.handoffId = handoff.id || "";
    elements.handoffStop.dataset.handoffId = handoff.id || "";
    const pauseLabel = document.getElementById("browser-handoff-pause-label");
    if (pauseLabel) {
      pauseLabel.textContent = paused
        ? text("browser_handoff_resume", "Resume")
        : text("browser_handoff_pause", "Pause");
    }
  }
  const available = handoffAgents.some((item) => item && item.online !== false);
  elements.handoffStart.disabled = handoffBusy || privateTab || !available;
}

function renderHandoffApproval(state) {
  if (!elements.handoffApproval) return;
  const approval = state && state.handoff_approval;
  elements.handoffApproval.hidden = !approval;
  if (!approval) return;
  elements.handoffApproval.dataset.approvalId = approval.id || "";
  elements.handoffApprovalText.textContent = text(
    "browser_handoff_confirmation_text",
    "{agent} wants to perform this action: {action}"
  )
    .replace("{agent}", approval.agent_name || "Agent")
    .replace("{action}", approval.label || approval.action || "");
}

function renderSources(state) {
  if (!elements.sourcesPanel) return;
  const open = state.panel === "sources";
  const pageSource = state.page_information_source || null;
  const sourceSaved = Boolean(pageSource);
  const actionLabel = sourceSaved
    ? text("browser_sources_set_done", "Information source")
    : text("browser_sources_set", "Set as source");
  const actionIcon = sourceSaved ? "copied" : "sources";
  const privateTab = Boolean(
    Array.isArray(state.tabs) &&
    state.tabs.find((item) => item.tab_id === state.active_tab_id)?.private
  );
  elements.sourcesPanel.hidden = !open;
  elements.sourcesButton.setAttribute("aria-pressed", open ? "true" : "false");
  elements.sourcesButton.setAttribute("aria-label", actionLabel);
  elements.sourcesButton.title = actionLabel;
  elements.sourcesButton.dataset.state = sourceSaved ? "saved" : "idle";
  if (elements.sourcesLabel) elements.sourcesLabel.textContent = actionLabel;
  if (elements.sourcesIcon) {
    window.WorkbenchIcons.mount(elements.sourcesIcon, actionIcon);
  }
  if (elements.menuSourcesButton) {
    elements.menuSourcesButton.setAttribute("aria-pressed", open ? "true" : "false");
    elements.menuSourcesButton.setAttribute("aria-label", actionLabel);
    elements.menuSourcesButton.dataset.state = sourceSaved ? "saved" : "idle";
  }
  if (elements.menuSourcesLabel) {
    elements.menuSourcesLabel.textContent = actionLabel;
  }
  if (elements.menuSourcesIcon) {
    window.WorkbenchIcons.mount(elements.menuSourcesIcon, actionIcon);
  }
  if (open) syncSourceForm(state);
  elements.sourceForm.hidden = privateTab;
  if (elements.sourcesPrivateNote) elements.sourcesPrivateNote.hidden = !privateTab;
  elements.sourceSave.disabled = sourceBusy || privateTab;
  const saveLabel = document.getElementById("browser-source-save-label");
  if (saveLabel) {
    saveLabel.textContent = elements.sourceId.value
      ? text("browser_sources_update", "Update information source")
      : text("browser_sources_save", "Set as information source");
  }
  elements.sourcesList.replaceChildren();
  const sources = Array.isArray(state.information_sources)
    ? state.information_sources
    : [];
  sources.forEach((source) => {
    const item = document.createElement("li");
    item.className = "browser-history-item browser-source-item";
    const main = document.createElement("div");
    main.className = "browser-history-item-main";
    const title = document.createElement("strong");
    title.className = "browser-history-item-title";
    title.textContent = source.name || source.reference || "";
    const reference = document.createElement("span");
    reference.className = "browser-source-reference";
    reference.textContent = source.reference || `#${source.alias || ""}`;
    const detail = document.createElement("small");
    detail.className = "browser-history-item-url";
    const checkedAt = Date.parse(String(source.last_checked_at || ""));
    const checkedLabel = Number.isFinite(checkedAt)
      ? new Intl.DateTimeFormat(currentState.locale || "en", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(checkedAt))
      : "";
    detail.textContent = [
      sourceStatusLabel(source),
      checkedLabel,
      source.origin || source.url || "",
    ].filter(Boolean).join(" · ");
    main.append(title, reference, detail);

    const actions = document.createElement("div");
    actions.className = "browser-history-item-actions";
    const actionSpecs = [
      ["check", "browser_sources_check", "Check now"],
      ["open", "browser_sources_open", "Open"],
      ["delete", "browser_sources_delete", "Delete"],
    ];
    actionSpecs.forEach(([action, key, fallback]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "browser-text-button secondary";
      button.dataset.sourceAction = action;
      button.dataset.sourceId = source.id || "";
      button.dataset.sourceUrl = source.url || "";
      button.textContent = text(key, fallback);
      button.disabled = sourceBusy || (action === "check" && source.status === "checking");
      actions.appendChild(button);
    });
    item.append(main, actions);
    elements.sourcesList.appendChild(item);
  });
  elements.sourcesEmpty.hidden = sources.length > 0;
}


function positionOverflowMenu() {
  if (!elements.overflowMenu || !elements.menuButton) return;
  const button = elements.menuButton.getBoundingClientRect();
  const menu = elements.overflowMenu;
  // Force layout so scrollHeight is accurate after un-hiding.
  menu.style.visibility = "hidden";
  menu.hidden = false;
  const menuWidth = menu.offsetWidth;
  const menuHeight = Math.min(menu.scrollHeight, menu.offsetHeight);
  const spacing = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--ui-space-2")
  );
  const gap = Number.isFinite(spacing) ? spacing : 8;
  const edge = gap;
  let top = button.bottom + gap;
  let left =
    document.documentElement.dir === "rtl"
      ? button.left
      : button.right - menuWidth;
  if (left < edge) left = edge;
  if (left + menuWidth > window.innerWidth - edge) {
    left = Math.max(edge, window.innerWidth - menuWidth - edge);
  }
  if (top + menuHeight > window.innerHeight - edge) {
    // Prefer flipping above the button when there is not enough room below.
    const above = button.top - gap - menuHeight;
    top = above >= edge ? above : Math.max(edge, window.innerHeight - menuHeight - edge);
  }
  menu.style.top = `${Math.round(top)}px`;
  menu.style.left = `${Math.round(left)}px`;
  menu.style.right = "auto";
  menu.style.visibility = "";
}

function setMoreToolsOpen(open) {
  if (!elements.moreTools || !elements.moreToolsGroup) return;
  const expanded = open === true;
  elements.moreTools.setAttribute("aria-expanded", expanded ? "true" : "false");
  elements.moreToolsGroup.hidden = !expanded;
  if (elements.overflowMenu && !elements.overflowMenu.hidden) {
    positionOverflowMenu();
  }
}

async function setOverflowMenuOpen(open) {
  if (!elements.overflowMenu || !elements.menuButton) return;
  const next = open === true;
  elements.menuButton.setAttribute("aria-expanded", next ? "true" : "false");

  if (next) {
    menuReturnFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : elements.menuButton;
    // Detach the native page view before opening this themed HTML popover.
    let overlayState = null;
    if (api && typeof api.setChromeOverlay === "function") {
      try {
        overlayState = await api.setChromeOverlay(true);
      } catch (_error) {
        /* keep UI usable even if IPC fails */
      }
    }
    if (elements.overflowSnapshot) {
      elements.overflowSnapshot.src = String(
        overlayState && overlayState.overlay_snapshot || ""
      );
    }
    setMoreToolsOpen(false);
    if (elements.overflowScrim) elements.overflowScrim.hidden = false;
    positionOverflowMenu();
    elements.overflowMenu.hidden = false;
    queueMicrotask(() => {
      const first = elements.overflowMenu.querySelector(
        'button:not(:disabled), input:not(:disabled)'
      );
      if (first instanceof HTMLElement) first.focus();
    });
  } else {
    elements.overflowMenu.hidden = true;
    if (elements.overflowScrim) elements.overflowScrim.hidden = true;
    elements.overflowMenu.style.top = "";
    elements.overflowMenu.style.left = "";
    elements.overflowMenu.style.right = "";
    elements.overflowMenu.style.visibility = "";
    setMoreToolsOpen(false);
    if (elements.overflowSnapshot) elements.overflowSnapshot.removeAttribute("src");
    if (api && typeof api.setChromeOverlay === "function") {
      try {
        await api.setChromeOverlay(false);
      } catch (_error) {
        /* keep UI usable even if IPC fails */
      }
    }
  }
}

function closeOverflowMenu({ restoreFocus = true } = {}) {
  void setOverflowMenuOpen(false).then(() => {
    if (restoreFocus && menuReturnFocus instanceof HTMLElement) {
      menuReturnFocus.focus();
    }
    menuReturnFocus = null;
  });
}

function render(state) {
  const previousPanel = String(currentState.panel || "");
  const previousActiveTabId = String(currentState.active_tab_id || "");
  currentState = state && typeof state === "object" ? state : {};
  if (
    bookmarkEditorState &&
    (currentState.locked !== false ||
      (previousPanel === "bookmarks" && currentState.panel !== "bookmarks"))
  ) {
    closeBookmarkEditor();
  }
  const sidePanelWidth = Math.max(
    0,
    Number(currentState.side_panel_width) || 0
  );
  document.documentElement.style.setProperty(
    "--browser-side-panel-width",
    `${sidePanelWidth}px`
  );
  document.body.dataset.sidePanel =
    currentState.panel && sidePanelWidth > 0 ? "true" : "false";
  strings = currentState.strings && typeof currentState.strings === "object"
    ? currentState.strings
    : strings;
  applyStrings();

  const locked = currentState.locked !== false;
  document.body.dataset.locked = locked ? "true" : "false";
  elements.chrome.hidden = locked;
  elements.gate.hidden = !locked;
  elements.setupForm.hidden = !locked || currentState.configured === true;
  elements.unlockForm.hidden = !locked || currentState.configured !== true;
  elements.reset.hidden = currentState.configured !== true;
  elements.message.textContent = errorMessage(currentState);
  const invalidField = applyPinErrorState(currentState);

  if (locked) {
    elements.historyPanel.hidden = true;
    elements.bookmarksPanel.hidden = true;
    elements.downloadsPanel.hidden = true;
    elements.permissionsPanel.hidden = true;
    if (elements.passwordsPanel) elements.passwordsPanel.hidden = true;
    if (elements.auditPanel) elements.auditPanel.hidden = true;
    if (elements.policyPanel) elements.policyPanel.hidden = true;
    if (elements.summaryPanel) elements.summaryPanel.hidden = true;
    if (elements.handoffPanel) elements.handoffPanel.hidden = true;
    if (elements.sourcesPanel) elements.sourcesPanel.hidden = true;
    if (elements.handoffApproval) elements.handoffApproval.hidden = true;
    if (elements.occupancyBanner) elements.occupancyBanner.hidden = true;
    if (elements.vaultApproval) elements.vaultApproval.hidden = true;
    elements.bookmarkBar.hidden = true;
    elements.findBar.hidden = true;
    elements.downloadShelf.hidden = true;
    queueMicrotask(() => {
      if (invalidField) pinFields[invalidField].focus();
      else if (currentState.configured) elements.pin.focus();
      else elements.newPin.focus();
    });
    return;
  }

  showStateError(currentState);
  renderTabs(currentState);
  renderBookmarkBar(currentState);
  renderFindBar(currentState);
  renderDownloadShelf(currentState);
  renderVaultChrome(currentState);
  renderOccupancy(currentState);
  renderHandoffApproval(currentState);

  if (
    document.activeElement !== elements.address ||
    String(currentState.active_tab_id || "") !== previousActiveTabId
  ) {
    elements.address.value = String(currentState.url || "");
  }
  const secureConnection = /^https:/iu.test(String(currentState.url || ""));
  const connectionLabel = secureConnection
    ? text("browser_connection_secure", "Secure connection")
    : text("browser_connection_not_secure", "Not secure");
  elements.addressSecurity.dataset.secure = secureConnection ? "true" : "false";
  elements.addressSecurity.title = connectionLabel;
  elements.addressSecurity.setAttribute("aria-label", connectionLabel);
  window.WorkbenchIcons.mount(
    elements.addressSecurity,
    secureConnection ? "lock" : "browser"
  );
  elements.back.disabled = !currentState.can_go_back;
  elements.forward.disabled = !currentState.can_go_forward;
  const tabLimitReached =
    Number(currentState.tab_count || 0) >= Number(currentState.max_tabs || 20);
  elements.newTab.disabled = tabLimitReached;
  elements.menuNewTab.disabled = tabLimitReached;
  elements.newPrivateTab.disabled = tabLimitReached;
  elements.reopenClosedTab.disabled = currentState.can_reopen_closed_tab !== true;
  const zoomPercent = Math.max(50, Math.min(200, Number(currentState.zoom_percent) || 100));
  elements.zoomReset.textContent = `${zoomPercent}%`;
  elements.zoomOut.disabled = zoomPercent <= 50;
  elements.zoomIn.disabled = zoomPercent >= 200;
  elements.pageStatus.textContent = currentState.loading
    ? text("browser_loading", "Loading…")
    : String(currentState.title || currentState.url || "");

  window.WorkbenchIcons.mount(
    elements.reload,
    currentState.loading ? "close" : "reload"
  );
  const starred = currentState.page_bookmarked === true;
  window.WorkbenchIcons.mount(elements.star, starred ? "star-filled" : "star");
  elements.star.classList.toggle("browser-star-active", starred);
  elements.star.setAttribute("aria-pressed", starred ? "true" : "false");

  if (elements.agentRow) {
    elements.agentRow.hidden = currentState.debug_runtime !== true;
  }
  if (elements.agentMenuSep) {
    elements.agentMenuSep.hidden = currentState.debug_runtime !== true;
  }
  if (elements.agentToggle) {
    elements.agentToggle.checked = currentState.agent_control_enabled === true;
    elements.agentToggle.setAttribute(
      "aria-checked",
      currentState.agent_control_enabled === true ? "true" : "false"
    );
  }
  if (elements.agentState) {
    elements.agentState.hidden =
      currentState.debug_runtime !== true || currentState.agent_control_enabled !== true;
  }
  if (elements.agentState && !elements.agentState.hidden) {
    const active = currentState.agent_control_active === true;
    elements.agentState.dataset.active = active ? "true" : "false";
    elements.agentState.textContent = active
      ? text("browser_agent_connected", "Agent connected")
      : text("browser_agent_disconnected", "Agent disconnected");
  }

  const historyOpen = currentState.panel === "history";
  const bookmarksOpen = currentState.panel === "bookmarks";
  const downloadsOpen = currentState.panel === "downloads";
  const permissionsOpen = currentState.panel === "permissions";
  const passwordsOpen = currentState.panel === "passwords";
  const auditOpen = currentState.panel === "audit";
  const policyOpen = currentState.panel === "policy";
  const summaryOpen = currentState.panel === "summary";
  const handoffOpen = currentState.panel === "handoff";
  const sourcesOpen = currentState.panel === "sources";
  elements.historyPanel.hidden = !historyOpen;
  elements.bookmarksPanel.hidden = !bookmarksOpen;
  elements.downloadsPanel.hidden = !downloadsOpen;
  elements.permissionsPanel.hidden = !permissionsOpen;
  if (elements.passwordsPanel) elements.passwordsPanel.hidden = !passwordsOpen;
  if (elements.auditPanel) elements.auditPanel.hidden = !auditOpen;
  if (elements.policyPanel) elements.policyPanel.hidden = !policyOpen;
  if (elements.summaryPanel) elements.summaryPanel.hidden = !summaryOpen;
  renderHandoff(currentState);
  renderSources(currentState);
  elements.historyButton.setAttribute("aria-pressed", historyOpen ? "true" : "false");
  elements.bookmarksButton.setAttribute("aria-pressed", bookmarksOpen ? "true" : "false");
  elements.downloadsButton.setAttribute("aria-pressed", downloadsOpen ? "true" : "false");
  elements.permissionsButton.setAttribute("aria-pressed", permissionsOpen ? "true" : "false");
  if (elements.passwordsButton) elements.passwordsButton.setAttribute("aria-pressed", passwordsOpen ? "true" : "false");
  if (historyOpen) {
    void loadHistory(historyQuery);
    if (document.activeElement !== elements.historySearch) {
      queueMicrotask(() => elements.historySearch.focus());
    }
  }
  if (bookmarksOpen) {
    void loadBookmarks(bookmarksQuery);
    if (!bookmarkEditorState && document.activeElement !== elements.bookmarksSearch) {
      queueMicrotask(() => {
        if (!bookmarkEditorState) elements.bookmarksSearch.focus();
      });
    }
  }
  if (downloadsOpen) void loadDownloadsPanel();
  if (permissionsOpen) void loadPermissionsPanel();
  if (passwordsOpen) void loadPasswordsPanel();
  if (auditOpen) void loadAuditPanel();
  if (policyOpen) void loadPolicyPanel();
  if ((handoffOpen || sourcesOpen) && !handoffAgentsLoaded) {
    void loadHandoffAgents();
  }
  if (handoffOpen && previousPanel !== "handoff") {
    queueMicrotask(() => {
      if (elements.handoffAgent && !elements.handoffAgent.disabled) {
        elements.handoffAgent.focus();
      }
    });
  }
  if (sourcesOpen && previousPanel !== "sources") {
    syncSourceForm(currentState, { force: true });
    queueMicrotask(() => elements.sourceName.focus());
  }
  if (summaryOpen) {
    renderSummaryPanel();
    if (previousPanel !== "summary") {
      queueMicrotask(() => elements.summaryClose.focus());
    }
  }
}

elements.setupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const pin = validatedPin(elements.newPin, "newPin");
  if (pin == null) return;
  const confirmation = validatedPin(elements.confirmPin, "confirmPin");
  if (confirmation == null) return;
  if (pin !== confirmation) {
    render({
      ...currentState,
      error_code: "pin_mismatch",
      error_field: "confirmPin",
    });
    return;
  }
  render(await requestState(() => api.setupPin(pin)));
  elements.newPin.value = "";
  elements.confirmPin.value = "";
});

elements.unlockForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const pin = validatedPin(elements.pin, "pin");
  if (pin == null) return;
  render(await requestState(() => api.unlock(pin)));
  elements.pin.value = "";
});

elements.addressForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  render(await api.navigate(elements.address.value));
});
elements.back.addEventListener("click", async () => render(await api.back()));
elements.forward.addEventListener("click", async () => render(await api.forward()));
elements.reload.addEventListener("click", async () => render(await api.reload()));
async function openNewTab({ private: isPrivate = false } = {}) {
  const state = await requestState(() => api.newTab("", { private: isPrivate }));
  render(state);
  if (state && state.ok !== false) {
    queueMicrotask(() => {
      elements.address.focus();
      elements.address.select();
    });
  }
}
elements.newTab.addEventListener("click", async () => openNewTab());
elements.menuNewTab.addEventListener("click", async () => openNewTab());
elements.newPrivateTab.addEventListener("click", async () =>
  openNewTab({ private: true })
);
elements.reopenClosedTab.addEventListener("click", async () => {
  render(await requestState(() => api.reopenClosedTab()));
});
elements.zoomOut.addEventListener("click", async () => {
  render(await requestState(() => api.setZoom("out")));
});
elements.zoomReset.addEventListener("click", async () => {
  render(await requestState(() => api.setZoom("reset")));
});
elements.zoomIn.addEventListener("click", async () => {
  render(await requestState(() => api.setZoom("in")));
});
elements.findToggle.addEventListener("click", async () => {
  if (currentState.find_open) {
    render(await requestState(() => api.findStop()));
  } else {
    render(
      await requestState(() =>
        api.find({ text: elements.findInput.value || "", findNext: false })
      )
    );
    queueMicrotask(() => elements.findInput.focus());
  }
});
elements.findInput.addEventListener("keydown", async (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    render(
      await requestState(() =>
        api.find({
          text: elements.findInput.value,
          forward: !event.shiftKey,
          findNext: true,
        })
      )
    );
  } else if (event.key === "Escape") {
    render(await requestState(() => api.findStop()));
  }
});
elements.findInput.addEventListener("input", async () => {
  render(
    await requestState(() =>
      api.find({ text: elements.findInput.value, findNext: false })
    )
  );
});
elements.findNext.addEventListener("click", async () => {
  render(
    await requestState(() =>
      api.find({ text: elements.findInput.value, forward: true, findNext: true })
    )
  );
});
elements.findPrev.addEventListener("click", async () => {
  render(
    await requestState(() =>
      api.find({ text: elements.findInput.value, forward: false, findNext: true })
    )
  );
});
elements.findClose.addEventListener("click", async () => {
  render(await requestState(() => api.findStop()));
});
elements.downloadsButton.addEventListener("click", async () => {
  const next = currentState.panel === "downloads" ? "" : "downloads";
  render(await requestState(() => api.setPanel(next)));
});
elements.downloadShelfOpen.addEventListener("click", async () => {
  render(await requestState(() => api.setPanel("downloads")));
});
elements.downloadsClose.addEventListener("click", async () => {
  render(await requestState(() => api.setPanel("")));
});
elements.downloadsClear.addEventListener("click", async () => {
  render(await requestState(() => api.downloadClearCompleted()));
  await loadDownloadsPanel();
});
elements.permissionsButton.addEventListener("click", async () => {
  const next = currentState.panel === "permissions" ? "" : "permissions";
  render(await requestState(() => api.setPanel(next)));
});
elements.permissionsClose.addEventListener("click", async () => {
  render(await requestState(() => api.setPanel("")));
});
elements.permissionsClearAll.addEventListener("click", async () => {
  await api.permissionClear({ all: true });
  await loadPermissionsPanel();
});


if (elements.auditButton) {
  elements.auditButton.addEventListener("click", async () => {
    const next = currentState.panel === "audit" ? "" : "audit";
    render(await requestState(() => api.setPanel(next)));
  });
}
if (elements.auditClose) {
  elements.auditClose.addEventListener("click", async () => {
    render(await requestState(() => api.setPanel("")));
  });
}
if (elements.auditClear) {
  elements.auditClear.addEventListener("click", async () => {
    render(await requestState(() => api.auditClear()));
    await loadAuditPanel();
  });
}
if (elements.policyButton) {
  elements.policyButton.addEventListener("click", async () => {
    const next = currentState.panel === "policy" ? "" : "policy";
    render(await requestState(() => api.setPanel(next)));
  });
}
if (elements.policyClose) {
  elements.policyClose.addEventListener("click", async () => {
    render(await requestState(() => api.setPanel("")));
  });
}
if (elements.policyModeOpen) {
  elements.policyModeOpen.addEventListener("change", async () => {
    if (elements.policyModeOpen.checked) {
      render(await requestState(() => api.domainPolicySet({ mode: "open" })));
    }
  });
}
if (elements.policyModeAllowlist) {
  elements.policyModeAllowlist.addEventListener("change", async () => {
    if (elements.policyModeAllowlist.checked) {
      render(await requestState(() => api.domainPolicySet({ mode: "allowlist" })));
    }
  });
}
if (elements.policyAddDeny) {
  elements.policyAddDeny.addEventListener("click", async () => {
    const host = elements.policyHost ? elements.policyHost.value : "";
    if (!host) return;
    render(await requestState(() => api.domainPolicySet({ add_deny: host })));
    if (elements.policyHost) elements.policyHost.value = "";
    await loadPolicyPanel();
  });
}
if (elements.policyAddAllow) {
  elements.policyAddAllow.addEventListener("click", async () => {
    const host = elements.policyHost ? elements.policyHost.value : "";
    if (!host) return;
    render(await requestState(() => api.domainPolicySet({ add_allow: host })));
    if (elements.policyHost) elements.policyHost.value = "";
    await loadPolicyPanel();
  });
}
if (elements.pageSummaryButton) {
  elements.pageSummaryButton.addEventListener("click", async () => {
    const payload = await requestState(() => api.pageSummary());
    summaryPayload = parseSummaryPayload(payload);
    if (!summaryPayload) {
      showFeedback(
        text("browser_action_failed", "That browser action could not be completed. Try again."),
        { tone: "danger" }
      );
      return;
    }
    render(await requestState(() => api.setPanel("summary")));
  });
}
if (elements.exportPdfButton) {
  elements.exportPdfButton.addEventListener("click", async () => {
    const payload = await requestState(() => api.exportPdf());
    if (payload && payload.ok) {
      showFeedback(
        text("browser_export_pdf_done", "Page saved as PDF."),
        { tone: "success", timeout: 5200 }
      );
    } else {
      showFeedback(
        text("browser_action_failed", "That browser action could not be completed. Try again."),
        { tone: "danger" }
      );
    }
  });
}
if (elements.summaryClose) {
  elements.summaryClose.addEventListener("click", async () => {
    render(await requestState(() => api.setPanel("")));
  });
}
if (elements.summaryCopy) {
  elements.summaryCopy.addEventListener("click", async () => {
    if (!summarySourceText) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(summarySourceText);
      } else {
        const copySource = document.createElement("textarea");
        copySource.value = summarySourceText;
        copySource.setAttribute("aria-hidden", "true");
        copySource.className = "browser-copy-source";
        document.body.appendChild(copySource);
        copySource.select();
        const copied = document.execCommand("copy");
        copySource.remove();
        if (!copied) throw new Error("copy failed");
      }
      showFeedback(
        text("browser_page_summary_copied", "Summary copied."),
        { tone: "success" }
      );
    } catch (_error) {
      showFeedback(
        text("browser_action_failed", "That browser action could not be completed. Try again."),
        { tone: "danger" }
      );
    }
  });
}

async function toggleHandoffPanel({ fromMenu = false } = {}) {
  if (fromMenu && elements.overflowMenu && !elements.overflowMenu.hidden) {
    await setOverflowMenuOpen(false);
    menuReturnFocus = null;
  }
  const next = currentState.panel === "handoff" ? "" : "handoff";
  render(await requestState(() => api.setPanel(next)));
  if (next) void loadHandoffAgents();
  else if (fromMenu && elements.menuButton) {
    queueMicrotask(() => elements.menuButton.focus());
  }
}
if (elements.handoffButton) {
  elements.handoffButton.addEventListener("click", () => {
    void toggleHandoffPanel();
  });
}
if (elements.menuHandoffButton) {
  elements.menuHandoffButton.addEventListener("click", (event) => {
    event.stopPropagation();
    void toggleHandoffPanel({ fromMenu: true });
  });
}
if (elements.handoffClose) {
  elements.handoffClose.addEventListener("click", async () => {
    render(await requestState(() => api.setPanel("")));
  });
}
if (elements.handoffForm) {
  elements.handoffForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (handoffBusy) return;
    const selectedPermission = elements.handoffForm.querySelector(
      'input[name="browser-handoff-permission"]:checked'
    );
    handoffBusy = true;
    renderHandoff(currentState);
    const state = await requestState(() =>
      api.handoffStart({
        agent_name: elements.handoffAgent.value,
        task: elements.handoffTask.value,
        permission: selectedPermission ? selectedPermission.value : "read",
        confirm_high_impact: elements.handoffConfirmImpact.checked,
      })
    );
    handoffBusy = false;
    render(state);
    if (state && state.ok !== false) {
      showFeedback(
        text("browser_handoff_started", "The Agent now has this exact live tab."),
        { tone: "success", timeout: 5200 }
      );
    }
  });
}

async function controlCurrentHandoff(action, id = "") {
  const handoff = currentTabHandoff(currentState);
  const handoffId = String(id || handoff && handoff.id || "");
  if (!handoffId) return;
  render(
    await requestState(() =>
      api.handoffControl({
        id: handoffId,
        action,
      })
    )
  );
}

if (elements.handoffPause) {
  elements.handoffPause.addEventListener("click", async () => {
    const handoff = currentTabHandoff(currentState);
    await controlCurrentHandoff(
      handoff && handoff.status === "paused" ? "resume" : "pause",
      elements.handoffPause.dataset.handoffId
    );
  });
}
if (elements.handoffStop) {
  elements.handoffStop.addEventListener("click", async () => {
    await controlCurrentHandoff("stop", elements.handoffStop.dataset.handoffId);
  });
}
if (elements.occupancyPause) {
  elements.occupancyPause.addEventListener("click", async () => {
    const handoff = currentTabHandoff(currentState);
    await controlCurrentHandoff(
      handoff && handoff.status === "paused" ? "resume" : "pause",
      elements.occupancyPause.dataset.handoffId
    );
  });
}
if (elements.occupancyStop) {
  elements.occupancyStop.addEventListener("click", async () => {
    await controlCurrentHandoff("stop", elements.occupancyStop.dataset.handoffId);
  });
}
async function resolveVisibleHandoffApproval(decision) {
  const id = String(
    elements.handoffApproval && elements.handoffApproval.dataset.approvalId || ""
  );
  if (!id) return;
  render(
    await requestState(() =>
      api.handoffApproval({
        id,
        decision,
      })
    )
  );
}
if (elements.handoffApprove) {
  elements.handoffApprove.addEventListener("click", async () => {
    await resolveVisibleHandoffApproval("approve");
  });
}
if (elements.handoffDeny) {
  elements.handoffDeny.addEventListener("click", async () => {
    await resolveVisibleHandoffApproval("deny");
  });
}

async function toggleSourcesPanel({ fromMenu = false } = {}) {
  if (fromMenu && elements.overflowMenu && !elements.overflowMenu.hidden) {
    await setOverflowMenuOpen(false);
    menuReturnFocus = null;
  }
  const next = currentState.panel === "sources" ? "" : "sources";
  render(await requestState(() => api.setPanel(next)));
  if (next) void loadHandoffAgents();
  else if (fromMenu && elements.menuButton) {
    queueMicrotask(() => elements.menuButton.focus());
  }
}
if (elements.sourcesButton) {
  elements.sourcesButton.addEventListener("click", () => {
    void toggleSourcesPanel();
  });
}
if (elements.menuSourcesButton) {
  elements.menuSourcesButton.addEventListener("click", (event) => {
    event.stopPropagation();
    void toggleSourcesPanel({ fromMenu: true });
  });
}
if (elements.sourcesClose) {
  elements.sourcesClose.addEventListener("click", async () => {
    render(await requestState(() => api.setPanel("")));
  });
}
if (elements.sourceName) {
  elements.sourceName.addEventListener("input", () => {
    if (!sourceAliasEdited && elements.sourceAlias) {
      elements.sourceAlias.value = normaliseSourceAlias(elements.sourceName.value);
    }
  });
}
if (elements.sourceAlias) {
  elements.sourceAlias.addEventListener("input", () => {
    sourceAliasEdited = true;
    const normalised = normaliseSourceAlias(elements.sourceAlias.value);
    if (elements.sourceAlias.value !== normalised) {
      elements.sourceAlias.value = normalised;
    }
  });
}
if (elements.sourceForm) {
  elements.sourceForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (sourceBusy) return;
    sourceBusy = true;
    renderSources(currentState);
    const selectedAgent = String(elements.sourceAgent.value || "");
    const state = await requestState(() =>
      api.sourceSave({
        id: elements.sourceId.value,
        name: elements.sourceName.value,
        alias: elements.sourceAlias.value,
        instructions: elements.sourceInstructions.value,
        freshness_minutes: Number(elements.sourceFreshness.value) || 60,
        allowed_agents: selectedAgent ? [selectedAgent] : [],
        permissions: {
          read: true,
          refresh: elements.sourceRefresh.checked,
          same_origin_navigation: elements.sourceNavigation.checked,
        },
      })
    );
    sourceBusy = false;
    sourceFormContextKey = "";
    render(state);
    if (state && state.ok !== false) {
      showFeedback(
        text(
          "browser_sources_reference",
          "Information source saved. Reference it as #{alias}."
        ).replace(
          "{alias}",
          String(state.source && state.source.alias || elements.sourceAlias.value)
        ),
        { tone: "success", timeout: 5200 }
      );
    }
  });
}
if (elements.sourcesList) {
  elements.sourcesList.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest("[data-source-action]");
    if (!(button instanceof HTMLButtonElement) || sourceBusy) return;
    const action = String(button.dataset.sourceAction || "");
    const sourceId = String(button.dataset.sourceId || "");
    if (!sourceId) return;
    if (action === "open") {
      render(
        await requestState(() =>
          api.newTab(String(button.dataset.sourceUrl || ""))
        )
      );
      return;
    }
    if (action === "delete") {
      const confirmed = window.confirm(
        text("browser_sources_delete_confirm", "Delete this information source?")
      );
      if (!confirmed) return;
      sourceBusy = true;
      renderSources(currentState);
      const state = await requestState(() => api.sourceRemove(sourceId));
      sourceBusy = false;
      sourceFormContextKey = "";
      render(state);
      return;
    }
    if (action === "check") {
      sourceBusy = true;
      renderSources(currentState);
      const payload = await requestState(() => api.sourceCheck(sourceId));
      sourceBusy = false;
      const state = await requestState(() => api.getState());
      render(payload && payload.ok === false
        ? { ...state, ok: false, error_code: payload.error_code }
        : state);
      if (payload && payload.ok !== false) {
        showFeedback(
          text("browser_sources_checked", "Information source checked."),
          { tone: "success" }
        );
      }
    }
  });
}

async function doTakeover() {
  render(await requestState(() => api.takeover()));
}
if (elements.takeoverButton) elements.takeoverButton.addEventListener("click", doTakeover);
if (elements.occupancyTakeover) elements.occupancyTakeover.addEventListener("click", doTakeover);


if (elements.menuButton && elements.overflowMenu) {
  elements.menuButton.addEventListener("click", (event) => {
    event.stopPropagation();
    void setOverflowMenuOpen(elements.overflowMenu.hidden);
  });
  elements.overflowMenu.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const item = target.closest(".browser-menu-item");
    if (!item) return;
    if (item.id === "browser-more-tools") {
      setMoreToolsOpen(item.getAttribute("aria-expanded") !== "true");
      return;
    }
    // Keep menu open only for the agent checkbox toggle.
    if (item.id === "browser-agent-control-row" || target.id === "browser-agent-control") return;
    closeOverflowMenu();
  });
  elements.overflowMenu.addEventListener("keydown", (event) => {
    const focusable = Array.from(
      elements.overflowMenu.querySelectorAll(
        'button:not(:disabled), input:not(:disabled)'
      )
    ).filter(
      (item) =>
        item instanceof HTMLElement &&
        item.getClientRects().length > 0
    );
    if (!focusable.length) return;
    const index = Math.max(0, focusable.indexOf(document.activeElement));
    let targetIndex = -1;
    if (event.key === "ArrowDown") {
      targetIndex = (index + 1) % focusable.length;
    } else if (event.key === "ArrowUp") {
      targetIndex = (index - 1 + focusable.length) % focusable.length;
    } else if (event.key === "Home") {
      targetIndex = 0;
    } else if (event.key === "End") {
      targetIndex = focusable.length - 1;
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeOverflowMenu();
      return;
    } else if (event.key === "Tab") {
      closeOverflowMenu({ restoreFocus: false });
      return;
    } else {
      return;
    }
    event.preventDefault();
    focusable[targetIndex].focus();
  });
  if (elements.overflowScrim) {
    elements.overflowScrim.addEventListener("click", () => {
      closeOverflowMenu();
    });
  }
  document.addEventListener("click", (event) => {
    if (!elements.overflowMenu || elements.overflowMenu.hidden) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (elements.menuButton.contains(target) || elements.overflowMenu.contains(target)) return;
    if (elements.overflowScrim && elements.overflowScrim.contains(target)) return;
    closeOverflowMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      elements.overflowMenu &&
      !elements.overflowMenu.hidden
    ) {
      event.preventDefault();
      closeOverflowMenu();
    }
  });
  window.addEventListener("resize", () => {
    if (elements.overflowMenu && !elements.overflowMenu.hidden) {
      positionOverflowMenu();
    }
  });
  window.addEventListener("blur", () => {
    if (elements.overflowMenu && !elements.overflowMenu.hidden) {
      closeOverflowMenu({ restoreFocus: false });
    }
  });
}

if (elements.passwordsButton) {
  elements.passwordsButton.addEventListener("click", async () => {
    const next = currentState.panel === "passwords" ? "" : "passwords";
    render(await requestState(() => api.setPanel(next)));
  });
}
if (elements.passwordsClose) {
  elements.passwordsClose.addEventListener("click", async () => {
    render(await requestState(() => api.setPanel("")));
  });
}
if (elements.passwordGenerate) {
  elements.passwordGenerate.addEventListener("click", async () => {
    const payload = await api.vaultGenerate(20);
    if (payload && payload.password) elements.passwordSecret.value = payload.password;
  });
}
if (elements.passwordSave) {
  elements.passwordSave.addEventListener("click", async () => {
    const origin = (currentState.vault && currentState.vault.page_origin) || "";
    render(
      await requestState(() =>
        api.vaultSave({
          origin,
          username: elements.passwordUsername.value,
          password: elements.passwordSecret.value,
        })
      )
    );
    elements.passwordSecret.value = "";
    await loadPasswordsPanel();
  });
}
if (elements.passwordExport) {
  elements.passwordExport.addEventListener("click", async () => {
    const payload = await api.vaultExport();
    if (!payload || !payload.export) return;
    const blob = new Blob([JSON.stringify(payload.export, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "workbench-passwords-export.json";
    anchor.click();
    URL.revokeObjectURL(url);
  });
}
if (elements.vaultFillButton) {
  elements.vaultFillButton.addEventListener("click", async () => {
    render(await requestState(() => api.vaultFill({})));
  });
}
if (elements.vaultApprove) {
  elements.vaultApprove.addEventListener("click", async () => {
    const id = elements.vaultApproval.dataset.approvalId || "";
    if (!id) return;
    render(await requestState(() => api.vaultApproveFill(id)));
  });
}
if (elements.vaultDeny) {
  elements.vaultDeny.addEventListener("click", async () => {
    const id = elements.vaultApproval.dataset.approvalId || "";
    if (!id) return;
    render(await requestState(() => api.vaultDenyFill(id)));
  });
}
elements.star.addEventListener("click", async () => {
  render(await requestState(() => api.bookmarkStar()));
});
elements.bookmarksButton.addEventListener("click", async () => {
  const next = currentState.panel === "bookmarks" ? "" : "bookmarks";
  render(await requestState(() => api.setPanel(next)));
});
elements.bookmarksClose.addEventListener("click", async () => {
  closeBookmarkEditor();
  render(await requestState(() => api.setPanel("")));
});
elements.bookmarksSearch.addEventListener("input", (event) => {
  scheduleBookmarksSearch(event.target.value);
});
elements.bookmarksFolder.addEventListener("change", async (event) => {
  bookmarksFolderId = String(event.target.value || "folder_other");
  bookmarksQuery = "";
  elements.bookmarksSearch.value = "";
  closeBookmarkEditor();
  await loadBookmarks("");
});
elements.bookmarksNewFolder.addEventListener("click", () => {
  openBookmarkEditor(null, { newFolder: true });
});
elements.bookmarkCancel.addEventListener("click", () => {
  closeBookmarkEditor();
  elements.bookmarksNewFolder.focus();
});
elements.bookmarkName.addEventListener("input", () => {
  elements.bookmarkName.removeAttribute("aria-invalid");
});
elements.bookmarkLocation.addEventListener("change", (event) => {
  if (bookmarkEditorState) {
    bookmarkEditorState.parent_id = String(event.target.value || "");
  }
});
elements.bookmarkEditor.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!bookmarkEditorState) return;
  const title = String(elements.bookmarkName.value || "").replace(/\s+/gu, " ").trim();
  if (!title) {
    elements.bookmarkName.setAttribute("aria-invalid", "true");
    elements.bookmarkName.focus();
    return;
  }
  const editor = { ...bookmarkEditorState };
  const viewParentId = bookmarksQuery ? "" : bookmarksFolderId;
  const payload =
    editor.mode === "new-folder"
      ? await api.bookmarkFolderAdd({
          title,
          parent_id: elements.bookmarkLocation.value || bookmarksFolderId,
          view_parent_id: viewParentId,
          query: bookmarksQuery,
          limit: 100,
        })
      : await api.bookmarkUpdate({
          id: editor.id,
          title,
          parent_id:
            editor.type === "url"
              ? elements.bookmarkLocation.value || editor.parent_id
              : "",
          view_parent_id: viewParentId,
          query: bookmarksQuery,
          limit: 100,
        });
  if (applyBookmarksPayload(payload)) {
    closeBookmarkEditor();
    if (editor.mode === "new-folder" && payload.folder) {
      const folderRow = elements.bookmarksList.querySelector(
        `[data-bookmark-id="${String(payload.folder.id || "")}"]`
      );
      if (folderRow) folderRow.scrollIntoView({ block: "nearest" });
    }
  }
});
elements.bookmarksToggleBar.addEventListener("click", async () => {
  render(
    await requestState(() =>
      api.bookmarkToggleBar(!(currentState.bookmark_bar_visible === true))
    )
  );
});
elements.bookmarksExport.addEventListener("click", async () => {
  const payload = await api.bookmarkExport();
  if (!payload || !payload.html) return;
  const blob = new Blob([payload.html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "workbench-bookmarks.html";
  anchor.click();
  URL.revokeObjectURL(url);
});
elements.bookmarksImport.addEventListener("click", () => {
  elements.bookmarksImportFile.click();
});
elements.bookmarksImportFile.addEventListener("change", async () => {
  const file = elements.bookmarksImportFile.files && elements.bookmarksImportFile.files[0];
  elements.bookmarksImportFile.value = "";
  if (!file) return;
  const html = await file.text();
  const payload = await api.bookmarkImport(html);
  if (applyBookmarksPayload(payload)) {
    render(await requestState(() => api.getState()));
  }
});
elements.address.addEventListener("input", (event) => {
  scheduleOmnibox(event.target.value);
});
elements.historyButton.addEventListener("click", async () => {
  const next = currentState.panel === "history" ? "" : "history";
  render(await requestState(() => api.setPanel(next)));
});
elements.historyClose.addEventListener("click", async () => {
  render(await requestState(() => api.setPanel("")));
});
elements.historySearch.addEventListener("input", (event) => {
  scheduleHistorySearch(event.target.value);
});
elements.historyClear.addEventListener("click", async () => {
  const confirmed = window.confirm(
    text(
      "browser_history_clear_confirm",
      "Clear all browsing history? Recently closed tabs are kept."
    )
  );
  if (!confirmed) return;
  const payload = await api.historyClear({ query: historyQuery, limit: 100 });
  if (payload && payload.ok !== false) {
    applyHistoryPayload(payload);
    renderHistoryLists();
  }
});
elements.lock.addEventListener("click", async () => render(await api.lock()));
elements.agentToggle.addEventListener("change", async () => {
  render(await api.setAgentControl(elements.agentToggle.checked));
});
elements.reset.addEventListener("click", async () =>
  render(await requestState(() => api.reset()))
);
Object.values(pinFields).forEach((input) => {
  input.addEventListener("input", clearPinError);
});

api.onState(render);
api.onFocusControl((control) => {
  queueMicrotask(() => {
    if (control === "find") {
      elements.findInput.focus();
      elements.findInput.select();
      return;
    }
    elements.address.focus();
    elements.address.select();
  });
});
mountIcons();
api.getState().then(render);
