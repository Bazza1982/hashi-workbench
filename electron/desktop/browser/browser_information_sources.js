"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const SOURCE_SCHEMA_VERSION = 1;
const MAX_SOURCES = 50;
const MAX_SOURCE_NAME = 120;
const MAX_SOURCE_ALIAS = 48;
const MAX_SOURCE_INSTRUCTIONS = 2_000;
const MAX_SOURCE_CONTEXT = 28_000;
const DEFAULT_FRESHNESS_MINUTES = 60;
const SENSITIVE_URL_PARAMETER_PATTERN =
  /^(?:access_?token|id_?token|refresh_?token|auth_?token|session_?token|session_?id|sid|password|passwd|secret)$/iu;
const SENSITIVE_URL_FRAGMENT_PATTERN =
  /(?:^|[?&#/;])(?:access_?token|id_?token|refresh_?token|auth_?token|session_?token|session_?id|sid|password|passwd|secret)=/iu;

function boundedText(value, maximum) {
  return String(value == null ? "" : value)
    .replace(/\u0000/gu, "")
    .trim()
    .slice(0, maximum);
}

function createInformationSourceId() {
  return `src_${crypto.randomBytes(12).toString("hex")}`;
}

function normaliseSourceAlias(value) {
  return boundedText(value, MAX_SOURCE_ALIAS * 3)
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/\s+/gu, "-")
    .replace(/[^\p{L}\p{N}_-]+/gu, "")
    .replace(/[-_]{2,}/gu, "-")
    .replace(/^[-_]+|[-_]+$/gu, "")
    .slice(0, MAX_SOURCE_ALIAS);
}

function normaliseSourceUrl(value) {
  try {
    const url = new URL(boundedText(value, 8_192));
    if (!["http:", "https:"].includes(url.protocol.toLowerCase())) return "";
    url.username = "";
    url.password = "";
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_URL_PARAMETER_PATTERN.test(key)) {
        url.searchParams.delete(key);
      }
    }
    if (SENSITIVE_URL_FRAGMENT_PATTERN.test(url.hash.slice(1))) {
      url.hash = "";
    }
    return url.href;
  } catch (_error) {
    return "";
  }
}

function sourceOrigin(value) {
  try {
    return new URL(normaliseSourceUrl(value)).origin;
  } catch (_error) {
    return "";
  }
}

function uniqueAgentNames(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(
    value
      .map((item) => boundedText(item, 120))
      .filter(Boolean)
  )].slice(0, 20);
}

function normaliseSnapshot(value) {
  const source = value && typeof value === "object" ? value : {};
  const checkedAt = boundedText(source.checked_at, 40);
  const context = boundedText(source.context, MAX_SOURCE_CONTEXT);
  return {
    checked_at: checkedAt,
    url: normaliseSourceUrl(source.url),
    title: boundedText(source.title, 240),
    context,
    content_sha256: /^[a-f0-9]{64}$/iu.test(String(source.content_sha256 || ""))
      ? String(source.content_sha256).toLowerCase()
      : "",
    text_characters: Math.max(0, Math.min(
      MAX_SOURCE_CONTEXT,
      Math.trunc(Number(source.text_characters) || context.length)
    )),
    login_state: ["authenticated", "login_required", "unknown"].includes(source.login_state)
      ? source.login_state
      : "unknown",
    changed: source.changed === true,
  };
}

