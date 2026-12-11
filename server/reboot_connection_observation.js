import { rebootOperationFromCommandResult, rebootOperationSucceeded } from '../src/features/workbench-runtime/rebootOperationPolicy.js';
import { readJsonWithin } from './reboot_status_response.js';

// A successful cutover receipt and a recovered connection are separate facts.
// Read health through the same frozen, authenticated route, without cache or
// a fallback to the currently selected connection.
//
// The reading runs inside the caller's query budget: the receipt already
// answered, so a health body the Remote never finishes must cost the caller
// nothing more than an unconfirmed recovery, never a hung request.
export async function observeRebootConnection(payload, request, { signal = null } = {}) {
  const listed = Array.isArray(payload?.operations);
  const operations = listed ? payload.operations : [payload];
  if (!operations.some(value => rebootOperationSucceeded(rebootOperationFromCommandResult(value)))) return payload;
  let health = null;
  try {
    if (!signal?.aborted) {
      const response = await request('/api/health', {
        headers: { 'Cache-Control': 'no-store' }, signal,
      });
      if (response?.ok) health = await readJsonWithin(response, signal);
    }
  } catch { /* Preserve the receipt; an unavailable observation is not success. */ }
  const project = value => {
    const operation = rebootOperationFromCommandResult(value);
    if (!operation) return value;
    const startup = health?.startup || {};
    const issues = [...(health?.issues || []), ...(startup.issues || [])];
    const hardFailure = Number(startup.failed_agents || 0) > 0
      || issues.some(issue => ['error', 'critical'].includes(issue.severity));
    const localReady = !hardFailure && (health?.ready === true
      || (startup.services_ready === true && startup.failed_agents === 0));
    const targets = Array.isArray(operation.targets) ? operation.targets : [];
    const workersReady = Array.isArray(health?.function_workers) && targets.every(agent =>
      health.function_workers.some(worker => worker.agent === agent && worker.alive === true
        && worker.phase === 'ACTIVE' && worker.accepting === true));
    const generationMatches = !operation.shared_generation_id
      || health?.shared_functions?.generation_id === operation.shared_generation_id;
    const cold = operation.action === 'restart' && operation.mode === 'cold';
    const identityMatches = !cold || (health?.instance_id === operation.instance_id
      && Number.isSafeInteger(operation.kernel_pid) && health?.kernel_pid === operation.kernel_pid);
    // A queued Remote catch-up will interrupt the proxy shortly: the shared
    // Core may already answer while the Remote is still settling, so the
    // connection is not presented as restored until that promise is resolved.
    const remoteSettling = String(operation?.remote?.status || '').trim().toLowerCase() === 'pending';
    const connectionRestored = rebootOperationSucceeded(operation) && health?.ok === true
      && identityMatches && !remoteSettling
      && (!['max', 'cold'].includes(operation.mode) || (localReady && workersReady && generationMatches));
    const observed = { ...operation, connection_restored: connectionRestored };
    if (value?.operation) return { ...value, operation: observed };
    if (value?.result?.operation) return { ...value, result: { ...value.result, operation: observed } };
    return observed;
  };
  return listed ? { ...payload, operations: operations.map(project) } : project(payload);
}
