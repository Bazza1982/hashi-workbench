"use strict";

const crypto = require("crypto");

const HANDOFF_PROTOCOL = "WORKBENCH_LIVE_TAB_HANDOFF_V1";
const HANDOFF_PERMISSIONS = Object.freeze(["read", "fill", "operate"]);
const HANDOFF_LEASE_IDLE_MS = 30 * 60 * 1_000;
const ACTIVE_HANDOFF_STATES = new Set(["dispatching", "active"]);
const HIGH_IMPACT_TEXT_PATTERN =
  /(?:\b(?:submit|send|pay|purchase|buy|place\s+order|delete|remove|publish|post|confirm|transfer|approve|sign)\b|送出|提交|发送|發送|付款|支付|购买|購買|下单|下單|删除|刪除|发布|發佈|确认|確認|转账|轉帳|承認|送信|支払|購入|注文|削除|公開|確認|전송|제출|결제|구매|주문|삭제|게시|확인)/iu;

const READ_ACTIONS = new Set([
  "ping",
  "status",
  "active_tab",
  "tab_list",
  "get_text",
  "get_html",
  "screenshot",
  "page_summary",
  "summarise_page",
  "summarize_page",
  "get_attribute",
  "wait_for",
  "find_in_page",
  "history_search",
  "bookmark_list",
  "bookmark_search",
  "download_list",
  "permission_list",
  "password_has",
  "agent_occupancy",
  "occupancy",
  "audit_list",
  "domain_policy_get",
  "source_list",
  "source_check",
  "source_cached",
  "information_source_list",
  "information_source_check",
  "information_source_cached",
  "handoff_status",
  "handoff_complete",
]);

const FILL_ACTIONS = new Set([
  "fill",
  "type_text",
  "select",
  "key",
  "scroll",
  "scroll_to",
  "hover",
  "find",
]);

const NON_NAVIGATING_URL_ACTIONS = new Set([
  "ping",
  "status",
  "active_tab",
  "page_summary",
  "summarise_page",
  "summarize_page",
  "find_in_page",
  "find",
  "password_has",
  "password_has_origin",
  "password_fill",
  "vault_fill",
  "handoff_status",
  "handoff_complete",
]);

const HANDOFF_SCOPED_ACTIONS = new Set([
  "ping",
  "status",
  "active_tab",
  "get_text",
  "screenshot",
  "page_summary",
  "summarise_page",
  "summarize_page",
  "wait_for",
  "find_in_page",
  "find",
  "fill",
  "type_text",
  "select",
  "key",
  "scroll",
  "scroll_to",
  "hover",
  "click",
  "back",
  "forward",
  "reload",
  "navigate",
  "password_has",
  "password_has_origin",
  "password_fill",
  "vault_fill",
  "handoff_status",
  "handoff_complete",
]);

function boundedText(value, maximum) {
  return String(value == null ? "" : value)
    .replace(/\u0000/gu, "")
    .trim()
    .slice(0, maximum);
}

function createHandoffId() {
  return `handoff_${crypto.randomBytes(12).toString("hex")}`;
}

function normaliseHandoffPermission(value) {
  const permission = boundedText(value, 24).toLowerCase();
  return HANDOFF_PERMISSIONS.includes(permission) ? permission : "read";
}

function permissionRank(value) {
  return HANDOFF_PERMISSIONS.indexOf(normaliseHandoffPermission(value));
}

function actionPermission(action, args = {}) {
  const name = boundedText(action, 80).toLowerCase().replace(/^browser_/u, "");
  if (name === "session") {
    let required = "read";
    if (args && args.url) required = "operate";
    for (const raw of Array.isArray(args && args.steps) ? args.steps : []) {
      const step = raw && typeof raw === "object" ? raw : {};
      const stepName = boundedText(step.action, 80).toLowerCase();
      const permission = stepName === "submit"
        ? "operate"
        : actionPermission(stepName, step);
      if (permissionRank(permission) > permissionRank(required)) required = permission;
    }
    return required;
  }
  if (
    boundedText(args && args.url, 8_192) &&
    !NON_NAVIGATING_URL_ACTIONS.has(name)
  ) {
    // Supplying a URL to an ordinary page action first navigates the exact
    // live tab. Read/fill grants must not be able to destroy in-page state.
    return "operate";
  }
  if (name === "fill" && args && args.submit === true) return "operate";
  if (READ_ACTIONS.has(name)) return "read";
  if (FILL_ACTIONS.has(name)) return "fill";
  return "operate";
}

