// 常开的内存输入法探针：默认开启（?imeDiagnostics=0 或 localStorage
// workbench-ime-diagnostics=off 可关闭），只保留固定大小的环形缓冲。
// 只接收固定枚举与数字；绝不读取或记录输入文字、拼音、候选词、event.data 或 DOM 对象。
import { emitDebugUiEvent } from '../../uiObservability.js';

const EVENTS = new Set([
  'composition_start', 'composition_update', 'composition_end', 'composition_end_late',
  'composition_recover',
  'focus', 'blur', 'textarea_mount', 'textarea_unmount', 'visibility', 'readonly',
  'input_observed', 'field_write', 'draft_commit',
  'remote_adoption', 'draft_reconcile', 'draft_restore', 'autosave',
  'textarea_layout', 'viewport_layout', 'plain_insert', 'plain_delete',
  'expand_toggle', 'explicit_clear_or_send',
  'dom_mutation', 'viewport_change', 'composer_render', 'chat_scroll_write',
]);
const PHASES = new Set(['observed', 'deferred', 'applied', 'settled']);
// 只有在输入框持有焦点时才由 useConversationScroll 记录的强写原因。
const SCROLL_REASONS = new Set([
  'follow_new_content', 'follow_passive_growth', 'resize_follow', 'restore_reading_position',
  'external_scroll_request', 'user_returned_to_latest', 'jump_to_latest', 'resume',
]);
const FIELD_STATES = new Set(['idle', 'focus_grace', 'composing', 'released']);
const INPUT_TYPES = new Set([
  'insertText', 'insertCompositionText', 'insertFromComposition', 'deleteContentBackward',
  'deleteContentForward', 'insertLineBreak', 'insertFromPaste', 'deleteByCut',
  'historyUndo', 'historyRedo', 'other',
]);
const WRITE_EVENTS = new Set(['textarea_layout', 'viewport_layout', 'field_write']);
// 被动观测事件不是输入活动，不能拿来补判组合停顿。
const PASSIVE_EVENTS = new Set(['dom_mutation', 'viewport_change', 'composer_render']);
const DOM_ATTRS = new Set(['class', 'style', 'readonly', 'disabled', 'placeholder', 'aria-busy', 'hidden', 'rows']);
const DOM_TARGETS = new Set(['textarea', 'field']);

const RING_LIMIT = 120;
const TRAIL_ENTRIES = 30;
// 轨迹名额先给关键（非被动）事件，剩下的才由最新的被动事件填。
const TRAIL_KEY_ENTRIES = 20;
const TRAIL_MAX_CHARS = 1900;
const EXPIRY_MS = 10 * 60 * 1000;
const STALL_MS = 1500;
const INCIDENTS_PER_HOUR = 20;
const INCIDENT_DEDUPE_MS = 2000;
const HOUR_MS = 60 * 60 * 1000;
// iOS failure mode: the candidate bar never opens, so each keystroke lands as a
// plain insert with no composition at all. Three in a row inside one short
// window is already a broken input session.
const PLAIN_BURST_WINDOW_MS = 1500;
const PLAIN_BURST_INSERTS = 3;
// Second iOS shape: a short run of input is wiped back to an empty field. That
// window is wider because the person types for a second or two before deleting.
const CLEAR_BURST_WINDOW_MS = 4000;
const CLEAR_BURST_INSERTS = 3;
const CLEAR_BURST_INPUTS = 4;
// Backspacing the run away is its own wipe: two letters and two deletes is
// already the failure a person reports, and no blur ever announces it.
const CLEAR_BURST_DELETE_INSERTS = 2;