function normaliseInformationSource(value) {
  const source = value && typeof value === "object" ? value : {};
  const url = normaliseSourceUrl(source.url || source.entry_url);
  if (!url) return null;
  const origin = sourceOrigin(url);
  const name = boundedText(source.name, MAX_SOURCE_NAME)
    || boundedText(source.title, MAX_SOURCE_NAME)
    || new URL(url).hostname;
  const alias = normaliseSourceAlias(source.alias || name || new URL(url).hostname);
  const id = /^src_[a-z0-9_-]{8,80}$/iu.test(String(source.id || ""))
    ? String(source.id)
    : createInformationSourceId();
  if (!alias) return null;
  const permissions = source.permissions && typeof source.permissions === "object"
    ? source.permissions
    : {};
  const snapshot = normaliseSnapshot(source.snapshot);
  const lastCheckedAt = boundedText(
    source.last_checked_at || snapshot.checked_at,
    40
  );
  const lastSuccessAt = boundedText(
    source.last_success_at || (snapshot.context ? snapshot.checked_at : ""),
    40
  );
  const status = [
    "ready",
    "checking",
    "login_required",
    "page_changed",
    "blocked",
    "error",
    "never_checked",
  ].includes(source.status)
    ? source.status
    : snapshot.context
      ? "ready"
      : "never_checked";
  return {
    id,
    name,
    alias,
    url,
    origin,
    instructions: boundedText(source.instructions, MAX_SOURCE_INSTRUCTIONS),
    freshness_minutes: Math.max(
      1,
      Math.min(10_080, Math.trunc(Number(source.freshness_minutes) || DEFAULT_FRESHNESS_MINUTES))
    ),
    permissions: {
      read: true,
      refresh: permissions.refresh !== false,
      same_origin_navigation: permissions.same_origin_navigation !== false,
      download: permissions.download === true,
    },
    allowed_agents: uniqueAgentNames(source.allowed_agents),
    created_at: boundedText(source.created_at, 40) || new Date().toISOString(),
    updated_at: boundedText(source.updated_at, 40) || new Date().toISOString(),
    last_checked_at: lastCheckedAt,
    last_success_at: lastSuccessAt,
    status,
    error_code: boundedText(source.error_code, 120),
    snapshot,
  };
}

function emptyInformationSources() {
  return {
    schema_version: SOURCE_SCHEMA_VERSION,
    sources: [],
    updated_at: "",
  };
}

function normaliseInformationSources(value) {
  const input = value && typeof value === "object" ? value : {};
  const seenIds = new Set();
  const seenAliases = new Set();
  const sources = [];
  for (const raw of Array.isArray(input.sources) ? input.sources : []) {
    const source = normaliseInformationSource(raw);
    if (
      !source ||
      seenIds.has(source.id) ||
      seenAliases.has(source.alias) ||
      sources.length >= MAX_SOURCES
    ) {
      continue;
    }
    seenIds.add(source.id);
    seenAliases.add(source.alias);
    sources.push(source);
  }
  return {
    schema_version: SOURCE_SCHEMA_VERSION,
    sources,
    updated_at: boundedText(input.updated_at, 40),
  };
}

function readInformationSources(filePath) {
  try {
    return normaliseInformationSources(
      JSON.parse(fs.readFileSync(filePath, "utf8"))
    );
  } catch (_error) {
    return emptyInformationSources();
  }
}

