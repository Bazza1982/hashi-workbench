import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  attachWorkflowGatewayPipe,
  createRunnerGatewayHandler,
} from './workflow_gateway.js';

const REPOSITORY_ROOT = fileURLToPath(new URL('../', import.meta.url));
const PYTHON = process.env.HASHI_WORKBENCH_PYTHON
  || (process.platform === 'win32' ? 'python' : 'python3');
const PYTHON_CLIENT = String.raw`
import json
import sys

from nagare.engine.state import TaskState
from nagare.handlers.workflow_invocation import (
    ReadUnavailable,
    SessionAPI,
    Target,
    WorkflowInvocation,
    WorkflowPipeGateway,
)

runs_root, phase = sys.argv[1:]
target_value = {
    "connection_id": "hashi-a",
    "remote_url": "https://hashi-a.example",
    "authorization_namespace": "auth-a",
    "authenticated_instance_id": "hashi-a",
}
scope = {
    "agent_id": "writer",
    "session_id": "session-a",
    "owner_id": "owner-a",
    "context_generation": 3,
}
api = SessionAPI(WorkflowPipeGateway(3, 4))
target = Target(**target_value)
if phase == "wrong-session":
    try:
        api.confirmation(target, "session-b", "conf-1")
    except ReadUnavailable:
        print(json.dumps({"blocked": True}))
        raise SystemExit(0)
    raise RuntimeError("wrong-Session confirmation unexpectedly reached HASHI")

state = TaskState("contract-run", runs_root=runs_root)
invocation = WorkflowInvocation(
    state,
    api,
    binding_if_new={"target": target_value, "sessions": {"writer": scope}}
    if phase == "start"
    else None,
)
result = invocation.advance("draft", "writer", "完整中文任务")
print(json.dumps(result, ensure_ascii=False))
`;

function remoteFixture() {
  const session = {
    agent_id: 'writer',
    session_id: 'session-a',
    owner_id: 'owner-a',
    context_generation: 3,
  };
  const state = {
    posts: 0,
    confirmationReads: 0,
    failConfirmationReads: 0,
    confirmation: null,
    run: null,
    upstreamCalls: [],
  };
  const request = async (method, apiPath, payload) => {
    state.upstreamCalls.push({ method, apiPath });
    const parsed = new URL(apiPath, 'http://workflow.test');
    if (method === 'GET' && parsed.pathname === '/api/v1/sessions/session-a/events') {
      return {
        status: 200,
        body: {
          ok: true,
          events: [],
          earliest_available_sequence: 0,
          latest_sequence: 0,
        },
      };
    }
    if (method === 'POST' && parsed.pathname === '/api/v1/sessions/session-a/runs') {
      state.posts += 1;
      state.confirmation = {
        confirmation_id: 'conf-1',
        session_id: 'session-a',
        agent_id: 'writer',
        connector_id: 'session_api',
        transport: 'workbench_remote',
        message_kind: 'frontend_message',
        context_generation: 3,
        originated_at: payload.originated_at,
        state: 'awaiting_confirmation',
        decision: null,
        run_id: null,
      };
      return {
        status: 202,
        body: {
          ok: true,
          accepted: false,
          session_id: 'session-a',
          state: 'awaiting_confirmation',
          confirmation_required: true,
          confirmation: { ...state.confirmation, id: 'conf-1' },
        },
      };
    }
    if (method === 'GET'
        && parsed.pathname === '/api/v1/sessions/session-a/ingress-confirmations/conf-1') {
      state.confirmationReads += 1;
      if (state.failConfirmationReads > 0) {
        state.failConfirmationReads -= 1;
        throw new Error('injected confirmation read outage');
      }
      return {
        status: 200,
        body: {
          ok: true,
          session_id: 'session-a',
          confirmation: { ...state.confirmation },
        },
      };
    }
    if (method === 'GET' && parsed.pathname === '/api/v1/sessions/session-a') {
      return { status: 200, body: { ok: true, session: { ...session } } };
    }
    if (method === 'GET' && parsed.pathname === '/api/v1/sessions/session-a/runs/run-1') {
      return {
        status: 200,
        body: {
          ok: true,
          run: { ...state.run },
          final_message: state.run?.state === 'completed'
            ? { message_id: 'assistant-final', text: 'done' }
            : null,
        },
      };
    }
    throw new Error(`unexpected upstream request: ${method} ${apiPath}`);
  };
  const handler = createRunnerGatewayHandler({
    boundSessions: { writer: { ...session } },
    request,
  });
  return { state, handler };
}

function runPythonClient(runsRoot, phase, handler, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON, ['-c', PYTHON_CLIENT, runsRoot, phase], {
      cwd: REPOSITORY_ROOT,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        PYTHONUNBUFFERED: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
      signal,
      windowsHide: true,
    });
    attachWorkflowGatewayPipe(child.stdio[3], child.stdio[4], handler);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Python workflow client exited ${code}: ${stderr}`));
        return;
      }
      try {
        const line = stdout.trim().split(/\r?\n/u).at(-1);
        resolve(JSON.parse(line));
      } catch (error) {
        reject(new Error(`Python workflow client returned invalid JSON: ${stdout}\n${error}`));
      }
    });
  });
}

test('Python confirmation recovery crosses the Node allowlist once and survives restart', {
  timeout: 20_000,
}, async (t) => {
  const runsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-confirmation-contract-'));
  t.after(() => fs.rmSync(runsRoot, { force: true, recursive: true }));
  const remote = remoteFixture();

  const waiting = await runPythonClient(runsRoot, 'start', remote.handler, t.signal);
  assert.equal(waiting.phase, 'waiting_confirmation');
  assert.equal(remote.state.posts, 1);

  remote.state.failConfirmationReads = 1;
  const unavailable = await runPythonClient(runsRoot, 'resume', remote.handler, t.signal);
  assert.equal(unavailable.phase, 'waiting_confirmation');
  assert.equal(unavailable.last_error, 'ReadUnavailable');
  assert.equal(remote.state.posts, 1);

  remote.state.run = {
    agent_id: 'writer',
    session_id: 'session-a',
    context_generation: 3,
    run_id: 'run-1',
    request_id: 'request-1',
    user_message_id: 'message-1',
    idempotency_key: waiting.idempotency_key,
    state: 'completed',
  };
  Object.assign(remote.state.confirmation, {
    state: 'confirmed',
    decision: 'confirm',
    run_id: 'run-1',
  });
  const completed = await runPythonClient(runsRoot, 'resume', remote.handler, t.signal);
  assert.equal(completed.phase, 'terminal');
  assert.equal(completed.remote_state, 'completed');
  assert.equal(completed.receipt.run_id, 'run-1');
  assert.equal(remote.state.posts, 1);
  assert.equal(remote.state.confirmationReads, 2);

  const upstreamBeforeWrongSession = remote.state.upstreamCalls.length;
  const wrongSession = await runPythonClient(runsRoot, 'wrong-session', remote.handler, t.signal);
  assert.equal(wrongSession.blocked, true);
  assert.equal(remote.state.upstreamCalls.length, upstreamBeforeWrongSession);
});
