import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';

import {
  CANVAS_LIMITS,
  canvasHalBindingKey,
  CanvasStore,
  CanvasStoreError,
  serializeIntentBrief,
} from './canvas_store.js';
import {
  buildPolishInstruction,
  parsePolishProposal,
  previewPolishCommands,
  resolvePolishSelection,
} from './canvas_polish.js';
import { commandTouchesEdges, halRouteFailure, planHalRouteChanges } from './canvas_hal_routes.js';
import {
  buildConvertPackage,
  formatConvertClipboardText,
  serializeConvertPackage,
} from './canvas_convert.js';
import {
  buildDocumentFromTemplate,
  listCanvasTemplates,
  TEMPLATE_CATALOGUE_VERSION,
} from './canvas_templates.js';
import {
  encodePortableCanvas,
  portableFilename,
  PORTABLE_MIME,
  serializePortableCanvas,
} from './canvas_portable.js';
import {
  encryptPortableCanvas,
  generateRecoveryKey,
  prepareAnyPortableImport,
  protectedFilename,
  PROTECTED_MIME,
  rewrapProtectedCanvas,
  serializeProtectedCanvas,
} from './canvas_protected.js';
import { CanvasDeviceKeyStore } from './canvas_device_key.js';
import {
  CanvasEnterpriseKeyStore,
  CanvasSecurityAuditLog,
} from './canvas_enterprise_key.js';
import { ArtefactStore, artefactHandle } from './artefact_store.js';
import {
  approvalConfigurationHash,
  approvalDecisionDispatchRecord,
  approvalRequestDispatchRecord,
  buildApprovalApproverPrompt,
  buildApprovalRequesterPrompt,
  findApprovalDecisionEnvelopes,
  findApprovalRequestEnvelope,
  stableApprovalDecisionId,
} from './canvas_approval.js';
import { evaluateApproval } from '../shared/canvas_approval_contract.js';
import { parseTranscriptText } from './transcript_policy.js';
import { createLocalWorkbenchRequestGuard } from './local_workbench_request.js';
import {
  compileCanvasWorkflow,
  materializeWorkflowPackage,
} from './workflow_package.js';
import { computeTidyLayoutPlan } from '../shared/canvas_layout.js';

const APPROVAL_RUNTIME_COMMANDS = new Set([
  'request_approval',
  'record_approval_decision',
  'record_approval_requester_dispatch',
  'finish_approval_requester_dispatch',
  'record_approval_dispatch',
  'finish_approval_dispatch',
  'reset_approval',
]);

function errorResponse(error, res) {
  if (error instanceof CanvasStoreError) {
    return res.status(error.status).json({
      ok: false,
      error_code: error.code,
      error: error.message,
      ...error.details,
    });
  }
  return res.status(500).json({
    ok: false,
    error_code: 'canvas_internal_error',
    error: 'Canvas operation failed.',
  });
}

function deliveryHttpStatus(delivery) {
  if (delivery.status === 'accepted') return 200;
  if (delivery.status === 'pending') return 202;
  return 409;
}

export function withCurrentArtefactHandles(document, artefactStore, {
  strict = true,
} = {}) {
  return {
    ...document,
    nodes: document.nodes.map((node) => {
      if (node.type !== 'artefact' || !node.data?.artefact_id) return node;
      let record;
      try {
        record = artefactStore.read(node.data.artefact_id);
      } catch (error) {
        if (!strict) {
          return {
            ...node,
            data: {
              ...node.data,
              capabilities: ['read'],
              preview: null,
              preview_text: '',
              resource_missing: true,
            },
          };
        }
        throw new CanvasStoreError(
          'canvas_artefact_unavailable',
          'A selected artefact is unavailable.',
          error?.status === 404 ? 404 : 409,
          { artefact_id: node.data.artefact_id },
        );
      }
      const handle = artefactHandle(record, { selection: node.data.selection });
      return {
        ...node,
        data: {
          ...node.data,
          artefact_type: handle.type,
          provider_id: handle.provider_id,
          artefact_revision: handle.revision,
          access: handle.access,
          capabilities: handle.capabilities,
          source_artefact_ids: handle.source_artefact_ids,
          preview: handle.preview || null,
          preview_text: handle.preview?.text || '',
          resource_missing: false,
        },
      };
    }),
  };
}

