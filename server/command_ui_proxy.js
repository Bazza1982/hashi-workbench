import { createHash, randomUUID } from 'node:crypto';
import { retainGetfile, getfileReceipt, pendingGetfileCopy } from './getfile_library.js';
import { adminTokenTransportAllowed } from './hashi_connection_admin_tokens.js';
import { normalizeQuotedReply } from '../shared/quoted_reply.js';

const bootId = randomUUID();
const ID = /^[A-Za-z0-9_-]{16,96}$/;
const OPS = new Set(['catalogue', 'open', 'act', 'close']);
const FIELDS = new Set(['version', 'op', 'client_id', 'request_id', 'ui_locale',
  'connection_id', 'connection_key', 'menu_id', 'revision', 'button_id', 'input_text', 'session_id', 'context_generation', 'reply_reference',
  // Optional: the panel that issued this command. Forwarded to HASHI, which
  // judges the command against that panel before anything executes.
  'panel_scope',
  // Optional: popup/dialog-only menu interaction that must not persist bubbles
  // into the chat transcript.
  'ephemeral']);
const PANEL_SCOPES = new Set(['agent', 'global']);
const RESULT_STATUSES = new Set([400, 401, 403, 404, 409, 413, 422, 429, 500, 501, 502, 503]);
const COMPATIBILITY_ALIASES = new Map([['metre', 'meter']]);
export const MAX_SYS_PROMPT_CHARS = 65_536;
const MAX_SYS_COMMAND_CHARS = MAX_SYS_PROMPT_CHARS + 256;
export const COMMAND_UI_TRANSPORT_PREFIX = '__hashi_command_ui_v1__:';
// Commands that do real work before they answer (a fetch + verify + prepare for
// /hashideploy, a full restart for /reboot, ...) cannot fit the 30 s budget that
// ordinary menu traffic is held to. Only the commands named here ask the
// gateway for the wider deadline; everything else keeps the default.
export const LONG_RUNNING_COMMAND_TIMEOUT_MS = 120_000;
const LONG_RUNNING_COMMANDS = new Set(['hashideploy', 'reboot', 'remote', 'autoupdate']);

export function commandRequestTimeoutMs(command) {
  const name = String(command || '').trim().replace(/^\/+/, '').split(/\s+/u)[0].toLowerCase();
  return LONG_RUNNING_COMMANDS.has(name) ? LONG_RUNNING_COMMAND_TIMEOUT_MS : null;
}


function isSysCommand(value) {
  return typeof value === 'string' && /^\s*\/sys(?:@\S+)?(?:\s|$)/iu.test(value);
}

// Commands whose argument is free-form user prose (a steer direction) carry no
// Workbench-side length ceiling: the command text is the message.
const FREE_TEXT_COMMANDS = new Set(['steer']);

function commandName(value) {
  const match = /^\/([A-Za-z0-9_-]+)(?:@\S+)?(?:\s|$)/u.exec(String(value || '').trim());
  return match ? match[1].toLowerCase() : '';
}

function sysPromptBody(value) {
  if (!isSysCommand(value)) return null;
  const match = /^\s*\/sys(?:@\S+)?\s+(?:(?:global|g|local|l)\s+)?\S+\s+(?:save|replace)(?:\r\n|[ \t\r\n])([\s\S]*)$/iu.exec(value);
  return match ? match[1] : null;
}

export function unicodeCharacterCount(value) {
  return Array.from(String(value ?? '')).length;
}

export function canonicalCommandUICommand(value) {
  if (typeof value !== 'string') return value;
  const command = value.trim();
  const match = /^\/([A-Za-z0-9_-]+)([\s\S]*)$/.exec(command);
  if (!match) return value;
  const canonical = COMPATIBILITY_ALIASES.get(match[1].toLowerCase());
  return canonical ? `/${canonical}${match[2]}` : value;
}

export function encodeCommandUITransport(payload) {
  return COMMAND_UI_TRANSPORT_PREFIX + Buffer.from(
    JSON.stringify(payload), 'utf8',
  ).toString('base64url');
}

