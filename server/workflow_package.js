import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { CanvasStoreError } from './canvas_store.js';
import { normalizeApprovalPolicy } from '../shared/canvas_approval_contract.js';
import { matchesNamespacedContract } from '../shared/namespaced_contract.js';

export const WORKFLOW_PACKAGE_SCHEMA = 'hashi_workflow_package_v1';
export const WORKFLOW_COMPILER_VERSION = '1.0.0';

const EXECUTABLE_NODE_TYPES = new Set(['task', 'approval']);
const INPUT_NODE_TYPES = new Set(['note', 'message', 'artefact', 'result']);
const SAFE_FILE = /^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/;
const PORTABLE_AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const PORTABLE_RUNTIME_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/;
const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const CREDENTIAL_FIELD = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|credential|private[_-]?key)/i;
const ABSOLUTE_PATH_TEXT = /(?:[A-Za-z]:[\\/]|(?:^|\s)\/(?:home|users|var|tmp|etc|opt)\/)/i;
const UNRESOLVED_PLACEHOLDER_TEXT = /\{\{[^{}\r\n]{1,200}\}\}/u;
const RUNTIME_APPROVAL_FIELDS = new Set([
  'approval_request',
  'approval_decisions',
  'approval_dispatches',
  'approval_history',
  'approval_requester_dispatch',
  'approval_status',
]);

function fail(code, message, details = {}) {
  throw new CanvasStoreError(code, message, 409, details);
}

export function canonicalJson(value) {
  const normalize = (item) => {
    if (Array.isArray(item)) return item.map(normalize);
    if (!item || typeof item !== 'object') return item;
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, normalize(item[key])]));
  };
  return `${JSON.stringify(normalize(value), null, 2)}\n`;
}

