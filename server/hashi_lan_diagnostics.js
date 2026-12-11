import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildHashiAuthHeaders } from './hashi_gateway_auth.js';

const DIAGNOSTICS_TIMEOUT_MS = 60_000;
const REPAIR_TIMEOUT_MS = 180_000;
const MAX_OUTPUT_CHARS = 200_000;
const HEALTH_BINDING_TIMEOUT_MS = 5_000;
const TEST_MODE_VALUES = new Set(['1', 'true', 'yes', 'on']);

/**
 * Explicit test-only mode gate. Production deployments must never set this;
 * the deterministic doctor fixture seam is honored only inside it.
 */
export function isWorkbenchTestMode(env = process.env) {
  return TEST_MODE_VALUES.has(
    String(env.HASHI_WORKBENCH_TEST_MODE || '').trim().toLowerCase(),
  );
}

/**
 * Bounded, cached set of addresses that mean "this machine": the loopback
 * hosts plus every non-internal IPv4 address on this host. Same-host
 * multi-instance setups frequently use the machine's LAN IP (e.g.
 * http://192.0.2.211:8771) in saved connections; those targets must get
 * the same local doctor treatment as loopback targets.
 */
let cachedLocalAddresses = null;
export function localHostAddresses({ interfaces = null } = {}) {
  if (cachedLocalAddresses) return cachedLocalAddresses;
  const addresses = new Set(['127.0.0.1', '::1', 'localhost']);
  try {
    const table = interfaces || os.networkInterfaces() || {};
    for (const list of Object.values(table)) {
      for (const entry of list || []) {
        if (entry && typeof entry.address === 'string' && entry.family === 'IPv4' && !entry.internal) {
          addresses.add(entry.address.toLowerCase());
        }
      }
    }
  } catch {
    // Best-effort enumeration; the loopback-only fallback remains valid.
  }
  cachedLocalAddresses = addresses;
  return cachedLocalAddresses;
}

export function isLocalRemoteUrl(remoteUrl, addresses = localHostAddresses()) {
  try {
    const parsed = new URL(String(remoteUrl || '').trim());
    const host = String(parsed.hostname || '').replace(/^\[|\]$/gu, '').trim().toLowerCase();
    return addresses.has(host);
  } catch {
    return false;
  }
}

