import { reapOrphanDesktopAgents } from './standalone_desktop_orphans.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// A frame leaves the secure host as base64 inside one JSON line, so the
// transport bound has to cover the frame cap the proxy and host agree on
// (2 MiB) plus the expansion and the envelope -- otherwise a full-HD frame
// is parsed as a broken line and the whole worker is torn down.
export const MAX_FRAME_BYTES = 2 * 1024 * 1024;
export const MAX_LINE = Math.ceil(MAX_FRAME_BYTES / 3) * 4 + 64 * 1024;
const fail = (code, status = 503) => Object.assign(new Error(code), { code, status });

// Pure, platform-independent mapping of a `--probe` failure into a client-facing
// error. Kept separate from the Windows-only probe() so the classification can
// be unit-tested on any host without triggering the platform guard.
export function classifyProbeError(error) {
  if (error?.code === 'ENOENT') return fail('desktop_runtime_unavailable');
  if (error?.code === 4) return fail('desktop_not_logged_in');
  if (error?.code === 5) return fail('desktop_no_active_session');
  if (error?.code === 6) return fail('desktop_probe_failed');
  if (error?.code === 2 || error?.code === 3) return fail('desktop_secure_host_unavailable');
  return fail('desktop_initialization_failed');
}

// Pure parse/validation of a successful `--probe` payload. Separated so the
// happy path (and its malformed variants) can be tested on any platform.
// A console session with nobody signed in reports this sentinel instead of a
// user SID. Only a SYSTEM host can attest that state.
export const PRE_LOGON_SID = 'pre-logon';
const USER_SID = /^S-1-(?:[0-9]+-){1,14}[0-9]+$/;

export function parseProbeResult(stdout, runtime) {
  let result;
  try { result = JSON.parse(stdout); }
  catch { throw new Error('desktop_invalid_probe_payload'); }
  const sid = result.user_sid || '';
  const identity = USER_SID.test(sid) || (sid === PRE_LOGON_SID && result.is_system === true);
  if (!Number.isSafeInteger(result.session_id) || result.session_id < 0 || !identity
      || typeof result.is_system !== 'boolean' || result.is_system !== runtime.system) {
    throw new Error('desktop_invalid_probe_payload');
  }
  return { ...result, runtime };
}

// The runtime generation a digest attests to. Both the digest and the installer
// payload stamp name it, so a payload built for a different runtime version can
// never be mistaken for this deployment's installer input.
const DESKTOP_RUNTIME_TAG = 'python-3.14.10|pillow-13.0.0|av-16.1.0';

function sourceDigest(sourceDir) {
  const hash=crypto.createHash('sha256');
  const files=fs.readdirSync(sourceDir).filter(name=>name.endsWith('.py') || name==='host.cs').sort();
  for (const name of files) {
    hash.update(name); hash.update(Buffer.from([0])); hash.update(fs.readFileSync(path.join(sourceDir,name)));
  }
  hash.update(DESKTOP_RUNTIME_TAG);
  return hash.digest('hex').slice(0,32);
}

export function desktopRuntimePaths(root = ROOT, resourcesPath = process.resourcesPath || '') {
  const packaged = resourcesPath ? path.join(resourcesPath,'workbench-runtime') : '';
  const usePackage = packaged && fs.existsSync(path.join(packaged,'standalone_desktop','worker.py'));
  const source = path.join(usePackage ? packaged : root,'standalone_desktop');
  const built = path.join(usePackage ? packaged : path.join(root,'.package-build'),'desktop-runtime');
  let digest='';
  try { digest=sourceDigest(source); } catch { /* A missing optional desktop must not stop Workbench. */ }
  return { source, built, digest };
}

// The installer input is a payload directory: the Python runtime tree plus
// `host.exe`. `sourceDigest()` hashes every `*.py` and `host.cs` of the
// deployment, so a stamp that records BOTH the digest and the hash of the
// `host.cs` the executable was compiled from is what ties a payload to the
// version it may be installed for. A payload left behind by an earlier build
// must never be installed for a newer deployment, and a payload with no stamp
// proves nothing at all - it is unverified, not "probably fine".
export function desktopPayloadStampPath(built) {
  return path.join(String(built || '').replace(/[\\/]+$/u, '') + '.json');
}