const LABELS = {
  focus: '点进输入框',
  blur: '失焦',
  composition_start: '开始拼音（组合中）',
  composition_update: '拼音更新',
  composition_end: '组合结束',
  composition_end_late: '迟到的组合结束',
  composition_recover: '组合被打断，只保留已确认文本',
  input_observed: '输入事件',
  field_write: '程序改写输入框内容',
  draft_commit: '草稿提交',
  textarea_layout: '调整输入框高度',
  viewport_layout: '改写视口 / 矮屏标记',
  visibility: '页面可见性变化',
  textarea_mount: '输入框挂载',
  textarea_unmount: '输入框卸载',
  readonly: '只读状态变化',
  remote_adoption: '采纳远端草稿',
  draft_reconcile: '草稿对账',
  draft_restore: '恢复草稿',
  autosave: '自动保存',
  plain_insert: '无组合输入的字母输入',
  plain_delete: '无组合输入删除到空',
  expand_toggle: '展开/收起大窗口',
  explicit_clear_or_send: '用户主动清空/发送',
  dom_mutation: '输入框属性变化',
  viewport_change: '视口变化',
  composer_render: '输入框重渲染',
  chat_scroll_write: '聚焦期间改写滚动位置',
};

const PHASE_LABELS = { observed: '', deferred: '延期', applied: '已执行', settled: '已落定' };

const INCIDENT_LABELS = {
  late_end_after_release: '失焦之后才到的组合结束',
  composition_stalled: '组合超过 1.5 秒没有结束也没有输入',
  write_during_composition: '组合进行中改写了输入框/布局',
  write_during_keyboard_rise: '键盘弹出期间改写了布局',
  backgrounded_during_composition: '组合中页面被切到后台',
  input_while_unfocused: '输入框失焦后仍有输入事件',
  commit_after_release: '释放后仍按已确认文本提交',
  tentative_text_left: '输入框里留下未提交的拼音',
  ios_plain_insert_burst: 'iOS 连续无组合输入（候选词栏没有出现）',
  rapid_input_clear_reset: '短时间内输入后被清空归零',
};

function countOf(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return undefined;
  return Math.min(Math.round(number), 1_000_000);
}

function signedCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return undefined;
  return Math.max(-100_000, Math.min(Math.round(number), 100_000));
}

const DETAILS = {
  composing: value => Boolean(value),
  confirm: value => Boolean(value),
  field_state: value => (FIELD_STATES.has(value) ? value : undefined),
  input_type: value => (INPUT_TYPES.has(String(value)) ? String(value) : 'other'),
  value_length: countOf,
  confirmed_length: countOf,
  selection_start: countOf,
  selection_end: countOf,
  duration_ms: countOf,
  elapsed_ms: countOf,
  chars: countOf,
  attr: value => (DOM_ATTRS.has(String(value)) ? String(value) : 'other'),
  target: value => (DOM_TARGETS.has(String(value)) ? String(value) : undefined),
  vv_h: countOf,
  vv_top: signedCount,
  inner_h: countOf,
  scroll_reason: value => (SCROLL_REASONS.has(String(value)) ? String(value) : 'other'),
  scroll_top: signedCount,
  distance_from_latest: signedCount,
};

function detailFields(details) {
  const output = {};
  if (!details || typeof details !== 'object') return output;
  for (const [key, raw] of Object.entries(details)) {
    const normalizer = DETAILS[key];
    if (!normalizer) continue;
    const value = normalizer(raw);
    if (value !== undefined) output[key] = value;
  }
  return output;
}

