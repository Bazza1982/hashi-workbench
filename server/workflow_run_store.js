import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';

import { readWorkflowPackageDirectory } from './workflow_package.js';
import {
  attachWorkflowGatewayPipe,
  createFrozenWorkflowRequest,
  createRunnerGatewayHandler,
} from './workflow_gateway.js';

const SUBMISSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const RUN_ID = /^wr-[a-f0-9-]{36}$/;
const RUNTIME_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/;
const TERMINAL = new Set(['completed', 'failed', 'aborted']);

function utcNow() {
  return new Date().toISOString();
}

function atomicJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, filePath);
    try {
      const directory = fs.openSync(path.dirname(filePath), 'r');
      try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
    } catch { /* Windows has no portable directory fsync contract. */ }
  } finally {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* already closed */ }
    }
    try { fs.rmSync(temporary, { force: true }); } catch { /* rename removed it */ }
  }
}

function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function approvalStatus(policy, decisions) {
  const required = (policy.approvers || []).filter((slot) => slot.required !== false);
  const relevant = decisions.filter((decision) => (
    required.some((slot) => slot.slot_id === decision.slot_id)
  ));
  const approvals = relevant.filter((decision) => decision.outcome === 'approve').length;
  const rejects = relevant.filter((decision) => decision.outcome === 'reject').length;
  const remaining = required.length - relevant.length;
  const strategy = policy.strategy || 'all';
  const quorum = Math.max(1, Number(policy.quorum) || required.length || 1);
  if (strategy === 'any') {
    if (approvals > 0) return 'approved';
    return remaining === 0 ? 'rejected' : 'pending';
  }
  if (strategy === 'quorum') {
    if (approvals >= quorum) return 'approved';
    return approvals + remaining < quorum ? 'rejected' : 'pending';
  }
  if (rejects > 0) return 'rejected';
  return approvals >= quorum ? 'approved' : 'pending';
}

export class WorkflowRunError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'WorkflowRunError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function readSubmissionLedger(filePath) {
  let source;
  try {
    source = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { schema_version: 1, submissions: {} };
    }
    throw new WorkflowRunError(
      'workflow_submission_ledger_unreadable',
      'Workflow submission ledger could not be read safely.',
      500,
    );
  }
  let ledger;
  try { ledger = JSON.parse(source); }
  catch {
    throw new WorkflowRunError(
      'workflow_submission_ledger_unreadable',
      'Workflow submission ledger could not be read safely.',
      500,
    );
  }
  if (!ledger || ledger.schema_version !== 1
      || !ledger.submissions || typeof ledger.submissions !== 'object'
      || Array.isArray(ledger.submissions)) {
    throw new WorkflowRunError(
      'workflow_submission_ledger_unreadable',
      'Workflow submission ledger has an unsupported shape.',
      500,
    );
  }
  return ledger;
}

export class WorkflowRunStore {
  constructor({
    packageRoot,
    runsRoot,
    repositoryRoot,
    python = process.env.HASHI_WORKBENCH_PYTHON
      || (process.platform === 'win32' ? 'py.exe' : 'python3'),
    spawnImpl = spawn,
    connectionRegistry = null,
    hashiGateway = null,
    debugLog = null,
  } = {}) {
    if (!packageRoot || !runsRoot || !repositoryRoot) {
      throw new TypeError('packageRoot, runsRoot, and repositoryRoot are required');
    }
    this.packageRoot = path.resolve(packageRoot);
    this.runsRoot = path.resolve(runsRoot);
    this.repositoryRoot = path.resolve(repositoryRoot);
    this.python = python;
    this.spawnImpl = spawnImpl;
    this.connectionRegistry = connectionRegistry;
    this.hashiGateway = hashiGateway;
    this.debugLog = debugLog;
    this.submissionsPath = path.join(this.runsRoot, 'submissions.json');
    this.children = new Map();
    this.setupPromises = new Map();
    fs.mkdirSync(this.packageRoot, { recursive: true });
    fs.mkdirSync(this.runsRoot, { recursive: true });
  }