export function commandConnectionKey(connection, clientId = '') {
  return createHash('sha256').update(JSON.stringify([
    bootId, connection.id, connection.remote_url, clientId,
  ])).digest('hex');
}

/** No routes, credentials, callback strings, or actor identities from the browser. */
export function prepareCommandUIRequest(body, connection, clientId = '') {
  const fail = (code, status = 400, errorMessage = '') => {
    throw Object.assign(new Error(code), {
      code, status, publicMessage: String(errorMessage || '').slice(0, 2048),
    });
  };
  const ui = body?.command_ui;
  if (!ui || ui.version !== 1 || !OPS.has(ui.op) || Object.keys(ui).some((key) => !FIELDS.has(key))) {
    fail('command_menu_request_invalid');
  }
  if (!ID.test(String(ui.client_id || '')) || !ID.test(String(ui.request_id || ''))) {
    fail('command_menu_request_invalid');
  }
  if (!connection?.enabled) fail('command_menu_remote_required', 503);
  if (ui.connection_id !== connection.id) fail('command_menu_connection_changed', 409);
  const connectionKey = commandConnectionKey(connection, clientId);
  if (['act', 'close'].includes(ui.op) && ui.connection_key !== connectionKey) {
    fail('command_menu_connection_changed', 409);
  }
  if (['act', 'close'].includes(ui.op)
      && (!ID.test(String(ui.menu_id || '')) || !Number.isSafeInteger(ui.revision) || ui.revision < 1)) {
    fail('command_menu_request_invalid');
  }
  if (ui.op === 'act' && !ID.test(String(ui.button_id || ''))) fail('command_menu_request_invalid');
  if (ui.session_id !== undefined || ui.context_generation !== undefined) {
    if (typeof ui.session_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(ui.session_id)
        || !Number.isSafeInteger(ui.context_generation) || ui.context_generation < 1) fail('command_menu_binding_missing');
  }
  if (ui.input_text !== undefined && (ui.op !== 'act' || typeof ui.input_text !== 'string' || ui.input_text.length>500)) {
    fail('command_menu_input_invalid',422);
  }
  if (ui.ephemeral !== undefined && typeof ui.ephemeral !== 'boolean') {
    fail('command_menu_request_invalid');
  }
  if (ui.reply_reference !== undefined && (!ui.reply_reference
      || typeof ui.reply_reference !== 'object' || Array.isArray(ui.reply_reference))) fail('command_menu_request_invalid');
  const quote = ui.reply_reference === undefined ? null : normalizeQuotedReply(ui.reply_reference);
  if (ui.reply_reference !== undefined && (ui.op !== 'open' || !quote)) fail('command_menu_request_invalid');
  const command = ui.op === 'open' ? canonicalCommandUICommand(body.command) : '';
  if (ui.op === 'open' && (typeof command !== 'string' || !/^\/\S/.test(command.trim()))) {
    fail('command_menu_command_invalid');
  }
  let panelScope = '';
  if (ui.panel_scope !== undefined) {
    const declared = typeof ui.panel_scope === 'string' ? ui.panel_scope.trim().toLowerCase() : '';
    // A panel that asked for a boundary must never run without one, so a
    // malformed declaration is refused rather than dropped.
    if (!PANEL_SCOPES.has(declared)) fail('command_panel_scope_invalid');
    panelScope = declared;
  }
  if (ui.op === 'open') {
    const sysBody = sysPromptBody(command);
    if (sysBody !== null && unicodeCharacterCount(sysBody) > MAX_SYS_PROMPT_CHARS) {
      const chinese = /^zh(?:-|$)/iu.test(String(ui.ui_locale || ''));
      fail(
        'sys_prompt_too_large',
        413,
        chinese
          ? `系统提示正文过长；最多允许 ${MAX_SYS_PROMPT_CHARS} 个字符。`
          : `System prompt text is too long; the maximum is ${MAX_SYS_PROMPT_CHARS} characters.`,
      );
    }
    const limit = isSysCommand(command) ? MAX_SYS_COMMAND_CHARS
      : FREE_TEXT_COMMANDS.has(commandName(command)) ? null : 16_384;
    if (limit !== null && unicodeCharacterCount(command) > limit) {
      if (isSysCommand(command)) {
        const chinese = /^zh(?:-|$)/iu.test(String(ui.ui_locale || ''));
        fail(
          'sys_prompt_too_large',
          413,
          chinese
            ? `系统提示正文过长；最多允许 ${MAX_SYS_PROMPT_CHARS} 个字符。`
            : `System prompt text is too long; the maximum is ${MAX_SYS_PROMPT_CHARS} characters.`,
        );
      }
      fail('command_menu_command_invalid');
    }
  }
  const operation = {
      version: 1, op: ui.op, client_id: ui.client_id, request_id: ui.request_id,
      ...(typeof ui.ui_locale === 'string' && ui.ui_locale.trim()
        ? { ui_locale: ui.ui_locale.trim().slice(0, 24) } : {}),
      connection_binding: connectionKey,
      ...(ui.menu_id ? { menu_id: ui.menu_id, revision: ui.revision } : {}),
      ...(ui.button_id ? { button_id: ui.button_id } : {}),
      ...(typeof ui.input_text === 'string' && ui.input_text.length <= 500 ? {input_text:ui.input_text} : {}),
      ...(command ? { command } : {}),
      ...(quote ? { reply_reference: quote } : {}),
      ...(ui.session_id ? { session_id:ui.session_id, context_generation:ui.context_generation } : {}),
      ...(ui.ephemeral === true ? { ephemeral: true } : {}),
  };
  return {
    key: connectionKey,
    // The scope travels beside the encoded operation, never inside it: the
    // encoded payload is the client's, and a declaration of scope is the
    // channel's word about which panel asked.
    body: {
      command: encodeCommandUITransport(operation),
      ...(panelScope ? { panel_scope: panelScope } : {}),
    },
  };
}

