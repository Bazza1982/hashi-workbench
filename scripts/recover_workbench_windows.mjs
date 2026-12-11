import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { acquireRepoLock, isPidAlive, releaseRepoLock, RELEASE_GATE_DIR_NAME } from '../server/self_update_repo_lock.js';

const COMMIT = /^[a-f0-9]{40}$/u;
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { timeout: 30_000, windowsHide: true });
}

function releaseFile(root, name) {
  return path.join(root, RELEASE_GATE_DIR_NAME, name);
}

function readAsset(dist, relative) {
  const parts = relative.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[:\\]/u.test(part))) {
    throw new Error('Build manifest contains an invalid asset path.');
  }
  let file = dist;
  for (const [index, part] of parts.entries()) {
    file = path.join(file, part);
    const info = fs.lstatSync(file);
    if (!(index === parts.length - 1 ? info.isFile() : info.isDirectory())) {
      throw new Error(`Build asset is not a regular file or directory: ${relative}`);
    }
  }
  return fs.readFileSync(file);
}

/** Prove the retained live assets before issuing any service or Git mutation. */
export function planRecovery(root) {
  const gate = readJson(releaseFile(root, 'gate.json'));
  if (gate.schema_version !== 1 || gate.state !== 'recovery_required' || !COMMIT.test(gate.from)) {
    throw new Error('Workbench has no recognized recovery-required release.');
  }
  if (isPidAlive(gate.sidecar_pid)) throw new Error('The update process is still running.');
  const journal = readJson(releaseFile(root, 'parked-assets.json'));
  if (journal.schema_version !== 2 || journal.intent?.from !== gate.from
    || journal.node_modules !== null || fs.existsSync(path.join(root, 'node_modules.pre-update'))) {
    throw new Error('The update journal cannot prove the live dependencies were kept. Preserve the rollback assets for repair.');
  }
  if (fs.existsSync(path.join(root, 'dist.pre-update'))) {
    throw new Error('A parked build is present. Preserve it and use the supervisor’s verified rollback path.');
  }
  if (git(root, 'status', '--porcelain=v1', '--untracked-files=all').toString().trim()) {
    throw new Error('Save the local source changes before attempting recovery.');
  }
  const dist = path.join(root, 'dist');
  if (!fs.lstatSync(dist).isDirectory()) throw new Error('The live build is not a regular directory.');
  const manifest = JSON.parse(readAsset(dist, 'workbench-build.json'));
  const commit = manifest.source_commit;
  if (manifest.schema_version !== 1 || manifest.source_dirty !== false
    || !COMMIT.test(commit) || !Array.isArray(manifest.files)) {
    throw new Error('The retained build does not identify a clean source commit.');
  }
  try {
    git(root, 'merge-base', '--is-ancestor', commit, gate.from);
  } catch {
    throw new Error('The retained build is outside the recorded pre-update history.');
  }
  const lock = git(root, 'show', `${commit}:package-lock.json`);
  if (!lock.equals(git(root, 'show', `${gate.from}:package-lock.json`))
    || !fs.lstatSync(path.join(root, 'node_modules')).isDirectory()
    || !fs.statSync(path.join(root, 'node_modules', '.package-lock.json')).isFile()) {
    throw new Error('The retained dependencies cannot be matched to the recovery commit.');
  }
  const assets = new Set();
  for (const entry of manifest.files) {
    if (typeof entry?.path !== 'string' || assets.has(entry.path.toLowerCase())) {
      throw new Error('Build manifest contains an invalid or duplicate asset.');
    }
    assets.add(entry.path.toLowerCase());
    const bytes = readAsset(dist, entry.path);
    if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256
      || (entry.path === 'index.html' && entry.sha256 !== manifest.index_sha256)) {
      throw new Error(`Build asset checksum mismatch: ${entry.path}`);
    }
  }
  if (!manifest.files.some(entry => entry.path === 'index.html')) throw new Error('The build has no index.html.');
  return { gate, commit, assetCount: assets.size };
}

function writeGate(root, payload) {
  const file = releaseFile(root, 'gate.json');
  const temporary = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(payload), { flag: 'wx' });
  try {
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

const SERVICE_COMMAND = String.raw`
$ErrorActionPreference = 'Stop'
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Open an administrator PowerShell to restore the Workbench service.'
}
$name = $env:HASHI_RECOVERY_SERVICE
$root = $env:HASHI_RECOVERY_ROOT
$parameters = Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\$name\Parameters"
$script = Join-Path $root 'scripts\start_workbench_v2_windows_service.ps1'
$quotedScript = [regex]::Escape($script)
if ($parameters.AppDirectory -ne $root -or
    $parameters.AppParameters -notmatch ('(?i)(?:^|\s)-File\s+(?:"' + $quotedScript + '"|' + $quotedScript + ')(?=\s|$)')) {
    throw 'The Windows service is not registered for this Workbench checkout.'
}
$service = Get-Service -Name $name
if ($env:HASHI_RECOVERY_ACTION -eq 'stop') {
    if ($service.Status -ne 'Stopped') { Stop-Service -Name $name }
    $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
} elseif ($env:HASHI_RECOVERY_ACTION -eq 'start') {
    if ($service.Status -ne 'Running') { Start-Service -Name $name }
    $service.WaitForStatus('Running', [TimeSpan]::FromSeconds(30))
}
`;

function windowsService(root, service, action) {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(SERVICE_COMMAND, 'utf16le').toString('base64')], {
    env: { ...process.env, HASHI_RECOVERY_ROOT: root, HASHI_RECOVERY_SERVICE: service, HASHI_RECOVERY_ACTION: action },
    stdio: ['ignore', 'ignore', 'inherit'], timeout: 45_000, windowsHide: true,
  });
}