function handoffAllowsAction(handoff, action, args = {}) {
  const lease = handoff && typeof handoff === "object" ? handoff : {};
  const name = boundedText(action, 80).toLowerCase().replace(/^browser_/u, "");
  if (!ACTIVE_HANDOFF_STATES.has(lease.status)) {
    return {
      allowed: false,
      required: actionPermission(action, args),
      granted: normaliseHandoffPermission(lease.permission),
      reason: "handoff_inactive",
    };
  }
  if (!HANDOFF_SCOPED_ACTIONS.has(name)) {
    return {
      allowed: false,
      required: actionPermission(action, args),
      granted: normaliseHandoffPermission(lease.permission),
      reason: "handoff_action_out_of_scope",
    };
  }
  const required = actionPermission(action, args);
  const granted = normaliseHandoffPermission(lease.permission);
  return {
    allowed: permissionRank(granted) >= permissionRank(required),
    required,
    granted,
    reason: permissionRank(granted) >= permissionRank(required)
      ? "allowed"
      : "permission_insufficient",
  };
}

function handoffHighImpactIntent(action, args = {}, evidence = {}) {
  const name = boundedText(action, 80).toLowerCase().replace(/^browser_/u, "");
  const input = args && typeof args === "object" ? args : {};
  if (name === "session") {
    for (const raw of Array.isArray(input.steps) ? input.steps : []) {
      const step = raw && typeof raw === "object" ? raw : {};
      const result = handoffHighImpactIntent(step.action, step);
      if (result.required) return result;
    }
    return { required: false, kind: "", label: "" };
  }
  if (name === "evaluate") {
    return {
      required: true,
      kind: "script",
      label: "Run page script",
    };
  }
  if (name === "navigate") {
    const rawUrl = boundedText(input.url || input.href, 8_192);
    let readableUrl = rawUrl;
    try {
      readableUrl = decodeURIComponent(rawUrl);
    } catch (_error) {
      /* malformed escapes remain inspectable as their original URL */
    }
    const match = readableUrl.match(HIGH_IMPACT_TEXT_PATTERN);
    return match
      ? {
        required: true,
        kind: boundedText(match[0], 80).toLowerCase(),
        label: "Open a potentially committing URL",
      }
      : { required: false, kind: "", label: "" };
  }
  if (name === "fill" && input.submit === true) {
    return {
      required: true,
      kind: "submit",
      label: "Submit a form",
    };
  }
  const key = boundedText(input.key || input.value, 80).toLowerCase();
  const selector = boundedText(input.selector || input.target, 500);
  const element = evidence && typeof evidence === "object" ? evidence : {};
  const elementTag = boundedText(element.tag, 40).toLowerCase();
  const elementType = boundedText(element.type, 80).toLowerCase();
  const formMethod = boundedText(element.form_method, 20).toLowerCase();
  const semanticText = [
    selector,
    input.label,
    input.text,
    input.intent,
    element.text,
    element.aria_label,
    element.name,
    element.id,
    element.href,
    element.form_action,
  ].map((item) => boundedText(item, 500)).join(" ");
  if (
    name === "submit" ||
    (name === "click" && (
      elementType === "submit" ||
      elementType === "image" ||
      (elementTag === "button" && elementType !== "button" && elementType !== "reset") ||
      HIGH_IMPACT_TEXT_PATTERN.test(semanticText)
    )) ||
    (name === "key" && key === "enter" && (
      element.in_form === true ||
      elementType === "submit" ||
      HIGH_IMPACT_TEXT_PATTERN.test(semanticText)
    ))
  ) {
    return {
      required: true,
      kind: HIGH_IMPACT_TEXT_PATTERN.test(semanticText)
        ? boundedText(semanticText.match(HIGH_IMPACT_TEXT_PATTERN)?.[0], 80).toLowerCase()
        : "submit",
      label: boundedText(
        element.text || element.aria_label || input.label || "Commit page action",
        160
      ),
    };
  }
  return { required: false, kind: "", label: "" };
}