/**
 * The message shown when a stage of the hop refuses the command.
 *
 * A refusal is not an upgrade boundary and not a transport failure: something
 * answered, it simply did not accept this caller. Naming which authentication
 * stage answered — and the one entry that fixes it — is the difference between
 * a usable panel and "fetch failed".
 */
function adminAuthMessage(locale, {
  layer = "instance", configured = false, transportRefused = false,
} = {}) {
  const value = String(locale || "").trim().toLowerCase();
  const traditional = value.startsWith("zh-tw") || value.startsWith("zh-hant");
  const simplified = !traditional && value.startsWith("zh");
  const japanese = value.startsWith("ja");
  if (transportRefused) {
    if (traditional) return "這條明文 HTTP 連線無法傳送管理權杖。請改用 HTTPS，或讓目標 Remote 在本機提供權杖。";
    if (simplified) return "这条明文 HTTP 连接无法发送管理令牌。请改用 HTTPS，或让目标 Remote 在本机提供令牌。";
    if (japanese) return "この HTTP 接続では管理トークンを送信できません。HTTPS を使うか、対象 Remote がローカルでトークンを提供するよう設定してください。";
    return "This plain HTTP connection cannot carry the admin token. "
      + "Use HTTPS for this connection, or let the target Remote supply the token locally.";
  }
  if (layer === "gateway") {
    if (traditional) return "Workbench 到 Remote 的閘道沒有通過這條連線的共享憑據驗證：指令沒有抵達執行個體，執行個體的管理權杖也沒有參與判定。請核對這條連線的共享權杖與兩端時鐘後重試。";
    if (simplified) return "Workbench 到 Remote 的网关没有通过这条连接的共享凭据校验：命令没有到达实例，实例的管理令牌也没有参与判定。请核对这条连接的共享令牌与两端时钟后重试。";
    if (japanese) return "Workbench→Remote のゲートウェイがこの接続の共有資格情報を受け付けませんでした。コマンドはインスタンスに届いておらず、インスタンスの管理トークンは評価されていません。この接続の共有トークンと両端の時計を確認してから再試行してください。";
    return "The Workbench→Remote gateway did not accept this connection’s shared credential, so the command never "
      + "reached the instance and the instance’s admin token was never evaluated. Check this connection’s shared "
      + "token (and both clocks), then retry.";
  }
  if (layer === "unknown") {
    if (traditional) return "上游拒絕了這次請求，但沒有說明是哪一跳（閘道或執行個體）拒絕的。Workbench 不會因此停發權杖：請先確認這條連線的共享權杖與執行個體的管理權杖都正確，再重試。";
    if (simplified) return "上游拒绝了这次请求，但没有说明是哪一跳（网关或实例）拒绝的。Workbench 不会因此停发令牌：请先确认这条连接的共享令牌与实例的管理令牌都正确，再重试。";
    if (japanese) return "上流が要求を拒否しましたが、どの段（ゲートウェイかインスタンスか）かは示されていません。Workbench は送信を止めません。この接続の共有トークンとインスタンスの管理トークンを確認して再試行してください。";
    return "The hop refused the command without saying which stage answered (gateway or instance). Workbench has "
      + "not stopped sending anything: check this connection’s shared token and the instance’s admin token, "
      + "then retry.";
  }
  // An instance refusal. The instance compares the admin token its own Remote
  // injects (X-Workbench-Token) before the one Workbench sends, so both entries
  // are named and neither is described as the only fix.
  if (configured) {
    if (traditional) {
      return "目標執行個體拒絕了這個指令。這條鏈路上，執行個體會先比對它自己 Remote 注入的本機權杖（X-Workbench-Token）；只有該 Remote 沒有設定時，才會看 Workbench 送出的權杖。修復入口在執行個體端：核對該執行個體 secrets.json 的 workbench_admin_token，並確認該 Remote 的 --control-root 指向這個執行個體；如果那個 Remote 本來就沒有權杖，則改為在本頁重新儲存正確的權杖。Workbench 會繼續送出自己那份權杖，改對之後立即生效，不需重啟。";
    }
    if (simplified) {
      return "目标实例拒绝了这个命令。这条链路上，实例会先比对它自己 Remote 注入的本机令牌（X-Workbench-Token）；只有该 Remote 没有配置时，才会看 Workbench 送出的令牌。修复入口在实例端：核对该实例 secrets.json 的 workbench_admin_token，并确认该 Remote 的 --control-root 指向这个实例；如果那个 Remote 本来就没有令牌，则改为在本页重新保存正确的令牌。Workbench 会继续送出自己那份令牌，改对之后立即生效，不需重启。";
    }
    if (japanese) {
      return "対象インスタンスがこのコマンドを拒否しました。この経路では、インスタンスは自身の Remote が注入するローカルトークン（X-Workbench-Token）を先に照合し、その Remote にトークンがない場合に限り Workbench が送るトークンを見ます。修正箇所はインスタンス側です。secrets.json の workbench_admin_token を確認し、Remote の --control-root がこのインスタンスを指していることを確認してください。その Remote にトークンがない場合は、この画面で正しいトークンを保存し直してください。Workbench は自前のトークンを送り続けるので、直せば再起動なしで反映されます。";
    }
    return "The target instance refused this command. On this hop the instance compares the admin token its own "
      + "Remote injects (X-Workbench-Token) first, and only looks at the token Workbench sends when that Remote "
      + "has none. Fix it on the instance — check workbench_admin_token in that instance’s secrets.json and that "
      + "the Remote’s --control-root points at this instance; if that Remote has no token at all, save the correct "
      + "token here instead. Workbench keeps sending its own token, so a corrected value takes effect without "
      + "restarting anything.";
  }
  if (traditional) return "目標執行個體拒絕了這個指令：它需要自己那一份管理權杖。請在系統設定的「連線」裡填入該執行個體的管理權杖後重試。";
  if (simplified) return "目标实例拒绝了这个命令：它需要自己那份管理令牌。请在系统设置的「连接」里填入该实例的管理令牌后重试。";
  if (japanese) return "対象インスタンスがこのコマンドを拒否しました。インスタンス固有の管理トークンが必要です。システム設定の「接続」に保存してから再試行してください。";
  return "The target instance refused this command: it requires its own admin token. "
    + "Save that instance’s admin token in System Settings → Connections, then try again.";
}