/** Port the selected connection actually targets, or null when unresolvable. */
export function remoteUrlPort(remoteUrl) {
  try {
    const parsed = Number(new URL(String(remoteUrl || '').trim()).port);
    return Number.isInteger(parsed) && parsed > 0 && parsed <= 65_535 ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Locate the local HASHI Remote controller script. Explicit env override wins;
 * otherwise derive from HASHI_ROOT. Never fabricates a path.
 */
export function resolveRemoteCtlPath(env = process.env) {
  const explicit = String(env.HASHI_WORKBENCH_HASHI_CTL_PATH || '').trim();
  if (explicit) {
    const resolved = path.resolve(explicit);
    return fs.existsSync(resolved) ? resolved : '';
  }
  const root = String(env.HASHI_ROOT || '').trim();
  if (root) {
    const candidate = path.join(root, 'bin', 'hashi_remote_ctl.ps1');
    return fs.existsSync(candidate) ? candidate : '';
  }
  return '';
}

export function resolveRemoteHashiRoot(env = process.env, ctlPath = '') {
  const root = String(env.HASHI_ROOT || '').trim();
  if (root) return path.resolve(root);
  if (ctlPath) return path.dirname(path.dirname(ctlPath));
  return '';
}

/**
 * Resolve the controller script and HASHI root for the exact selected
 * instance. An optional explicit per-instance mapping supports same-host
 * multi-instance setups (several local HASHI roots on one Windows machine):
 *
 *   HASHI_WORKBENCH_LOCAL_INSTANCE_ROOTS={"hashi5":"C:\\...\\HASHI5","hashi6":"C:\\...\\HASHI6"}
 *
 * The mapping only selects a root when its controller script exists; invalid
 * JSON or missing files fall through to the single-root defaults. Never
 * fabricates a path and never trusts an instance id from a folder name.
 */
export function resolveRemoteCtlPathFor(connectionId = '', env = process.env) {
  const mapText = String(env.HASHI_WORKBENCH_LOCAL_INSTANCE_ROOTS || '').trim();
  if (mapText) {
    try {
      const map = JSON.parse(mapText);
      if (map && typeof map === 'object' && !Array.isArray(map)) {
        const id = String(connectionId || '').trim();
        const root = map[id] || map[id.toLowerCase()];
        if (typeof root === 'string' && root.trim()) {
          const resolvedRoot = path.resolve(root.trim());
          const candidate = path.join(resolvedRoot, 'bin', 'hashi_remote_ctl.ps1');
          if (fs.existsSync(candidate)) {
            return { ctlPath: candidate, hashiRoot: resolvedRoot };
          }
        }
      }
    } catch {
      // Invalid mapping: fall through to the single-root defaults.
    }
  }
  const ctlPath = resolveRemoteCtlPath(env);
  return { ctlPath, hashiRoot: ctlPath ? resolveRemoteHashiRoot(env, ctlPath) : '' };
}

function quotePowerShellArg(value) {
  return `"${String(value || '').replace(/"/gu, '\\"')}"`;
}

/**
 * Doctor argv bound to the exact selected instance port. `-Port` makes the
 * controller diagnose/repair the configured port of the selected connection
 * instead of whatever the environment resolves by default.
 */
export function buildDoctorArgv({ ctlPath, hashiRoot = '', repair = false, port = null }) {
  const argv = [
    'powershell.exe',
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    ctlPath,
    'doctor',
  ];
  if (repair) argv.push('-Repair');
  argv.push('-OutputFormat', 'Json');
  if (hashiRoot) argv.push('-HashiRoot', hashiRoot);
  if (Number.isInteger(port) && port > 0 && port <= 65_535) {
    argv.push('-Port', String(port));
  }
  return argv;
}

/**
 * Human copy-command shown to the user, scoped to the actual selected
 * instance and port. The placeholder form is used when the local HASHI root
 * is unknown so the command is still actionable on the target machine.
 */
export function buildCopyCommand({ ctlPath, hashiRoot = '', repair = false, port = null }) {
  const script = ctlPath
    ? ctlPath
    : 'C:\\path\\to\\HASHI\\bin\\hashi_remote_ctl.ps1';
  const parts = [
    'powershell.exe',
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    quotePowerShellArg(script),
    'doctor',
  ];
  if (repair) parts.push('-Repair');
  parts.push('-OutputFormat', 'Json');
  if (hashiRoot) {
    parts.push('-HashiRoot', quotePowerShellArg(hashiRoot));
  }
  if (Number.isInteger(port) && port > 0 && port <= 65_535) {
    parts.push('-Port', String(port));
  }
  return parts.join(' ');
}

export function readDoctorTestFixture(env = process.env) {
  // Deterministic contract-test seam. When HASHI_WORKBENCH_TEST_DOCTOR_REPORT
  // points at a JSON file AND explicit test mode is enabled,
  // runRemoteDoctor returns that document instead of executing a controller.
  // Outside test mode the variable is ignored, so a stray environment value
  // can never substitute a doctor report (or a repair outcome) in a normal
  // deployment. Never triggered by a timer, render path or background owner.
  if (!isWorkbenchTestMode(env)) return null;
  const fixturePath = String(env.HASHI_WORKBENCH_TEST_DOCTOR_REPORT || '').trim();
  if (!fixturePath) return null;
  try {
    const raw = fs.readFileSync(fixturePath, 'utf8').slice(0, MAX_OUTPUT_CHARS);
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Parse the bounded doctor stdout as exactly one JSON document.
 *
 * PowerShell 5.1 `[Console]::Out.WriteLine($Machine | ConvertTo-Json -Depth 10)`
 * emits a pretty-printed multi-line document (the first line is `{`), so the
 * WHOLE bounded text must be parsed — never only the first line. Compact
 * single-line JSON keeps working. CRLF line endings and UTF-8 text are
 * preserved by the byte-level read. Empty, malformed, truncated, multiple
 * documents, or text around the document (warnings / diagnostic noise) are
 * rejected instead of being silently treated as JSON.
 */
export function parseDoctorJsonDocument(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return { parsed: null, reason_code: 'doctor_report_empty' };
  try {
    const candidate = JSON.parse(trimmed);
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      return { parsed: candidate, reason_code: '' };
    }
    return { parsed: null, reason_code: 'doctor_report_not_object' };
  } catch {
    // Not a single whole-text JSON value; fall through to the strict scan.
  }
  const first = trimmed[0];
  if (first !== '{' && first !== '[') {
    // Leading noise or a scalar: stdout is not a machine JSON document.
    return { parsed: null, reason_code: 'doctor_report_malformed' };
  }
  const stack = [];
  let inString = false;
  let escaped = false;
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') { inString = true; continue; }
    if (char === '{' || char === '[') { stack.push(char); continue; }
    if (char === '}' || char === ']') {
      const open = stack.pop();
      if ((char === '}' && open !== '{') || (char === ']' && open !== '[')) {
        return { parsed: null, reason_code: 'doctor_report_malformed' };
      }
      if (stack.length === 0) {
        const rest = trimmed.slice(index + 1).trim();
        if (rest) {
          // A second document or trailing text after the balanced document.
          return { parsed: null, reason_code: 'doctor_report_multiple_documents' };
        }
        try {
          const candidate = JSON.parse(trimmed);
          if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
            return { parsed: candidate, reason_code: '' };
          }
          return { parsed: null, reason_code: 'doctor_report_not_object' };
        } catch {
          return { parsed: null, reason_code: 'doctor_report_malformed' };
        }
      }
    }
  }
  // The document never balanced: truncated or malformed.
  return { parsed: null, reason_code: 'doctor_report_malformed' };
}

/**
 * Bounded, explicit, user-triggered execution of the local Windows doctor.
 * Only ever runs through this entry point; no timer or background owner calls
 * it. Repair additionally presents UAC on the local machine (inside the ctl
 * script's single bounded relaunch). Non-Windows hosts fail closed: this
 * helper must never invent a report.
 *
 * `ok` reflects whether a machine-readable report was produced. A valid JSON
 * document wins even when the doctor exits non-zero (exit 2/4 signal an
 * unhealthy Remote or an unsuccessful repair while still producing a valid
 * report); `code` and `timed_out` remain separate evidence. Launch failures,
 * timeouts, oversized output and malformed/missing documents are each
 * reported with their own reason code.
 */
export function runRemoteDoctor({
  ctlPath,
  hashiRoot = '',
  repair = false,
  port = null,
  timeoutMs = repair ? REPAIR_TIMEOUT_MS : DIAGNOSTICS_TIMEOUT_MS,
  env = process.env,
  powershellExecutable = 'powershell.exe',
} = {}) {
  const fixture = readDoctorTestFixture(env);
  if (fixture) {
    const { __test_delay_ms, ...parsed } = fixture;
    const delayMs = Number.isFinite(__test_delay_ms) ? Math.max(0, Number(__test_delay_ms)) : 0;
    return new Promise((resolve) => {
      setTimeout(() => resolve({
        ok: true,
        code: 0,
        timed_out: false,
        stdout: JSON.stringify(parsed),
        stderr: '',
        parsed,
        reason_code: '',
        output_truncated: false,
      }), delayMs);
    });
  }
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({
        ok: false,
        code: null,
        timed_out: false,
        stdout: '',
        stderr: 'Local Windows doctor execution requires a Windows host.',
        parsed: null,
        reason_code: 'non_windows_platform',
        output_truncated: false,
      });
      return;
    }
    if (!ctlPath || !fs.existsSync(ctlPath)) {
      resolve({
        ok: false,
        code: null,
        timed_out: false,
        stdout: '',
        stderr: 'Remote controller script not found.',
        parsed: null,
        reason_code: 'ctl_path_unresolved',
        output_truncated: false,
      });
      return;
    }
    const argv = [
      powershellExecutable,
      ...buildDoctorArgv({ ctlPath, hashiRoot, repair, port }).slice(1),
    ];
    const child = execFile(
      argv[0],
      argv.slice(1),
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const timedOut = Boolean(error && (error.killed || error.code === 'ETIMEDOUT'));
        const launchFailed = Boolean(error && typeof error.code === 'string' && ['ENOENT', 'EACCES'].includes(error.code));
        const code = error && Number.isInteger(error.code) ? error.code : (error ? 1 : 0);
        if (launchFailed) {
          resolve({
            ok: false,
            code: null,
            timed_out: false,
            stdout: '',
            stderr: String(stderr || '').slice(0, MAX_OUTPUT_CHARS),
            parsed: null,
            reason_code: 'doctor_launch_failed',
            output_truncated: false,
          });
          return;
        }
        const boundedStderr = String(stderr || '').slice(0, MAX_OUTPUT_CHARS);
        if (timedOut) {
          resolve({
            ok: false,
            code,
            timed_out: true,
            stdout: String(stdout || '').slice(0, MAX_OUTPUT_CHARS),
            stderr: boundedStderr,
            parsed: null,
            reason_code: 'doctor_timed_out',
            output_truncated: false,
          });
          return;
        }
        if (String(stdout || '').length > MAX_OUTPUT_CHARS) {
          // A truncated document can never be trusted as a complete report.
          resolve({
            ok: false,
            code,
            timed_out: false,
            stdout: '',
            stderr: boundedStderr,
            parsed: null,
            reason_code: 'doctor_output_truncated',
            output_truncated: true,
          });
          return;
        }
        const boundedStdout = String(stdout || '');
        const { parsed, reason_code: parseReason } = parseDoctorJsonDocument(boundedStdout);
        resolve({
          ok: parsed !== null,
          code,
          timed_out: false,
          stdout: boundedStdout,
          stderr: boundedStderr,
          parsed,
          reason_code: parsed === null ? parseReason : '',
          output_truncated: false,
        });
      },
    );
    child.on('error', (childError) => {
      resolve({
        ok: false,
        code: null,
        timed_out: false,
        stdout: '',
        stderr: String(childError?.message || childError).slice(0, MAX_OUTPUT_CHARS),
        parsed: null,
        reason_code: 'doctor_launch_failed',
        output_truncated: false,
      });
    });
  });
}