export function readDesktopPayloadStamp(built) {
  try {
    return JSON.parse(fs.readFileSync(desktopPayloadStampPath(built), 'utf8').replace(/^\uFEFF/u, '') || 'null');
  } catch { return null; }
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function writeDesktopPayloadStamp(built, { digest, sourceDir, provenance = 'prepared' } = {}) {
  let host = '';
  try { host = sha256File(path.join(String(sourceDir || ''), 'host.cs')); } catch { host = ''; }
  const stamp = {
    schema_version: 1, digest: String(digest || ''), host_sha256: host,
    runtime: DESKTOP_RUNTIME_TAG, provenance,
    created_at: new Date().toISOString(),
  };
  fs.writeFileSync(desktopPayloadStampPath(built), `${JSON.stringify(stamp)}\n`, 'utf8');
  return stamp;
}

// The artifacts the official installer copies into a protected generation and
// refuses to publish without (scripts/install_standalone_desktop.ps1,
// `$desktopRequiredArtifacts`). `standalone_desktop\worker.py` is supplied by
// the `-Source` tree, the other two must travel inside the payload.
// `python-3.14.10\python314.dll` is the interpreter itself: `python.exe` on its
// own is an embeddable stub that fails to start without it, so a payload that
// kept the stub and lost the library would install "successfully" and only fail
// when a desktop process is launched.
const PAYLOAD_ARTIFACTS = [['host.exe'], ['python-3.14.10', 'python.exe'], ['python-3.14.10', 'python314.dll']];

// '' when the payload directory physically holds everything an install needs.
// A payload that kept its stamp but lost the Python runtime is NOT reusable: an
// existence-only check on `host.exe` would report it "present", so the self-heal
// would never copy the missing files back and every later install would fail.
export function desktopPayloadArtifactFault(built) {
  const dir = String(built || '');
  if (!fs.existsSync(dir)) return 'runtime_payload_unavailable';
  for (const parts of PAYLOAD_ARTIFACTS) {
    if (!fs.existsSync(path.join(dir, ...parts))) {
      return parts[0] === 'host.exe' ? 'runtime_payload_unavailable' : 'runtime_payload_incomplete';
    }
  }
  return '';
}

// '' when `built` is a usable installer input for `digest` compiled from
// `sourceDir`. Distinguishes "no payload at all" from "a payload for something
// else": the second must never be silently installed.
export function desktopPayloadFault(built, digest, sourceDir) {
  const artifacts = desktopPayloadArtifactFault(built);
  if (artifacts) return artifacts;
  const stamp = readDesktopPayloadStamp(built);
  if (!stamp || !stamp.digest || String(stamp.digest) !== String(digest || '')) return 'runtime_payload_unverified';
  if (!stamp.host_sha256) return 'runtime_payload_unverified';
  if (String(stamp.runtime || '') !== DESKTOP_RUNTIME_TAG) return 'runtime_payload_unverified';
  let host = '';
  try { host = sha256File(path.join(String(sourceDir || ''), 'host.cs')); } catch { return 'runtime_payload_unverified'; }
  return host === stamp.host_sha256 ? '' : 'runtime_payload_unverified';
}

// The runtime generation the tag names lives on disk as `python-3.14.10` with
// its installed distributions. Checking the distribution marker (not just the
// interpreter) is what makes a tree borrowed from an earlier generation
// provably the runtime this release attests to.
const PYTHON_TREE = 'python-3.14.10';
const DISTRIBUTION_STAMPS = ['pillow-13.0.0.dist-info', 'av-16.1.0.dist-info']
  .map(name => path.join(PYTHON_TREE, 'Lib', 'site-packages', name));
const hasRuntimeDistributions = dir => DISTRIBUTION_STAMPS.every(stamp => fs.existsSync(path.join(String(dir), stamp)));

function hasPythonTree(dir) {
  try { return Boolean(dir) && fs.existsSync(path.join(String(dir), PYTHON_TREE, 'python.exe')); }
  catch { return false; }
}

// '' when `dir` physically holds the runtime tree the digest tag names. Used for
// the two trees that carry no provenance of their own (the staging payload and
// the live payload): for those the path itself is what says where they came
// from, so only completeness has to be proven here.
export function runtimeTreeFault(dir) {
  if (!hasPythonTree(dir)) return 'runtime_payload_unavailable';
  for (const parts of PUBLISHED_RUNTIME_FILES.slice(1)) {
    try { if (!fs.existsSync(path.join(String(dir), ...parts))) return 'runtime_payload_incomplete'; }
    catch { return 'runtime_payload_incomplete'; }
  }
  try { if (!hasRuntimeDistributions(dir)) return 'runtime_version_mismatch'; }
  catch { return 'runtime_version_mismatch'; }
  return '';
}

// The files a published generation must still hold for a desktop process to
// start: the supervisor, the interpreter launcher, the interpreter itself, and
// the Pillow distribution the digest attests to. A generation that kept the
// launcher and the metadata but lost `python314.dll` passes an existence-only
// check and then cannot run a single line of Python.
const PUBLISHED_RUNTIME_FILES = [
  ['host.exe'],
  [PYTHON_TREE, 'python.exe'],
  [PYTHON_TREE, 'python314.dll'],
];

export function readReadyMarker(dir) {
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(String(dir), 'ready.json'), 'utf8').replace(/^\uFEFF/u, '') || 'null');
    return marker && typeof marker === 'object' ? marker : null;
  } catch { return null; }
}