// Which authentication stage answered a refusal.
//
// Two stages can answer before a command runs: the Remote gateway, which
// authenticates the connection's shared credential and marks its own refusals
// with `failure_layer: remote_authentication`, and the instance's admin gate,
// which answers `admin_auth_failed`. A refusal that names neither is not
// evidence against any credential Workbench holds, so it changes no state.
function refusalLayer(result, status) {
  if (status !== 401 && status !== 403) return "none";
  const layer = String(result?.failure_layer || "").trim().toLowerCase();
  if (layer === "remote_authentication" || layer === "remote_gateway") return "gateway";
  if (layer === "instance_authorization" || layer === "instance_authentication") return "instance";
  const code = String(result?.error_code || "").trim().toLowerCase();
  const text = `${result?.error || ""} ${result?.detail || ""}`.toLowerCase();
  if (code === "admin_auth_failed" || text.includes("admin auth")) return "instance";
  return "unknown";
}

export async function handleCommandUIProxy(req, res, { registry, gateway, fileLibraryStore }) {
  const reply = (status, payload) => res.status(status).set('Cache-Control', 'no-store').json(payload);
  try {
    // Same-origin JSON + custom header. Do not add cross-origin CORS grants.
    if (req.headers['sec-fetch-site'] === 'cross-site'
        || req.headers['x-hashi-command-ui'] !== '1'
        || !String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
      return reply(403, { ok: false, error_code: 'command_menu_forbidden' });
    }
    const connection = registry.active();
    const prepared = prepareCommandUIRequest(req.body, connection, gateway.fromInstance);
    // The credential belongs to the connection this request is bound to. A
    // process-wide token would be offered to whichever instance is selected,
    // and the Remote still terminates its own authentication with the Shared
    // Token (HMAC): nothing here replaces or bypasses that hop.
    let adminToken = '';
    try {
      adminToken = typeof registry.adminToken === 'function' ? registry.adminToken(connection.id) : '';
    } catch {
      return reply(503, { ok: false, error_code: 'command_admin_token_store_unreadable' });
    }
    // A replayable admin token is only offered where the hop is confidential.
    // Over plain HTTP to another host it would be readable on the wire, so the
    // panel keeps the Remote's own local-credential path instead.
    const transportAllowsAdminToken = adminTokenTransportAllowed(connection.remote_url);
    const transportRefused = Boolean(adminToken) && !transportAllowsAdminToken;
    if (transportRefused) adminToken = '';
    // Workbench submits one credential: its own, bound to this connection and
    // to the endpoint it was saved for. It is not withheld because an earlier
    // answer refused something: the stage that answered is identified per
    // response below, and a fixed gateway or a corrected instance value has to
    // be able to travel without restarting Workbench.
    const longCommandTimeoutMs = commandRequestTimeoutMs(req.body?.command);
    const response = await gateway.request(
      '/api/admin/command', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // Forwarded by the Remote to the loopback HASHI hop, which accepts
          // either X-Workbench-Token (the Remote's own) or this Authorization
          // form. Never the Workbench process token, never a browser header.
          ...(adminToken ? { Authorization: `Bearer ${adminToken}` } : {}),
        },
        body: JSON.stringify({ agent: req.params.agentId, ...prepared.body }),
        ...(longCommandTimeoutMs ? { timeoutMs: longCommandTimeoutMs } : {}),
      }, connection.id,
    );
    // A rejected hop may answer HTML or nothing at all, and that is still a
    // refusal worth explaining. Any other unreadable envelope keeps its previous
    // outcome-unknown semantics instead of being reported as an upgrade.
    let result = null;
    try {
      result = await response.json();
    } catch (error) {
      if (response.status !== 401 && response.status !== 403) throw error;
      result = {};
    }
    const current = registry.active();
    if (!current || prepared.key !== commandConnectionKey(current, gateway.fromInstance)) {
      return reply(409, { ok: false, error_code: 'command_menu_connection_changed' });
    }
    // v2 keeps the same Workbench request envelope but may return durable menu
    // projection data. Unknown versions remain a hard upgrade boundary.
    if (![1, 2].includes(result?.command_ui_version)) {
      // A refusal is its own answer. Reporting it as "upgrade required" (or as
      // an unknown outcome) sends the operator to the wrong problem: the
      // instance is up and answered, it just did not accept this credential.
      if (response.status === 401 || response.status === 403) {
        // A refusal is its own answer, but it is only evidence about the stage
        // that produced it. The Remote gateway signs its own refusals, and the
        // instance names its admin gate; an unattributed refusal changes no
        // state at all.
        const layer = refusalLayer(result, response.status);
        const showTransportGuidance = layer !== 'gateway' && !transportAllowsAdminToken;
        const errorCode = layer === 'gateway' ? 'command_remote_auth_required'
          : showTransportGuidance ? 'command_admin_token_transport_refused'
            : layer === 'instance' ? 'command_admin_auth_required' : 'command_menu_auth_rejected';
        return reply(403, {
          ok: false,
          error_code: errorCode,
          error_message: adminAuthMessage(req.body?.command_ui?.ui_locale, {
            layer, configured: Boolean(adminToken), transportRefused: showTransportGuidance,
          }),
          admin_token_configured: Boolean(adminToken),
          ...(adminToken ? { admin_token_sent: true } : {}),
          ...(transportRefused ? { admin_token_transport_refused: true } : {}),
          // Which stage answered, and the entry that fixes it.
          credential_authority: layer === 'gateway' ? 'remote_gateway_shared_token'
            : layer === 'instance' ? 'remote_hop_instance_token' : 'undetermined',
          ...(layer === 'gateway' ? { fix_entry: 'remote:protocol_shared_token' } : {}),
          ...(layer === 'instance' ? { fix_entry: 'instance:secrets.json#workbench_admin_token' } : {}),
          ...(layer === 'instance' && adminToken
            ? { also_fixable_at: 'workbench:connection_admin_token' } : {}),
          upstream_status: response.status,
        });
      }
      return reply(501, { ok: false, error_code: 'command_menu_upgrade_required' });
    }
    const messages = Array.isArray(result.messages) ? result.messages.map((message) => ({
      ...message, ...(message.command_ui ? { command_ui: {
        ...message.command_ui, connection_key: prepared.key,
      } } : {}),
    })) : undefined;
    const resultStatus = result?.ok === false && RESULT_STATUSES.has(result.http_status)
      ? result.http_status : response.status;
    let file_library, getfile;
    if(result.ok!==false) {
      try { getfile=getfileReceipt(result);file_library=await retainGetfile({result,agentId:req.params.agentId,
        sessionId:req.body?.command_ui?.session_id,generation:req.body?.command_ui?.context_generation,
        connection,registry,gateway,store:fileLibraryStore}); }
      catch(error) { file_library={error_code:error.code||'fileshare_source_unavailable',...(getfile?{receipt:getfile,file:pendingGetfileCopy(fileLibraryStore,getfile)}:{})}; }
    }
    if(prepared.key!==commandConnectionKey(registry.active(),gateway.fromInstance)) {
      return reply(409,{ok:false,error_code:'command_menu_connection_changed'});
    }
    return reply(resultStatus, { ...result, ...(messages ? { messages } : {}),
      ...(file_library?{file_library}:{}), command_ui_connection: prepared.key });
  } catch (error) {
    return reply(Number(error.status) || 502, {
      ok: false, error_code: error.code || 'command_menu_outcome_unknown',
      ...(error.publicMessage ? { error_message: error.publicMessage } : {}),
    });
  }
}