/**
 * One bounded, explicit /health observation of the selected loopback target.
 * Used only to bind the doctor run to the exact selected instance; never a
 * timer or render-triggered request. Signed when a shared token is available
 * (the public /health projection already exposes instance_id and optional
 * lan_readiness, so an unsigned read remains valid for older installations).
 */
export async function fetchLoopbackRemoteHealth({
  remoteUrl,
  sharedToken = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = HEALTH_BINDING_TIMEOUT_MS,
} = {}) {
  const startedAt = Date.now();
  try {
    const headers = { Accept: 'application/json' };
    if (String(sharedToken || '').trim()) {
      Object.assign(
        headers,
        buildHashiAuthHeaders({
          sharedToken,
          method: 'GET',
          target: '/health',
          fromInstance: 'WORKBENCH',
        }),
      );
    }
    const response = await fetchImpl(`${remoteUrl}/health`, {
      method: 'GET',
      redirect: 'error',
      headers,
      signal: typeof AbortSignal?.timeout === 'function'
        ? AbortSignal.timeout(timeoutMs)
        : undefined,
    });
    const body = await response.json().catch(() => ({}));
    const instanceId = typeof body?.instance?.instance_id === 'string'
      ? body.instance.instance_id.trim().toLowerCase()
      : '';
    return {
      ok: response.ok && body?.ok === true && instanceId.length > 0,
      status: response.status,
      instance_id: instanceId,
      lan_readiness: body?.lan_readiness && typeof body?.lan_readiness === 'object'
        ? body.lan_readiness
        : null,
      latency_ms: Date.now() - startedAt,
    };
  } catch {
    return {
      ok: false,
      status: null,
      instance_id: '',
      lan_readiness: null,
      latency_ms: Date.now() - startedAt,
    };
  }
}