function sha256(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function cleanData(node) {
  const data = {};
  for (const [key, value] of Object.entries(node.data || {})) {
    if (RUNTIME_APPROVAL_FIELDS.has(key)) continue;
    if (key === 'online' || key === 'resource_missing' || key === 'preview') continue;
    data[key] = value;
  }
  return data;
}

function semanticSnapshot(document) {
  return {
    schema_version: Number(document.schema_version),
    id: String(document.id),
    title: String(document.title),
    revision: Number(document.revision),
    nodes: [...(document.nodes || [])]
      .map((node) => ({ id: node.id, type: node.type, data: cleanData(node) }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    edges: [...(document.edges || [])]
      .map((edge) => ({
        id: edge.id,
        relation: edge.relation,
        source: edge.source,
        target: edge.target,
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
  };
}

function configuredAgent(agentMap, agentId) {
  if (!agentMap) return null;
  if (agentMap instanceof Map) return agentMap.get(agentId) || null;
  return agentMap[agentId] || null;
}

function validateDag(steps) {
  const dependencies = new Map(steps.map((step) => [step.id, step.depends]));
  const visiting = new Set();
  const visited = new Set();
  const stack = [];
  const visit = (stepId) => {
    if (visiting.has(stepId)) {
      const start = stack.indexOf(stepId);
      fail('workflow_compile_cycle', 'Executable Canvas contains a dependency cycle.', {
        cycle: [...stack.slice(start), stepId],
      });
    }
    if (visited.has(stepId)) return;
    visiting.add(stepId);
    stack.push(stepId);
    for (const dependency of dependencies.get(stepId) || []) visit(dependency);
    stack.pop();
    visiting.delete(stepId);
    visited.add(stepId);
  };
  for (const step of steps) visit(step.id);
}

function packageHash(manifestCore, fileHashes) {
  return sha256(canonicalJson({ manifest: manifestCore, files: fileHashes }));
}

function workflowPackageNamespace(value) {
  if (!matchesNamespacedContract(value, WORKFLOW_PACKAGE_SCHEMA)) return null;
  return /^([A-Za-z][A-Za-z0-9]{0,63})_workflow_package_v1$/u.exec(String(value))?.[1] || null;
}

function reproducedPackageMatches(workflowPackage, rebuilt) {
  const manifest = workflowPackage.manifest;
  const files = workflowPackage.files;
  if (manifest.schema === WORKFLOW_PACKAGE_SCHEMA) {
    return canonicalJson(rebuilt.manifest) === canonicalJson(manifest)
      && canonicalJson(rebuilt.files) === canonicalJson(files)
      && rebuilt.sha256sums === workflowPackage.sha256sums;
  }

  const namespace = workflowPackageNamespace(manifest.schema);
  if (!namespace) return false;
  const displayName = namespace[0].toUpperCase() + namespace.slice(1);
  let previousWorkflow;
  let previousSchema;
  try {
    previousWorkflow = JSON.parse(files['workflow.yaml']);
    previousSchema = JSON.parse(files['schemas/workflow-package.schema.json']);
  } catch {
    return false;
  }
  const expectedWorkflow = JSON.parse(rebuilt.files['workflow.yaml']);
  expectedWorkflow.workflow.description =
    `Compiled by ${displayName} Workbench from an immutable Canvas revision.`;
  expectedWorkflow.workflow.tags = [`${namespace.toLowerCase()}-workbench`, 'canvas'];
  expectedWorkflow.meta.created_by = `${namespace.toLowerCase()}-workbench`;
  const expectedSchema = JSON.parse(rebuilt.files['schemas/workflow-package.schema.json']);
  expectedSchema.title = `${displayName} Workbench Workflow Package`;
  if (
    canonicalJson(previousWorkflow) !== canonicalJson(expectedWorkflow)
    || canonicalJson(previousSchema) !== canonicalJson(expectedSchema)
  ) return false;

  const canonicalFiles = {
    ...files,
    'workflow.yaml': rebuilt.files['workflow.yaml'],
    'schemas/workflow-package.schema.json': rebuilt.files['schemas/workflow-package.schema.json'],
  };
  const canonicalManifest = {
    ...manifest,
    schema: WORKFLOW_PACKAGE_SCHEMA,
    files: rebuilt.manifest.files,
    package_sha256: rebuilt.manifest.package_sha256,
  };
  return canonicalJson(canonicalManifest) === canonicalJson(rebuilt.manifest)
    && canonicalJson(canonicalFiles) === canonicalJson(rebuilt.files);
}

function safePackageFile(relativePath) {
  return SAFE_FILE.test(relativePath)
    && !relativePath.split('/').includes('..')
    && !path.isAbsolute(relativePath);
}

function portableId(value, pattern) {
  return pattern.test(value)
    && !WINDOWS_RESERVED_NAME.test(value)
    && !value.endsWith('.');
}

function rejectUnsafeSemanticData(value, field = 'data') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectUnsafeSemanticData(item, `${field}[${index}]`));
    return;
  }
  if (!value || typeof value !== 'object') {
    if (typeof value === 'string' && ABSOLUTE_PATH_TEXT.test(value)) {
      fail('workflow_compile_absolute_path', 'Executable workflow content contains a non-portable absolute path.', {
        field,
      });
    }
    if (typeof value === 'string' && UNRESOLVED_PLACEHOLDER_TEXT.test(value)) {
      fail(
        'workflow_compile_unresolved_placeholder',
        'Executable workflow content contains an unresolved placeholder.',
        { field },
      );
    }
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (CREDENTIAL_FIELD.test(key)) {
      fail('workflow_compile_secret_field', 'Executable workflow content contains a credential field.', {
        field: `${field}.${key}`,
      });
    }
    rejectUnsafeSemanticData(item, `${field}.${key}`);
  }
}

function listPackageFiles(root) {
  const files = [];
  const visit = (directory, prefix = '') => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const fullPath = path.join(directory, entry.name);
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        fail('workflow_package_invalid', 'Workflow package contains a symbolic link.', { file: relative });
      }
      if (stat.isDirectory()) visit(fullPath, relative);
      else if (stat.isFile()) files.push(relative);
      else fail('workflow_package_invalid', 'Workflow package contains an unsupported entry.', { file: relative });
    }
  };
  visit(root);
  return files.sort();
}

