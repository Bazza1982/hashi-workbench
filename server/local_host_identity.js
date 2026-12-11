import { createHash } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';

// Read OS identity; never infer the physical computer from a HASHI address.
//
// Identity has two parts:
//  - a static machine identity (MachineGuid hash) that never changes while
//    Windows is installed on this machine;
//  - the active interactive console session id, which changes when the
//    logged-on Windows user session changes.
//
// The Remote Desktop request/revalidation path must never run a synchronous
// PowerShell query: refreshLocalHostIdentity() performs the OS query
// asynchronously (non-blocking child process), coalesces concurrent callers
// into one in-flight query, and bounds repeat queries with a cache interval.
// cachedLocalHostIdentity() is a memory-only read for hot paths.
// localHostIdentity() remains available as the legacy synchronous API used by
// the storage-identity route (it populates the same caches).

const SESSION_CACHE_TTL_MS = 1000;
const SESSION_QUERY_TIMEOUT_MS = 5000;

const identityScript = `Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class HashiLocalHost { [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId(); }'; $guid=(Get-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Cryptography').MachineGuid; @{guid=$guid;session=[HashiLocalHost]::WTSGetActiveConsoleSessionId()} | ConvertTo-Json -Compress`;

// Module-level caches. staticIdentity holds the machine identity once
// computed; sessionCache holds the last known interactive session id with the
// time of the last successful query.
let staticIdentity = null;
let sessionCache = { value: null, fetchedAt: 0 };
let sessionInflight = null;

const emptyIdentity = () => ({ physical_host_id: '', interactive_session_id: '', path_namespace: 'unknown' });

function parseIdentity(proof) {
  const guid = String(proof.guid || '').trim().toLowerCase();
  const session = Number(proof.session);
  return {
    physical_host_id: guid ? createHash('sha256').update(`hashi-physical-host-v1\nwindows\n${guid}`).digest('hex') : '',
    interactive_session_id: Number.isInteger(session) && session > 0 && session < 0xffffffff ? String(session) : '',
    path_namespace: guid ? 'windows' : 'unknown',
  };
}

function snapshot() {
  return {
    physical_host_id: staticIdentity ? staticIdentity.physical_host_id : '',
    interactive_session_id: sessionCache.value ? sessionCache.value.interactive_session_id : '',
    path_namespace: staticIdentity ? staticIdentity.path_namespace : 'unknown',
  };
}

function commitIdentity(identity) {
  staticIdentity = { physical_host_id: identity.physical_host_id, path_namespace: identity.path_namespace };
  sessionCache = { value: { interactive_session_id: identity.interactive_session_id }, fetchedAt: Date.now() };
  return identity;
}

function runSyncIdentityQuery() {
  const proof = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', identityScript],
    { encoding: 'utf8', windowsHide: true, timeout: SESSION_QUERY_TIMEOUT_MS }));
  return commitIdentity(parseIdentity(proof));
}

// Legacy synchronous API. The first call performs one synchronous PowerShell
// query; later calls without refreshSession return the cached identity.
// refreshSession:true recomputes synchronously. The Remote Desktop request
// path never calls this: it uses refreshLocalHostIdentity() instead.
export function localHostIdentity({ refreshSession = false } = {}) {
  if (process.platform !== 'win32') return emptyIdentity();
  if (staticIdentity && !refreshSession) return snapshot();
  try {
    return runSyncIdentityQuery();
  } catch {
    return snapshot();
  }
}

// Memory-only identity read. Never spawns a process and never blocks; used on
// hot request paths such as the cheap session-change check in target binding
// refresh. Returns the last known identity (possibly all-empty before any
// query has succeeded).
export function cachedLocalHostIdentity({ platform = process.platform } = {}) {
  if (platform !== 'win32') return emptyIdentity();
  return snapshot();
}

async function defaultSpawn(script, timeoutMs, argv) {
  const stdout = await new Promise((resolve, reject) => {
    execFile('powershell.exe', argv,
      { encoding: 'utf8', windowsHide: true, timeout: timeoutMs },
      (error, out) => (error ? reject(error) : resolve(out)));
  });
  return JSON.parse(stdout);
}

// Asynchronous, coalesced, cache-aware OS identity refresh. The underlying
// Windows query runs through the non-blocking child_process execFile API, so
// a slow or hung query never blocks the Node.js event loop.
//
//  - refreshSession:false performs a memory-only read (no process).
//  - Successful results are cached for SESSION_CACHE_TTL_MS; repeated calls
//    within the interval reuse the cache unless force is set.
//  - Concurrent callers share one in-flight query instead of spawning
//    parallel PowerShell processes.
//  - A failed query falls back to the last known identity (or the unknown
//    identity when nothing was ever cached) instead of throwing through the
//    request path.
export async function refreshLocalHostIdentity({
  refreshSession = true,
  force = false,
  timeoutMs = SESSION_QUERY_TIMEOUT_MS,
  spawn = defaultSpawn,
  platform = process.platform,
} = {}) {
  if (platform !== 'win32') return emptyIdentity();
  if (!refreshSession) return snapshot();
  const now = Date.now();
  if (!force && sessionCache.value && staticIdentity && now - sessionCache.fetchedAt < SESSION_CACHE_TTL_MS) {
    return snapshot();
  }
  if (sessionInflight) return sessionInflight;
  sessionInflight = spawn(identityScript, timeoutMs, ['-NoProfile', '-NonInteractive', '-Command', identityScript])
    .then(proof => commitIdentity(parseIdentity(proof)))
    .catch(() => snapshot())
    .finally(() => { sessionInflight = null; });
  return sessionInflight;
}

// Test seam: clears the module-level identity caches between unit tests.
export function __resetHostIdentityCacheForTest() {
  staticIdentity = null;
  sessionCache = { value: null, fetchedAt: 0 };
  sessionInflight = null;
}

export function sameFilesystem(local, remote) {
  return remote?.version === 1 && remote.local_path_references === true
    && /^[a-f0-9]{64}$/.test(local?.physical_host_id || '')
    && local.physical_host_id === remote.physical_host_id
    && local.path_namespace === remote.path_namespace && local.path_namespace !== 'unknown';
}
