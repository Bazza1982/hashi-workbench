const CATEGORIES = ['inspect', 'change', 'execute', 'check', 'external', 'recovery'];

const SEARCH_TOOLS = new Set([
  'find', 'glob', 'google_search', 'grep', 'listfiles', 'search', 'workspace_inspect',
]);
const READ_TOOLS = new Set([
  'file_list', 'file_read', 'media_read', 'process_list', 'read', 'read_file', 'readfile',
]);
const INSPECT_COMMANDS = new Set([
  'cat', 'fd', 'find', 'grep', 'head', 'less', 'ls', 'pwd', 'rg', 'sed', 'tail', 'tree',
]);
const SEARCH_COMMANDS = new Set(['fd', 'find', 'grep', 'rg']);
const CHECK_COMMANDS = new Set([
  'eslint', 'jest', 'mypy', 'playwright', 'pyright', 'pytest', 'ruff', 'shellcheck',
  'tox', 'tsc', 'vitest',
]);
const EXTERNAL_COMMANDS = new Set(['curl', 'http', 'wget']);
const SHELL_WRAPPERS = new Set(['bash', 'cmd', 'dash', 'fish', 'powershell', 'pwsh', 'sh', 'zsh']);
const COMMAND_PREFIXES = ['running:', 'cmd:', 'command:'];

function counters() {
  return Object.fromEntries(CATEGORIES.map((category) => [category, 0]));
}

function cloneDigest(value) {
  return {
    ...value,
    operations: { ...value.operations },
    completions: { ...value.completions },
    failures: { ...value.failures },
    pending: [...value.pending],
  };
}

function baseName(value) {
  return String(value || '').split(/[\\/]/).at(-1).toLowerCase();
}

function shellWords(value) {
  const words = [];
  const pattern = /"((?:\\.|[^"\\])*)"|'([^']*)'|([^\s]+)/g;
  for (const match of String(value || '').matchAll(pattern)) {
    words.push(match[1] ?? match[2] ?? match[3] ?? '');
  }
  return words;
}

function commandText(event) {
  const summary = String(event?.summary || event?.detail || '').trim();
  const lowered = summary.toLowerCase();
  const prefix = COMMAND_PREFIXES.find((candidate) => lowered.startsWith(candidate));
  return prefix ? summary.slice(prefix.length).trim() : summary;
}

function commandPrograms(value) {
  let text = String(value || '').trim();
  if (!text) return [];
  const outer = shellWords(text);
  if (SHELL_WRAPPERS.has(baseName(outer[0]))) {
    const flagIndex = outer.findIndex((word) => ['-lc', '-c', '/c'].includes(word.toLowerCase()));
    if (flagIndex >= 0 && outer[flagIndex + 1]) text = outer[flagIndex + 1];
  }
  const programs = [];
  for (const segment of text.split(/\s*(?:&&|\|\||;)\s*/)) {
    const words = shellWords(segment);
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
    if (!words.length) continue;
    let program = baseName(words[0]);
    let args = words.slice(1).map((word) => word.toLowerCase());
    if (['cd', 'pushd', 'popd'].includes(program)) continue;
    if (['env', 'sudo'].includes(program)) {
      while (args[0]?.startsWith('-')) args.shift();
      if (!args.length) continue;
      program = baseName(args.shift());
    }
    programs.push([program, args]);
  }
  return programs;
}

function classifyCommand(value) {
  for (const [program, args] of commandPrograms(value)) {
    if (CHECK_COMMANDS.has(program)) return ['check', ''];
    if (['python', 'python3', 'py'].includes(program) && args[0] === '-m'
        && ['compileall', 'mypy', 'pytest', 'ruff', 'unittest'].includes(args[1])) return ['check', ''];
    if (['node'].includes(program) && args.includes('--test')) return ['check', ''];
    if (['npm', 'pnpm', 'yarn', 'bun'].includes(program)
        && args.some((arg) => ['test', 'lint', 'check', 'typecheck'].includes(arg))) return ['check', ''];
    if (['npx', 'bunx'].includes(program) && args.some((arg) => CHECK_COMMANDS.has(baseName(arg)))) return ['check', ''];
    if (['cargo', 'go', 'dotnet'].includes(program)
        && args.some((arg) => ['test', 'check', 'vet'].includes(arg))) return ['check', ''];
    if (program === 'git' && ['diff', 'log', 'show', 'status'].includes(args[0])) return ['inspect', 'search'];
    if (INSPECT_COMMANDS.has(program)) return ['inspect', SEARCH_COMMANDS.has(program) ? 'search' : 'read'];
    if (EXTERNAL_COMMANDS.has(program)) return ['external', ''];
  }
  return ['execute', ''];
}

function normalizedTool(event) {
  return String(event?.tool_name || '').trim().toLowerCase().replaceAll('-', '_').replaceAll(' ', '_');
}