/**
 * Why `dir` may NOT stand in as this release's runtime tree ('' when it may).
 *
 * Every check is evidence the previous updater itself produced: the
 * generation's own readiness marker, the files the official installer wrote,
 * and the same protected-path verification that gates a request. A directory
 * that merely looks like a generation is skipped rather than borrowed, because
 * borrowing it would stamp a payload nobody can start.
 */
export function publishedRuntimeStructuralFault(dir) {
  const generation = path.basename(String(dir || ''));
  if (!/^[a-f0-9]{32}$/u.test(generation)) return 'not_a_generation';
  const marker = readReadyMarker(dir);
  if (!marker || String(marker.source || '') !== generation) return 'marker_missing';
  for (const parts of PUBLISHED_RUNTIME_FILES) {
    let present = false;
    try { present = fs.existsSync(path.join(String(dir), ...parts)); } catch { present = false; }
    if (!present) return 'runtime_incomplete';
  }
  let versioned = false;
  try { versioned = hasRuntimeDistributions(dir); } catch { versioned = false; }
  return versioned ? '' : 'runtime_version_mismatch';
}

// Structural checks plus a caller-supplied protection verdict. Only for callers
// that already hold a synchronous answer; the production borrow path awaits
// `publishedRuntimeTreeAsync` so the web process is never blocked on a
// subprocess (a refused candidate can take its full timeout to say so).
export function publishedRuntimeFault(dir, { verifyProtected } = {}) {
  const fault = publishedRuntimeStructuralFault(dir);
  if (fault) return fault;
  if (typeof verifyProtected !== 'function') return 'not_protected';
  const generation = path.basename(String(dir || ''));
  let protectedPath = false;
  try { protectedPath = Boolean(verifyProtected(String(dir), generation)); } catch { protectedPath = false; }
  return protectedPath ? '' : 'not_protected';
}

// Structural checks only, so listing candidates never pays for the
// protected-path verification of a tree that may never be used.
export function publishedRuntimeCandidate(dir) {
  return publishedRuntimeStructuralFault(dir) === '';
}

/**
 * `true` for a generation that is complete, marked for its own digest and still
 * protected - the only kind that may be borrowed as an installer input.
 *
 * Async on purpose: the protected-path verification runs PowerShell, and a
 * refused directory (inherited ACL, foreign owner) only fails after that
 * process gives up. Doing it synchronously in the web process froze every other
 * request for as long as the scan of the older generations took.
 */
export async function publishedRuntimeTreeAsync(dir, { verifyProtected = verifyProtectedRuntime } = {}) {
  if (publishedRuntimeStructuralFault(dir)) return false;
  const generation = path.basename(String(dir || ''));
  try { await verifyProtected(String(dir), generation); return true; } catch { return false; }
}

// Published generations are the runtime trees that outlive a staging cleanup.
// Newest first, so the freshest tag-matching tree is preferred when several
// remain (old digests are retained for rollback on purpose).
export function publishedRuntimeTrees(programData = process.env.ProgramData || 'C:\\ProgramData') {
  const root = path.join(String(programData || ''), 'HASHIWorkbenchStandalone');
  let names = [];
  try {
    names = fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^[a-f0-9]{32}$/u.test(entry.name))
      .map((entry) => entry.name);
  } catch { return []; }
  const rows = [];
  for (const name of names) {
    const dir = path.join(root, name);
    if (!publishedRuntimeCandidate(dir)) continue;
    let stamp = 0;
    try { stamp = fs.statSync(path.join(dir, PILLOW_STAMP)).mtimeMs; } catch { stamp = 0; }
    rows.push({ dir, stamp });
  }
  rows.sort((left, right) => right.stamp - left.stamp);
  return rows.map((row) => row.dir);
}