/** Compile one immutable, deterministic Nagare-compatible workflow package. */
export function compileCanvasWorkflow(document, {
  agentMap = null,
  compilerVersion = WORKFLOW_COMPILER_VERSION,
} = {}) {
  if (!document || typeof document !== 'object') {
    fail('workflow_compile_invalid_canvas', 'Canvas document is required.');
  }
  if (!Number.isSafeInteger(Number(document.revision)) || Number(document.revision) < 0) {
    fail('workflow_compile_invalid_canvas', 'Canvas revision is invalid.');
  }

  const nodes = [...(document.nodes || [])];
  const edges = [...(document.edges || [])];
  rejectUnsafeSemanticData(nodes, 'nodes');
  const nodeById = new Map();
  for (const node of nodes) {
    if (nodeById.has(node.id)) {
      fail('workflow_compile_duplicate_node', 'Executable Canvas has duplicate node ids.', {
        node_id: node.id,
      });
    }
    nodeById.set(node.id, node);
  }
  for (const edge of edges) {
    if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) {
      fail('workflow_compile_dangling_edge', 'Executable Canvas has a dangling edge.', {
        edge_id: edge.id,
      });
    }
  }

  const agentNodes = new Map();
  const portableAgentIds = new Set();
  for (const node of nodes.filter((candidate) => candidate.type === 'agent')) {
    const agentId = String(node.data?.agent_id || '').trim();
    if (!agentId) fail('workflow_compile_agent_missing_id', 'Agent node has no agent id.', { node_id: node.id });
    if (!portableId(agentId, PORTABLE_AGENT_ID)) {
      fail('workflow_compile_agent_id_unsafe', 'Agent id is not portable across supported systems.', {
        agent_id: agentId,
      });
    }
    if (portableAgentIds.has(agentId.toLowerCase())) {
      fail('workflow_compile_duplicate_agent', 'Executable Canvas declares case-colliding agent ids.', {
        agent_id: agentId,
      });
    }
    portableAgentIds.add(agentId.toLowerCase());
    if (agentNodes.has(agentId)) {
      fail('workflow_compile_duplicate_agent', 'Executable Canvas declares an agent more than once.', {
        agent_id: agentId,
      });
    }
    if (agentMap && !configuredAgent(agentMap, agentId)) {
      fail('workflow_compile_agent_unavailable', 'A declared Canvas agent is unavailable.', {
        agent_id: agentId,
      });
    }
    agentNodes.set(agentId, node);
  }

  const taskNodes = nodes.filter((node) => node.type === 'task');
  if (!taskNodes.length) fail('workflow_compile_no_tasks', 'Executable Canvas needs at least one Task.');
  const outputs = new Set();
  const portableStepIds = new Set();
  const steps = taskNodes.map((node) => {
    if (!portableId(String(node.id || ''), PORTABLE_RUNTIME_ID)) {
      fail('workflow_compile_task_id_unsafe', 'Task id is not portable across supported systems.', {
        node_id: node.id,
      });
    }
    if (portableStepIds.has(String(node.id).toLowerCase())) {
      fail('workflow_compile_duplicate_node', 'Executable Canvas has case-colliding Task ids.', {
        node_id: node.id,
      });
    }
    portableStepIds.add(String(node.id).toLowerCase());
    const agentId = String(node.data?.agent_id || '').trim();
    if (!agentId || !agentNodes.has(agentId)) {
      fail('workflow_compile_task_agent_missing', 'Every Task must reference a declared Agent node.', {
        node_id: node.id,
        agent_id: agentId,
      });
    }
    const prompt = String(node.data?.custom_instructions || node.data?.text || '').trim();
    if (!prompt) {
      fail('workflow_compile_task_prompt_missing', 'Every Task needs non-empty instructions.', {
        node_id: node.id,
      });
    }
    const depends = [];
    const fromArtifacts = [];
    const context = [];
    const requiredApprovals = [];
    for (const edge of edges.filter((candidate) => (
      candidate.source === node.id && candidate.relation === 'depends_on'
    ))) {
      const target = nodeById.get(edge.target);
      if (target.type === 'task') depends.push(target.id);
      else if (target.type === 'approval') requiredApprovals.push(target.id);
      else if (INPUT_NODE_TYPES.has(target.type)) {
        const item = {
          node_id: target.id,
          node_type: target.type,
          title: String(target.data?.title || ''),
          text: String(target.data?.text || target.data?.preview_text || ''),
        };
        if (target.data?.artefact_id) {
          item.artefact_id = String(target.data.artefact_id);
          fromArtifacts.push(String(target.data.artefact_id));
        }
        context.push(item);
      } else {
        fail('workflow_compile_unsupported_dependency', 'Task has an unsupported executable dependency.', {
          edge_id: edge.id,
          target_type: target.type,
        });
      }
    }
    const artifacts = [];
    for (const edge of edges.filter((candidate) => (
      candidate.target === node.id && candidate.relation === 'derived_from'
    ))) {
      const source = nodeById.get(edge.source);
      if (!['artefact', 'result'].includes(source.type)) {
        fail('workflow_compile_unsupported_output', 'Only Result or Artefact nodes can declare Task output.', {
          edge_id: edge.id,
        });
      }
      const key = String(source.data?.artefact_id || source.id).trim();
      if (!portableId(key, PORTABLE_RUNTIME_ID)) {
        fail('workflow_compile_output_id_unsafe', 'Workflow output id is not portable across supported systems.', {
          output_key: key,
        });
      }
      if (outputs.has(key.toLowerCase())) {
        fail('workflow_compile_duplicate_output', 'Workflow output identities must be unique.', {
          output_key: key,
        });
      }
      outputs.add(key.toLowerCase());
      artifacts.push({ key, path: `artifacts/${key}`, type: source.data?.artefact_type || 'file' });
    }
    return {
      id: node.id,
      name: String(node.data?.title || node.id),
      agent: agentId,
      depends: [...new Set(depends)].sort(),
      ...(fromArtifacts.length || context.length ? {
        input: {
          from_artifacts: [...new Set(fromArtifacts)].sort(),
          context,
        },
      } : {}),
      prompt,
      strategy: 'parallel',
      ...(artifacts.length ? { output: { artifacts } } : {}),
      ...(requiredApprovals.length ? { required_approvals: requiredApprovals.sort() } : {}),
      timeout_seconds: 600,
    };
  }).sort((left, right) => left.id.localeCompare(right.id));
  validateDag(steps);

  const portableApprovalIds = new Set();
  const approvals = nodes.filter((node) => node.type === 'approval').map((node) => {
    if (!portableId(String(node.id || ''), PORTABLE_RUNTIME_ID)) {
      fail('workflow_compile_approval_id_unsafe', 'Approval id is not portable across supported systems.', {
        node_id: node.id,
      });
    }
    if (portableApprovalIds.has(String(node.id).toLowerCase())) {
      fail('workflow_compile_duplicate_node', 'Executable Canvas has case-colliding Approval ids.', {
        node_id: node.id,
      });
    }
    portableApprovalIds.add(String(node.id).toLowerCase());
    return {
      id: node.id,
      question: String(node.data?.approval_question || node.data?.title || '').trim(),
      policy: normalizeApprovalPolicy(node.data?.approval_policy),
    };
  }).sort((left, right) => left.id.localeCompare(right.id));
  const workers = [...agentNodes].sort(([left], [right]) => left.localeCompare(right)).map(([id, node]) => {
    const configured = configuredAgent(agentMap, id) || {};
    return {
      id,
      role: String(node.data?.display_name || node.data?.title || id),
      agent_md: `schemas/agents/${id}.md`,
      backend: String(configured.activeBackend || configured.active_backend || configured.backend || 'configured'),
      model: String(configured.model || 'configured'),
    };
  });
  const snapshot = semanticSnapshot(document);
  const semanticHash = sha256(canonicalJson({ ...snapshot, revision: undefined }));
  const workflow = {
    workflow: {
      id: `canvas-${document.id}`,
      name: String(document.title || document.id),
      version: `canvas-r${document.revision}`,
      description: 'Compiled by HASHI Workbench from an immutable Canvas revision.',
      tags: ['hashi-workbench', 'canvas'],
    },
    meta: {
      created_by: 'hashi-workbench',
      source_canvas_id: String(document.id),
      source_canvas_revision: Number(document.revision),
      source_canvas_semantic_sha256: semanticHash,
    },
    pre_flight: { collect_from_human: [] },
    agents: { orchestrator: { id: 'local-owner' }, workers },
    steps,
    approval_policy: approvals,
    // A live step is a remote side effect. Durable Session reconciliation is
    // its recovery path; the generic runner must never create another attempt.
    error_handling: { max_attempts: 1, on_max_exceeded: { action: 'abort' } },
    success_criteria: ['Every executable step reaches completed.'],
  };
  const capabilities = {
    required_agents: workers.map((worker) => worker.id),
    required_tools: [],
    execution_modes: ['deterministic', 'live'],
  };
  const schema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'HASHI Workbench Workflow Package',
    type: 'object',
    required: ['workflow', 'agents', 'steps'],
  };
  const files = {
    'workflow.yaml': canonicalJson(workflow),
    'canvas.snapshot.json': canonicalJson(snapshot),
    'capabilities.json': canonicalJson(capabilities),
    'schemas/workflow-package.schema.json': canonicalJson(schema),
  };
  for (const [id, node] of [...agentNodes].sort(([left], [right]) => left.localeCompare(right))) {
    files[`schemas/agents/${id}.md`] = `${String(
      node.data?.custom_instructions || `Execute only the Task assigned to ${id}.`,
    ).trim()}\n`;
  }
  const fileHashes = Object.fromEntries(Object.entries(files)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, content]) => [name, sha256(content)]));
  const dagHash = sha256(canonicalJson(steps.map((step) => ({ id: step.id, depends: step.depends }))));
  const manifestCore = {
    schema: WORKFLOW_PACKAGE_SCHEMA,
    schema_version: 1,
    compiler_version: String(compilerVersion),
    workflow_id: workflow.workflow.id,
    workflow_version: workflow.workflow.version,
    canvas_id: String(document.id),
    canvas_revision: Number(document.revision),
    canvas_semantic_sha256: semanticHash,
    dag_sha256: dagHash,
    required_agents: capabilities.required_agents,
    required_tools: capabilities.required_tools,
    approvals: approvals.map((approval) => approval.id),
  };
  const manifest = {
    ...manifestCore,
    files: fileHashes,
    package_sha256: packageHash(manifestCore, fileHashes),
  };
  return {
    manifest,
    files,
    sha256sums: `${Object.entries(fileHashes).map(([name, hash]) => `${hash}  ${name}`).join('\n')}\n`,
  };
}