async function requirePortClosed(port) {
  await new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(2000, () => socket.destroy(new Error('Could not establish whether the Workbench port is free.')));
    socket.once('connect', () => socket.destroy(new Error('A process is still serving the Workbench port.')));
    socket.once('error', error => error.code === 'ECONNREFUSED' ? resolve() : reject(error));
  });
}

async function waitForRelease(port, commit) {
  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    try {
      const [status, build] = await Promise.all(['/api/self-update/status', '/workbench-build.json'].map(async route => {
        const response = await fetch(origin + route, { signal: AbortSignal.timeout(2000) });
        if (!response.ok) throw new Error('Workbench is not ready.');
        return response.json();
      }));
      if (status.runtimeSourceCommit === commit && build.source_commit === commit && build.source_dirty === false) return;
    } catch { /* The supervisor may still be starting. */ }
    await delay(1000);
  }
  throw new Error('The restarted service did not serve the verified source and browser build.');
}

async function applyRecovery(root, service) {
  if (process.platform !== 'win32') throw new Error('Service recovery requires Windows.');
  const capability = readJson(releaseFile(root, 'supervisor-capability.json'));
  const port = capability.port;
  if (!Number.isInteger(port) || port < 1024 || port > 65535
    || path.resolve(capability.script_path || '').toLowerCase() !==
      path.join(root, 'scripts', 'start_workbench_v2_windows_service.ps1').toLowerCase()) {
    throw new Error('The registered Workbench supervisor and port could not be verified.');
  }
  windowsService(root, service, 'check');
  return restoreRelease(root, { port, controlService: action => windowsService(root, service, action) });
}

export async function restoreRelease(root, { port, controlService, verify = waitForRelease }) {
  const lock = acquireRepoLock({ repoRoot: root, instance: 'windows-verified-recovery' });
  if (!lock.ok) throw new Error('Another release operation holds the Workbench repository lock.');
  try {
    const initial = planRecovery(root);
    await requirePortClosed(port);
    controlService('stop');
    let opened = false;
    let plan = initial;
    try {
      await requirePortClosed(port);
      plan = planRecovery(root);
      if (plan.commit !== initial.commit) throw new Error('The recovery candidate changed while stopping the service.');
      const previousHead = git(root, 'rev-parse', 'HEAD').toString().trim();
      if (previousHead !== plan.commit) {
        git(root, 'update-ref', `refs/workbench-recovery/${randomUUID()}`, previousHead);
      }
      git(root, 'switch', '--detach', plan.commit);
      if (git(root, 'rev-parse', 'HEAD').toString().trim() !== plan.commit) {
        throw new Error('The recovery source did not check out at the verified commit.');
      }
      writeGate(root, {
        ...plan.gate, state: 'ready', from: plan.commit, to: plan.commit, branch: '',
        rollback: true, recovery_required: false, sidecar_pid: 0,
        note: 'Local recovery verified the retained build and matching source.',
        updated_at: new Date().toISOString(),
      });
      opened = true;
      controlService('start');
      await verify(port, plan.commit);
      return plan;
    } catch (error) {
      if (opened) {
        writeGate(root, { ...plan.gate, updated_at: new Date().toISOString() });
        controlService('stop');
      } else {
        controlService('start');
      }
      throw error;
    }
  } finally {
    releaseRepoLock({ repoRoot: root });
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    'repo-root': { type: 'string' }, apply: { type: 'boolean' },
    service: { type: 'string', default: 'HASHIWorkbenchV2' },
  } });
  if (!/^[A-Za-z0-9_-]+$/u.test(values.service)) throw new Error('Invalid Windows service name.');
  const root = fs.realpathSync(values['repo-root'] || process.cwd());
  const plan = values.apply ? await applyRecovery(root, values.service) : planRecovery(root);
  console.log(`${values.apply ? 'Workbench restored' : 'Verified recovery candidate'}: ${plan.commit} (${plan.assetCount} build assets)`);
  if (!values.apply) console.log('To restore and verify the service, rerun with --apply from an administrator PowerShell.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(`Workbench recovery could not complete: ${error.message}`);
    process.exitCode = 1;
  });
}