function stamp(origin, at) {
  const date = new Date(origin + Math.max(0, Number(at) || 0));
  const pad = (value, width = 2) => String(value).padStart(width, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

function describeEntry(entry, previous, origin) {
  const parts = [stamp(origin, entry.at), LABELS[entry.event] || entry.event];
  const phase = PHASE_LABELS[entry.phase];
  if (entry.phase !== 'observed' && phase) parts.push(`(${phase})`);
  if (entry.event === 'viewport_layout' || entry.event === 'textarea_layout' || entry.event === 'field_write') {
    if (entry.value_length !== undefined) parts.push(`长度=${entry.value_length}`);
  } else if (entry.event === 'dom_mutation' && entry.attr) {
    parts.push(`${entry.target || 'textarea'}.${entry.attr}`);
  } else if (entry.event === 'chat_scroll_write' && entry.scroll_reason) {
    parts.push(`${entry.scroll_reason}(${entry.scroll_top ?? 0})`);
  } else if (entry.event === 'viewport_change' && entry.vv_h !== undefined) {
    parts.push(`视口高=${entry.vv_h}`);
  } else if (entry.event === 'input_observed' && entry.input_type) {
    parts.push(entry.input_type);
  } else if (entry.field_state === 'composing' || entry.composing) {
    parts.push('组合中');
  } else if (entry.field_state === 'released') {
    parts.push('已释放');
  }
  if (entry.visibility === 'hidden') parts.push('页面不可见');
  if (entry.phase !== 'observed' && previous) parts.push(`+${Math.max(0, entry.at - previous.at)}ms`);
  if (entry.incident) parts.push(`← 异常：${INCIDENT_LABELS[entry.incident] || entry.incident}`);
  return parts.join('  ');
}

/**
 * 判定单条事件是否构成异常，只看固定枚举与数字。
 * 组合超时用“下一条事件”补判，避免为常开的探针挂定时器。
 */
function detectIncident(entry, openCompositionAt, lastActivityAt) {
  if (entry.event === 'composition_end_late') {
    return Number(entry.value_length) > Number(entry.confirmed_length || 0)
      ? 'tentative_text_left'
      : 'late_end_after_release';
  }
  if (WRITE_EVENTS.has(entry.event) && entry.phase === 'applied') {
    if (entry.field_state === 'composing' || entry.composing) return 'write_during_composition';
    if (entry.field_state === 'focus_grace') return 'write_during_keyboard_rise';
  }
  if (entry.event === 'visibility' && entry.visibility === 'hidden'
      && (entry.field_state === 'composing' || entry.composing)) {
    return 'backgrounded_during_composition';
  }
  if (entry.event === 'input_observed' && entry.focused === false
      && (entry.field_state === 'composing' || entry.composing)) {
    return 'input_while_unfocused';
  }
  // Only a commit that actually confirms native text after the release is an
  // incident; the release itself journals a non-confirming recovery commit.
  if (entry.event === 'draft_commit' && entry.confirm === true && entry.field_state === 'released') {
    return 'commit_after_release';
  }
  if (openCompositionAt !== null && entry.event !== 'composition_start'
      && !PASSIVE_EVENTS.has(entry.event)
      && entry.at - lastActivityAt > STALL_MS) {
    return 'composition_stalled';
  }
  return null;
}

function clearInputBurst(state) {
  state.plainRun = 0;
  state.plainRunAt = 0;
  state.burstAt = 0;
  state.burstInputs = 0;
  state.burstPlain = 0;
}

// The field is empty right after a short run of input: the wipe the person
// sees when a sentence is deleted (or the field is reset) before it is sent.
function emptyAfterInput(entry, state, minInserts = CLEAR_BURST_INSERTS) {
  if (entry.value_length !== 0 || state.burstInputs === 0) return null;
  if (entry.at - state.burstAt > CLEAR_BURST_WINDOW_MS) {
    clearInputBurst(state);
    return null;
  }
  if (state.burstPlain < minInserts && state.burstInputs < CLEAR_BURST_INPUTS) return null;
  clearInputBurst(state);
  return 'rapid_input_clear_reset';
}

/**
 * iOS-only failures, still only fixed enums and numbers.
 *
 * WebKit on iOS skips `compositionstart` when the candidate bar never opens:
 * every keystroke of Pinyin is then a `plain_insert` with no composition at all
 * (the "letters appear, candidate bar missing" incident), and a person who keeps
 * typing for a second before deleting everything leaves no composition to judge
 * either. Both shapes are counted per node so one composer cannot inherit
 * another's run. Backspacing that run away while the field keeps focus arrives
 * as a plain_delete, which is the same wipe a blur on an empty field reports.
 */
function iosIncidentFor(entry, state, iosLike) {
  if (!iosLike) return null;
  if (entry.event === 'composition_start') {
    // A real composition proves the candidate path still works: restart.
    clearInputBurst(state);
    return null;
  }
  const plain = entry.event === 'plain_insert';
  const input = plain || entry.event === 'input_observed' || entry.event === 'plain_delete';
  if (input) {
    if (entry.composing || entry.field_state === 'composing') return null;
    // 计数而不是时间戳做「空」的判据：单调时钟的第一条记录就可能是 0ms。
    if (state.plainRun === 0 || entry.at - state.plainRunAt > PLAIN_BURST_WINDOW_MS) {
      state.plainRun = 0;
      state.plainRunAt = entry.at;
    }
    if (state.burstInputs === 0 || entry.at - state.burstAt > CLEAR_BURST_WINDOW_MS) {
      state.burstAt = entry.at;
      state.burstInputs = 0;
      state.burstPlain = 0;
    }
    state.burstInputs += 1;
    if (entry.event === 'plain_delete') {
      // A delete breaks the insert run and is never an insert itself; only the
      // wipe rule can fire, and only when the field really ended up empty.
      state.plainRun = 0;
      state.plainRunAt = 0;
      return emptyAfterInput(entry, state, CLEAR_BURST_DELETE_INSERTS);
    }
    if (!plain) return null;
    state.burstPlain += 1;
    state.plainRun += 1;
    if (state.plainRun < PLAIN_BURST_INSERTS) return null;
    // One report per run: the next one needs three more plain inserts.
    state.plainRun = 0;
    state.plainRunAt = 0;
    return 'ios_plain_insert_burst';
  }
  return emptyAfterInput(entry, state);
}

function createProbe(target, options = {}) {
  if (!target || typeof target !== 'object') return null;
  const expiresInMs = options.expiresInMs === undefined ? EXPIRY_MS : options.expiresInMs;
  let stopped = false;
  const entries = [];
  const incidents = [];
  const emitted = new Map();
  const mounts = new WeakMap();
  const monotonic = () => Number(target.performance?.now?.() || 0);
  const origin = Date.now() - monotonic();
  const nav = target.navigator || {};
  const iosLike = /iPad|iPhone|iPod/.test(String(nav.userAgent || ''))
    || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
  let mountSeq = 0;
  let lastEvent = null;
  let stopTimer = null;
  // 多会话（ChatMode 最多同时挂着 6 个输入框）下每个输入框各管各的：
  // observer 按节点登记，组合渲染/变更计数按节点记，快照永远对应当前出事的那一个节点。
  const watched = new Map();
  let nodeStates = new WeakMap();
  const sizingCache = new WeakMap();
  // 组合时刻与最近一次输入活动也按节点记：A 在组合、B 卸载时不能拿 A 的时间去判 B 停顿。
  const freshNodeState = () => ({
    composing: false, renders: 0, mutations: 0, openComposition: null, lastActivity: 0,
    plainRun: 0, plainRunAt: 0, burstAt: 0, burstInputs: 0, burstPlain: 0,
  });
  const detachedState = freshNodeState();
  let viewportTarget = null;
  let viewportListener = null;
  const standalone = (() => {
    try {
      if (nav.standalone === true) return true;
      return typeof target.matchMedia === 'function'
        && target.matchMedia('(display-mode: standalone)')?.matches === true;
    } catch {
      return false;
    }
  })();

  function nodeState(node) {
    if (!node || typeof node !== 'object') return detachedState;
    let state = nodeStates.get(node);
    if (!state) {
      state = freshNodeState();
      nodeStates.set(node, state);
    }
    return state;
  }

  function composerFocused(node) {
    const doc = node?.ownerDocument || null;
    return Boolean(doc && doc.activeElement === node);
  }

  // 计算样式只在非组合态读：挂载、聚焦，或非组合态的事故瞬间。组合期间一律用
  // 这里缓存下来的值，绝不触发强制回流打断正在进行的原生输入会话。
  function rememberFieldSizing(node) {
    if (!node || typeof node !== 'object') return sizingCache.get(node) || '';
    const view = node.ownerDocument?.defaultView || target;
    try {
      const sizing = typeof view?.getComputedStyle === 'function' ? view.getComputedStyle(node).fieldSizing : '';
      if (typeof sizing === 'string' && sizing) {
        const value = sizing.slice(0, 16);
        sizingCache.set(node, value);
        return value;
      }
    } catch {
      // 读不到计算样式就沿用上一次缓存。
    }
    return sizingCache.get(node) || '';
  }

  function onDomMutations(records, node) {
    if (stopped) return;
    const state = nodeState(node);
    const interested = state.composing || composerFocused(node);
    for (const mutation of records || []) {
      if (state.composing) state.mutations += 1;
      if (!interested) continue;
      record(node, 'dom_mutation', 'observed', {
        attr: String(mutation?.attributeName || ''),
        target: mutation?.target === node ? 'textarea' : 'field',
      });
    }
  }

  function onViewportChange() {
    if (stopped) return;
    const view = target.visualViewport;
    for (const node of Array.from(watched.keys())) {
      const state = nodeState(node);
      if (!state.composing && !composerFocused(node)) continue;
      record(node, 'viewport_change', 'observed', {
        vv_h: view?.height,
        vv_top: view?.offsetTop,
        inner_h: target.innerHeight,
      });
    }
  }

  function attachViewport() {
    if (viewportTarget) return;
    const view = target.visualViewport;
    if (!view || typeof view.addEventListener !== 'function') return;
    viewportTarget = view;
    viewportListener = onViewportChange;
    view.addEventListener('resize', viewportListener);
    view.addEventListener('scroll', viewportListener);
  }

  function detachViewport() {
    if (!viewportTarget) return;
    try { viewportTarget.removeEventListener('resize', viewportListener); } catch { /* ignore */ }
    try { viewportTarget.removeEventListener('scroll', viewportListener); } catch { /* ignore */ }
    viewportTarget = null;
    viewportListener = null;
  }

  function trailToken(entry, referenceAt) {
    const delta = Math.max(0, Math.round(referenceAt - entry.at));
    const parts = [`${delta ? `-${delta}` : '0'}ms`, entry.event];
    if (entry.repeat > 1) parts.push(`x${entry.repeat}`);
    if (entry.phase && entry.phase !== 'observed') parts.push(entry.phase);
    if (entry.focused !== undefined) parts.push(`f=${entry.focused ? 1 : 0}`);
    if (entry.value_length !== undefined) parts.push(`v=${entry.value_length}`);
    if (entry.confirmed_length !== undefined) parts.push(`c=${entry.confirmed_length}`);
    if (entry.selection_start !== undefined || entry.selection_end !== undefined) {
      parts.push(`s=${entry.selection_start ?? 0}:${entry.selection_end ?? 0}`);
    }
    if (entry.input_type) parts.push(`it=${entry.input_type}`);
    if (entry.field_state) parts.push(`fs=${entry.field_state}`);
    if (entry.attr) parts.push(`a=${entry.attr}`);
    if (entry.target) parts.push(`t=${entry.target}`);
    if (entry.vv_h !== undefined) parts.push(`vv=${entry.vv_h}`);
    if (entry.chars !== undefined) parts.push(`ch=${entry.chars}`);
    if (entry.scroll_reason) parts.push(`sr=${entry.scroll_reason}`);
    return parts.join(' ');
  }

  // 最近若干条环形记录，含本次事故那一条；按相对事故时刻的毫秒差拼接。
  // 判定顺序固定：先扣本次事故那条的字符预算，再按「条数 + 剩余预算」从后往前挑关键
  // （非被动）事件，最后才用剩下的条数名额与预算填被动事件。这样长草稿下晚发生的
  // 被动事件吃不掉预算，也挤不掉 focus / composition_start / field_write 这些判因依据。
  function incidentTrail(entry) {
    const tail = trailToken(entry, entry.at);
    let total = tail.length;
    const picked = [];
    const take = (indices, limit) => {
      let count = 0;
      for (let position = indices.length - 1; position >= 0 && count < limit; position -= 1) {
        const token = trailToken(entries[indices[position]], entry.at);
        const cost = token.length + 2; // 拼进 trail 时每条前面还有 "; "
        if (total + cost > TRAIL_MAX_CHARS) continue;
        picked.push({ index: indices[position], token });
        total += cost;
        count += 1;
      }
      return count;
    };
    const keys = [];
    const passives = [];
    entries.forEach((item, index) => {
      (PASSIVE_EVENTS.has(item.event) ? passives : keys).push(index);
    });
    const keyCount = take(keys, TRAIL_KEY_ENTRIES);
    take(passives, Math.max(0, TRAIL_ENTRIES - 1 - keyCount));
    picked.sort((left, right) => left.index - right.index);
    return picked.map(item => item.token).concat([tail]).join('; ');
  }

  // 只在事故瞬间拼一行快照。组合进行中绝不读布局或计算样式（会打断原生 IME 会话），
  // 只用挂载/聚焦时缓存的 fieldSizing 与零回流字段；非组合态的事故才补几何尺寸。
  function incidentSnapshot(entry, node, composingHint) {
    const doc = node?.ownerDocument || null;
    // 三个来源里任一为真都按组合中处理：调用方给的字段、探针自己记的逐节点组合状态。
    const composing = Boolean(composingHint || entry.composing || entry.field_state === 'composing');
    const state = nodeState(node);
    const round = value => {
      const number = Number(value);
      return Number.isFinite(number) ? Math.round(number) : 0;
    };
    const parts = [`ios=${iosLike ? 1 : 0}`, `pwa=${standalone ? 1 : 0}`];
    const cached = node && typeof node === 'object' ? sizingCache.get(node) || '' : '';
    const sizing = composing ? cached : (rememberFieldSizing(node) || cached);
    parts.push(`fs=${sizing || 'na'}`);
    if (!composing) {
      try {
        const rect = node && typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null;
        parts.push(rect ? `ta=${round(rect.width)}x${round(rect.height)}@${round(rect.top)}` : 'ta=na');
        parts.push(node ? `sh=${round(node.scrollHeight)}` : 'sh=na');
        parts.push(node ? `st=${round(node.scrollTop)}` : 'st=na');
      } catch {
        parts.push('ta=na', 'sh=na', 'st=na');
      }
    }
    try {
      const visual = target.visualViewport;
      parts.push(visual
        ? `vv=${round(visual.width)}x${round(visual.height)}@${round(visual.offsetTop)}`
        : 'vv=na');
    } catch {
      parts.push('vv=na');
    }
    parts.push(`ih=${Number.isFinite(Number(target.innerHeight)) ? round(target.innerHeight) : 'na'}`);
    try {
      parts.push(`sel=${round(node?.selectionStart)}:${round(node?.selectionEnd)}`);
    } catch {
      parts.push('sel=na');
    }
    const active = doc?.activeElement;
    parts.push(`active=${!active ? 'none' : active === node ? 'same' : 'tag'}`);
    parts.push(`renders=${state.renders}`, `muts=${state.mutations}`);
    return parts.join(' ');
  }

  function mountId(node) {
    if (!node || typeof node !== 'object') return lastEvent?.mount || 'detached';
    if (!mounts.has(node)) {
      mountSeq += 1;
      mounts.set(node, `node_${mountSeq}`);
    }
    return mounts.get(node);
  }

  const api = {
    record(node, event, phase = 'observed', details = {}) {
      return record(node, event, phase, details);
    },
    read() {
      return entries.map(entry => ({ ...entry }));
    },
    incidents() {
      return incidents.map(incident => ({ ...incident }));
    },
    timeline(limit = 40) {
      const slice = entries.slice(Math.max(0, entries.length - Math.max(1, limit)));
      return slice.map((entry, index) => describeEntry(entry, index ? slice[index - 1] : null, origin)).join('\n');
    },
    summary() {
      return {
        entries: entries.length,
        incidents: incidents.length,
        mount: lastEvent ? lastEvent.mount : null,
        events: Array.from(new Set(entries.map(entry => entry.event))),
      };
    },
    iosLike() {
      return iosLike;
    },
    observeComposer(node) {
      if (stopped || !node || typeof node !== 'object') return () => {};
      const existing = watched.get(node);
      if (existing) return existing.disconnect;
      const entry = { observer: null, disconnect: null };
      entry.disconnect = () => {
        if (watched.get(node) !== entry) return;
        watched.delete(node);
        try { entry.observer?.disconnect?.(); } catch { /* observer may be gone */ }
        if (!watched.size) detachViewport();
      };
      watched.set(node, entry);
      const Observer = typeof target.MutationObserver === 'function' ? target.MutationObserver : null;
      if (Observer) {
        try {
          const observer = new Observer(records => onDomMutations(records, node));
          observer.observe(node, { attributes: true });
          if (node.parentElement) observer.observe(node.parentElement, { attributes: true });
          entry.observer = observer;
        } catch {
          entry.observer = null;
        }
      }
      attachViewport();
      return entry.disconnect;
    },
    stop() {
      for (const entry of Array.from(watched.values())) {
        try { entry.observer?.disconnect?.(); } catch { /* observer may be gone */ }
      }
      watched.clear();
      detachViewport();
      stopped = true;
      entries.length = 0;
      incidents.length = 0;
      emitted.clear();
      lastEvent = null;
      nodeStates = new WeakMap();
      detachedState.composing = false;
      detachedState.renders = 0;
      detachedState.mutations = 0;
      detachedState.openComposition = null;
      detachedState.lastActivity = 0;
      clearInputBurst(detachedState);
      if (stopTimer !== null) target.clearTimeout?.(stopTimer);
      stopTimer = null;
    },
  };

  function emitIncident(entry, kind, node, composingHint) {
    const now = Date.now();
    entry.incident = kind;
    const previous = emitted.get(kind) || 0;
    emitted.set(kind, now);
    while (incidents.length && now - incidents[0].wall > HOUR_MS) incidents.shift();
    if (incidents.length >= INCIDENTS_PER_HOUR) return;
    if (now - previous < INCIDENT_DEDUPE_MS) return;
    incidents.push({ kind, wall: now, at: entry.at, event: entry.event, field_state: entry.field_state });
    try {
      emitDebugUiEvent('ime.incident', {
        incident_kind: kind,
        ime_event: entry.event,
        field_state: entry.field_state || 'idle',
        visibility: entry.visibility,
        focused: entry.focused,
        composing: entry.composing,
        value_length: entry.value_length,
        confirmed_length: entry.confirmed_length,
        duration_ms: entry.elapsed_ms,
        step_count: entries.length,
        mount: entry.mount,
        chars: entry.chars,
        ime_trail: incidentTrail(entry),
        ime_snapshot: incidentSnapshot(entry, node, composingHint),
      });
    } catch {
      // 观测管道不可用时只保留本地环形，不影响输入。
    }
  }

  // 连续重复的被动事件就地合并成一条并记 repeat：一串视口抖动不该把 focus /
  // composition_start 挤出 30 条的轨迹。退格不合并：逐键的 value_length 正是
  // 判断「清空归零」的那条线索。
  function coalescePassive(previous, entry) {
    if (!previous || !PASSIVE_EVENTS.has(entry.event) || previous.event !== entry.event) return null;
    if (previous.mount !== entry.mount) return null;
    if (entry.event === 'dom_mutation'
      && (previous.attr !== entry.attr || previous.target !== entry.target)) return null;
    return previous;
  }

  function record(node, event, phase = 'observed', details = {}) {
    if (stopped || !EVENTS.has(event) || !PHASES.has(phase)) return null;
    // Ordinary desktop typing is not an IME signal; keep the ring for IME
    // sessions and iOS, where a missing compositionstart is the failure mode.
    if ((event === 'plain_insert' || event === 'plain_delete') && !iosLike) return null;
    const doc = node?.ownerDocument || null;
    const state = nodeState(node);
    const wasComposing = state.composing;
    const entry = {
      at: monotonic(),
      event,
      mount: mountId(node),
      phase,
      focused: Boolean(doc && doc.activeElement === node),
      readOnly: Boolean(node && (node.readOnly || node.disabled)),
      visibility: doc?.visibilityState || 'visible',
      ...detailFields(details),
    };
    if (event === 'composition_start') {
      state.openComposition = entry.at;
      state.lastActivity = entry.at;
      state.composing = true;
      state.renders = 0;
      state.mutations = 0;
      if (!entry.field_state) entry.field_state = 'composing';
    } else if (event === 'composition_end' || event === 'composition_end_late' || event === 'composition_recover') {
      if (state.openComposition !== null) entry.elapsed_ms = Math.max(0, entry.at - state.openComposition);
      state.composing = false;
    }
    // 聚焦期间的渲染同样计数：iOS 上打断输入会话的正是这些渲染，不能只在
    // 组合态与键盘升起的宽限期里数。
    if (event === 'composer_render' && (state.composing || entry.focused)) state.renders += 1;
    // fieldSizing 只在非组合态（挂载、聚焦）读一次并缓存，组合中的事故快照复用它。
    if (event === 'textarea_mount' || event === 'focus') rememberFieldSizing(node);
    // 停顿要用事件更新之前的状态判定：先判、再推进，否则 end / recover / update 上的停顿会漏报。
    const kind = iosIncidentFor(entry, state, iosLike)
      || detectIncident(entry, state.openComposition, state.lastActivity);
    if (kind) emitIncident(entry, kind, node, wasComposing);
    if (event === 'composition_update') {
      state.lastActivity = entry.at;
    } else if (event === 'composition_end' || event === 'composition_end_late' || event === 'composition_recover') {
      state.openComposition = null;
    }
    const merge = coalescePassive(entries[entries.length - 1], entry);
    if (merge) {
      merge.repeat = (merge.repeat || 1) + 1;
      merge.at = entry.at;
      for (const key of ['vv_h', 'vv_top', 'inner_h', 'value_length', 'confirmed_length']) {
        if (entry[key] !== undefined) merge[key] = entry[key];
      }
      lastEvent = merge;
      return merge;
    }
    entries.push(entry);
    if (entries.length > RING_LIMIT) entries.splice(0, entries.length - RING_LIMIT);
    lastEvent = entry;
    return entry;
  }

  if (typeof target.setTimeout === 'function' && expiresInMs) {
    stopTimer = target.setTimeout(() => api.stop(), expiresInMs);
  }

  try {
    Object.defineProperty(target, '__workbenchImeDiagnostics', { configurable: true, value: api });
  } catch {
    target.__workbenchImeDiagnostics = api;
  }
  return api;
}

// 显式入口：测试和 ?imeDiagnostics=1 的旧用法仍然建立并替换当前探针。
export function enableComposerImeDiagnostics(target = globalThis.window, options = {}) {
  const created = createProbe(target, options);
  if (created && options.replace === false) return created;
  if (created) probe = created;
  return created;
}

function preferenceEnabled(target) {
  try {
    const search = target.location?.search;
    if (search && new URLSearchParams(search).get('imeDiagnostics') === '0') return false;
  } catch {
    // 地址无法解析时按默认开启处理。
  }
  try {
    if (target.localStorage?.getItem('workbench-ime-diagnostics') === 'off') return false;
  } catch {
    // 隐私模式下读不到 localStorage，仍按默认开启处理。
  }
  return true;
}

let probe = null;

function ensureProbe() {
  if (probe) return probe;
  if (typeof window === 'undefined' || !preferenceEnabled(window)) return null;
  probe = enableComposerImeDiagnostics(window, { expiresInMs: null });
  return probe;
}

/**
 * 记录一条输入法事件。node 可为空；node 不存在时不读取任何输入状态。
 */
export function recordComposerImeDiagnostic(node, event, phase = 'observed', details = {}) {
  return ensureProbe()?.record(node, event, phase, details) || null;
}

/**
 * 被动观察输入框及其直接父容器的属性变化与视口变化；返回解除函数。
 * 组合器不存在时什么都不做，返回空函数。
 */
export function observeComposerImeDom(node) {
  return ensureProbe()?.observeComposer(node) || (() => {});
}

export function readComposerImeDiagnostics() {
  return ensureProbe()?.read() || [];
}

export function composerImeIncidents() {
  return ensureProbe()?.incidents() || [];
}

/**
 * True on the keyboards where an input session breaks without a composition
 * (iPhone/iPad). Call sites use it to keep focused renders in the ring there
 * without turning ordinary desktop typing into noise.
 */
export function composerImeIsIosLike() {
  return Boolean(ensureProbe()?.iosLike?.());
}

export function composerImeTimeline(limit = 40) {
  return ensureProbe()?.timeline(limit) || '';
}

export function composerImeDiagnosticLabels() {
  return { events: LABELS, incidents: INCIDENT_LABELS };
}

// 默认常开：模块加载时就建立内存环形，出现问题时不需要事先打开开关。
if (typeof window !== 'undefined') ensureProbe();
