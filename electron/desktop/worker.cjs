'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function isWslPath(value) {
  const text = String(value || '').replaceAll('/', '\\');
  return /^\\\\(?:wsl\$|wsl\.localhost)\\/iu.test(text);
}

function validateWorkerConfig(config, options = {}) {
  const {
    expectedInstanceId = '',
    checkPythonVersion = true,
  } = options;

  if (!config || typeof config !== 'object') {
    return { ok: false, error_code: 'worker_config_invalid', reason: 'Worker configuration object is required.' };
  }
  if (!config.python || !config.root || !config.home) {
    return { ok: false, error_code: 'worker_config_incomplete', reason: 'Python executable, HASHI root and instance directories are required.' };
  }
  if ([config.python, config.root, config.home].some(isWslPath)) {
    return { ok: false, error_code: 'worker_wsl_path_rejected', reason: 'Native Windows paths are required.' };
  }
  if (!fs.existsSync(config.python) || !fs.statSync(config.python).isFile()) {
    return { ok: false, error_code: 'worker_python_missing', reason: 'Python executable not found.' };
  }

  let pythonVersion = null;
  if (checkPythonVersion) {
    try {
      pythonVersion = String(execFileSync(config.python, [
        '-c',
        'import sys; assert sys.version_info[0] == 3 and sys.version_info[1] in (11, 12, 13, 14); print(".".join(map(str, sys.version_info[:3])))',
      ], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })).trim();
      if (!/^3\.(?:11|12|13|14)\.\d+$/u.test(pythonVersion)) throw new Error('unexpected_python_version');
    } catch {
      return { ok: false, error_code: 'worker_python_unsupported', reason: 'Supported native Python (3.11-3.14) is required.' };
    }
  }

  if (!fs.existsSync(config.root) || !fs.statSync(config.root).isDirectory()) {
    return { ok: false, error_code: 'worker_root_missing', reason: 'HASHI source directory not found.' };
  }
  if (!fs.existsSync(config.home) || !fs.statSync(config.home).isDirectory()) {
    return { ok: false, error_code: 'worker_home_missing', reason: 'HASHI instance directory not found.' };
  }

  for (const [relative, errorCode] of [
    [path.join('tools', 'device_control_worker.py'), 'worker_script_missing'],
    [path.join('tools', 'embedded_browser_bridge.py'), 'worker_bridge_missing'],
  ]) {
    const full = path.join(config.root, relative);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      return { ok: false, error_code: errorCode, reason: `${relative.replaceAll('\\', '/')} not found.` };
    }
  }

  const agentsPath = path.join(config.home, 'agents.json');
  if (!fs.existsSync(agentsPath) || !fs.statSync(agentsPath).isFile()) {
    return { ok: false, error_code: 'worker_agents_missing', reason: 'agents.json not found in instance directory.' };
  }
  let agentsConfig;
  try {
    agentsConfig = JSON.parse(fs.readFileSync(agentsPath, 'utf8'));
  } catch {
    return { ok: false, error_code: 'worker_agents_invalid', reason: 'agents.json is not valid JSON.' };
  }

  const instanceId = String(agentsConfig?.global?.instance_id || agentsConfig?.instance_id || '').trim();
  if (!instanceId) {
    return { ok: false, error_code: 'worker_instance_id_missing', reason: 'agents.json does not declare an instance ID.' };
  }
  if (expectedInstanceId && instanceId.toUpperCase() !== String(expectedInstanceId).trim().toUpperCase()) {
    return {
      ok: false,
      error_code: 'worker_instance_mismatch',
      reason: 'Configured worker instance does not match the connected HASHI instance.',
      instanceId,
    };
  }
  return { ok: true, reason: 'worker_config_valid', instanceId, pythonVersion };
}

class BrowserWorker {
  constructor({ logDirectory, registrationTimeoutMs = 12000 }) {
    this.child = null;
    this.workerPid = null;
    this.binding = '';
    this.error = '';
    this.pending = null;
    this.logDirectory = logDirectory;
    this.registrationTimeoutMs = Math.max(20, Math.min(registrationTimeoutMs, 120000));
  }