/**
 * Bind a doctor report to the exact selected instance with three distinct
 * outcomes instead of treating every failure alike:
 *
 * - `verified`:         /health verified the instance, and doctor identity,
 *                       port, listener and controller root all match. The
 *                       report may be attributed, cached and repaired.
 * - `unverified_local`: the Remote /health is unavailable (offline), the
 *                       doctor still inspected the local controller,
 *                       listener and firewall, and nothing contradicts the
 *                       selected target. The report may be SHOWN as an
 *                       unverified local diagnosis, but never cached as
 *                       verified Remote health and never repaired.
 * - `conflicting`:      the doctor belongs to another instance, another
 *                       port, another root, or another instance is known to
 *                       own the endpoint. The report is never attributed or
 *                       cached and repair is refused.
 */
export function evaluateDoctorBinding({
  connection,
  health,
  doctor,
  hashiRoot = '',
  knownEndpointOwner = '',
} = {}) {
  const conflicting = (reason_code, detail) => ({
    ok: false,
    verdict: 'conflicting',
    reason_code,
    detail,
  });
  const port = remoteUrlPort(connection?.remote_url);
  if (port === null) {
    return conflicting(
      'connection_port_unresolved',
      'The selected connection URL has no usable port.',
    );
  }
  if (!doctor || typeof doctor !== 'object' || !String(doctor.instance_id || '').trim()) {
    return conflicting(
      'doctor_report_missing',
      'The doctor produced no attributable instance report.',
    );
  }
  const localHealth = doctor.local_health;
  if (localHealth && localHealth.accepted === false) {
    // The controller itself may reject its loopback health for different
    // reasons. An identity contradiction (wrong_instance / 'belongs to')
    // must never be attributed; plain unreachability is exactly the offline
    // case this binding downgrades to an unverified local diagnosis below.
    const mode = String(localHealth.mode || '').toLowerCase();
    const reason = String(localHealth.reason || '').toLowerCase();
    if (mode === 'wrong_instance' || reason.includes('belongs to')) {
      return conflicting(
        'instance_health_rejected',
        String(localHealth.reason || localHealth.mode || 'doctor local health rejected'),
      );
    }
  }
  const doctorInstance = String(doctor.instance_id).trim().toLowerCase();
  const healthOk = Boolean(health?.ok === true && String(health.instance_id || '').trim());
  if (healthOk) {
    const healthInstance = String(health.instance_id).trim().toLowerCase();
    const selectedConnectionId = String(connection?.id || '').trim().toLowerCase();
    if (selectedConnectionId && healthInstance !== selectedConnectionId) {
      // Three-way binding: the saved connection id, the authenticated /health
      // instance id and the doctor instance id must all agree before a report
      // may be attributed, cached or repaired. A saved connection for HASHI A
      // that accidentally targets HASHI B is a conflict, never a verification.
      return conflicting(
        'selected_connection_identity_mismatch',
        `The selected connection is saved as ${selectedConnectionId}, but its endpoint authenticates as ${healthInstance}.`,
      );
    }
    if (doctorInstance !== healthInstance) {
      return conflicting(
        'instance_binding_mismatch',
        `The controller governs ${doctorInstance}, but the selected URL belongs to ${healthInstance}.`,
      );
    }
    return verifyDoctorTarget({ doctor, port, hashiRoot, health });
  }

  // Remote /health unavailable: the local report is only useful when nothing
  // contradicts the selected target (saved instance id, known endpoint owner,
  // target port, listener port, controller root).
  const connectionId = String(connection?.id || '').trim().toLowerCase();
  if (connectionId && doctorInstance !== connectionId) {
    return conflicting(
      'instance_binding_mismatch',
      `The controller governs ${doctorInstance}, but the selected connection belongs to ${connectionId}.`,
    );
  }
  const owner = String(knownEndpointOwner || '').trim().toLowerCase();
  if (owner && doctorInstance !== owner) {
    return conflicting(
      'endpoint_owner_mismatch',
      `The endpoint is known to belong to ${owner}, but the controller governs ${doctorInstance}.`,
    );
  }
  const targetConflict = verifyDoctorTarget({ doctor, port, hashiRoot, health: null });
  if (!targetConflict.ok) return targetConflict;
  return {
    ok: false,
    verdict: 'unverified_local',
    reason_code: 'instance_health_unverified',
    detail: 'Could not verify the selected instance through its /health endpoint. The local report is shown as unverified and is never cached as verified Remote health.',
  };
}