  submit({
    submission_id: rawSubmissionId,
    package_sha256: packageSha256,
    mode = 'deterministic',
    confirmed = false,
    invocation_target: invocationTarget = null,
    canvas_id: rawCanvasId = null,
  } = {}) {
    const submissionId = String(rawSubmissionId || '').trim();
    const canvasId = String(rawCanvasId || '').trim() || null;
    if (!SUBMISSION_ID.test(submissionId)) {
      throw new WorkflowRunError('workflow_submission_invalid', 'submission_id is invalid.');
    }
    if (!['deterministic', 'live'].includes(mode)) {
      throw new WorkflowRunError('workflow_run_mode_invalid', 'Execution mode is invalid.');
    }
    if (mode === 'live' && confirmed !== true) {
      throw new WorkflowRunError(
        'workflow_run_confirmation_required',
        'Live workflow execution requires explicit confirmation.',
        409,
      );
    }
    if (mode === 'live' && (!invocationTarget || typeof invocationTarget !== 'object')) {
      const existing = readSubmissionLedger(this.submissionsPath)
        .submissions?.[submissionId];
      if (existing && (existing.package_sha256 !== packageSha256 || existing.mode !== mode)) {
        throw new WorkflowRunError(
          'workflow_submission_conflict',
          'submission_id is already bound to different immutable input.',
          409,
          { run_id: existing.run_id },
        );
      }
      throw new WorkflowRunError(
        'workflow_target_required',
        'Live workflow execution requires a verified HASHI target.',
        409,
      );
    }
    if (mode === 'live' && (!this.connectionRegistry || !this.hashiGateway)) {
      throw new WorkflowRunError(
        'workflow_gateway_unavailable',
        'The managed HASHI workflow gateway is unavailable.',
        503,
      );
    }
    const verified = readWorkflowPackageDirectory(this.packageRoot, packageSha256);
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify({
      package_sha256: verified.package_sha256,
      mode,
      ...(mode === 'live' ? { invocation_target: invocationTarget } : {}),
    })).digest('hex');
    const ledger = readSubmissionLedger(this.submissionsPath);
    const prior = ledger.submissions[submissionId];
    if (prior) {
      if (prior.payload_sha256 !== payloadHash) {
        throw new WorkflowRunError(
          'workflow_submission_conflict',
          'submission_id is already bound to different immutable input.',
          409,
          { run_id: prior.run_id },
        );
      }
      if (this.setupPromises.has(prior.run_id)) {
        return this.setupPromises.get(prior.run_id).then((result) => ({
          ...result,
          reused: true,
        }));
      }
      if (prior.mode === 'live' && prior.setup_status === 'reconciliation_required'
          && Object.keys(prior.session_setup || {}).length === 0) {
        // Retry only before any Session setup was attempted. An uncertain
        // result must retain its original candidate and remain queryable.
        const setup = this.#prepareLiveRun(prior, verified)
          .finally(() => this.setupPromises.delete(prior.run_id));
        this.setupPromises.set(prior.run_id, setup);
        return setup;
      }
      return { ...this.get(prior.run_id), reused: true };
    }

    const runId = `wr-${crypto.randomUUID()}`;
    const record = {
      submission_id: submissionId,
      payload_sha256: payloadHash,
      package_sha256: verified.package_sha256,
      mode,
      ...(canvasId ? { canvas_id: canvasId } : {}),
      ...(mode === 'live' ? {
        invocation_target: structuredClone(invocationTarget),
        setup_status: 'preparing',
        session_setup: {},
        sessions: {},
      } : {}),
      run_id: runId,
      created_at: utcNow(),
    };
    ledger.submissions[submissionId] = record;
    fs.mkdirSync(this.#runDir(runId), { recursive: true });
    atomicJson(this.submissionsPath, ledger);
    if (mode === 'live') {
      const setup = this.#prepareLiveRun(record, verified)
        .finally(() => this.setupPromises.delete(runId));
      this.setupPromises.set(runId, setup);
      return setup;
    }
    this.#launch(record, { resume: false });
    return { ...this.get(runId), reused: false };
  }