  stop() {
    const child = this.child;
    this.child = null;
    this.pending = null;
    if (child && child.exitCode === null && !child.killed) {
      try {
        if (process.platform === 'win32' && Number.isInteger(child.pid)) {
          execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            timeout: 5000,
            stdio: 'ignore',
          });
        } else {
          child.kill();
        }
      } catch {
        try { child.kill(); } catch {}
      }
    }
    this.workerPid = null;
    this.binding = '';
  }

  start(config, descriptor, instanceId) {
    const binding = JSON.stringify([config, descriptor, instanceId]);
    if (this.child && this.child.exitCode === null && !this.child.killed && this.binding === binding) {
      return this.pending || Promise.resolve();
    }
    this.stop();
    const attempt = this.launch(config, descriptor, instanceId, binding);
    this.pending = attempt;
    const finish = () => {
      if (this.pending === attempt) this.pending = null;
    };
    attempt.then(finish, finish);
    return attempt;
  }

  async launch(config, descriptor, instanceId, binding) {
    const validation = validateWorkerConfig(config, {
      expectedInstanceId: instanceId,
      checkPythonVersion: true,
    });
    if (!validation.ok) {
      throw Object.assign(new Error(validation.error_code), {
        code: validation.error_code,
        reason: validation.reason,
      });
    }

    const statusFile = path.join(config.home, 'state', 'device_control', 'browser_control-embedded.json');
    fs.mkdirSync(this.logDirectory, { recursive: true });
    const log = fs.openSync(path.join(this.logDirectory, 'browser-worker.log'), 'a', 0o600);
    const startedAt = Date.now();
    const launchId = randomUUID();

    try {
      this.child = spawn(
        config.python,
        [
          '-m', 'tools.device_control_worker',
          '--kind', 'browser_control',
          '--browser-provider', 'embedded',
          '--browser-descriptor', descriptor,
          '--bridge-home', config.home,
          '--instance-id', instanceId,
          '--launch-id', launchId,
          '--log-dir', this.logDirectory,
        ],
        {
          cwd: config.root,
          windowsHide: true,
          shell: false,
          stdio: ['ignore', log, log],
          env: { ...process.env, PYTHONUNBUFFERED: '1' },
        }
      );
    } finally {
      fs.closeSync(log);
    }

    const child = this.child;
    this.binding = binding;
    this.error = '';

    child.on('error', () => {
      if (this.child === child) this.error = 'browser_worker_spawn_failed';
    });
    child.on('exit', () => {
      if (this.child === child) {
        this.child = null;
        this.workerPid = null;
        this.error = 'browser_worker_exited';
      }
    });

    const deadline = Date.now() + this.registrationTimeoutMs;
    try {
      while (Date.now() < deadline) {
        if (this.error) throw new Error(this.error);
        if (this.child !== child) throw new Error('browser_worker_binding_changed');
        try {
          const status = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
          const pidMatches = status.pid === child.pid || (
            process.platform === 'win32' && Number.isInteger(status.pid) && status.pid > 0
          );
          if (
            status.launch_id === launchId
            && status.schema_version === 1
            && status.capability_kind === 'browser_control'
            && status.provider_id === 'embedded'
            && pidMatches
            && String(status.instance_id).toUpperCase() === String(instanceId).toUpperCase()
            && Number.isFinite(status.registered_at)
            && status.registered_at * 1000 >= startedAt - 2000
          ) {
            this.workerPid = status.pid;
            return;
          }
        } catch {}
        await delay(Math.min(150, this.registrationTimeoutMs / 4, Math.max(1, deadline - Date.now())));
      }
      throw new Error('browser_worker_registration_timeout');
    } catch (error) {
      if (this.child === child) {
        this.stop();
        this.error = error.message;
      }
      throw error;
    }
  }

  snapshot() {
    return {
      running: Boolean(this.child),
      pid: this.workerPid || this.child?.pid || null,
      error: this.error || null,
    };
  }
}

module.exports = {
  BrowserWorker,
  validateWorkerConfig,
};