function writeInformationSources(filePath, value) {
  const store = normaliseInformationSources(value);
  store.updated_at = new Date().toISOString();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(store, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(temporary, filePath);
  return store;
}

function findInformationSource(store, reference) {
  const sources = normaliseInformationSources(store).sources;
  const raw = reference && typeof reference === "object"
    ? reference.id || reference.source_id || reference.alias
    : reference;
  const value = boundedText(raw, 120);
  if (!value) return null;
  const alias = normaliseSourceAlias(value.replace(/^#/u, ""));
  return sources.find((item) => item.id === value || item.alias === alias) || null;
}

function publicInformationSource(value) {
  const source = normaliseInformationSource(value);
  if (!source) return null;
  return {
    id: source.id,
    protocol: "WORKBENCH_BROWSER_SOURCE_V1",
    type: "browser_source",
    name: source.name,
    alias: source.alias,
    reference: `#${source.alias}`,
    url: source.url,
    origin: source.origin,
    instructions: source.instructions,
    freshness_minutes: source.freshness_minutes,
    permissions: { ...source.permissions },
    allowed_agents: [...source.allowed_agents],
    created_at: source.created_at,
    updated_at: source.updated_at,
    last_checked_at: source.last_checked_at,
    last_success_at: source.last_success_at,
    status: source.status,
    error_code: source.error_code,
    has_cached_context: Boolean(source.snapshot.context),
    cached_context_characters: source.snapshot.context.length,
    content_sha256: source.snapshot.content_sha256,
    changed: source.snapshot.changed === true,
    login_state: source.snapshot.login_state,
  };
}

function listInformationSources(store, options = {}) {
  const query = boundedText(options.query, 240).toLocaleLowerCase();
  const agentName = boundedText(options.agent_name, 120);
  const limit = Math.max(1, Math.min(100, Math.trunc(Number(options.limit) || 50)));
  const items = normaliseInformationSources(store).sources
    .filter((item) => {
      if (
        agentName &&
        item.allowed_agents.length &&
        !item.allowed_agents.includes(agentName)
      ) {
        return false;
      }
      if (!query) return true;
      return [
        item.name,
        item.alias,
        item.url,
        item.origin,
        item.instructions,
      ].some((field) => String(field || "").toLocaleLowerCase().includes(query));
    })
    .sort((left, right) => left.name.localeCompare(right.name))
    .slice(0, limit)
    .map(publicInformationSource)
    .filter(Boolean);
  return { items, total: items.length };
}

function upsertInformationSource(store, input) {
  const current = normaliseInformationSources(store);
  const requestedId = boundedText(input && input.id, 120);
  const existingIndex = requestedId
    ? current.sources.findIndex((item) => item.id === requestedId)
    : -1;
  if (existingIndex < 0 && current.sources.length >= MAX_SOURCES) {
    return { store: current, error_code: "browser_source_limit" };
  }
  const existing = existingIndex >= 0 ? current.sources[existingIndex] : null;
  const candidate = normaliseInformationSource({
    ...(existing || {}),
    ...(input && typeof input === "object" ? input : {}),
    id: existing ? existing.id : requestedId || createInformationSourceId(),
    created_at: existing ? existing.created_at : new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  if (!candidate) {
    return { store: current, error_code: "browser_source_invalid" };
  }
  const duplicate = current.sources.find(
    (item) => item.alias === candidate.alias && item.id !== candidate.id
  );
  if (duplicate) {
    return { store: current, error_code: "browser_source_alias_exists" };
  }
  const next = [...current.sources];
  if (existingIndex >= 0) next[existingIndex] = candidate;
  else next.push(candidate);
  return {
    store: normaliseInformationSources({ ...current, sources: next }),
    source: candidate,
    created: existingIndex < 0,
  };
}

function removeInformationSource(store, reference) {
  const current = normaliseInformationSources(store);
  const found = findInformationSource(current, reference);
  if (!found) {
    return { store: current, error_code: "browser_source_missing" };
  }
  return {
    store: normaliseInformationSources({
      ...current,
      sources: current.sources.filter((item) => item.id !== found.id),
    }),
    removed: publicInformationSource(found),
  };
}

function updateInformationSourceCheck(store, reference, result = {}) {
  const current = normaliseInformationSources(store);
  const index = current.sources.findIndex((item) => {
    const found = findInformationSource(current, reference);
    return found && item.id === found.id;
  });
  if (index < 0) {
    return { store: current, error_code: "browser_source_missing" };
  }
  const previous = current.sources[index];
  const now = new Date().toISOString();
  const ok = result.ok === true;
  const snapshot = ok
    ? normaliseSnapshot({
      ...(result.snapshot || {}),
      checked_at: (result.snapshot && result.snapshot.checked_at) || now,
    })
    : previous.snapshot;
  const nextSource = normaliseInformationSource({
    ...previous,
    updated_at: now,
    last_checked_at: now,
    last_success_at: ok ? snapshot.checked_at || now : previous.last_success_at,
    status: ok
      ? snapshot.login_state === "login_required"
        ? "login_required"
        : "ready"
      : boundedText(result.status, 40) || "error",
    error_code: ok ? "" : boundedText(result.error_code, 120),
    snapshot,
  });
  const sources = [...current.sources];
  sources[index] = nextSource;
  return {
    store: normaliseInformationSources({ ...current, sources }),
    source: nextSource,
  };
}

function informationSourceCacheIsFresh(source, now = Date.now()) {
  const item = normaliseInformationSource(source);
  if (!item || !item.snapshot.context || !item.snapshot.checked_at) return false;
  const checked = Date.parse(item.snapshot.checked_at);
  if (!Number.isFinite(checked)) return false;
  return now - checked <= item.freshness_minutes * 60_000;
}

module.exports = {
  DEFAULT_FRESHNESS_MINUTES,
  MAX_SOURCE_ALIAS,
  MAX_SOURCE_CONTEXT,
  MAX_SOURCE_INSTRUCTIONS,
  MAX_SOURCE_NAME,
  MAX_SOURCES,
  SOURCE_SCHEMA_VERSION,
  SENSITIVE_URL_FRAGMENT_PATTERN,
  SENSITIVE_URL_PARAMETER_PATTERN,
  createInformationSourceId,
  emptyInformationSources,
  findInformationSource,
  informationSourceCacheIsFresh,
  listInformationSources,
  normaliseInformationSource,
  normaliseInformationSources,
  normaliseSourceAlias,
  normaliseSourceUrl,
  publicInformationSource,
  readInformationSources,
  removeInformationSource,
  sourceOrigin,
  updateInformationSourceCheck,
  upsertInformationSource,
  writeInformationSources,
};