// Compile the supervisor from THIS deployment's `host.cs`. Never carried over
// from another tree: the digest covers `host.cs`, so shipping someone else's
// executable would hand the protected generation a supervisor that does not
// correspond to the sources its readiness marker attests to.
export function compileHostExecutable({ sourceDir, output }) {
  const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  fs.mkdirSync(output, { recursive: true });
  execFileSync(compiler, ['/nologo', '/target:exe', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll',
    '/r:System.Windows.Forms.dll', '/out:' + path.join(output, 'host.exe'), path.join(sourceDir, 'host.cs')],
  { stdio: 'ignore', windowsHide: true });
}

/**
 * Make `built` a VERIFIED installer input for `digest`.
 *
 * The runtime tree comes from the staging build payload when it still exists,
 * from the live payload, or - when neither is there - from a generation an
 * earlier update already published. The last source is what a deployment has
 * left after an update ran on a release whose updater never persisted a
 * payload: the service's own self-heal is then its only entry point, and
 * `runtime_payload_unavailable` would otherwise be permanent. `host.exe` is
 * always compiled here from this deployment's `host.cs`, and the stamp is
 * written only for a payload that physically holds everything an install needs.
 */
export async function prepareDesktopPayload({ source, built, digest, staging = '',
  programData, publishedTrees, listPublished = publishedRuntimeTrees,
  verifyPublished = verifyProtectedRuntime, compile = compileHostExecutable } = {}) {
  if (!/^[a-f0-9]{32}$/u.test(String(digest || ''))) {
    return { ok: false, state: 'unprepared', built, digest, reason: 'deployment_source_missing' };
  }
  if (!desktopPayloadFault(built, digest, source)) return { ok: true, state: 'present', built, digest };
  const staged = staging ? path.join(String(staging), '.package-build', 'desktop-runtime') : '';
  // Local trees first, and only those: the staging payload is what this
  // candidate build produced, and the live payload is what an earlier run
  // persisted there (scripts/build_standalone_desktop.mjs hands it to the live
  // tree, because the older updater carries nothing but `dist` and
  // `node_modules` across a cutover). Neither costs a subprocess, so the common
  // heal - the one with a payload on disk - never starts a scan of the older
  // generations at all, let alone blocks on one.
  let treeFrom = [staged, built].find((dir) => runtimeTreeFault(dir) === '');
  if (!treeFrom) {
    // Older generations are the last resort for a deployment that carries no
    // payload: checked LAZILY, newest first, complete files and its own
    // readiness marker before the protected path verification that gates a
    // request. One candidate at a time keeps a successful borrow at one extra
    // check, and a directory that only looks like a generation is skipped
    // instead of being stamped into a payload nobody could start.
    const published = Array.isArray(publishedTrees) ? publishedTrees : listPublished(programData);
    for (const dir of published) {
      if (await publishedRuntimeTreeAsync(dir, { verifyProtected: verifyPublished })) { treeFrom = dir; break; }
    }
  }
  if (!treeFrom) {
    return { ok: false, state: 'unprepared', built, digest,
      reason: desktopPayloadArtifactFault(built) || 'runtime_payload_unavailable' };
  }
  try {
    if (path.resolve(String(treeFrom)) !== path.resolve(String(built))) {
      fs.mkdirSync(built, { recursive: true });
      fs.cpSync(path.join(String(treeFrom), PYTHON_TREE), path.join(String(built), PYTHON_TREE),
        { recursive: true, force: true });
    }
  } catch (error) {
    return { ok: false, state: 'unprepared', built, digest,
      reason: `runtime_payload_copy_failed: ${String(error?.message || error).slice(0, 160)}` };
  }
  try { compile({ sourceDir: source, output: built }); }
  catch (error) {
    return { ok: false, state: 'unprepared', built, digest,
      reason: `host_compile_failed: ${String(error?.message || error).slice(0, 160)}` };
  }
  const incomplete = desktopPayloadArtifactFault(built);
  if (incomplete) return { ok: false, state: 'unprepared', built, digest, reason: incomplete };
  const provenance = treeFrom === staged ? 'staging' : treeFrom === built ? 'live' : 'published';
  writeDesktopPayloadStamp(built, { digest, sourceDir: source, provenance });
  const fault = desktopPayloadFault(built, digest, source);
  if (fault) return { ok: false, state: 'unprepared', built, digest, reason: fault };
  return { ok: true, state: 'prepared', built, digest, provenance };
}