export function verifyWorkflowPackage(workflowPackage) {
  const manifest = workflowPackage?.manifest;
  const files = workflowPackage?.files;
  if (!manifest || !matchesNamespacedContract(manifest.schema, WORKFLOW_PACKAGE_SCHEMA) || !files) {
    fail('workflow_package_invalid', 'Workflow package manifest is invalid.');
  }
  const declaredFiles = Object.entries(manifest.files || {});
  if (!declaredFiles.length || declaredFiles.length > 2048) {
    fail('workflow_package_too_large', 'Workflow package file inventory is outside supported bounds.');
  }
  const actualHashes = {};
  let totalBytes = 0;
  for (const [name, expected] of declaredFiles.sort()) {
    if (!safePackageFile(name) || typeof files[name] !== 'string') {
      fail('workflow_package_invalid', 'Workflow package contains an invalid file entry.', { file: name });
    }
    const size = Buffer.byteLength(files[name], 'utf8');
    totalBytes += size;
    if (size > 8 * 1024 * 1024 || totalBytes > 64 * 1024 * 1024) {
      fail('workflow_package_too_large', 'Workflow package content is outside supported bounds.', { file: name });
    }
    actualHashes[name] = sha256(files[name]);
    if (actualHashes[name] !== expected) {
      fail('workflow_package_tampered', 'Workflow package file hash does not match.', { file: name });
    }
  }
  if (Object.keys(files).some((name) => !(name in (manifest.files || {})))) {
    fail('workflow_package_unmanifested_file', 'Workflow package contains an unmanifested file.');
  }
  const expectedSums = `${Object.entries(manifest.files || {})
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, hash]) => `${hash}  ${name}`).join('\n')}\n`;
  if (workflowPackage.sha256sums !== expectedSums) {
    fail('workflow_package_tampered', 'Workflow package checksum inventory does not match.');
  }
  const { package_sha256: expectedPackageHash, files: _files, ...manifestCore } = manifest;
  const actualPackageHash = packageHash(manifestCore, actualHashes);
  if (actualPackageHash !== expectedPackageHash) {
    fail('workflow_package_tampered', 'Workflow package identity does not match.');
  }
  if (manifest.compiler_version !== WORKFLOW_COMPILER_VERSION) {
    fail('workflow_package_unsupported_compiler', 'Workflow package compiler version is unsupported.');
  }
  let snapshot;
  let workflow;
  try {
    snapshot = JSON.parse(files['canvas.snapshot.json']);
    workflow = JSON.parse(files['workflow.yaml']);
    JSON.parse(files['capabilities.json']);
    JSON.parse(files['schemas/workflow-package.schema.json']);
  } catch {
    fail('workflow_package_invalid', 'Workflow package core files are invalid.');
  }
  const workerMap = new Map();
  for (const worker of workflow?.agents?.workers || []) {
    if (!worker || typeof worker !== 'object' || !worker.id || workerMap.has(worker.id)) {
      fail('workflow_package_invalid', 'Workflow package worker declarations are invalid.');
    }
    workerMap.set(worker.id, {
      id: worker.id,
      activeBackend: worker.backend,
      model: worker.model,
    });
  }
  let rebuilt;
  try {
    rejectUnsafeSemanticData(snapshot, 'canvas.snapshot');
    rebuilt = compileCanvasWorkflow(snapshot, {
      agentMap: workerMap,
      compilerVersion: WORKFLOW_COMPILER_VERSION,
    });
  } catch (error) {
    if (error instanceof CanvasStoreError) throw error;
    fail('workflow_package_invalid', 'Workflow package cannot be reproduced by the supported compiler.');
  }
  if (!reproducedPackageMatches(workflowPackage, rebuilt)) {
    fail(
      'workflow_package_nonreproducible',
      'Workflow package does not match a deterministic compilation of its Canvas snapshot.',
    );
  }
  return { ok: true, package_sha256: actualPackageHash };
}