  #updateRecord(runId, mutate) {
    const ledger = readSubmissionLedger(this.submissionsPath);
    const entry = Object.entries(ledger.submissions || {})
      .find(([, item]) => item.run_id === runId);
    if (!entry) {
      throw new WorkflowRunError('workflow_run_not_found', 'Workflow run was not found.', 404);
    }
    const [, record] = entry;
    mutate(record);
    atomicJson(this.submissionsPath, ledger);
    return structuredClone(record);
  }

  async #prepareLiveRun(initialRecord, verified) {
    const runId = initialRecord.run_id;
    const requiredAgents = [...new Set((verified.manifest?.required_agents || [])
      .map((value) => String(value || '').trim()).filter(Boolean))].sort();
    if (requiredAgents.length === 0) {
      this.#updateRecord(runId, (record) => {
        record.setup_status = 'reconciliation_required';
        record.setup_error = { code: 'workflow_agents_missing' };
      });
      throw new WorkflowRunError(
        'workflow_agents_missing',
        'Live workflow package declares no HASHI Agents.',
        409,
        { run_id: runId },
      );
    }
    const request = createFrozenWorkflowRequest(initialRecord.invocation_target, {
      registry: this.connectionRegistry,
      gateway: this.hashiGateway,
    });
    try {
      for (const agentId of requiredAgents) {
        this.#updateRecord(runId, (record) => {
          record.session_setup[agentId] = {
            phase: 'creating',
            claimed_at: utcNow(),
          };
        });
        const response = await request('POST', '/api/v1/sessions', {
          agent_id: agentId,
          title: `Workflow ${runId}`,
          surface: 'workbench-workflow',
          channel_key: `workflow:${runId}:${agentId}`,
        }, { setup: true });
        const session = response.body?.session;
        if (response.status !== 201 || response.body?.ok !== true
            || !session || session.agent_id !== agentId
            || typeof session.session_id !== 'string' || !session.session_id
            || typeof session.owner_id !== 'string' || !session.owner_id
            || !Number.isSafeInteger(session.context_generation)
            || session.context_generation < 1) {
          throw new WorkflowRunError(
            'workflow_session_setup_unconfirmed',
            `Dedicated HASHI Session was not confirmed for Agent ${agentId}.`,
            502,
          );
        }
        this.#updateRecord(runId, (record) => {
          record.session_setup[agentId] = {
            phase: 'verifying',
            session_id: session.session_id,
            owner_id: session.owner_id,
            context_generation: session.context_generation,
            accepted_at: utcNow(),
          };
        });
        const verifiedResponse = await request(
          'GET',
          `/api/v1/sessions/${encodeURIComponent(session.session_id)}`,
        );
        const verifiedSession = verifiedResponse.body?.session;
        if (verifiedResponse.status !== 200 || verifiedResponse.body?.ok !== true
            || !verifiedSession
            || verifiedSession.agent_id !== agentId
            || verifiedSession.session_id !== session.session_id
            || verifiedSession.owner_id !== session.owner_id
            || verifiedSession.context_generation !== session.context_generation) {
          throw new WorkflowRunError(
            'workflow_session_verification_failed',
            `Dedicated HASHI Session ownership was not confirmed for Agent ${agentId}.`,
            502,
          );
        }
        this.#updateRecord(runId, (record) => {
          record.sessions[agentId] = {
            agent_id: agentId,
            session_id: verifiedSession.session_id,
            owner_id: verifiedSession.owner_id,
            context_generation: verifiedSession.context_generation,
          };
          record.session_setup[agentId] = {
            phase: 'ready',
            session_id: session.session_id,
            confirmed_at: utcNow(),
          };
        });
      }
      const ready = this.#updateRecord(runId, (record) => {
        record.setup_status = 'ready';
        record.setup_completed_at = utcNow();
        delete record.setup_error;
      });
      this.#launch(ready, { resume: false });
      return { ...this.get(runId), reused: false };
    } catch (error) {
      if (error instanceof WorkflowRunError && [
        'workflow_runner_launch_failed',
        'workflow_gateway_launch_failed',
      ].includes(error.code)) {
        throw error;
      }
      this.#updateRecord(runId, (record) => {
        record.setup_status = 'reconciliation_required';
        record.setup_error = {
          code: String(error?.code || 'workflow_session_setup_outcome_unknown'),
          exception_type: String(error?.name || 'Error'),
          recorded_at: utcNow(),
        };
        for (const value of Object.values(record.session_setup || {})) {
          if (['creating', 'verifying'].includes(value?.phase)) {
            value.phase = 'outcome_unknown';
          }
        }
      });
      if (error instanceof WorkflowRunError && error.code === 'workflow_agents_missing') {
        throw error;
      }
      throw new WorkflowRunError(
        'workflow_session_setup_outcome_unknown',
        'Dedicated HASHI Session setup could not be confirmed. It will not be retried automatically.',
        502,
        { run_id: runId, outcome_unknown: true },
      );
    }
  }

  #launch(record, { resume }) {
    if (record.mode === 'live' && (record.setup_status !== 'ready'
        || !record.invocation_target || !Object.keys(record.sessions || {}).length)) {
      throw new WorkflowRunError(
        'workflow_reconciliation_required',
        'Live workflow target or Session setup is not safely resumable.',
        409,
        { run_id: record.run_id },
      );
    }
    const runDir = this.#runDir(record.run_id);
    fs.mkdirSync(runDir, { recursive: true });
    if (record.mode === 'live' && resume) {
      const state = readJson(path.join(runDir, 'state.json'));
      const persisted = state?.meta?.fc_invocation;
      if (persisted?.schema_version !== 1
          || !isDeepStrictEqual(persisted.target, record.invocation_target)
          || !isDeepStrictEqual(persisted.sessions, record.sessions)) {
        throw new WorkflowRunError(
          'workflow_reconciliation_required',
          'Persisted runner binding differs from the host workflow binding.',
          409,
          { run_id: record.run_id },
        );
      }
    }
    const stdoutPath = path.join(runDir, 'runner.stdout.log');
    const stderrPath = path.join(runDir, 'runner.stderr.log');
    const stdout = fs.openSync(stdoutPath, 'a');
    const stderr = fs.openSync(stderrPath, 'a');
    const args = [
      '-m', 'nagare.workbench_runner',
      '--package', path.join(this.packageRoot, record.package_sha256),
      '--runs-root', this.runsRoot,
      '--run-id', record.run_id,
      '--submission-id', record.submission_id,
      '--mode', record.mode,
      '--result', path.join(runDir, 'runner-result.json'),
      ...(resume ? ['--resume'] : []),
    ];
    const childEnv = {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      PYTHONUNBUFFERED: '1',
      ...(record.mode === 'live' ? {
        HASHI_WORKFLOW_GATEWAY_FD: '3',
        HASHI_WORKFLOW_GATEWAY_RESPONSE_FD: '4',
        HASHI_WORKFLOW_BINDING_JSON: JSON.stringify({
          target: record.invocation_target,
          sessions: record.sessions,
        }),
      } : {}),
    };
    for (const key of [
      'BRIDGE_U_API',
      'HASHI_REMOTE_URL',
      'HASHI_REMOTE_SHARED_TOKEN',
      'HASHI_WORKBENCH_CONNECTIONS_JSON',
    ]) delete childEnv[key];
    let child;
    try {
      child = this.spawnImpl(this.python, args, {
        cwd: this.repositoryRoot,
        env: childEnv,
        detached: false,
        stdio: record.mode === 'live'
          ? ['ignore', stdout, stderr, 'pipe', 'pipe']
          : ['ignore', stdout, stderr],
        windowsHide: true,
      });
    } catch (error) {
      fs.closeSync(stdout);
      fs.closeSync(stderr);
      throw new WorkflowRunError('workflow_runner_launch_failed', String(error?.message || error), 500);
    }
    fs.closeSync(stdout);
    fs.closeSync(stderr);
    if (record.mode === 'live') {
      try {
        const request = createFrozenWorkflowRequest(record.invocation_target, {
          registry: this.connectionRegistry,
          gateway: this.hashiGateway,
        });
        attachWorkflowGatewayPipe(
          child.stdio?.[3],
          child.stdio?.[4],
          createRunnerGatewayHandler({ request, boundSessions: record.sessions }),
        );
      } catch (error) {
        try { child.kill(); } catch { /* child may already have exited */ }
        throw new WorkflowRunError(
          'workflow_gateway_launch_failed',
          String(error?.message || error),
          500,
          { run_id: record.run_id },
        );
      }
    }
    const launch = {
      ...record,
      pid: Number(child.pid || 0),
      launched_at: utcNow(),
      resume,
    };
    atomicJson(path.join(runDir, 'launch.json'), launch);
    this.children.set(record.run_id, child);
    child.once('error', (error) => {
      atomicJson(path.join(runDir, 'launch-error.json'), {
        error_code: 'workflow_runner_launch_failed',
        error: String(error?.message || error),
        timestamp: utcNow(),
      });
      this.children.delete(record.run_id);
    });
    child.once('exit', (code, signal) => {
      atomicJson(path.join(runDir, 'exit.json'), {
        exit_code: code,
        signal: signal || null,
        timestamp: utcNow(),
      });
      this.children.delete(record.run_id);
    });
  }

  get(runId) {
    const runDir = this.#runDir(runId);
    if (!fs.existsSync(runDir)) {
      throw new WorkflowRunError('workflow_run_not_found', 'Workflow run was not found.', 404);
    }
    const record = this.#recordForRun(runId);
    const launch = readJson(path.join(runDir, 'launch.json'), {});
    const state = readJson(path.join(runDir, 'state.json'));
    const result = readJson(path.join(runDir, 'runner-result.json'));
    const exit = readJson(path.join(runDir, 'exit.json'));
    const launchError = readJson(path.join(runDir, 'launch-error.json'));
    const pid = Number(state?.meta?.runner_pid || launch.pid || 0);
    let status = state?.workflow_status
      || (record.mode === 'live' && record.setup_status !== 'ready'
        ? record.setup_status
        : 'launching');
    if (!state && (launchError || (exit && exit.exit_code !== null && exit.exit_code !== 0))) status = 'failed';
    return {
      ok: true,
      run_id: runId,
      submission_id: state?.meta?.submission_id || launch.submission_id || record.submission_id || null,
      package_sha256: state?.meta?.package_sha256 || launch.package_sha256 || record.package_sha256 || null,
      canvas_id: state?.meta?.canvas_id || null,
      canvas_revision: state?.meta?.canvas_revision ?? null,
      mode: state?.meta?.execution_mode || launch.mode || record.mode || null,
      setup_status: record.setup_status || null,
      target_connection_id: record.invocation_target?.connection_id || null,
      target_instance_id: record.invocation_target?.authenticated_instance_id || null,
      status,
      steps: state?.steps || {},
      created_at: state?.created_at || launch.launched_at || null,
      updated_at: state?.updated_at || exit?.timestamp || launch.launched_at || null,
      runner_alive: processAlive(pid),
      result,
      error: launchError || null,
      approvals: this.approvals(runId).approvals,
    };
  }

  list({ limit = 50, canvasId = null } = {}) {
    const maximum = Math.max(1, Math.min(Number(limit) || 50, 200));
    const canvasFilter = String(canvasId || '').trim();
    const ledger = readSubmissionLedger(this.submissionsPath);
    const records = Object.values(ledger.submissions || {})
      .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)));
    // F48: filter by Canvas BEFORE the result cap so a Canvas whose latest run
    // is older than the global newest page still restores its own run. Records
    // written before canvas_id was persisted fall back to the run state.
    const scoped = canvasFilter
      ? records.filter((record) => {
          if (record.canvas_id != null) return String(record.canvas_id) === canvasFilter;
          try {
            return String(this.get(record.run_id)?.canvas_id || '') === canvasFilter;
          } catch {
            return false;
          }
        })
      : records;
    // One unreadable run record must not hide every other run from the
    // surface: the broken record is skipped and counted, the rest is served.
    const runs = [];
    let skipped = 0;
    for (const record of scoped.slice(0, maximum)) {
      try {
        runs.push(this.get(record.run_id));
      } catch {
        skipped += 1;
      }
    }
    if (skipped) {
      this.debugLog?.record?.('workflow_run.list.degraded', {
        skipped_count: skipped,
        returned_count: runs.length,
      }, { severity: 'warning' });
    }
    return runs;
  }

  events(runId, { after = 0, limit = 200 } = {}) {
    const runDir = this.#runDir(runId);
    if (!fs.existsSync(runDir)) {
      throw new WorkflowRunError('workflow_run_not_found', 'Workflow run was not found.', 404);
    }
    const cursor = Math.max(0, Number(after) || 0);
    const maximum = Math.max(1, Math.min(Number(limit) || 200, 1000));
    let lines = [];
    try {
      lines = fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean);
    } catch { /* a launching run has no event stream yet */ }
    const selected = lines.slice(cursor, cursor + maximum).map((line, index) => {
      try {
        return { sequence: cursor + index + 1, ...JSON.parse(line) };
      } catch {
        return { sequence: cursor + index + 1, event: 'event.invalid', level: 'ERROR' };
      }
    });
    return {
      ok: true,
      events: selected,
      next_sequence: cursor + selected.length,
      has_more: cursor + selected.length < lines.length,
    };
  }

  artifacts(runId) {
    const runDir = this.#runDir(runId);
    if (!fs.existsSync(runDir)) {
      throw new WorkflowRunError('workflow_run_not_found', 'Workflow run was not found.', 404);
    }
    const index = readJson(path.join(runDir, 'artifacts', '_index.json'), {});
    const artifacts = [];
    for (const [key, value] of Object.entries(index || {}).sort(([left], [right]) => left.localeCompare(right))) {
      const filePath = path.resolve(String(value.path || ''));
      let relative;
      try {
        relative = path.relative(runDir, filePath);
        if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        artifacts.push({
          key,
          step_id: value.step_id || null,
          relative_path: relative.split(path.sep).join('/'),
          size_bytes: stat.size,
          sha256: sha256File(filePath),
          preview_text: stat.size <= 1024 * 1024
            ? fs.readFileSync(filePath, 'utf8').slice(0, 4000)
            : '',
        });
      } catch { /* omit corrupt index entries */ }
    }
    return { ok: true, artifacts };
  }

  approvals(runId) {
    const runDir = this.#runDir(runId);
    if (!fs.existsSync(runDir)) {
      throw new WorkflowRunError('workflow_run_not_found', 'Workflow run was not found.', 404);
    }
    const requestDir = path.join(runDir, 'approval-requests');
    const decisionDir = path.join(runDir, 'approval-decisions');
    let names = [];
    try {
      names = fs.readdirSync(requestDir).filter((name) => name.endsWith('.json')).sort();
    } catch { /* no approval requests yet */ }
    return {
      ok: true,
      approvals: names.flatMap((name) => {
        const request = readJson(path.join(requestDir, name));
        if (!request || !RUNTIME_ID.test(String(request.approval_id || ''))) return [];
        const decision = readJson(path.join(decisionDir, name));
        return [{
          approval_id: request.approval_id,
          request_id: request.request_id,
          step_id: request.step_id,
          requester_agent_id: request.requester_agent_id,
          package_sha256: request.package_sha256,
          operation_sha256: request.operation_sha256,
          question: request.question,
          requested_at: request.requested_at,
          status: decision?.status || 'pending',
          decision: decision ? {
            decision_count: decision.decisions?.length || 0,
            decisions: (decision.decisions || []).map((item) => ({
              slot_id: item.slot_id,
              outcome: item.outcome,
              principal_type: item.principal_type,
              principal_id: item.principal_id,
              decided_at: item.decided_at,
            })),
          } : null,
        }];
      }),
    };
  }

  decide(runId, approvalId, outcome, {
    principal_type: principalType = 'human',
    principal_id: principalId = 'local-owner',
  } = {}) {
    const identity = String(approvalId || '').trim();
    if (!RUNTIME_ID.test(identity) || !['approve', 'reject'].includes(outcome)) {
      throw new WorkflowRunError('workflow_approval_invalid', 'Workflow approval decision is invalid.');
    }
    const current = this.get(runId);
    if (TERMINAL.has(current.status)) {
      throw new WorkflowRunError('workflow_run_terminal', 'A terminal run cannot be approved.', 409);
    }
    const runDir = this.#runDir(runId);
    const requestPath = path.join(runDir, 'approval-requests', `${identity}.json`);
    const request = readJson(requestPath);
    if (!request || request.approval_id !== identity) {
      throw new WorkflowRunError('workflow_approval_not_found', 'Workflow approval request was not found.', 404);
    }
    const decisionPath = path.join(runDir, 'approval-decisions', `${identity}.json`);
    const policy = request.policy || {};
    const approvers = Array.isArray(policy.approvers) ? policy.approvers : [];
    const prior = readJson(decisionPath, {
      schema: 'hashi_workflow_approval_decisions/v1',
      approval_id: identity,
      request_id: request.request_id,
      run_id: request.run_id,
      step_id: request.step_id,
      package_sha256: request.package_sha256,
      operation_sha256: request.operation_sha256,
      status: 'pending',
      decisions: [],
    });
    if (prior.status !== 'pending') {
      const repeated = prior.decisions?.find((item) => (
        item.principal_type === principalType && item.principal_id === principalId
      ));
      if (!repeated || repeated.outcome !== outcome) {
        throw new WorkflowRunError(
          'workflow_approval_conflict',
          'Approval request already has a different terminal decision.',
          409,
        );
      }
      return { ok: true, reused: true, approval: this.approvals(runId).approvals.find((item) => item.approval_id === identity) };
    }
    const repeated = prior.decisions.find((item) => (
      item.principal_type === principalType && item.principal_id === principalId
    ));
    if (repeated) {
      if (repeated.outcome !== outcome) {
        throw new WorkflowRunError('workflow_approval_conflict', 'Principal already decided differently.', 409);
      }
      return { ok: true, reused: true, approval: this.approvals(runId).approvals.find((item) => item.approval_id === identity) };
    }
    const usedSlots = new Set(prior.decisions.map((item) => item.slot_id));
    const nextSequenceSlot = policy.strategy === 'sequence'
      ? approvers.find((candidate) => candidate.required !== false && !usedSlots.has(candidate.slot_id))
      : null;
    const slot = approvers.find((candidate) => (
      !usedSlots.has(candidate.slot_id)
      && (!nextSequenceSlot || candidate.slot_id === nextSequenceSlot.slot_id)
      && candidate.principal_type === principalType
      && (!candidate.principal_id || candidate.principal_id === principalId)
      && !(candidate.distinct_from_requester && principalId === request.requester_agent_id)
    ));
    if (!slot) {
      throw new WorkflowRunError(
        'workflow_approval_principal_denied',
        'This principal is not an eligible independent approver.',
        403,
      );
    }
    prior.decisions.push({
      decision_id: crypto.randomUUID(),
      slot_id: slot.slot_id,
      outcome,
      principal_type: principalType,
      principal_id: principalId,
      decided_at: utcNow(),
    });
    prior.status = approvalStatus(policy, prior.decisions);
    prior.updated_at = utcNow();
    atomicJson(decisionPath, prior);
    return { ok: true, reused: false, approval: this.approvals(runId).approvals.find((item) => item.approval_id === identity) };
  }

  control(runId, action, { reason = '' } = {}) {
    const current = this.get(runId);
    if (TERMINAL.has(current.status)) {
      throw new WorkflowRunError('workflow_run_terminal', 'A terminal run cannot be controlled.', 409);
    }
    const runDir = this.#runDir(runId);
    if (action === 'pause') {
      fs.writeFileSync(path.join(runDir, '_pause'), String(reason).slice(0, 500), 'utf8');
    } else if (action === 'resume') {
      fs.rmSync(path.join(runDir, '_pause'), { force: true });
      if (!current.runner_alive) {
        const record = this.#recordForRun(runId);
        this.#launch(record, { resume: true });
      }
    } else if (action === 'stop') {
      fs.writeFileSync(path.join(runDir, '_stop'), String(reason).slice(0, 500), 'utf8');
    } else {
      throw new WorkflowRunError('workflow_control_invalid', 'Workflow control action is invalid.');
    }
    return { ...this.get(runId), accepted_action: action };
  }

  #recordForRun(runId) {
    const ledger = readSubmissionLedger(this.submissionsPath);
    const record = Object.values(ledger.submissions || {}).find((item) => item.run_id === runId);
    if (!record) throw new WorkflowRunError('workflow_run_not_found', 'Workflow run was not found.', 404);
    return record;
  }

  #runDir(runId) {
    const identity = String(runId || '').trim().toLowerCase();
    if (!RUN_ID.test(identity)) {
      throw new WorkflowRunError('workflow_run_invalid', 'Workflow run identity is invalid.');
    }
    const candidate = path.resolve(this.runsRoot, identity);
    if (!candidate.startsWith(`${this.runsRoot}${path.sep}`)) {
      throw new WorkflowRunError('workflow_run_invalid', 'Workflow run path escaped its store.');
    }
    return candidate;
  }
}