// An elevated Workbench must never execute native helpers or Python from a
// user-writable checkout. The installer creates this immutable, ACL-protected
// generation; ordinary desktop applications use their own unprivileged copy.
async function runningAsSystem() {
  if (process.platform !== 'win32') return false;
  const executable=path.join(process.env.SystemRoot || 'C:\\Windows','System32','whoami.exe');
  const { stdout }=await exec(executable,['/user','/fo','csv','/nh'],{timeout:5000,windowsHide:true});
  return /"S-1-5-18"/i.test(stdout);
}

// The one definition of "this protected generation is really protected". Kept
// as a constant so the async check that gates a request and the synchronous one
// that vets a generation before it is borrowed can never drift apart.
const PROTECTED_RUNTIME_VERIFY_SCRIPT = `
    $ErrorActionPreference = 'Stop'
    $path = $env:HASHI_WORKBENCH_DESKTOP_ACL_PATH
    $trusted = @('S-1-5-18','S-1-5-32-544')
    foreach ($item in @((Split-Path -Parent $path), $path)) {
      if (([IO.File]::GetAttributes($item) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'reparse' }
      $acl = [IO.DirectoryInfo]::new($item).GetAccessControl()
      if (-not $acl.AreAccessRulesProtected) { throw 'inherited' }
      $owner = ([Security.Principal.NTAccount]::new($acl.Owner)).Translate([Security.Principal.SecurityIdentifier]).Value
      if ($owner -notin $trusted) { throw 'owner' }
      $allowed = @()
      foreach ($rule in $acl.Access) {
        if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) { continue }
        $sid=$rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
        if ($sid -notin $trusted) { throw 'principal' }
        $allowed += $sid
      }
      if ('S-1-5-18' -notin $allowed -or 'S-1-5-32-544' -notin $allowed) { throw 'missing' }
    }
    $ready = Get-Content -LiteralPath (Join-Path $path 'ready.json') -Raw | ConvertFrom-Json
    if ($ready.source -ne $env:HASHI_WORKBENCH_DESKTOP_SOURCE_DIGEST) { throw 'digest' }
  `;

function protectedRuntimeVerificationArgs(base, digest) {
  return ['-NoProfile','-NonInteractive','-EncodedCommand',
    Buffer.from(PROTECTED_RUNTIME_VERIFY_SCRIPT,'utf16le').toString('base64')];
}

function protectedRuntimeVerificationEnv(base, digest) {
  return {...process.env,HASHI_WORKBENCH_DESKTOP_ACL_PATH:base,HASHI_WORKBENCH_DESKTOP_SOURCE_DIGEST:digest};
}

function powershellExecutable() {
  return path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
}

export async function verifyProtectedRuntime(base, digest, execute=exec) {
  try {
    await execute(powershellExecutable(),protectedRuntimeVerificationArgs(base,digest),
      {timeout:30000,windowsHide:true,env:protectedRuntimeVerificationEnv(base,digest)});
  } catch { throw fail('desktop_runtime_unavailable'); }
}

// Human-readable (and machine-parseable) reason why a protected runtime is
// missing. Distinguishing 'absent' from 'marker' matters: a directory left by
// an interrupted install is a different fault than a digest the deployment
// never produced.
export function protectedRuntimeFault(base, digest) {
  if (!fs.existsSync(base)) return 'directory_missing';
  try {
    // The installer writes ready.json as UTF-8 with a BOM; a BOM-blind parse
    // would report 'marker_unreadable' for a perfectly good install.
    const marker = JSON.parse(fs.readFileSync(path.join(base, 'ready.json'), 'utf8').replace(/^\uFEFF/u, '') || 'null');
    if (!marker || String(marker.source || '') !== String(digest)) return 'marker_mismatch';
  } catch { return 'marker_unreadable'; }
  return 'acl_verification_failed';
}