/** Read and verify a materialized package without following links outside its store. */
export function readWorkflowPackageDirectory(root, packageSha256) {
  const identity = String(packageSha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(identity)) {
    fail('workflow_package_invalid', 'Workflow package identity is invalid.');
  }
  const rootPath = path.resolve(root);
  const packagePath = path.resolve(rootPath, identity);
  if (!packagePath.startsWith(`${rootPath}${path.sep}`)) {
    fail('workflow_package_invalid', 'Workflow package path escaped its store.');
  }
  let packageStat;
  try {
    packageStat = fs.lstatSync(packagePath);
  } catch {
    fail('workflow_package_not_found', 'Workflow package was not found.', {
      package_sha256: identity,
    });
  }
  if (!packageStat.isDirectory() || packageStat.isSymbolicLink()) {
    fail('workflow_package_invalid', 'Workflow package is not a regular directory.');
  }

  let manifest;
  try {
    const manifestPath = path.join(packagePath, 'manifest.json');
    const stat = fs.lstatSync(manifestPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) {
      fail('workflow_package_invalid', 'Workflow package manifest is not a safe file.');
    }
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    if (error instanceof CanvasStoreError) throw error;
    fail('workflow_package_invalid', 'Workflow package manifest could not be read.');
  }

  const files = {};
  for (const name of Object.keys(manifest.files || {}).sort()) {
    if (!safePackageFile(name)) {
      fail('workflow_package_invalid', 'Workflow package manifest contains an unsafe file.', {
        file: name,
      });
    }
    const filePath = path.join(packagePath, ...name.split('/'));
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(`${packagePath}${path.sep}`)) {
      fail('workflow_package_invalid', 'Workflow package file escaped its package.', { file: name });
    }
    let stat;
    try {
      stat = fs.lstatSync(filePath);
    } catch {
      fail('workflow_package_tampered', 'Workflow package file is missing.', { file: name });
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) {
      fail('workflow_package_invalid', 'Workflow package contains an unsafe file.', { file: name });
    }
    files[name] = fs.readFileSync(filePath, 'utf8');
  }
  const workflowPackage = {
    manifest,
    files,
    sha256sums: fs.existsSync(path.join(packagePath, 'SHA256SUMS'))
      ? fs.readFileSync(path.join(packagePath, 'SHA256SUMS'), 'utf8')
      : '',
  };
  const expectedFiles = new Set([
    ...Object.keys(manifest.files || {}),
    'manifest.json',
    'SHA256SUMS',
  ]);
  const actualFiles = listPackageFiles(packagePath);
  const unexpected = actualFiles.find((name) => !expectedFiles.has(name));
  const missing = [...expectedFiles].find((name) => !actualFiles.includes(name));
  if (unexpected || missing) {
    fail('workflow_package_unmanifested_file', 'Workflow package file inventory does not match its manifest.', {
      ...(unexpected ? { file: unexpected } : {}),
      ...(missing ? { missing_file: missing } : {}),
    });
  }
  const expectedSums = `${Object.entries(manifest.files || {})
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, hash]) => `${hash}  ${name}`).join('\n')}\n`;
  if (workflowPackage.sha256sums !== expectedSums) {
    fail('workflow_package_tampered', 'Workflow package checksum inventory does not match.');
  }
  const verified = verifyWorkflowPackage(workflowPackage);
  if (verified.package_sha256 !== identity) {
    fail('workflow_package_tampered', 'Workflow package directory does not match its identity.');
  }
  return {
    ...verified,
    manifest,
    files,
    sha256sums: workflowPackage.sha256sums,
    path: packagePath,
  };
}