function classifyTool(event) {
  const tool = normalizedTool(event);
  const parts = new Set(tool.split(/[._]/));
  if (parts.has('api') || ['browser', 'download', 'fetch', 'google', 'http', 'web'].some((marker) => tool.includes(marker))) {
    return ['external', ''];
  }
  if (SEARCH_TOOLS.has(tool) || ['grep', 'glob', 'search'].some((marker) => tool.includes(marker))) {
    return ['inspect', 'search'];
  }
  if (READ_TOOLS.has(tool) || ['inspect', 'read', 'list'].some((marker) => tool.includes(marker))) {
    return ['inspect', 'read'];
  }
  if (['apply_patch', 'create', 'delete', 'edit', 'move', 'patch', 'rename', 'write']
    .some((marker) => tool.includes(marker))) return ['change', ''];
  if (['check', 'lint', 'test', 'validate', 'verification', 'verify']
    .some((marker) => tool.includes(marker))) return ['check', ''];
  if (['bash', 'command', 'exec', 'shell'].some((marker) => tool.includes(marker))
      || COMMAND_PREFIXES.some((prefix) => String(event?.summary || '').trim().toLowerCase().startsWith(prefix))) {
    return classifyCommand(commandText(event));
  }
  return ['execute', ''];
}

function toolOutcome(event) {
  const outcome = String(event?.outcome || '').trim().toLowerCase();
  if (outcome) {
    if (outcome === 'success') return 'success';
    if (outcome === 'failed') return 'error';
    if (outcome === 'blocked' || outcome === 'denied') return 'blocked';
    return 'unknown';
  }
  // HASHI derives these outcomes from the actual Tool receipt. Output prose
  // can contain an "error": null key or quote an unrelated successful exit.
  const status = String(event?.status || '').trim().toLowerCase();
  if (['success', 'succeeded'].includes(status)) return 'success';
  if (['failed', 'failure', 'error'].includes(status)) return 'error';
  if (['blocked', 'denied'].includes(status)) return 'blocked';
  const summary = String(event?.summary || event?.detail || '').toLowerCase();
  const exit = summary.match(/(?:exit(?:ed)?|code)\s*\(?\s*(-?\d+)/);
  if (exit) return Number(exit[1]) === 0 ? 'success' : 'error';
  if (summary.includes('blocked') || summary.includes('permission denied')) return 'blocked';
  if (/\b(?:error|failed|failure)\b/.test(summary)) return 'error';
  if (['completed', 'complete', 'done', 'success', 'succeeded'].includes(status)) return 'success';
  if (/\b(?:done|success|completed)\b/.test(summary)) return 'success';
  return 'unknown';
}

export function createRequestActivityDigest(timestamp = null) {
  return {
    version: 1,
    phase: 'execution',
    startedAt: timestamp,
    updatedAt: timestamp,
    finishedAt: null,
    operations: counters(),
    completions: counters(),
    failures: counters(),
    inspectSearches: 0,
    errorCount: 0,
    blockedCount: 0,
    pending: [],
  };
}

function recordOperation(digest, category, subtype = '', toolName = '', pending = false) {
  digest.operations[category] += 1;
  if (category === 'inspect' && subtype === 'search') digest.inspectSearches += 1;
  if (pending) digest.pending.push({ category, toolName });
  if (digest.pending.length > 512) digest.pending.splice(0, digest.pending.length - 512);
}

function completeOperation(digest, event) {
  const toolName = normalizedTool(event);
  const index = digest.pending.findLastIndex((pending) => !toolName || !pending.toolName || pending.toolName === toolName);
  const category = index >= 0 ? digest.pending.splice(index, 1)[0].category : classifyTool(event)[0];
  const outcome = toolOutcome(event);
  if (outcome === 'success') digest.completions[category] += 1;
  else if (outcome === 'error') {
    digest.failures[category] += 1;
    digest.errorCount += 1;
  } else if (outcome === 'blocked') digest.blockedCount += 1;
}

/** Fold one approved technical event into a JSON-safe, request-local summary. */
export function reduceRequestActivityDigest(value, event, timestamp = null) {
  const digest = cloneDigest(value || createRequestActivityDigest(timestamp));
  if (!digest.startedAt && timestamp) digest.startedAt = timestamp;
  if (timestamp) digest.updatedAt = timestamp;
  const kind = String(event?.kind || '').trim().toLowerCase();
  if (kind === 'file_read') recordOperation(digest, 'inspect', 'read', normalizedTool(event));
  else if (kind === 'file_edit') recordOperation(digest, 'change', '', normalizedTool(event));
  else if (kind === 'shell_exec') {
    const [category, subtype] = classifyCommand(commandText(event));
    recordOperation(digest, category, subtype, normalizedTool(event), true);
  } else if (kind === 'tool_start') {
    if (!(String(event?.summary || '').startsWith('...') && !normalizedTool(event))) {
      const [category, subtype] = classifyTool(event);
      recordOperation(digest, category, subtype, normalizedTool(event), true);
    }
  } else if (kind === 'tool_end') completeOperation(digest, event);
  else if (['testing', 'validation'].includes(kind)) {
    recordOperation(digest, 'check');
    const outcome = toolOutcome(event);
    if (outcome === 'success') digest.completions.check += 1;
    else if (outcome === 'error') { digest.failures.check += 1; digest.errorCount += 1; }
    else if (outcome === 'blocked') digest.blockedCount += 1;
  } else if (kind === 'error') digest.errorCount += 1;
  else if (kind === 'progress') {
    const summary = String(event?.summary || '').toLowerCase();
    if (['retry', 'recover', 'replan', 'failover', 'compaction'].some((marker) => summary.includes(marker))) {
      recordOperation(digest, 'recovery');
    }
  }
  digest.version = Math.max(1, Number(digest.version) || 0) + 1;
  return digest;
}

export function finishRequestActivityDigest(value, state, finishedAt = null) {
  if (!value) return value;
  const phase = state === 'failed' ? 'failed'
    : ['cancelled', 'interrupted', 'stopped', 'superseded'].includes(state) ? 'cancelled' : 'completed';
  if (value.phase === phase && (value.finishedAt || !finishedAt)) return value;
  const digest = cloneDigest(value);
  digest.phase = phase;
  digest.finishedAt ||= finishedAt || digest.updatedAt || digest.startedAt;
  digest.updatedAt = digest.finishedAt || digest.updatedAt;
  digest.version = Math.max(1, Number(digest.version) || 0) + 1;
  return digest;
}

function total(value) {
  return CATEGORIES.reduce((sum, category) => sum + Number(value?.[category] || 0), 0);
}

export function requestActivityDigestPreview(digest) {
  const phase = digest?.phase === 'completed' ? '✅' : digest?.phase === 'failed' ? '❌'
    : digest?.phase === 'cancelled' ? '⛔' : '🛠️';
  const icons = { inspect: '🔎', change: '📝', execute: '⚙️', check: '🧪', external: '🌐', recovery: '🔁' };
  const counts = CATEGORIES.filter((category) => digest?.operations?.[category] > 0)
    .map((category) => `${icons[category]} ${digest.operations[category]}`);
  const failures = total(digest?.failures);
  if (failures) counts.push(`❌ ${failures}`);
  return [phase, ...counts].join(' · ');
}

function countText(template, count) {
  const alternatives = String(template).split('|');
  const selected = Number(count) === 1 ? alternatives[0] : alternatives.at(-1);
  return selected.replace('{count}', Number(count).toLocaleString());
}

function resultSuffix(digest, category, ui) {
  const failures = digest.failures[category];
  if (failures) return ` · ${countText(ui.chatActivityFailures, failures)} ❌`;
  const operations = digest.operations[category];
  if (operations && digest.completions[category] >= operations) return ` · ${ui.chatActivityCompleted} ✅`;
  return '';
}

export function requestActivityDigestDuration(digest) {
  const started = Date.parse(digest?.startedAt || '');
  const ended = Date.parse(digest?.finishedAt || digest?.updatedAt || '');
  if (!Number.isFinite(started) || !Number.isFinite(ended)) return '';
  const seconds = Math.max(0, Math.floor((ended - started) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  if (hours) return `${hours}h ${minutes}m ${remainder}s`;
  if (minutes) return `${minutes}m ${remainder}s`;
  return `${remainder}s`;
}

/** Localize the already-derived facts without reparsing provider prose in React. */
export function requestActivityDigestPresentation(digest, ui) {
  const lines = [];
  const inspect = digest.operations.inspect;
  if (inspect) {
    let text = countText(ui.chatActivityInspections, inspect);
    if (digest.inspectSearches) text += ` · ${countText(ui.chatActivitySearches, digest.inspectSearches)}`;
    lines.push(`🔎 ${text}`);
  }
  if (digest.operations.change) lines.push(`📝 ${countText(ui.chatActivityChanges, digest.operations.change)}`);
  for (const [category, icon, key] of [
    ['execute', '⚙️', 'chatActivityCommands'],
    ['check', '🧪', 'chatActivityChecks'],
    ['external', '🌐', 'chatActivityExternal'],
  ]) {
    if (digest.operations[category]) {
      lines.push(`${icon} ${countText(ui[key], digest.operations[category])}${resultSuffix(digest, category, ui)}`);
    }
  }
  if (digest.operations.recovery) lines.push(`🔁 ${countText(ui.chatActivityRecovery, digest.operations.recovery)}`);
  if (digest.blockedCount) lines.push(`⛔ ${countText(ui.chatActivityBlocked, digest.blockedCount)}`);
  const unpairedErrors = Math.max(0, digest.errorCount - total(digest.failures));
  if (unpairedErrors) lines.push(`❌ ${countText(ui.chatActivityErrors, unpairedErrors)}`);
  if (!lines.length) lines.push(digest.phase === 'execution' ? `⏳ ${ui.chatActivityPreparing}` : ui.chatActivityNoOperations);
  const phaseKey = digest.phase === 'completed' ? 'chatActivityPhaseCompleted'
    : digest.phase === 'failed' ? 'chatActivityPhaseFailed'
      : digest.phase === 'cancelled' ? 'chatActivityPhaseCancelled' : 'chatActivityPhaseExecution';
  return { phase: ui[phaseKey], duration: requestActivityDigestDuration(digest), lines };
}