// Runs the official installer (scripts/install_standalone_desktop.ps1) as the
// current identity. NEVER throws: the caller decides whether a failed install
// is fatal, because a desktop-runtime fault must not take Workbench down.
export async function installProtectedRuntime({ source, built, digest, execute=exec } = {}) {
  if (!/^[a-f0-9]{32}$/.test(String(digest || ''))) return { ok: false, reason: 'invalid_digest', exit_code: null, stderr: '' };
  const script = path.join(ROOT, 'scripts', 'install_standalone_desktop.ps1');
  if (!fs.existsSync(script)) return { ok: false, reason: 'installer_missing', exit_code: null, stderr: '' };
  if (!fs.existsSync(path.join(source, 'worker.py'))) return { ok: false, reason: 'source_unavailable', exit_code: null, stderr: '' };
  // Existence of host.exe is not evidence: it may have been compiled for an
  // older host.cs. The stamp is what makes the payload provably this version's.
  const payloadFault = desktopPayloadFault(built, digest, source);
  if (payloadFault) return { ok: false, reason: payloadFault, exit_code: null, stderr: '' };
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  try {
    await execute(powershell, ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,
      '-Source',source,'-Runtime',built,'-Digest',digest], { timeout: 5 * 60 * 1000, windowsHide: true });
    return { ok: true, reason: '', exit_code: 0, stderr: '' };
  } catch (error) {
    // Never surface secrets: only the exit code and a bounded stderr tail.
    const stderr = String(error?.stderr || error?.message || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    return { ok: false, reason: 'installer_failed', exit_code: Number.isInteger(error?.code) ? error.code : null, stderr };
  }
}