export function materializeWorkflowPackage(workflowPackage, root) {
  const verified = verifyWorkflowPackage(workflowPackage);
  const target = path.resolve(root, verified.package_sha256);
  const rootPath = path.resolve(root);
  if (!target.startsWith(`${rootPath}${path.sep}`)) fail('workflow_package_invalid', 'Package path escaped its store.');
  if (fs.existsSync(target)) {
    readWorkflowPackageDirectory(rootPath, verified.package_sha256);
    return { ...verified, path: target, reused: true };
  }
  fs.mkdirSync(rootPath, { recursive: true });
  const temporary = path.join(rootPath, `.tmp-${verified.package_sha256}-${crypto.randomUUID()}`);
  try {
    fs.mkdirSync(temporary, { recursive: false });
    for (const [name, content] of Object.entries(workflowPackage.files)) {
      const destination = path.join(temporary, ...name.split('/'));
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, content, { encoding: 'utf8', flag: 'wx' });
    }
    fs.writeFileSync(path.join(temporary, 'manifest.json'), canonicalJson(workflowPackage.manifest), { flag: 'wx' });
    fs.writeFileSync(path.join(temporary, 'SHA256SUMS'), workflowPackage.sha256sums, { flag: 'wx' });
    fs.renameSync(temporary, target);
    return { ...verified, path: target, reused: false };
  } catch (error) {
    fs.rmSync(temporary, { force: true, recursive: true });
    if (fs.existsSync(target)) {
      readWorkflowPackageDirectory(rootPath, verified.package_sha256);
      return { ...verified, path: target, reused: true };
    }
    throw error;
  }
}