function createHandoff(input = {}) {
  const now = new Date().toISOString();
  const task = boundedText(input.task, 4_000);
  const agentName = boundedText(input.agent_name, 120);
  const tabId = boundedText(input.tab_id, 40);
  if (!task || !agentName || !tabId) {
    return { error_code: "browser_handoff_invalid" };
  }
  return {
    handoff: {
      protocol: HANDOFF_PROTOCOL,
      id: createHandoffId(),
      tab_id: tabId,
      agent_name: agentName,
      task,
      permission: normaliseHandoffPermission(input.permission),
      // High-impact confirmation is a product invariant, not a delegable scope.
      confirm_high_impact: true,
      status: "dispatching",
      created_at: now,
      updated_at: now,
      expires_at: new Date(Date.now() + HANDOFF_LEASE_IDLE_MS).toISOString(),
      last_action_at: "",
      request_id: "",
      pause_reason: "",
      snapshot: input.snapshot && typeof input.snapshot === "object"
        ? input.snapshot
        : {},
    },
  };
}

function publicHandoff(value) {
  const handoff = value && typeof value === "object" ? value : {};
  if (!handoff.id) return null;
  const snapshot = handoff.snapshot && typeof handoff.snapshot === "object"
    ? handoff.snapshot
    : {};
  return {
    protocol: HANDOFF_PROTOCOL,
    id: boundedText(handoff.id, 80),
    tab_id: boundedText(handoff.tab_id, 40),
    agent_name: boundedText(handoff.agent_name, 120),
    task: boundedText(handoff.task, 4_000),
    permission: normaliseHandoffPermission(handoff.permission),
    confirm_high_impact: handoff.confirm_high_impact !== false,
    status: boundedText(handoff.status, 40) || "stopped",
    created_at: boundedText(handoff.created_at, 40),
    updated_at: boundedText(handoff.updated_at, 40),
    expires_at: boundedText(handoff.expires_at, 40),
    last_action_at: boundedText(handoff.last_action_at, 40),
    request_id: boundedText(handoff.request_id, 160),
    pause_reason: boundedText(handoff.pause_reason, 80),
    snapshot: {
      title: boundedText(snapshot.title, 240),
      url: boundedText(snapshot.url, 8_192),
      login_state: ["authenticated", "login_required", "unknown"].includes(snapshot.login_state)
        ? snapshot.login_state
        : "unknown",
      form_count: Math.max(0, Math.trunc(Number(snapshot.form_count) || 0)),
      field_count: Math.max(0, Math.trunc(Number(snapshot.field_count) || 0)),
      filled_field_count: Math.max(0, Math.trunc(Number(snapshot.filled_field_count) || 0)),
      scroll_x: Math.trunc(Number(snapshot.scroll_x) || 0),
      scroll_y: Math.trunc(Number(snapshot.scroll_y) || 0),
    },
  };
}

function handoffIsActive(value, now = Date.now()) {
  if (!value || !ACTIVE_HANDOFF_STATES.has(value.status)) return false;
  const expiresAt = Date.parse(String(value.expires_at || ""));
  return !Number.isFinite(expiresAt) || expiresAt > now;
}

module.exports = {
  ACTIVE_HANDOFF_STATES,
  HANDOFF_PERMISSIONS,
  HANDOFF_PROTOCOL,
  HANDOFF_LEASE_IDLE_MS,
  HANDOFF_SCOPED_ACTIONS,
  actionPermission,
  createHandoff,
  createHandoffId,
  handoffAllowsAction,
  handoffHighImpactIntent,
  handoffIsActive,
  normaliseHandoffPermission,
  publicHandoff,
};