export function createCanvasRouter({
  accessGrantService = null,
  artefactStore = new ArtefactStore(),
  auditLog = new CanvasSecurityAuditLog(),
  blueboxService = null,
  debugLog,
  deleteHalRules = null,
  disableHalRule = null,
  listHalRules = null,
  retargetHalRule = null,
  deliverSessionMessage,
  deliveryTimeoutMs = 60_000,
  deviceKeyStore = new CanvasDeviceKeyStore(),
  enterpriseKeyStore = new CanvasEnterpriseKeyStore(),
  getAgentMap,
  readAgentMessages,
  // The browser port installs the local-Workbench provenance guard. The Agent
  // gateway mounts the same router on its own, token-authenticated listener and
  // supplies its guard here instead; the browser mount is unaffected.
  requestGuard = null,
  store = new CanvasStore(),
  workflowPackageRoot = null,
} = {}) {
  const router = express.Router();
  const packageRoot = path.resolve(
    workflowPackageRoot
      || path.join(path.dirname(store.root || process.cwd()), 'workflow-packages'),
  );
  const deliveryTimeout = Math.max(10, Math.min(
    Number.isFinite(Number(deliveryTimeoutMs)) ? Number(deliveryTimeoutMs) : 60_000,
    300_000,
  ));
  const approvalMessages = readAgentMessages || ((agentId, { limit = 200 } = {}) => {
    const agent = typeof getAgentMap === 'function' ? getAgentMap().get(agentId) : null;
    if (!agent?.transcriptPath || !fs.existsSync(agent.transcriptPath)) return [];
    return parseTranscriptText(fs.readFileSync(agent.transcriptPath, 'utf8')).slice(-limit);
  });
  async function submitPrivateSessionMessage(agentId, text, {
    idempotencyKey, originatedAt, sourceMessageId, signal,
  } = {}) {
    if (typeof deliverSessionMessage !== 'function') {
      throw new CanvasStoreError(
        'canvas_session_delivery_unavailable',
        'Canonical Session delivery is unavailable.',
        503,
      );
    }
    return deliverSessionMessage(agentId, text, {
      idempotencyKey,
      originatedAt,
      sourceMessageId,
      privateContent: true,
      deliverToTelegram: false,
      signal,
    });
  }

  function decorateDocument(document, { strictArtefacts = false } = {}) {
    const withBlueboxes = blueboxService?.decorateDocument?.(document) || document;
    return withCurrentArtefactHandles(withBlueboxes, artefactStore, {
      strict: strictArtefacts,
    });
  }

  function approvalNode(document, nodeId) {
    const node = document.nodes.find((candidate) => candidate.id === nodeId);
    if (!node) {
      throw new CanvasStoreError('canvas_not_found', 'approval node not found', 404);
    }
    if (node.type !== 'approval') {
      throw new CanvasStoreError('canvas_approval_invalid', 'node is not an approval gate');
    }
    return node;
  }

  function expectedApprovalRevision(req, document) {
    const expected = Number(req.body?.expected_revision);
    if (!Number.isSafeInteger(expected) || expected < 0) {
      throw new CanvasStoreError('canvas_invalid', 'expected_revision is invalid');
    }
    if (expected !== document.revision) {
      throw new CanvasStoreError('canvas_revision_conflict', 'canvas revision has changed', 409, {
        actual_revision: document.revision,
      });
    }
    return expected;
  }

  function approvalAgent(agentId) {
    const agent = typeof getAgentMap === 'function' ? getAgentMap().get(agentId) : null;
    if (!agent || agent.isActive === false) {
      throw new CanvasStoreError(
        'canvas_agent_unavailable',
        'The configured approval agent is unavailable.',
        409,
        { agent_id: agentId },
      );
    }
    return agent;
  }

  async function sendApprovalPrompt(agentId, text, conversationId) {
    const originatedAt = new Date().toISOString();
    const controller = new AbortController();
    let timeoutHandle;
    try {
      const response = await Promise.race([
        submitPrivateSessionMessage(agentId, text, {
          idempotencyKey: conversationId,
          originatedAt,
          sourceMessageId: conversationId,
          signal: controller.signal,
        }).then((result) => {
          if (!result?.ok) {
            const knownRejection = Number(result?.status) < 500;
            throw new CanvasStoreError(
              knownRejection ? 'canvas_approval_dispatch_failed' : 'canvas_approval_dispatch_unknown',
              knownRejection
                ? 'The approval agent did not accept the request.'
                : 'Approval dispatch status is unknown. It will not be retried automatically.',
              502,
              { upstream_status: Number(result?.status) || null },
            );
          }
          return result;
        }),
        new Promise((_resolve, reject) => {
          timeoutHandle = globalThis.setTimeout(() => {
            controller.abort();
            const timeoutError = new Error('Approval dispatch timed out');
            timeoutError.name = 'AbortError';
            reject(timeoutError);
          }, deliveryTimeout);
        }),
      ]);
      if (!response.ok) {
        throw new CanvasStoreError(
          'canvas_approval_dispatch_failed',
          'The approval agent did not accept the request.',
          502,
          { upstream_status: response.status },
        );
      }
      return response;
    } catch (error) {
      if (error instanceof CanvasStoreError) throw error;
      throw new CanvasStoreError(
        'canvas_approval_dispatch_unknown',
        'Approval dispatch status is unknown. It will not be retried automatically.',
        502,
      );
    } finally {
      if (timeoutHandle) globalThis.clearTimeout(timeoutHandle);
    }
  }

  function messagesAfter(messages, dispatchedAt) {
    const boundary = Date.parse(dispatchedAt);
    if (!Number.isFinite(boundary)) return [];
    return (messages || []).filter((message) => {
      const timestamp = Date.parse(message?.timestamp);
      return Number.isFinite(timestamp) && timestamp >= boundary;
    });
  }

  function stableApprovalRequestId(message, node) {
    const seed = `${message?.message_ref || ''}\u0000${message?.timestamp || ''}\u0000${node.id}`;
    return `approval-request-${crypto.createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 32)}`;
  }

  function finishApprovalRequesterDispatch(canvasId, document, nodeId, record, {
    status,
    upstreamStatus,
  }) {
    return store.apply(canvasId, {
      request_id: `approval-requester-finish-${crypto.randomUUID()}`,
      expected_revision: document.revision,
      command: {
        type: 'finish_approval_requester_dispatch',
        payload: {
          node_id: nodeId,
          ...record,
          status,
          upstream_status: upstreamStatus,
        },
      },
    });
  }

  function finishApprovalApproverDispatch(canvasId, document, nodeId, record, {
    status,
    upstreamStatus,
  }) {
    return store.apply(canvasId, {
      request_id: `approval-review-finish-${crypto.randomUUID()}`,
      expected_revision: document.revision,
      command: {
        type: 'finish_approval_dispatch',
        payload: {
          node_id: nodeId,
          dispatch_id: record.dispatch_id,
          status,
          upstream_status: upstreamStatus,
        },
      },
    });
  }

  router.use((typeof requestGuard === 'function' ? requestGuard : createLocalWorkbenchRequestGuard)({
    // F70: import requests may carry a Base64-protected container of a legal
    // maximum document, so the body cap covers that expansion.
    maximumBodyBytes: CANVAS_LIMITS.portableImportBytes,
    surface: 'canvas',
  }));

  router.get('/selection/recent', (_req, res) => {
    try {
      return res.json({ ok: true, canvas_id: store.recentSelection() });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.put('/selection/recent', (req, res) => {
    try {
      return res.json({ ok: true, canvas_id: store.rememberSelection(req.body?.canvas_id) });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.get('/', (_req, res) => {
    try {
      return res.json({ ok: true, canvases: store.list() });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.post('/', (req, res) => {
    try {
      const document = store.create({ id: req.body?.id, title: req.body?.title });
      debugLog?.record('canvas.created', {
        canvas_id: document.id,
        revision: document.revision,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(201).json({ ok: true, document });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  /** Phase I5 — list modular intent templates (no document bodies). */
  router.get('/templates', (_req, res) => {
    try {
      return res.json({
        ok: true,
        catalogue_version: TEMPLATE_CATALOGUE_VERSION,
        templates: listCanvasTemplates(),
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  /**
   * Phase I5 — create a new L0 canvas from a template.
   * Templates never carry runtime state; createCopy persists a fresh document.
   */
  router.post('/from-template', (req, res) => {
    try {
      const templateId = String(req.body?.template_id || req.body?.templateId || '').trim();
      const skeleton = buildDocumentFromTemplate(templateId, {
        title: req.body?.title,
      });
      const document = store.createCopy(skeleton, { title: skeleton.title });
      debugLog?.record('canvas.template.created', {
        canvas_id: document.id,
        template_id: templateId,
        node_count: document.nodes.length,
        edge_count: document.edges.length,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(201).json({
        ok: true,
        template_id: templateId,
        document: decorateDocument(document),
      });
    } catch (error) {
      debugLog?.record('canvas.template.failed', {
        template_id: String(req.body?.template_id || '').slice(0, 80),
        error_code: error?.code || 'canvas_internal_error',
      }, { severity: 'warning', correlationId: req.hashiCorrelationId });
      return errorResponse(error, res);
    }
  });

  async function applyWithHalRemovals(canvasId, removedBindings, commit) {
    const lease = store.beginCanvasWrite(canvasId);
    const removedRuleIds = [];
    const receipt = () => ({
      hal_rules_deleted: removedRuleIds.length,
      hal_deleted_rule_ids: removedRuleIds,
    });
    try {
      if (deleteHalRules) {
        const linked = removedBindings();
        try {
          // HAL DELETE also confirms an already-absent rule with 404. Every
          // retry checks the live rule, even if its ID was recreated.
          for (const node of linked) {
            await deleteHalRules(canvasId, [node]);
            removedRuleIds.push(node.data.hal_rule_id);
          }
        } catch (error) {
          throw new CanvasStoreError(
            error?.message === 'hal_hashi_unavailable'
              ? 'hal_hashi_unavailable' : 'hal_rule_delete_failed',
            removedRuleIds.length
              ? 'The Canvas was kept. Some automation rules were removed. Retry this edit to finish.'
              : 'The Canvas was kept because a linked automation rule could not be removed. Retry this edit.',
            error?.status >= 400 ? error.status : 502,
            { ...receipt(), hal_error_code: error?.message || undefined, retry_safe: true },
          );
        }
      }
      try {
        return lease.commit(commit);
      } catch (error) {
        if (!removedRuleIds.length) throw error;
        let retrySafe = false;
        try {
          removedBindings();
          retrySafe = true;
        } catch {
          // The original request now needs to be refreshed.
        }
        throw new CanvasStoreError(
          error instanceof CanvasStoreError ? error.code : 'canvas_apply_failed',
          retrySafe
            ? 'The Canvas could not be saved. Its automation rules were removed. Retry this edit to finish.'
            : 'The Canvas could not be saved. Its automation rules were removed. Reload before trying again.',
          error?.status || 500,
          { ...error?.details, ...receipt(), retry_safe: retrySafe },
        );
      }
    } finally {
      lease.release();
    }
  }

  function portableImportContext() {
    const agentMap = typeof getAgentMap === 'function' ? getAgentMap() : null;
    return {
      artefactExists: (artefactId) => {
        try {
          artefactStore.read(artefactId);
          return true;
        } catch {
          return false;
        }
      },
      agentExists: (agentId) => {
        if (!agentMap) return true;
        return agentMap.has(agentId);
      },
    };
  }

  // Phase A/B: portable public import (must be registered before /:canvasId).
  // preview=true → detect/validate/annotate only; mode=create|replace materialises.
  router.post('/import', async (req, res) => {
    try {
      const source = req.body?.portable ?? req.body?.document ?? req.body;
      const previewOnly = req.body?.preview === true || req.body?.mode === 'preview';
      const mode = previewOnly ? 'preview' : String(req.body?.mode || 'create');
      if (!['create', 'replace', 'preview'].includes(mode)) {
        throw new CanvasStoreError('canvas_invalid', 'import mode must be create or replace');
      }

      const prepared = prepareAnyPortableImport(source, {
        ...portableImportContext(),
        deviceKeyStore,
        enterpriseKeyStore,
        recoveryKey: req.body?.recovery_key,
        titleOverride: req.body?.title,
      });
      const titleConflicts = store.titlesMatching(prepared.summary.title, {
        excludeId: mode === 'replace' ? req.body?.target_canvas_id : undefined,
      }).map((item) => ({ id: item.id, title: item.title, revision: item.revision }));
      const formatLabel = prepared.protected ? 'protected' : 'public_json';

      if (previewOnly || mode === 'preview') {
        debugLog?.record('canvas.portable.import_preview', {
          source_id: prepared.summary.source_id,
          node_count: prepared.summary.node_count,
          edge_count: prepared.summary.edge_count,
          warning_count: prepared.warnings.length,
          title_conflict_count: titleConflicts.length,
          format: formatLabel,
          unlocked_by: prepared.unlocked_by || null,
        }, { correlationId: req.hashiCorrelationId });
        return res.json({
          ok: true,
          preview: true,
          format: formatLabel,
          protected: Boolean(prepared.protected),
          unlocked_by: prepared.unlocked_by || null,
          summary: prepared.summary,
          warnings: prepared.warnings,
          title_conflicts: titleConflicts,
        });
      }

      if (mode === 'replace') {
        const targetId = req.body?.target_canvas_id;
        if (!targetId) {
          throw new CanvasStoreError('canvas_invalid', 'target_canvas_id is required for replace');
        }
        const replacement = {
          expected_revision: req.body?.expected_revision,
          title: prepared.summary.title,
        };
        const document = await applyWithHalRemovals(targetId, () => {
          const preview = store.preflightReplacement(targetId, prepared.document, replacement);
          const remaining = new Set(preview.document.nodes.map(canvasHalBindingKey));
          return preview.previousDocument.nodes.filter((node) => {
            const binding = canvasHalBindingKey(node);
            return binding && !remaining.has(binding);
          });
        }, () => store.replaceDocument(targetId, prepared.document, replacement));
        debugLog?.record('canvas.portable.imported', {
          canvas_id: document.id,
          source_id: prepared.summary.source_id,
          node_count: document.nodes.length,
          edge_count: document.edges.length,
          warning_count: prepared.warnings.length,
          title_conflict_count: titleConflicts.length,
          mode: 'replace',
          format: formatLabel,
          unlocked_by: prepared.unlocked_by || null,
        }, { correlationId: req.hashiCorrelationId });
        return res.json({
          ok: true,
          mode: 'replace',
          document: decorateDocument(document),
          warnings: prepared.warnings,
          summary: { ...prepared.summary, title: document.title },
          title_conflicts: titleConflicts,
          format: formatLabel,
          protected: Boolean(prepared.protected),
          unlocked_by: prepared.unlocked_by || null,
        });
      }

      const document = store.createCopy(prepared.document, { title: prepared.summary.title });
      debugLog?.record('canvas.portable.imported', {
        canvas_id: document.id,
        source_id: prepared.summary.source_id,
        node_count: document.nodes.length,
        edge_count: document.edges.length,
        warning_count: prepared.warnings.length,
        title_conflict_count: titleConflicts.length,
        mode: 'create',
        format: formatLabel,
        unlocked_by: prepared.unlocked_by || null,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(201).json({
        ok: true,
        mode: 'create',
        document: decorateDocument(document),
        warnings: prepared.warnings,
        summary: { ...prepared.summary, title: document.title },
        title_conflicts: titleConflicts,
        format: formatLabel,
        protected: Boolean(prepared.protected),
        unlocked_by: prepared.unlocked_by || null,
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  // Phase D: enterprise enrollment / status (before /:canvasId).
  router.get('/enterprise', (_req, res) => {
    try {
      return res.json({ ok: true, enterprise: enterpriseKeyStore.status() });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.post('/enterprise/enroll', (req, res) => {
    try {
      const device = deviceKeyStore.loadOrCreate();
      const status = enterpriseKeyStore.enroll({
        org_id: req.body?.org_id,
        enterprise_secret: req.body?.enterprise_secret,
        admin_label: req.body?.admin_label,
        device_id: device.device_id,
      });
      auditLog.record('canvas.enterprise.enrolled', {
        action: 'enroll',
        org_id: status.org_id,
        device_id: device.device_id,
        actor: 'local-admin',
        result: 'ok',
      });
      debugLog?.record('canvas.enterprise.enrolled', {
        org_id: status.org_id,
        device_id: device.device_id,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(201).json({ ok: true, enterprise: status });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.post('/enterprise/unenroll', (req, res) => {
    try {
      const previous = enterpriseKeyStore.status();
      const status = enterpriseKeyStore.unenroll({ confirm: req.body?.confirm === true });
      auditLog.record('canvas.enterprise.unenrolled', {
        action: 'unenroll',
        org_id: previous.org_id,
        actor: 'local-admin',
        result: 'ok',
      });
      return res.json({ ok: true, enterprise: status });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.get('/security-audit', (req, res) => {
    try {
      const limit = Number(req.query?.limit) || 20;
      return res.json({ ok: true, events: auditLog.recent(limit) });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  // Phase D: rewrap / transfer without decrypting document to client memory twice.
  router.post('/protected/rewrap', (req, res) => {
    try {
      const source = req.body?.protected ?? req.body?.portable ?? req.body;
      const action = String(req.body?.action || '');
      const result = rewrapProtectedCanvas(source, {
        action,
        recoveryKey: req.body?.recovery_key,
        adminApproval: req.body?.admin_approval,
        keepRecoveryWrap: req.body?.keep_recovery_wrap !== false,
        deviceKeyStore,
        enterpriseKeyStore,
      });
      const device = deviceKeyStore.loadOrCreate();
      if (action === 'bind_device') {
        try { enterpriseKeyStore.authorizeDevice(device.device_id); } catch { /* optional */ }
      }
      auditLog.record('canvas.protected.rewrap', {
        action,
        canvas_export_id: result.protected.canvas_export_id,
        device_id: device.device_id,
        unlocked_by: result.unlocked_by,
        org_id: enterpriseKeyStore.status().org_id,
        actor: action === 'transfer_package' ? 'local-admin' : 'local',
        result: 'ok',
      });
      debugLog?.record('canvas.protected.rewrap', {
        action,
        canvas_export_id: result.protected.canvas_export_id,
        unlocked_by: result.unlocked_by,
        wrap_kinds: result.wrap_kinds,
      }, { correlationId: req.hashiCorrelationId });
      return res.json({
        ok: true,
        action: result.action,
        unlocked_by: result.unlocked_by,
        wrap_kinds: result.wrap_kinds,
        protected: result.protected,
        filename: protectedFilename(
          result.protected.canvas_export_id || 'canvas',
          result.protected.canvas_export_id,
        ),
        content_type: PROTECTED_MIME,
      });
    } catch (error) {
      try {
        auditLog.record('canvas.protected.rewrap', {
          action: String(req.body?.action || 'unknown'),
          result: error?.code || 'error',
          actor: 'local',
        });
      } catch { /* ignore audit failures */ }
      return errorResponse(error, res);
    }
  });

  router.get('/:canvasId', (req, res) => {
    try {
      const result = store.get(req.params.canvasId, {
        allowMissing: req.params.canvasId === 'default',
      });
      return res.json({
        ok: true,
        ...result,
        document: decorateDocument(result.document),
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  /** Compile and atomically store one immutable executable package. */
  router.post('/:canvasId/compile', (req, res) => {
    try {
      const result = store.get(req.params.canvasId);
      const expectedRevision = Number(req.body?.expected_revision);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new CanvasStoreError(
          'workflow_compile_revision_required',
          'expected_revision is required to compile an executable package.',
        );
      }
      if (expectedRevision !== result.document.revision) {
        throw new CanvasStoreError(
          'canvas_revision_conflict',
          'canvas revision has changed',
          409,
          { actual_revision: result.document.revision },
        );
      }
      const built = compileCanvasWorkflow(result.document, {
        agentMap: typeof getAgentMap === 'function' ? getAgentMap() : null,
      });
      const stored = materializeWorkflowPackage(built, packageRoot);
      debugLog?.record('canvas.workflow_package.compiled', {
        canvas_id: result.document.id,
        canvas_revision: result.document.revision,
        package_sha256: stored.package_sha256,
        reused: stored.reused,
        step_count: JSON.parse(built.files['workflow.yaml']).steps.length,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(stored.reused ? 200 : 201).json({
        ok: true,
        package_sha256: stored.package_sha256,
        reused: stored.reused,
        manifest: built.manifest,
      });
    } catch (error) {
      debugLog?.record('canvas.workflow_package.failed', {
        canvas_id: String(req.params.canvasId || '').slice(0, 64),
        error_code: error?.code || 'canvas_internal_error',
      }, { severity: 'warning', correlationId: req.hashiCorrelationId });
      return errorResponse(error, res);
    }
  });

  /**
   * Phase I4 — convert package for Nagare / Superloop / generic agent.
   * Does not start any downstream run; download or clipboard payload only.
   */
  router.post('/:canvasId/convert', (req, res) => {
    try {
      const result = store.get(req.params.canvasId);
      const contextDocument = decorateDocument(result.document);
      const built = buildConvertPackage(contextDocument, {
        target: req.body?.target || 'generic',
        scope: req.body?.scope || 'whole',
        items: req.body?.items,
        node_ids: req.body?.node_ids,
        localeHint: req.body?.locale_hint,
        operatorNote: req.body?.operator_note || req.body?.instruction || '',
        includePortable: req.body?.include_portable !== false,
      });
      const body = serializeConvertPackage(built.package);
      const clipboardText = formatConvertClipboardText(built.package);

      debugLog?.record('canvas.convert.built', {
        canvas_id: req.params.canvasId,
        target: built.target,
        scope: built.scope,
        node_count: built.node_count,
        brief_characters: built.brief_characters,
        hygiene_count: built.hygiene_count,
        include_portable: Boolean(built.package.portable),
        package_bytes: Buffer.byteLength(body, 'utf8'),
      }, { correlationId: req.hashiCorrelationId });

      if (req.body?.download === true || req.query?.download === '1') {
        res.setHeader('Content-Type', built.content_type);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${built.filename.replace(/"/g, '')}"`,
        );
        return res.status(200).send(body);
      }

      return res.json({
        ok: true,
        target: built.target,
        scope: built.scope,
        filename: built.filename,
        content_type: built.content_type,
        package: built.package,
        package_text: body,
        clipboard_text: clipboardText,
        node_count: built.node_count,
        brief_characters: built.brief_characters,
      });
    } catch (error) {
      debugLog?.record('canvas.convert.failed', {
        canvas_id: String(req.params.canvasId || '').slice(0, 64),
        error_code: error?.code || 'canvas_internal_error',
      }, { severity: 'warning', correlationId: req.hashiCorrelationId });
      return errorResponse(error, res);
    }
  });

  // Phase A/C/D: portable public (L1) or protected (L2) export.
  router.post('/:canvasId/export', (req, res) => {
    try {
      const format = String(req.body?.format || 'public_json');
      const result = store.get(req.params.canvasId);
      const portable = encodePortableCanvas(result.document, {
        localeHint: req.body?.locale_hint,
      });

      if (format === 'protected' || format === 'hashicanvas') {
        const issuedRecoveryKey = req.body?.recovery_key
          ? String(req.body.recovery_key)
          : generateRecoveryKey();
        const includeDeviceWrap = req.body?.include_device_wrap !== false;
        const enterpriseStatus = enterpriseKeyStore.status();
        // Prefer enterprise wrap when enrolled, but never fail export if KEK is unreadable.
        let includeEnterpriseWrap = req.body?.include_enterprise_wrap === true;
        if (!includeEnterpriseWrap && req.body?.include_enterprise_wrap !== false && enterpriseStatus.enrolled) {
          try {
            enterpriseKeyStore.load();
            includeEnterpriseWrap = true;
          } catch {
            includeEnterpriseWrap = false;
          }
        }
        let container;
        try {
          container = encryptPortableCanvas(portable, {
            recoveryKey: issuedRecoveryKey,
            recoveryHint: req.body?.recovery_hint,
            includeDeviceWrap,
            includeEnterpriseWrap,
            deviceKeyStore,
            enterpriseKeyStore,
          });
        } catch (error) {
          // Retry without enterprise wrap if enrollment state is inconsistent.
          if (includeEnterpriseWrap) {
            container = encryptPortableCanvas(portable, {
              recoveryKey: issuedRecoveryKey,
              recoveryHint: req.body?.recovery_hint,
              includeDeviceWrap,
              includeEnterpriseWrap: false,
              deviceKeyStore,
              enterpriseKeyStore,
            });
            includeEnterpriseWrap = false;
          } else {
            throw error;
          }
        }
        const filename = protectedFilename(portable.title, portable.id);
        const body = serializeProtectedCanvas(container);
        // Never log recovery keys or DEK material.
        debugLog?.record('canvas.portable.exported', {
          canvas_id: result.document.id,
          revision: result.document.revision,
          node_count: portable.nodes.length,
          edge_count: portable.edges.length,
          format: 'protected',
          bytes: Buffer.byteLength(body, 'utf8'),
          has_device_wrap: includeDeviceWrap,
          has_enterprise_wrap: includeEnterpriseWrap,
          has_recovery_wrap: true,
          recovery_key_provided_by_client: Boolean(req.body?.recovery_key),
        }, { correlationId: req.hashiCorrelationId });
        try {
          auditLog.record('canvas.protected.exported', {
            action: 'export',
            canvas_export_id: container.canvas_export_id,
            org_id: includeEnterpriseWrap ? enterpriseStatus.org_id : undefined,
            device_id: deviceKeyStore.loadOrCreate().device_id,
            result: 'ok',
          });
        } catch {
          // Audit must never block a successful export.
        }

        if (req.body?.download === true || req.query?.download === '1') {
          res.set('Content-Type', `${PROTECTED_MIME}; charset=utf-8`);
          res.set('Content-Disposition', `attachment; filename="${filename}"`);
          return res.status(200).send(body);
        }
        return res.json({
          ok: true,
          format: 'protected',
          filename,
          protected: container,
          content_type: PROTECTED_MIME,
          // Returned once for client display; not persisted server-side.
          recovery_key: req.body?.recovery_key ? undefined : issuedRecoveryKey,
          recovery_key_issued: !req.body?.recovery_key,
          has_enterprise_wrap: includeEnterpriseWrap,
          enterprise_org_id: includeEnterpriseWrap ? enterpriseStatus.org_id : null,
          security_boundary: {
            blocks: [
              'unofficial_clients',
              'plaintext_file_inspection',
              'extension_rename_open',
            ],
            does_not_block: [
              'authorized_process_memory',
              'authorized_ui_readback',
              'user_reexport_to_public_json',
            ],
          },
        });
      }

      if (format !== 'public_json') {
        throw new CanvasStoreError('canvas_invalid', 'Unsupported export format.');
      }
      const filename = portableFilename(portable.title, portable.id);
      const body = serializePortableCanvas(portable);
      debugLog?.record('canvas.portable.exported', {
        canvas_id: result.document.id,
        revision: result.document.revision,
        node_count: portable.nodes.length,
        edge_count: portable.edges.length,
        format: 'public_json',
        bytes: Buffer.byteLength(body, 'utf8'),
      }, { correlationId: req.hashiCorrelationId });

      if (req.body?.download === true || req.query?.download === '1') {
        res.set('Content-Type', `${PORTABLE_MIME}; charset=utf-8`);
        res.set('Content-Disposition', `attachment; filename="${filename}"`);
        return res.status(200).send(body);
      }
      return res.json({
        ok: true,
        format: 'public_json',
        filename,
        portable,
        content_type: PORTABLE_MIME,
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.post('/:canvasId/copies', (req, res) => {
    try {
      if (req.body?.document?.id !== req.params.canvasId) {
        throw new CanvasStoreError('canvas_invalid', 'copy source does not match canvas id');
      }
      const document = store.createCopy(req.body.document, { title: req.body?.title });
      debugLog?.record('canvas.copy.created', {
        canvas_id: req.params.canvasId,
        copy_id: document.id,
        node_count: document.nodes.length,
        edge_count: document.edges.length,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(201).json({ ok: true, document });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.post('/:canvasId/layout/tidy', (req, res) => {
    try {
      const current = store.get(req.params.canvasId);
      const expectedRevision = Number(req.body?.expected_revision);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new CanvasStoreError('canvas_invalid', 'expected_revision is invalid');
      }
      if (current.document.revision !== expectedRevision) {
        throw new CanvasStoreError('canvas_revision_conflict', 'canvas revision has changed', 409, {
          actual_revision: current.document.revision,
        });
      }
      const selectedIds = Array.isArray(req.body?.selected_node_ids)
        ? req.body.selected_node_ids.slice(0, CANVAS_LIMITS.nodes).map(String)
        : null;
      const rawMeasurements = req.body?.node_measurements;
      if (rawMeasurements !== undefined && !Array.isArray(rawMeasurements)) {
        throw new CanvasStoreError('canvas_invalid', 'node_measurements must be an array');
      }
      const knownNodeIds = new Set(current.document.nodes.map((node) => String(node.id)));
      const measurements = new Map();
      for (const item of (rawMeasurements || []).slice(0, CANVAS_LIMITS.nodes)) {
        const id = String(item?.id || '');
        const width = Number(item?.width);
        const height = Number(item?.height);
        if (!knownNodeIds.has(id)
          || !Number.isFinite(width) || width < 32 || width > 4_096
          || !Number.isFinite(height) || height < 24 || height > 4_096) {
          throw new CanvasStoreError('canvas_invalid', 'node measurement is invalid');
        }
        measurements.set(id, { width, height });
      }
      const planningNodes = current.document.nodes.map((node) => (
        measurements.has(String(node.id))
          ? { ...node, measured: measurements.get(String(node.id)) }
          : node
      ));
      const plan = computeTidyLayoutPlan(planningNodes, current.document.edges, {
        selectedIds,
      });
      const diagnostics = plan.diagnostics;
      const qualityRegressed = diagnostics.after.score > diagnostics.before.score;
      debugLog?.record('canvas.layout.tidy.evaluated', {
        canvas_id: req.params.canvasId,
        revision: current.document.revision,
        algorithm: diagnostics.algorithm,
        routing_model: diagnostics.routing_model,
        measured_node_count: diagnostics.measured_node_count,
        changed: plan.changed,
        quality_regressed: qualityRegressed,
        root_count: diagnostics.root_count,
        group_count: diagnostics.group_count,
        child_count: diagnostics.child_count,
        edge_count: diagnostics.edge_count,
        overlaps_before: diagnostics.before.overlaps,
        overlaps_after: diagnostics.after.overlaps,
        crossings_before: diagnostics.before.crossings,
        crossings_after: diagnostics.after.crossings,
        backtracks_before: diagnostics.before.backtracks,
        backtracks_after: diagnostics.after.backtracks,
        node_edge_intersections_before: diagnostics.before.node_edge_intersections,
        node_edge_intersections_after: diagnostics.after.node_edge_intersections,
        edge_overlaps_before: diagnostics.before.edge_overlaps,
        edge_overlaps_after: diagnostics.after.edge_overlaps,
        bends_before: diagnostics.before.bends,
        bends_after: diagnostics.after.bends,
        route_length_before: diagnostics.before.route_length,
        route_length_after: diagnostics.after.route_length,
        reversed_flow_edge_count: diagnostics.reversed_flow_edge_count,
        ignored_edges: diagnostics.after.ignored_edges,
      }, { correlationId: req.hashiCorrelationId });
      if (!plan.changed || qualityRegressed) {
        return res.json({
          ok: true,
          outcome: qualityRegressed ? 'quality_guarded' : 'unchanged',
          document: decorateDocument(current.document),
          history: current.history,
          diagnostics,
        });
      }
      const result = store.apply(req.params.canvasId, {
        request_id: req.body?.request_id,
        expected_revision: expectedRevision,
        command: {
          type: 'tidy_layout',
          payload: {
            positions: plan.positions,
            groups: plan.groups,
          },
        },
      });
      debugLog?.record('canvas.layout.tidy.applied', {
        canvas_id: req.params.canvasId,
        revision: result.document.revision,
        idempotent: result.idempotent,
        moved_node_count: plan.positions.length,
        resized_group_count: plan.groups.length,
        quality_score_before: diagnostics.before.score,
        quality_score_after: diagnostics.after.score,
      }, { correlationId: req.hashiCorrelationId });
      return res.json({
        ok: true,
        ...result,
        outcome: 'applied',
        document: decorateDocument(result.document),
        diagnostics,
      });
    } catch (error) {
      debugLog?.record('canvas.layout.tidy.failed', {
        canvas_id: String(req.params.canvasId || '').slice(0, 64),
        error_code: error?.code || 'canvas_internal_error',
        exception_type: error?.constructor?.name || 'Error',
      }, { severity: error?.status >= 500 ? 'error' : 'warning', correlationId: req.hashiCorrelationId });
      return errorResponse(error, res);
    }
  });

  router.post('/:canvasId/history/:direction', async (req, res) => {
    const direction = String(req.params.direction || '');
    try {
      if (!['undo', 'redo'].includes(direction)) {
        throw new CanvasStoreError('canvas_invalid', 'history direction is invalid');
      }
      const canvasId = req.params.canvasId;
      const request = req.body || {};
      const lease = store.beginCanvasWrite(canvasId);
      let result;
      try {
        if (disableHalRule) {
          const preview = store.previewHistory(canvasId, direction, request);
          if (!preview.idempotent) {
            const remaining = new Set(preview.document.nodes.map(canvasHalBindingKey));
            for (const node of preview.previousDocument.nodes) {
              const binding = canvasHalBindingKey(node);
              if (binding && !remaining.has(binding)) {
                try {
                  await disableHalRule(canvasId, node);
                } catch (error) {
                  throw new CanvasStoreError(
                    'hal_rule_disable_failed',
                    'The edit could not stop its automation. The Canvas is unchanged. Retry the edit.',
                    error?.status >= 400 ? error.status : 502,
                    { retry_safe: true },
                  );
                }
              }
            }
          }
        }
        result = lease.commit(() => store[direction](canvasId, request));
      } finally {
        lease.release();
      }
      debugLog?.record(`canvas.history.${direction}.applied`, {
        canvas_id: req.params.canvasId,
        revision: result.document.revision,
        command_type: result.command_type || null,
        idempotent: result.idempotent,
        undo_count: result.history.undo_count,
        redo_count: result.history.redo_count,
      }, { correlationId: req.hashiCorrelationId });
      return res.json({
        ok: true,
        ...result,
        document: decorateDocument(result.document),
      });
    } catch (error) {
      debugLog?.record(`canvas.history.${direction || 'unknown'}.failed`, {
        canvas_id: String(req.params.canvasId || '').slice(0, 64),
        error_code: error?.code || 'canvas_internal_error',
        exception_type: error?.constructor?.name || 'Error',
      }, { severity: error?.status >= 500 ? 'error' : 'warning', correlationId: req.hashiCorrelationId });
      return errorResponse(error, res);
    }
  });

  router.post('/:canvasId/commands', async (req, res) => {
    try {
      const commandType = String(req.body?.command?.type || '');
      if (APPROVAL_RUNTIME_COMMANDS.has(commandType)) {
        throw new CanvasStoreError(
          'canvas_approval_route_required',
          'Approval runtime commands must use an authenticated approval endpoint.',
          403,
        );
      }
      const canvasId = req.params.canvasId;
      const request = req.body || {};
      const lease = store.beginCanvasWrite(canvasId);
      const removedRuleIds = [];
      const routed = [];
      let result;
      try {
        const preflight = store.preflightCommand(canvasId, request);
        if (!preflight.idempotent) {
          // Every refusal HAL can predict has to happen before anything remote
          // is touched. Deleting a removed node's rule first used to leave a
          // half-applied command: the route check then rejected the edit with
          // `hal_route_in_use`, but another selected node's rule was already
          // gone. Plan the route work first; only then write to HASHI.
          let routePlan = null;
          if (retargetHalRule && commandTouchesEdges(request.command)) {
            let rules = null;
            if (listHalRules) {
              try {
                rules = await listHalRules();
              } catch {
                // Unreachable HAL is reported per-edge below, not as a blanket
                // failure of unrelated Canvas edits.
                rules = null;
              }
            }
            routePlan = planHalRouteChanges({
              document: preflight.document,
              command: request.command,
              canvasId,
              rules,
            });
            if (routePlan.refusals.length) {
              const [refusal] = routePlan.refusals;
              throw new CanvasStoreError(refusal.code, refusal.message, 409, {
                retry_safe: false,
                hal_rules_deleted: 0,
              });
            }
          }
          const removed = new Set(preflight.removed_node_ids);
          const linked = preflight.document.nodes
            .filter((node) => removed.has(node.id) && canvasHalBindingKey(node));
          if (deleteHalRules) {
            try {
              for (const node of linked) {
                await deleteHalRules(canvasId, [node]);
                removedRuleIds.push(node.data.hal_rule_id);
              }
            } catch (error) {
              throw new CanvasStoreError(
                error?.message === 'hal_hashi_unavailable'
                  ? 'hal_hashi_unavailable' : 'hal_rule_delete_failed',
                removedRuleIds.length
                  ? 'The Canvas was kept. Some automation rules were removed. Retry this edit to finish.'
                  : 'The Canvas was kept because a linked automation rule could not be removed. Retry this edit.',
                error?.status >= 400 ? error.status : 502,
                {
                  hal_rules_deleted: removedRuleIds.length,
                  hal_deleted_rule_ids: removedRuleIds,
                  hal_error_code: error?.message || undefined,
                  retry_safe: true,
                },
              );
            }
          }
          // A `sent_to` connection from a HAL node to an Agent node *is* the
          // rule's route. Saving it must move the rule on HASHI, and removing
          // the last route of a running rule must be refused: either way the
          // board never shows a path HAL does not follow.
          if (routePlan) {
            for (const item of routePlan.retargets) {
              try {
                const applied = await retargetHalRule(item);
                routed.push({
                  rule_id: item.rule_id,
                  edge_id: item.edge_id,
                  enabled: Boolean(applied?.enabled),
                  // A verify item changed nothing: the destination was already
                  // this Agent. Its `enabled` value is a read-back, never an
                  // assumption that an earlier failed edit was restored.
                  ...(item.kind === 'verify' || applied?.changed === false ? { unchanged: true } : {}),
                  warning: applied?.warning || '',
                });
              } catch (error) {
                // A HAL write may have landed even though the call failed. The
                // proxy reports what it read back; never claim the old route
                // still runs when HAL already moved and stopped.
                const state = error?.halRouteState || null;
                const failure = halRouteFailure({ reason: error?.message, state });
                throw new CanvasStoreError(
                  failure.code,
                  failure.message,
                  error?.status >= 400 ? error.status : 502,
                  {
                    hal_rules_deleted: removedRuleIds.length,
                    hal_routes: routed,
                    ...(state ? { hal_route_state: state } : {}),
                    retry_safe: failure.retrySafe,
                  },
                );
              }
            }
          }
        }
        result = lease.commit(() => store.apply(canvasId, request));
      } finally {
        lease.release();
      }
      const document = decorateDocument(result.document);
      debugLog?.record('canvas.command.applied', {
        canvas_id: req.params.canvasId,
        command_type: String(req.body?.command?.type || '').slice(0, 80),
        idempotent: result.idempotent,
        node_count: result.document.nodes.length,
        edge_count: result.document.edges.length,
        revision: result.document.revision,
        hal_routes_changed: routed.length,
      }, { correlationId: req.hashiCorrelationId });
      // A saved connection whose rule is stopped is a real state, not a
      // success to keep quiet about: say it, so a retry never reads as if the
      // automation had been restored.
      const routeWarnings = routed.some((entry) => entry.unchanged && !entry.enabled)
        ? ['hal_route_still_stopped']
        : [];
      return res.json({
        ok: true,
        ...result,
        document,
        ...(removedRuleIds.length ? {
          hal_rules_deleted: removedRuleIds.length,
          hal_deleted_rule_ids: removedRuleIds,
        } : {}),
        ...(routed.length ? { hal_routes: routed } : {}),
        ...(routeWarnings.length ? { hal_route_warnings: routeWarnings } : {}),
      });
    } catch (error) {
      debugLog?.record('canvas.command.failed', {
        canvas_id: String(req.params.canvasId || '').slice(0, 64),
        command_type: String(req.body?.command?.type || '').slice(0, 80),
        error_code: error?.code || 'canvas_internal_error',
        exception_type: error?.constructor?.name || 'Error',
      }, { severity: error?.status >= 500 ? 'error' : 'warning', correlationId: req.hashiCorrelationId });
      return errorResponse(error, res);
    }
  });

  /**
   * Approval Gate — open a decision-ready request written by the local operator.
   * Agent-authored requests use the requester dispatch + sync flow below.
   */
  router.post('/:canvasId/approvals/:nodeId/request', (req, res) => {
    try {
      const current = store.get(req.params.canvasId).document;
      const node = approvalNode(current, req.params.nodeId);
      const expectedRevision = expectedApprovalRevision(req, current);
      const result = store.apply(req.params.canvasId, {
        request_id: String(req.body?.request_id || `approval-open-${crypto.randomUUID()}`).slice(0, 160),
        expected_revision: expectedRevision,
        command: {
          type: 'request_approval',
          payload: {
            node_id: node.id,
            approval_request_id: req.body?.approval_request_id,
            question: req.body?.question || node.data.approval_question,
            summary: req.body?.summary,
            proposed_action: req.body?.proposed_action,
            risk_summary: req.body?.risk_summary,
            evidence_node_ids: req.body?.evidence_node_ids || [],
            requested_by: {
              principal_type: 'human',
              principal_id: 'local-owner',
              role: 'owner',
            },
          },
        },
      });
      debugLog?.record('canvas.approval.requested', {
        canvas_id: req.params.canvasId,
        node_id: node.id,
        requester_type: 'human',
        revision: result.document.revision,
      }, { correlationId: req.hashiCorrelationId });
      return res.json({
        ok: true,
        document: decorateDocument(result.document),
        history: result.history,
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  /**
   * Ask a configured agent to prepare the approval request. The dispatch record is
   * persisted before the network call so an ambiguous timeout can never auto-retry.
   */
  router.post('/:canvasId/approvals/:nodeId/requester/dispatch', async (req, res) => {
    try {
      const current = store.get(req.params.canvasId).document;
      const node = approvalNode(current, req.params.nodeId);
      const expectedRevision = expectedApprovalRevision(req, current);
      const agentId = String(node.data.requester_agent_id || '').trim();
      if (!agentId) {
        throw new CanvasStoreError(
          'canvas_approval_requester_missing',
          'Configure a requester agent before dispatching.',
        );
      }
      approvalAgent(agentId);
      const existing = node.data.approval_requester_dispatch;
      if (
        existing?.agent_id === agentId
        && existing?.configuration_hash === approvalConfigurationHash(node)
        && existing?.status !== 'failed'
      ) {
        const existingResult = store.get(req.params.canvasId);
        return res.json({
          ok: true,
          idempotent: true,
          document: decorateDocument(existingResult.document),
          history: existingResult.history,
        });
      }

      const record = approvalRequestDispatchRecord(node, agentId, new Date().toISOString());
      const applied = store.apply(req.params.canvasId, {
        request_id: String(
          req.body?.request_id || `approval-requester-dispatch-${crypto.randomUUID()}`,
        ).slice(0, 160),
        expected_revision: expectedRevision,
        command: {
          type: 'record_approval_requester_dispatch',
          payload: { node_id: node.id, ...record },
        },
      });
      const dispatchedNode = approvalNode(applied.document, node.id);
      let finished;
      try {
        const response = await sendApprovalPrompt(
          agentId,
          buildApprovalRequesterPrompt(applied.document, dispatchedNode),
          `workbench:approval:${req.params.canvasId}:${node.id}:requester`,
        );
        finished = finishApprovalRequesterDispatch(
          req.params.canvasId,
          applied.document,
          node.id,
          record,
          { status: 'accepted', upstreamStatus: response.status },
        );
      } catch (error) {
        const status = error?.code === 'canvas_approval_dispatch_unknown' ? 'unknown' : 'failed';
        try {
          finished = finishApprovalRequesterDispatch(
            req.params.canvasId,
            applied.document,
            node.id,
            record,
            { status, upstreamStatus: error?.details?.upstream_status },
          );
          error.details = {
            ...(error.details || {}),
            document: decorateDocument(finished.document),
            history: finished.history,
          };
        } catch (finishError) {
          debugLog?.record('canvas.approval.requester_dispatch_finish_failed', {
            canvas_id: String(req.params.canvasId || '').slice(0, 64),
            node_id: String(node.id || '').slice(0, 160),
            error_code: finishError?.code || 'canvas_internal_error',
          }, { severity: 'error', correlationId: req.hashiCorrelationId });
        }
        throw error;
      }
      debugLog?.record('canvas.approval.requester_dispatched', {
        canvas_id: req.params.canvasId,
        node_id: node.id,
        agent_id: agentId,
        revision: finished.document.revision,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(202).json({
        ok: true,
        document: decorateDocument(finished.document),
        history: finished.history,
      });
    } catch (error) {
      debugLog?.record('canvas.approval.requester_dispatch_failed', {
        canvas_id: String(req.params.canvasId || '').slice(0, 64),
        node_id: String(req.params.nodeId || '').slice(0, 160),
        error_code: error?.code || 'canvas_approval_dispatch_unknown',
      }, { severity: 'warning', correlationId: req.hashiCorrelationId });
      return errorResponse(error, res);
    }
  });

  /**
   * Dispatch exactly one currently-eligible agent approver slot.
   */
  router.post('/:canvasId/approvals/:nodeId/approvers/:slotId/dispatch', async (req, res) => {
    try {
      const current = store.get(req.params.canvasId).document;
      const node = approvalNode(current, req.params.nodeId);
      const expectedRevision = expectedApprovalRevision(req, current);
      const evaluation = evaluateApproval(node.data);
      const slot = evaluation.next_slots.find(
        (candidate) => candidate.slot_id === req.params.slotId,
      );
      if (!slot || slot.principal_type !== 'agent' || !slot.principal_id) {
        throw new CanvasStoreError(
          'canvas_approval_wrong_approver',
          'This agent approver is not eligible at the current stage.',
          409,
        );
      }
      approvalAgent(slot.principal_id);
      const request = node.data.approval_request;
      const existing = (node.data.approval_dispatches || []).find((record) => (
        record.request_id === request?.request_id
        && record.request_revision === request?.revision
        && record.proposal_hash === request?.proposal_hash
        && record.approver_slot_id === slot.slot_id
      ));
      if (existing && existing.status !== 'failed') {
        const existingResult = store.get(req.params.canvasId);
        return res.json({
          ok: true,
          idempotent: true,
          document: decorateDocument(existingResult.document),
          history: existingResult.history,
        });
      }

      const record = approvalDecisionDispatchRecord(node, slot, new Date().toISOString());
      const applied = store.apply(req.params.canvasId, {
        request_id: String(
          req.body?.request_id || `approval-review-dispatch-${crypto.randomUUID()}`,
        ).slice(0, 160),
        expected_revision: expectedRevision,
        command: {
          type: 'record_approval_dispatch',
          payload: { node_id: node.id, ...record },
        },
      });
      const dispatchedNode = approvalNode(applied.document, node.id);
      let finished;
      try {
        const response = await sendApprovalPrompt(
          slot.principal_id,
          buildApprovalApproverPrompt(applied.document, dispatchedNode, slot),
          `workbench:approval:${req.params.canvasId}:${node.id}:${slot.slot_id}`,
        );
        finished = finishApprovalApproverDispatch(
          req.params.canvasId,
          applied.document,
          node.id,
          record,
          { status: 'accepted', upstreamStatus: response.status },
        );
      } catch (error) {
        const status = error?.code === 'canvas_approval_dispatch_unknown' ? 'unknown' : 'failed';
        try {
          finished = finishApprovalApproverDispatch(
            req.params.canvasId,
            applied.document,
            node.id,
            record,
            { status, upstreamStatus: error?.details?.upstream_status },
          );
          error.details = {
            ...(error.details || {}),
            document: decorateDocument(finished.document),
            history: finished.history,
          };
        } catch (finishError) {
          debugLog?.record('canvas.approval.approver_dispatch_finish_failed', {
            canvas_id: String(req.params.canvasId || '').slice(0, 64),
            node_id: String(node.id || '').slice(0, 160),
            error_code: finishError?.code || 'canvas_internal_error',
          }, { severity: 'error', correlationId: req.hashiCorrelationId });
        }
        throw error;
      }
      debugLog?.record('canvas.approval.approver_dispatched', {
        canvas_id: req.params.canvasId,
        node_id: node.id,
        slot_id: slot.slot_id,
        agent_id: slot.principal_id,
        revision: finished.document.revision,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(202).json({
        ok: true,
        document: decorateDocument(finished.document),
        history: finished.history,
      });
    } catch (error) {
      debugLog?.record('canvas.approval.approver_dispatch_failed', {
        canvas_id: String(req.params.canvasId || '').slice(0, 64),
        node_id: String(req.params.nodeId || '').slice(0, 160),
        slot_id: String(req.params.slotId || '').slice(0, 160),
        error_code: error?.code || 'canvas_approval_dispatch_unknown',
      }, { severity: 'warning', correlationId: req.hashiCorrelationId });
      return errorResponse(error, res);
    }
  });

  /**
   * Record a local human decision. Only the local-owner principal is currently
   * authenticated by the local-only Workbench boundary.
   */
  router.post('/:canvasId/approvals/:nodeId/decision', (req, res) => {
    try {
      const current = store.get(req.params.canvasId).document;
      const node = approvalNode(current, req.params.nodeId);
      const expectedRevision = expectedApprovalRevision(req, current);
      const outcome = String(req.body?.outcome || '');
      const rationale = String(req.body?.rationale || '');
      if (outcome === 'approve' && req.body?.confirmed !== true) {
        throw new CanvasStoreError(
          'canvas_approval_confirmation_required',
          'Explicit human confirmation is required to approve.',
        );
      }
      if (['changes_requested', 'reject'].includes(outcome) && !rationale.trim()) {
        throw new CanvasStoreError(
          'canvas_approval_rationale_required',
          'A rationale is required for this decision.',
        );
      }
      const request = node.data.approval_request;
      const evaluation = evaluateApproval(node.data);
      const slot = evaluation.next_slots.find((candidate) => (
        candidate.principal_type === 'human'
        && candidate.principal_id === 'local-owner'
        && (!req.body?.approver_slot_id || candidate.slot_id === req.body.approver_slot_id)
      ));
      if (!request || !slot) {
        throw new CanvasStoreError(
          'canvas_approval_wrong_approver',
          'A local human decision is not eligible at the current stage.',
          409,
        );
      }
      const result = store.apply(req.params.canvasId, {
        request_id: String(req.body?.request_id || `approval-human-${crypto.randomUUID()}`).slice(0, 160),
        expected_revision: expectedRevision,
        command: {
          type: 'record_approval_decision',
          payload: {
            node_id: node.id,
            decision_id: req.body?.decision_id,
            request_revision: request.revision,
            proposal_hash: request.proposal_hash,
            approver_slot_id: slot.slot_id,
            principal: {
              principal_type: 'human',
              principal_id: 'local-owner',
              role: 'owner',
            },
            outcome,
            rationale,
            findings: req.body?.findings || [],
            evidence_node_ids: req.body?.evidence_node_ids || request.evidence_node_ids,
          },
        },
      });
      const updatedNode = approvalNode(result.document, node.id);
      debugLog?.record('canvas.approval.human_decided', {
        canvas_id: req.params.canvasId,
        node_id: node.id,
        slot_id: slot.slot_id,
        outcome: String(req.body?.outcome || '').slice(0, 40),
        approval_status: evaluateApproval(updatedNode.data).status,
        revision: result.document.revision,
      }, { correlationId: req.hashiCorrelationId });
      return res.json({
        ok: true,
        document: decorateDocument(result.document),
        history: result.history,
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.post('/:canvasId/approvals/:nodeId/reset', (req, res) => {
    try {
      const current = store.get(req.params.canvasId).document;
      const node = approvalNode(current, req.params.nodeId);
      const expectedRevision = expectedApprovalRevision(req, current);
      const result = store.apply(req.params.canvasId, {
        request_id: String(req.body?.request_id || `approval-reset-${crypto.randomUUID()}`).slice(0, 160),
        expected_revision: expectedRevision,
        command: { type: 'reset_approval', payload: { node_id: node.id } },
      });
      debugLog?.record('canvas.approval.reset', {
        canvas_id: req.params.canvasId,
        node_id: node.id,
        revision: result.document.revision,
      }, { correlationId: req.hashiCorrelationId });
      return res.json({
        ok: true,
        document: decorateDocument(result.document),
        history: result.history,
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  /**
   * Reconcile structured requester/approver envelopes from authenticated agent
   * transcripts. The transcript owner supplies identity; envelope text never does.
   */
  router.post('/:canvasId/approvals/:nodeId/sync', async (req, res) => {
    try {
      let document = store.get(req.params.canvasId).document;
      let node = approvalNode(document, req.params.nodeId);
      expectedApprovalRevision(req, document);
      let changed = false;

      const requesterDispatch = node.data.approval_requester_dispatch;
      if (
        !node.data.approval_request
        && requesterDispatch
        && requesterDispatch.status !== 'failed'
      ) {
        const agent = approvalAgent(requesterDispatch.agent_id);
        const transcript = await Promise.resolve(approvalMessages(agent.id, { limit: 200 }));
        const messages = messagesAfter(transcript?.messages || transcript, requesterDispatch.dispatched_at);
        const envelope = findApprovalRequestEnvelope(messages, node);
        if (envelope) {
          const payload = envelope.payload;
          const result = store.apply(req.params.canvasId, {
            request_id: stableApprovalRequestId(envelope.message, node),
            expected_revision: document.revision,
            command: {
              type: 'request_approval',
              payload: {
                node_id: node.id,
                approval_request_id: stableApprovalRequestId(envelope.message, node),
                question: node.data.approval_question,
                summary: payload.summary,
                proposed_action: payload.proposed_action,
                risk_summary: payload.risk_summary,
                evidence_node_ids: payload.evidence_node_ids || [],
                requested_at: envelope.message.timestamp,
                requested_by: {
                  principal_type: 'agent',
                  principal_id: agent.id,
                  role: 'requester',
                  backend: agent.activeBackend || agent.active_backend || agent.engine,
                  model: agent.model,
                  session_id: envelope.message.message_ref,
                },
              },
            },
          });
          document = result.document;
          node = approvalNode(document, node.id);
          changed = true;
        }
      }

      // One recorded envelope per pass through the loop; reevaluate eligibility
      // after each append so sequence/any/quorum policies cannot be bypassed.
      for (let attempts = 0; attempts < 16; attempts += 1) {
        const evaluation = evaluateApproval(node.data);
        const candidateSlots = evaluation.next_slots.filter(
          (slot) => slot.principal_type === 'agent' && slot.principal_id,
        );
        let recorded = false;
        for (const slot of candidateSlots) {
          const request = node.data.approval_request;
          const dispatch = (node.data.approval_dispatches || []).find((record) => (
            record.request_id === request?.request_id
            && record.request_revision === request?.revision
            && record.proposal_hash === request?.proposal_hash
            && record.approver_slot_id === slot.slot_id
            && record.agent_id === slot.principal_id
            && record.status !== 'failed'
          ));
          if (!dispatch) continue;
          const agent = approvalAgent(slot.principal_id);
          const transcript = await Promise.resolve(approvalMessages(agent.id, { limit: 200 }));
          const messages = messagesAfter(transcript?.messages || transcript, dispatch.dispatched_at);
          const envelope = findApprovalDecisionEnvelopes(messages, node, slot).at(-1);
          if (!envelope) continue;
          const payload = envelope.payload;
          const result = store.apply(req.params.canvasId, {
            request_id: stableApprovalDecisionId(envelope.message, node, slot),
            expected_revision: document.revision,
            command: {
              type: 'record_approval_decision',
              payload: {
                node_id: node.id,
                decision_id: stableApprovalDecisionId(envelope.message, node, slot),
                request_revision: request.revision,
                proposal_hash: request.proposal_hash,
                approver_slot_id: slot.slot_id,
                principal: {
                  principal_type: 'agent',
                  principal_id: agent.id,
                  role: slot.role || 'reviewer',
                  backend: agent.activeBackend || agent.active_backend || agent.engine,
                  model: agent.model,
                  session_id: envelope.message.message_ref,
                },
                outcome: payload.outcome,
                rationale: payload.rationale || '',
                findings: payload.findings || [],
                evidence_node_ids: payload.evidence_node_ids || [],
                confidence: payload.confidence,
                decided_at: envelope.message.timestamp,
              },
            },
          });
          document = result.document;
          node = approvalNode(document, node.id);
          changed = true;
          recorded = true;
          break;
        }
        if (!recorded) break;
      }

      debugLog?.record('canvas.approval.synced', {
        canvas_id: req.params.canvasId,
        node_id: node.id,
        changed,
        approval_status: evaluateApproval(node.data).status,
        revision: document.revision,
      }, { correlationId: req.hashiCorrelationId });
      return res.json({
        ok: true,
        changed,
        document: decorateDocument(document),
        history: store.get(req.params.canvasId).history,
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  /**
   * Phase I3 — prepare polish instruction (template stays server-side / modular).
   * Client then uses existing /send with this instruction + selection.
   */
  router.post('/:canvasId/polish/prepare', (req, res) => {
    try {
      const { document } = store.get(req.params.canvasId);
      const resolved = resolvePolishSelection(document, req.body || {});
      const operatorNote = String(req.body?.instruction || req.body?.note || '').trim();
      const instruction = buildPolishInstruction({
        scope: resolved.scope,
        operatorNote,
      });
      debugLog?.record('canvas.polish.prepared', {
        canvas_id: req.params.canvasId,
        scope: resolved.scope,
        node_count: resolved.items.length,
        has_operator_note: Boolean(operatorNote),
      }, { correlationId: req.hashiCorrelationId });
      return res.json({
        ok: true,
        scope: resolved.scope,
        items: resolved.items,
        node_ids: resolved.items.map((item) => item.node_id),
        instruction,
        node_count: resolved.items.length,
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  /**
   * Parse agent reply into a proposal and dry-run against the current document.
   * Never mutates storage.
   */
  router.post('/:canvasId/polish/parse', (req, res) => {
    try {
      const { document } = store.get(req.params.canvasId);
      const proposal = parsePolishProposal(req.body?.text || req.body?.proposal_text || '');
      debugLog?.record('canvas.polish.parsed', {
        canvas_id: req.params.canvasId,
        kind: proposal.kind,
        command_count: proposal.commands?.length || 0,
        error_code: proposal.error_code || null,
      }, { correlationId: req.hashiCorrelationId });

      if (proposal.kind === 'unparseable') {
        return res.status(422).json({
          ok: false,
          error_code: proposal.error_code || 'canvas_polish_unparseable',
          error: proposal.error || 'Could not parse a polish proposal from the agent reply.',
          proposal,
        });
      }

      if (proposal.kind === 'natural_language') {
        return res.json({
          ok: true,
          kind: 'natural_language',
          proposal,
          preview: null,
        });
      }

      const preview = previewPolishCommands(document, proposal.commands);
      if (!preview.ok) {
        return res.status(422).json({
          ok: false,
          error_code: preview.error_code || 'canvas_polish_preview_failed',
          error: preview.error || 'Polish preview failed.',
          proposal,
          preview,
        });
      }

      return res.json({
        ok: true,
        kind: 'commands',
        proposal: {
          kind: 'commands',
          summary: proposal.summary,
          commands: preview.commands,
          raw_schema: proposal.raw_schema,
        },
        preview: {
          ok: true,
          steps: preview.steps,
          diff: preview.diff,
          document_preview: preview.document_preview,
        },
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  /**
   * Apply a validated polish command list atomically (one revision, no partial writes).
   * Never silent — client must confirm first.
   */
  router.post('/:canvasId/polish/apply', (req, res) => {
    try {
      const expectedRevision = Number(req.body?.expected_revision);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new CanvasStoreError('canvas_invalid', 'expected_revision is invalid');
      }
      const baseRequestId = String(req.body?.request_id || `polish-${crypto.randomUUID()}`).slice(0, 120);
      const current = store.get(req.params.canvasId).document;
      if (current.revision !== expectedRevision) {
        throw new CanvasStoreError('canvas_revision_conflict', 'canvas revision has changed', 409, {
          actual_revision: current.revision,
        });
      }
      const preview = previewPolishCommands(current, req.body?.commands || []);
      if (!preview.ok) {
        throw new CanvasStoreError(
          preview.error_code || 'canvas_polish_preview_failed',
          preview.error || 'Polish preview failed',
          422,
        );
      }

      const result = store.applyCommandBatch(req.params.canvasId, {
        request_id: baseRequestId,
        expected_revision: expectedRevision,
        commands: preview.commands,
      });

      debugLog?.record('canvas.polish.applied', {
        canvas_id: req.params.canvasId,
        command_count: result.applied_count,
        revision: result.document?.revision,
        request_id: baseRequestId,
        atomic: true,
        idempotent: result.idempotent,
      }, { correlationId: req.hashiCorrelationId });

      return res.json({
        ok: true,
        document: decorateDocument(result.document),
        history: result.history,
        applied_count: result.applied_count,
        atomic: true,
        idempotent: result.idempotent,
        diff: preview.diff,
        request_id: baseRequestId,
      });
    } catch (error) {
      debugLog?.record('canvas.polish.apply_failed', {
        canvas_id: String(req.params.canvasId || '').slice(0, 64),
        error_code: error?.code || 'canvas_internal_error',
      }, { severity: 'warning', correlationId: req.hashiCorrelationId });
      return errorResponse(error, res);
    }
  });

  /**
   * Pin natural-language polish advice as a read-only result node (no graph mutation beyond pin).
   */
  router.post('/:canvasId/polish/pin-advice', (req, res) => {
    try {
      const expectedRevision = Number(req.body?.expected_revision);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new CanvasStoreError('canvas_invalid', 'expected_revision is invalid');
      }
      const text = String(req.body?.natural_language || req.body?.text || '').trim();
      if (!text) {
        throw new CanvasStoreError('canvas_polish_empty', 'natural_language advice is required');
      }
      const summary = String(req.body?.summary || 'Polish advice').trim().slice(0, 240) || 'Polish advice';
      const nodeId = String(req.body?.node_id || `result-polish-${crypto.randomUUID()}`).slice(0, 160);
      const node = {
        id: nodeId,
        type: 'result',
        position: {
          x: 64 + ((store.get(req.params.canvasId).document.nodes.length % 4) * 304),
          y: 64 + (Math.floor(store.get(req.params.canvasId).document.nodes.length / 4) * 224),
        },
        data: {
          title: summary,
          text: text.slice(0, 200_000),
          source: {
            kind: 'polish_advice',
            agent_id: String(req.body?.agent_id || '').slice(0, 160),
          },
        },
      };
      const result = store.apply(req.params.canvasId, {
        request_id: String(req.body?.request_id || `polish-pin-${crypto.randomUUID()}`).slice(0, 160),
        expected_revision: expectedRevision,
        command: { type: 'create_node', payload: { node } },
      });
      debugLog?.record('canvas.polish.advice_pinned', {
        canvas_id: req.params.canvasId,
        node_id: nodeId,
        revision: result.document.revision,
      }, { correlationId: req.hashiCorrelationId });
      return res.json({
        ok: true,
        document: decorateDocument(result.document),
        history: result.history,
        node,
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.post('/:canvasId/send', async (req, res) => {
    const originatedAt = new Date().toISOString();
    let begun;
    let accessGrant = null;
    let deliveryAttempted = false;
    try {
      begun = store.beginDelivery(req.params.canvasId, req.body || {});
      if (begun.existing) {
        return res.status(deliveryHttpStatus(begun.delivery)).json({
          ok: begun.delivery.status === 'accepted',
          idempotent: true,
          delivery: begun.delivery,
        });
      }

      const agent = getAgentMap().get(begun.delivery.agent_id);
      if (!agent || agent.isActive === false || !agent.online) {
        const delivery = store.finishDelivery(req.params.canvasId, begun.delivery.request_id, {
          status: 'failed',
        });
        return res.status(409).json({
          ok: false,
          error_code: 'canvas_agent_unavailable',
          error: 'The selected agent is unavailable.',
          delivery,
        });
      }

      const instruction = String(req.body?.instruction || '').trim();
      accessGrant = accessGrantService?.issue({
        principal_type: 'agent',
        principal_id: begun.delivery.agent_id,
        canvas_id: req.params.canvasId,
        scope: begun.delivery.scope === 'whole'
          ? { kind: 'whole' }
          : { kind: 'selection', node_ids: begun.delivery.node_ids },
        operations: ['discover', 'read', 'propose', 'handoff'],
        issued_by: 'local-owner',
      }) || null;
      const contextDocument = decorateDocument(begun.document, { strictArtefacts: true });
      const brief = serializeIntentBrief(contextDocument, begun.delivery.items, {
        scope: begun.delivery.scope || req.body?.scope || 'selection',
        maximumCharacters: CANVAS_LIMITS.intentBriefCharacters,
      });
      const context = brief.text;
      const grantEnvelope = accessGrant
        ? [
          '[HASHI CANVAS ACCESS GRANT v1]',
          `Canvas ID: ${accessGrant.canvas_id}`,
          `Grant ID: ${accessGrant.grant_id}`,
          `Scope: ${accessGrant.scope.kind}`,
          `Operations: ${accessGrant.operations.join(', ')}`,
          `Expires: ${accessGrant.expires_at}`,
          'Use Minato Canvas tools; existing Canvas changes must be proposed, not applied directly.',
          '[/HASHI CANVAS ACCESS GRANT]',
        ].join('\n')
        : '';
      const text = [instruction, grantEnvelope, context].filter(Boolean).join('\n\n');
      const contextHash = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
      const payloadBytes = Buffer.byteLength(text, 'utf8');

      debugLog?.record('canvas.delivery.started', {
        canvas_id: req.params.canvasId,
        request_id: begun.delivery.request_id,
        agent_id: begun.delivery.agent_id,
        scope: brief.scope,
        node_count: begun.delivery.node_ids.length,
        hygiene_count: brief.hygiene.length,
        brief_degraded: brief.degraded,
        context_characters: text.length,
        payload_bytes: payloadBytes,
        context_hash: contextHash,
      }, { correlationId: req.hashiCorrelationId });

      let response;
      const controller = new AbortController();
      let timeoutHandle;
      try {
        deliveryAttempted = true;
        response = await Promise.race([
          submitPrivateSessionMessage(begun.delivery.agent_id, text, {
            idempotencyKey: begun.delivery.request_id,
            sourceMessageId: `canvas-delivery:${req.params.canvasId}:${begun.delivery.request_id}`,
            originatedAt,
            signal: controller.signal,
          }),
          new Promise((_resolve, reject) => {
            timeoutHandle = globalThis.setTimeout(() => {
              controller.abort();
              const timeoutError = new Error('Canvas delivery timed out');
              timeoutError.name = 'AbortError';
              reject(timeoutError);
            }, deliveryTimeout);
          }),
        ]);
      } catch (error) {
        const delivery = store.finishDelivery(req.params.canvasId, begun.delivery.request_id, {
          status: 'unknown',
          context_hash: contextHash,
          payload_bytes: payloadBytes,
        });
        debugLog?.record('canvas.delivery.unknown', {
          canvas_id: req.params.canvasId,
          request_id: begun.delivery.request_id,
          agent_id: begun.delivery.agent_id,
          exception_type: error?.constructor?.name || 'Error',
        }, { severity: 'warning', correlationId: req.hashiCorrelationId });
        return res.status(502).json({
          ok: false,
          error_code: 'canvas_delivery_unknown',
          error: 'Delivery status is unknown. It will not be retried automatically.',
          delivery,
        });
      } finally {
        if (timeoutHandle) globalThis.clearTimeout(timeoutHandle);
      }

      const accepted = response.ok;
      if (!accepted && accessGrant) {
        accessGrant = accessGrantService.revoke(accessGrant.grant_id, {
          revoked_by: 'local-owner',
        });
      }
      const delivery = store.finishDelivery(req.params.canvasId, begun.delivery.request_id, {
        status: accepted ? 'accepted' : 'failed',
        upstream_status: response.status,
        context_hash: contextHash,
        payload_bytes: payloadBytes,
      });
      debugLog?.record('canvas.delivery.completed', {
        canvas_id: req.params.canvasId,
        request_id: begun.delivery.request_id,
        agent_id: begun.delivery.agent_id,
        status: delivery.status,
        upstream_status: response.status,
      }, {
        severity: accepted ? 'info' : 'warning',
        correlationId: req.hashiCorrelationId,
      });
      return res.status(accepted ? 200 : 502).json({
        ok: accepted,
        error_code: accepted ? undefined : 'canvas_delivery_failed',
        error: accepted ? undefined : 'The agent did not accept the Canvas context.',
        delivery,
        access_grant: accessGrant,
      });
    } catch (error) {
      if (accessGrant && !deliveryAttempted) {
        try {
          accessGrantService.revoke(accessGrant.grant_id, {
            revoked_by: 'local-owner',
          });
        } catch {}
      }
      if (begun?.delivery?.status === 'pending') {
        try {
          store.finishDelivery(req.params.canvasId, begun.delivery.request_id, { status: 'failed' });
        } catch {}
      }
      return errorResponse(error, res);
    }
  });

  return router;
}