function verifyDoctorTarget({ doctor, port, hashiRoot, health }) {
  const conflicting = (reason_code, detail) => ({
    ok: false,
    verdict: 'conflicting',
    reason_code,
    detail,
  });
  const doctorPort = Number(doctor.remote_port);
  if (!Number.isInteger(doctorPort) || doctorPort <= 0) {
    return conflicting(
      'doctor_port_missing',
      'The doctor report does not declare the port it targeted.',
    );
  }
  if (doctorPort !== port) {
    return conflicting(
      'instance_port_mismatch',
      `The controller targets port ${doctorPort}, but the selected connection uses ${port}.`,
    );
  }
  const listenerPort = Number(
    health?.lan_readiness?.listener?.port ?? doctor.lan_readiness?.listener?.port,
  );
  if (Number.isInteger(listenerPort) && listenerPort > 0 && listenerPort !== port) {
    return conflicting(
      'instance_listener_port_mismatch',
      `The selected instance listens on ${listenerPort}, not the connection port ${port}.`,
    );
  }
  const controllerRoot = String(doctor.hashi_root || '').trim();
  if (hashiRoot && controllerRoot) {
    const normalizeLocalPath = (value) => String(value)
      .replace(/\//gu, '\\')
      .replace(/\\+$/u, '')
      .toLowerCase();
    if (normalizeLocalPath(controllerRoot) !== normalizeLocalPath(hashiRoot)) {
      return conflicting(
        'controller_root_mismatch',
        `The controller root ${controllerRoot} does not match this machine's HASHI root ${hashiRoot}.`,
      );
    }
  }
  return { ok: true, verdict: 'verified', reason_code: '', detail: '' };
}

/**
 * Firewall reason codes the existing one-click repair can actually fix. Every
 * other cause (policy-blocked rules, explicit blocks, unverified policy) is
 * reported honestly as not auto-repairable instead of advertising a fix.
 */
export const REPAIRABLE_FIREWALL_REASON_CODES = new Set([
  'firewall_rule_missing',
  'firewall_rule_disabled',
  'firewall_rule_port_mismatch',
  'firewall_remote_address_mismatch',
  'firewall_profile_mismatch',
]);

/**
 * Trusted route evidence: this PC authenticated to the exact selected target on
 * its port. Only a ready gateway bound to an online instance qualifies; a
 * cached or partial observation never does.
 */
export function routeVerifiedFromStatus(status) {
  return status?.gateway_status === 'ready' && status?.instance_online === true;
}

/**
 * Whether the existing one-click repair is genuinely applicable to the
 * confirmed diagnosis. Repair is only advertised when the local Windows
 * execution path exists, the report is bound to the exact selected instance,
 * and the doctor found a firewall fault whose reason code the repair action
 * can actually fix. Every other case is honestly not applicable.
 */
export function repairApplicability({ binding, doctor, ctlPath = '', local = true, routeVerified = false } = {}) {
  if (routeVerified) {
    // Decided before the local/Windows guard. "This PC already reaches the
    // selected instance on the exact port the repair would open" is evidence
    // about the route, not about whether this host could run the repair, so a
    // reachable target is never advertised a firewall repair — not even on a
    // host where the repair command could not run at all. A local firewall
    // rule whose *name* does not match the template is not evidence of a
    // missing rule, and a UAC repair is never offered for a working route.
    return { applicable: false, reason: 'route_verified_no_repair_needed' };
  }
  if (!local || process.platform !== 'win32') {
    return { applicable: false, reason: 'repair_unavailable_manual_only' };
  }
  if (!String(ctlPath || '').trim()) {
    return { applicable: false, reason: 'repair_unavailable_manual_only' };
  }
  if (!binding?.ok) {
    return {
      applicable: false,
      reason: binding?.verdict === 'unverified_local'
        ? 'repair_unavailable_unverified'
        : 'repair_unavailable_conflicting',
    };
  }
  const firewall = doctor?.lan_readiness?.firewall;
  const state = String(firewall?.state || '').trim().toLowerCase();
  if (state !== 'degraded') {
    return { applicable: false, reason: 'nothing_to_repair' };
  }
  const reasonCode = String(firewall?.reason_code || '').trim();
  if (!REPAIRABLE_FIREWALL_REASON_CODES.has(reasonCode)) {
    return { applicable: false, reason: 'firewall_issue_not_auto_repairable' };
  }
  return { applicable: true, reason: 'repairable_firewall_issue' };
}

/**
 * Same Core lifecycle vocabulary the discovery owner normalises
 * (hashi_remote_discovery.js normalizeHashiStatus). Anything else carries no
 * evidence and must not be invented.
 */
function normalizeProbeHashiStatus(value) {
  const state = String(value || '').trim().toLowerCase();
  return ['active', 'starting', 'inactive'].includes(state) ? state : '';
}

/**
 * Project a raw gateway probe result into the same status shape the discovery
 * owner uses (gateway_status / instance_online / reason_code / checked_at).
 * Never invents evidence: unprobed and unclassifiable outcomes stay unknown.
 */
export function probeStatusFromProbe(probe, connection, now = Date.now()) {
  const status = {
    checked_at: new Date(now).toISOString(),
    remote_authenticated: false,
    gateway_authenticated: false,
    instance_online: false,
    workbench_online: null,
    gateway_status: 'unknown',
    reason_code: 'probe_not_run',
    latency_ms: null,
    http_status: null,
  };
  if (!probe || typeof probe !== 'object') return status;
  if (Number.isFinite(probe.latency_ms)) status.latency_ms = probe.latency_ms;
  if (Number.isFinite(probe.status)) status.http_status = probe.status;
  // The gateway probe also reports the Core lifecycle
  // (hashi_connections.js probe(): active/starting/inactive). Those fields
  // describe whichever instance answered, so they are attached only once the
  // answer is attributed to the selected connection: an identity mismatch
  // must not paint this card's Core row with another instance's state.
  const coreStatus = normalizeProbeHashiStatus(probe.hashi_status ?? probe.instance?.hashi_status);
  const adoptCoreLifecycle = () => {
    if (coreStatus) status.hashi_status = coreStatus;
    if (typeof probe.can_start_hashi === 'boolean') status.can_start_hashi = probe.can_start_hashi;
  };
  if (probe.online === true && probe.authenticated === true && probe.reachable !== false) {
    const instanceId = String(probe.instance?.instance_id || '').trim().toLowerCase();
    const connectionId = String(connection?.id || '').trim().toLowerCase();
    if (instanceId && connectionId && instanceId !== connectionId) {
      status.instance_online = true;
      status.gateway_status = 'identity_mismatch';
      status.reason_code = 'instance_identity_mismatch';
      return status;
    }
    adoptCoreLifecycle();
    status.instance_online = true;
    status.remote_authenticated = true;
    status.gateway_authenticated = true;
    status.workbench_online = probe.workbench_online === true
      ? true
      : (probe.workbench_online === false ? false : null);
    status.gateway_status = 'ready';
    status.reason_code = probe.workbench_online === false
      ? 'authenticated_gateway_ready_workbench_offline'
      : 'authenticated_gateway_ready';
    return status;
  }
  if (probe.failure_layer === 'remote_authentication') {
    adoptCoreLifecycle();
    status.instance_online = true;
    status.gateway_status = 'authentication_failed';
    status.reason_code = 'gateway_authentication_rejected';
    return status;
  }
  if (probe.failure_layer === 'credential' || probe.error_code === 'hashi_shared_token_missing') {
    // No effective credential exists, so no request was issued at all. That is
    // a local configuration gap, not evidence about the target, so the gateway
    // state stays unknown instead of being reported as an error or offline.
    adoptCoreLifecycle();
    status.gateway_status = 'unknown';
    status.reason_code = 'probe_unavailable_shared_token_missing';
    return status;
  }
  if (probe.failure_layer === 'transport') {
    // A transport-shaped result whose own error says the gateway could not
    // even try (shared token not configured) is honestly unknown, not
    // evidence that the target is offline.
    adoptCoreLifecycle();
    if (String(probe.error || '').includes('token is not configured')) {
      status.gateway_status = 'unknown';
      status.reason_code = 'probe_unavailable_shared_token_missing';
      return status;
    }
    status.gateway_status = 'offline';
    status.reason_code = 'hashi_connection_unreachable';
    return status;
  }
  adoptCoreLifecycle();
  status.gateway_status = 'error';
  status.reason_code = probe.error_code || 'workbench_gateway_error';
  return status;
}

/**
 * One bounded explicit route probe for a user-triggered diagnostics run. Runs
 * at most once per request and never on a timer. Returns the projected status
 * or an honest unknown observation when the gateway cannot probe.
 */
export async function probeDiagnosticsTarget(gateway, connection, { timeoutMs = 4_000 } = {}) {
  const started = Date.now();
  try {
    const signal = typeof AbortSignal?.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
    const probe = await gateway.probe(String(connection?.id || ''), { signal });
    return probeStatusFromProbe(probe, connection, started);
  } catch (error) {
    const codes = `${String(error?.code || '')} ${String(error?.cause?.code || '')}`;
    const reasonCode = codes.includes('token')
      ? 'probe_unavailable_shared_token_missing'
      : 'probe_failed';
    return {
      checked_at: new Date(started).toISOString(),
      remote_authenticated: false,
      gateway_authenticated: false,
      instance_online: false,
      workbench_online: null,
      gateway_status: 'unknown',
      reason_code: reasonCode,
      latency_ms: Date.now() - started,
      http_status: null,
      probe_error: String(error?.message || error || 'probe failed').slice(0, 200),
    };
  }
}

export function diagnosticsGuidance({ connection, ctlPath = '', hashiRoot = '', port = null }) {
  const copyDiagnose = buildCopyCommand({ ctlPath, hashiRoot, repair: false, port });
  const copyRepair = buildCopyCommand({ ctlPath, hashiRoot, repair: true, port });
  return {
    diagnose_command: copyDiagnose,
    repair_command: copyRepair,
    command_is_template: !String(ctlPath || '').trim(),
    note: 'Run on the machine that hosts this HASHI instance. The repair command opens a UAC prompt on that machine and only touches the HASHI-owned firewall rule (Domain/Private, LocalSubnet); Public profile is never opened.',
  };
}