export class StandaloneDesktopWorker {
  constructor({ paths, systemCheck=runningAsSystem, spawnProcess=spawn, execute=exec, checkProtected=verifyProtectedRuntime,
    installRuntime=installProtectedRuntime, preparePayload=null, compile=compileHostExecutable,
    verifyPublished=verifyProtectedRuntime, reapOrphans=null } = {}) {
    this.paths=paths || desktopRuntimePaths();
    this.systemCheck=systemCheck; this.spawnProcess=spawnProcess; this.execute=execute; this.checkProtected=checkProtected;
    this.installRuntime=installRuntime; this.preparePayload=preparePayload; this.compile=compile;
    this.verifyPublished=verifyPublished; this.reapOrphans=reapOrphans;
    this.reinstallFailures=new Map(); this.reinstallAttempts=new Map(); this.reinstallHealed=new Map();
    this.systemPromise=null; this.protectedBase=''; this.reapPromise=null;
    this.child=null; this.helper=null; this.pending=new Map(); this.buffer='';
    this.closed=false; this.startPromise=null; this.selection=null; this.epoch=0;
  }
  async runtime() {
    if(!/^[a-f0-9]{32}$/.test(this.paths.digest || '')) throw fail('desktop_runtime_unavailable');
    if(!this.systemPromise)this.systemPromise=Promise.resolve().then(()=>this.systemCheck());
    const system=await this.systemPromise;
    const base=system
      ? path.join(process.env.ProgramData || 'C:\\ProgramData','HASHIWorkbenchStandalone',this.paths.digest)
      : this.paths.built;
    if(system && this.protectedBase!==base) {
      try {
        await this.checkProtected(base,this.paths.digest,this.execute);
      } catch {
        // Self-heal, once per digest per process: a deployment whose protected
        // generation is missing (for example a self-update that swapped a
        // source tree whose content digest differs from the staged build) is
        // reinstalled from the deployment's own sources instead of surfacing
        // 503 until the next restart. healProtectedRuntime only reports
        // success once the generation has passed the real protected check.
        const healed=await this.healProtectedRuntime(base);
        if(!healed.ok) {
          const error=fail('desktop_runtime_unavailable');
          error.detail={ digest:this.paths.digest, ...healed };
          throw error;
        }
      }
      this.protectedBase=base;
    }
    return { system, host:path.join(base,'host.exe'),
      python:path.join(base,'python-3.14.10','python.exe'),
      source:system ? path.join(base,'standalone_desktop') : this.paths.source };
  }
  async healProtectedRuntime(base) {
    const digest=this.paths.digest;
    // Bounded by construction: one attempt per digest per process. Without
    // this a missing runtime would trigger a 30 MB install on every request.
    // The FIRST failure is kept, not replaced by a bare "already attempted":
    // later requests must still be able to say why the attempt failed (digest,
    // fault, installer exit code) instead of hiding the cause behind the bound.
    const earlier=this.reinstallFailures.get(digest);
    if(earlier) return { ok:false, installed:false, ...earlier, already_attempted:true };
    // A protected check that was already in flight when a heal finished
    // resolves AFTER it, describing a directory in the state it no longer has.
    // Without this the late failure would start a second install of a
    // generation that is already verified: the digest's completed success is
    // the newer conclusion and decides.
    const healed=this.reinstallHealed.get(digest);
    if(healed) return { ok:true, installed:false, ...healed, already_healed:true };
    // One install per digest at a time, not one per request call. Requests can
    // arrive while the first install is still awaiting the installer (toggling
    // the setting advances the installation generation, so the request
    // coalescing in RemoteDesktopInstallation.prepare does not join them). The
    // official installer publishes and cleans the SAME protected generation, so
    // two concurrent runs interleave their staging directories and clean each
    // other's published tree. Registering before the first await makes a
    // concurrent request share the running attempt instead of starting one.
    const running=this.reinstallAttempts.get(digest);
    if(running) return running;
    const attempt=this.attemptProtectedInstall(base,digest);
    this.reinstallAttempts.set(digest,attempt);
    try { return await attempt; }
    finally { if(this.reinstallAttempts.get(digest)===attempt) this.reinstallAttempts.delete(digest); }
  }
  async attemptProtectedInstall(base,digest) {
    const fault=protectedRuntimeFault(base,digest);
    // The installer input is assembled here, from this deployment's sources and
    // whichever runtime tree is still reachable. An update that ran on a
    // release whose updater never persisted a payload leaves no staging copy
    // and no stamp, but it does leave the generations that release published -
    // so the first upgrade after such a release heals instead of reporting
    // `runtime_payload_unavailable` until someone installs by hand. A failure
    // here is not fatal: the installer refuses an unusable payload and reports
    // why.
    try {
      const prepare=this.preparePayload
        || ((input)=>prepareDesktopPayload({ ...input, compile:this.compile, verifyPublished:this.verifyPublished }));
      await prepare({ source:this.paths.source, built:this.paths.built, digest });
    } catch { /* reported by the installer below */ }
    const result=await this.installRuntime({ source:this.paths.source, built:this.paths.built, digest });
    let failure=null;
    if(result?.ok) {
      // Installed is not ready: the same protected verification that gates a
      // request has to pass before this generation may be used.
      try { await this.checkProtected(base,digest,this.execute); }
      catch { failure={ fault, reason:'acl_verification_failed_after_install', exit_code:0, stderr:'' }; }
      if(!failure) {
        this.reinstallHealed.set(digest,{ fault, reason:'' });
        return { ok:true, installed:true, fault, reason:'' };
      }
    } else {
      failure={ fault, reason:String(result?.reason||'installer_failed'),
        exit_code:Number.isInteger(result?.exit_code)?result.exit_code:null, stderr:String(result?.stderr||'').slice(0,300) };
    }
    this.reinstallFailures.set(digest,failure);
    return { ok:false, installed:false, ...failure };
  }
  async probe() {
    if (process.platform !== 'win32') throw fail('desktop_platform_unsupported',501);
    const runtime=await this.runtime();
    try {
      if(!fs.existsSync(runtime.python) || !fs.existsSync(path.join(runtime.source,'worker.py'))) throw Object.assign(new Error(),{code:'ENOENT'});
      const { stdout }=await this.execute(runtime.host,['--probe'],{timeout:5000,windowsHide:true,maxBuffer:4096});
      const parsed = parseProbeResult(stdout, runtime);
      // Prewarm orphan cleanup in the background once the SYSTEM host is ready
      // so the first interactive `open` does not block behind PowerShell CIM scans.
      if (runtime.system) void this.reapOnce();
      return parsed;
    } catch(error) {
      throw classifyProbeError(error);
    }
  }
  reapOnce() {
    if (!this.reapPromise) {
      this.reapPromise = (async () => {
        try {
          if (this.reapOrphans) await this.reapOrphans();
          else await reapOrphanDesktopAgents();
        } catch {}
      })();
    }
    return this.reapPromise;
  }
  async start(selection) {
    if(this.child && !this.closed && this.selection?.session_id===selection.session_id
        && this.selection?.user_sid===selection.user_sid) return;
    if(this.startPromise) return this.startPromise;
    this.startPromise=this.launch(selection);
    try { await this.startPromise; } finally { this.startPromise=null; }
  }
  async launch(selection) {
    await this.close();
    // A supervisor that died without shutting its session-1 agent down leaves
    // `host.exe --agent` blocked on a pipe nobody serves. Reap those before a new
    // supervisor starts; the reaper never throws into the desktop start path.
    if (selection?.runtime?.system) await this.reapOnce();
    const { runtime }=selection;
    this.epoch += 1;
    const pipe='workbench-desktop-'+crypto.randomBytes(16).toString('hex');
    const config={session_id:selection.session_id,user_sid:selection.user_sid,
      secure:runtime.system,pipe_name:pipe};
    const encoded=Buffer.from(JSON.stringify(config)).toString('base64');
    const worker=this.spawnProcess(runtime.python,['-X','utf8','-I','-u',path.join(runtime.source,'worker.py'),encoded],
      {stdio:['pipe','pipe','ignore'],windowsHide:true});
    this.child=worker; this.closed=false; this.selection=selection; this.buffer='';
    worker.once('error',()=>{ if(this.child===worker)this.failed(); });
    worker.once('exit',()=>{ if(this.child===worker)this.failed(); });
    worker.stdout?.on('data',chunk=>{ if(this.child===worker)this.onData(chunk); });
    if(!worker.pid) { this.failed(); throw fail('desktop_worker_unavailable'); }
    if(runtime.system){
      const hostConfig={...config,worker_pid:worker.pid,host_executable:runtime.host};
      const hostArgs=Buffer.from(JSON.stringify(hostConfig)).toString('base64');
      const helper=this.spawnProcess(runtime.host,['--supervise',hostArgs],
        {stdio:'ignore',windowsHide:true});
      this.helper=helper;
      helper.once('error',()=>{ if(this.helper===helper)this.failed(); });
      helper.once('exit',()=>{ if(!this.closed && this.helper===helper)this.failed(); });
      if(!helper.pid) { this.failed(); throw fail('desktop_secure_host_unavailable'); }
    }
  }
  isAlive() { return Boolean(this.child && !this.closed); }
  onData(chunk) {
    this.buffer+=chunk.toString('utf8');
    if(this.buffer.length>MAX_LINE && !this.buffer.includes('\n')) return this.failed();
    let index;
    while((index=this.buffer.indexOf('\n'))>=0){
      const line=this.buffer.slice(0,index); this.buffer=this.buffer.slice(index+1);
      if(line.length>MAX_LINE)return this.failed();
      let response;
      try { response=JSON.parse(line); } catch { return this.failed(); }
      const entry=this.pending.get(response.id);
      if(!entry)continue;
      this.pending.delete(response.id); clearTimeout(entry.timer);
      if(response.ok===true)entry.resolve(response.result);
      else entry.reject(fail(/^desktop_[a-z0-9_]+$/.test(response.error_code||'')?response.error_code:'desktop_worker_failed',
        Number(response.status)||503));
    }
  }
  failed() {
    if(this.closed)return;
    this.closed=true;
    for(const entry of this.pending.values()){clearTimeout(entry.timer);entry.reject(fail('desktop_outcome_unknown'));}
    this.pending.clear();
    try { this.child?.kill(); } catch {}
    // The supervisor sees the worker exit, resets inputs and then exits.
    this.child=null; this.helper=null;
  }
  async invoke(selection, operation, args, actor, sessionId) {
    await this.start(selection);
    if(this.closed || !this.child?.stdin?.writable)throw fail('desktop_worker_unavailable');
    if(this.pending.size>=32)throw fail('desktop_worker_busy',429);
    const id=crypto.randomUUID();
    const request=JSON.stringify({id,operation,args,actor,session_id:sessionId})+'\n';
    if(Buffer.byteLength(request)>32768)throw fail('desktop_invalid_request',400);
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(fail('desktop_outcome_unknown'));},6500);
      this.pending.set(id,{resolve,reject,timer});
      this.child.stdin.write(request,error=>{if(error)this.failed();});
    });
  }
  async close() {
    const child=this.child, helper=this.helper;
    this.closed=true; this.child=null; this.helper=null; this.selection=null;
    for(const entry of this.pending.values()){clearTimeout(entry.timer);entry.reject(fail('desktop_session_expired',410));}
    this.pending.clear();
    if(child){
      const exited=new Promise(resolve=>{if(child.exitCode!==null)resolve();else child.once('exit',resolve);});
      try { child.stdin.end(); } catch {}
      await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,2000))]);
      if(child.exitCode===null)try{child.kill();}catch{}
    }
    // Let the supervisor's worker watcher release the native input state.
    if(helper && helper.exitCode===null) {
      const exited=new Promise(resolve=>helper.once('exit',resolve));
      await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,3000))]);
      if(helper.exitCode===null)try{helper.kill();}catch{}
    }
  }
}
