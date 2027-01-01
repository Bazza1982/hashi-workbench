import { callEnabled, createCallProxy, createCallJsonErrorHandler, createCallAvailability } from './call_proxy.js';
import { cloudflareRayId } from '../shared/http_response_facts.js';
import { createSimpleUpgradeRouter } from './simple_upgrade_routes.js';
import { captureSimpleGatewayTarget, createFrozenSimpleRequest } from './simple_gateway.js';
import express from 'express';
import { createRemoteDesktopProxy } from './remote_desktop_proxy.js';
import { createRemoteDesktopClipboard } from './remote_desktop_clipboard.js';
import { StandaloneDesktopInstallation, StandaloneDesktopService } from './standalone_desktop.js';
import { createRemoteDesktopSettingsRouter } from './remote_desktop_settings.js';
import { attachRemoteDesktopStream } from './remote_desktop_stream.js';
import {
  agentLifecycleReached,
  agentLifecycleResponsePending,
  agentLifecycleStatus,
} from './agent_lifecycle_response.js';
import { ScopedAgentLifecycleLedger } from './agent_lifecycle_operations.js';
import {
  handleCommandUIProxy, commandConnectionKey,
} from './command_ui_proxy.js';
import { handleCommandCatalogProxy } from './command_catalog_proxy.js';
import { registerRuntimeSettingsRoutes } from './runtime_settings_proxy.js';
import { registerLiveVoiceRoutes } from './live_voice_proxy.js';
import { attachTranslateMediaWsProxy } from './translate_media_ws_proxy.js';
import { registerMediaServiceRoutes } from './media_service_proxy.js';
import { handleSpeechProxy } from './speech_proxy.js';
import { SpeechJobs, handleSpeechJob } from './speech_jobs.js';
import { SpeechReadingStore } from './speech_reading_store.js';
import { createChatProjectionReader } from './chat_projection_proxy.js';
import { legacyPreviewPath } from './conversation_preview_bridge.js';
import {
  ConversationPreviewCoordinator,
  ConversationPreviewStore,
  conversationSessionScope,
  indexesCurrentConversation,
  normalizeConversationPreviewMode,
} from './conversation_preview_index.js';
import { readColdPreviewPayload } from './conversation_preview_cold_open.js';
import { createChatSearchRouter } from './chat_search_router.js';
import {
  createDiagLogsGate, createDiagLogsRouter, defaultLogRoots, operatorLoginClient,
} from './diag_logs.js';
import { createLanLogsRouter } from './lan_logs_api.js';
import { createInstanceOperator } from './instance_operator.js';
import {
  OPERATOR_LOGIN_ENV,
  OPERATOR_LOGIN_RECOMMENDED_LENGTH,
  operatorSessionsFromEnv,
} from './operator_session.js';
import { accessJwtVerifierFromEnv } from './trusted_entry_identity.js';
import { hubPortalUrl, isHubManaged } from './hub_managed.js';
import { ChatSearchService } from './chat_search_service.js';
import { readSearchJson } from './chat_search_source.js';
import {
  agentHistoryPath,
  parseAgentHistoryRequest,
  validateAgentHistoryPayload,
} from './agent_history_proxy.js';
import { ChatUnreadStore, createChatUnreadRouter } from './chat_unread_store.js';
import { ChatDraftStore, createChatDraftRouter } from './chat_draft_store.js';
import { ChatPinStore, createChatPinRouter } from './chat_pin_store.js';
import { InsightSectionStore, createInsightSectionRouter } from './insight_section_store.js';
import { AgentNotepadStore, createAgentNotepadRouter } from './agent_notepad_store.js';
import { AGENT_NOTEPAD_EVENT } from '../shared/agent_notepad_contract.js';
import {
  ChatDraftAttachmentStore,
  ChatDraftAttachmentStoreError,
} from './chat_draft_attachment_store.js';
import { RosterLayoutStore, createRosterLayoutRouter, createRosterSyncRouter } from './roster_layout_store.js';
import { GroupSourceStore, createGroupSourceRouter } from './roster_group_source.js';
import { isLocalWorkbenchRequest } from './local_workbench_request.js';
import { reconcileRosterDepartures } from './roster_departures.js';
import { AgentAvatarStore } from './agent_avatar_store.js';
import { createAgentAvatarRouter, createUserAvatarAssetRouter } from './agent_avatar_routes.js';
import { createRunQuestionRouter } from './run_question_routes.js';
import { createPermissionPromptRouter } from './permission_prompt_routes.js';
import { createAgentActivityRouter } from './agent_activity_routes.js';
import { createAgentDocumentRouter } from './agent_document_routes.js';
import { createPcmExchangeRouter } from './pcm_exchange_routes.js';
import { UserProfileStore } from './user_profile_store.js';
import { createUserProfileRouter } from './user_profile_routes.js';
import { AnnouncementStore } from './announcement_store.js';
import { createAnnouncementRouter } from './announcement_routes.js';
import multer from 'multer';
import { createChatUpload, chatUploadSizeErrorHandler } from './chat_upload_parser.js';
import { MAX_CHAT_UPLOAD_BYTES } from '../shared/voiceFormatPolicy.js';
import {
  handleVoiceDecision,
  handleVoiceUpload,
  handleVoiceStatus,
  voiceConnectionContext,
  resolveVoiceConnectionContext,
} from './voice_chat_proxy.js';
import fs from 'node:fs';
import { createFileShareRouter } from './fileshare_routes.js';
import { FileLibraryStore } from './fileshare_library_store.js';
import { FileLibraryCollector, createFileLibrarySourceContext } from './fileshare_library_source.js';
import { createFileLibraryProcessor } from './fileshare_library_processor.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { createGpuSampler } from './gpu_metrics.js';
import { createInternetReachabilityProbe } from './internet_reachability.js';
import { agentRequiresInternet } from '../src/features/agent-registry/agentRegistryPolicy.js';
import { fileURLToPath } from 'node:url';
import {
  getAgents,
  getAgentMap as getRegistryAgentMap,
  getConfiguredAgents,
  getEffectiveAgents as getRegistryEffectiveAgents,
  getRuntimeAgentSummaries as getRegistryRuntimeAgentSummaries,
  getWorkbenchConfigAgents as getRegistryWorkbenchConfigAgents,
  markLiveAgentsUnavailable,
  replaceLiveAgentSnapshot,
  updateAgentActive,
  updateAgentMetadata,
} from './agents.js';
import { fetchAgentOverview } from './agent_overview_proxy.js';
import { MinatoIssueDismissals } from './minato_issue_dismissals.js';
import {
  dismissIssueOccurrence, projectOperationalWarnings, settleBoundIssueRead,
} from './operational_warnings.js';
import { createAgentViaBridge, sanitizeAgentCreationBody } from './agent_create_proxy.js';
import {
  getAgentTelegramCredentialViaBridge,
  replaceAgentTelegramCredentialViaBridge,
  sanitizeTelegramCredentialBody,
  sanitizeTelegramActivationBody,
  activateAgentTelegramCredentialViaBridge,
  sanitizeTelegramDisconnectBody,
  disconnectAgentTelegramCredentialViaBridge,
  sanitizeTelegramMirrorPolicyBody,
  updateAgentTelegramMirrorPolicyViaBridge,
} from './agent_telegram_credential_proxy.js';
import { requestTelegramAccessViaBridge, sanitizeTelegramAccessBody } from './telegram_access_proxy.js';
import {
  HER_PROVIDER_NAME_PATTERN,
  listHerProvidersViaBridge,
  createHerProviderViaBridge,
  updateHerProviderViaBridge,
  deleteHerProviderViaBridge,
  testHerProviderViaBridge,
  sanitizeHerProviderBody,
  sanitizeHerProviderTestBody,
} from './her_provider_proxy.js';
import {
  previewAgentDeletionViaBridge,
  deleteAgentViaBridge,
  getAgentDeletionStatusViaBridge,
  sanitizeAgentDeletionBody,
} from './agent_delete_proxy.js';
import { agentDeletionOperationOutcome } from '../shared/agent_deletion_contract.js';
import {
  fingerprintText,
  validateDraftAttachmentIds,
  validateDraftScopeToken,
} from '../shared/chat_draft_contract.js';
import {
  HashiConnectionError,
  HashiConnectionRegistry,
  HashiGatewayClient,
  connectionSelectionError,
} from './hashi_connections.js';
import { ScopedEpochCache, scopedEpochTarget } from './scoped_epoch_cache.js';
import { createHashiSharedTokenRouter } from './hashi_shared_token_routes.js';
import { AutoDraftReplyStore, createAutoDraftReplyRouter } from './auto_draft_reply.js';
import { readPeerConnectivity } from './hashi_peer_connectivity.js';
import { ExchangeRelayBridge } from './hashi_exchange_relay.js';
import { HashiAutoDiscovery, autoDiscoveryEnabled } from './hashi_auto_discovery.js';
import { HashiSseBridge } from './hashi_sse_bridge.js';
import {
  isLocalRemoteUrl,
  remoteUrlPort,
  resolveRemoteCtlPathFor,
  runRemoteDoctor,
  fetchLoopbackRemoteHealth,
  evaluateDoctorBinding,
  repairApplicability,
  probeDiagnosticsTarget,
  diagnosticsGuidance,
  routeVerifiedFromStatus,
} from './hashi_lan_diagnostics.js';
import { captureChatTarget } from './chat_target.js';
import { createChatTiming } from './chat_timing.js';
import { localHostIdentity, sameFilesystem } from './local_host_identity.js';
import { observeRebootConnection } from './reboot_connection_observation.js';
import { createRebootStatusRouter, REBOOT_OPERATION_ID } from './reboot_status_routes.js';
import { legacyBridgeRequest } from './hashi_legacy_bridge.js';
import { HashiMdnsDiscovery } from './hashi_mdns_discovery.js';
import {
  createCanvasRouter,
  withCurrentArtefactHandles,
} from './canvas_routes.js';
import { CanvasStore } from './canvas_store.js';
import { CanvasService } from './canvas/canvas_service.js';
import { CanvasDeviceKeyStore } from './canvas_device_key.js';
import { CanvasEnterpriseKeyStore } from './canvas_enterprise_key.js';
import {
  CanvasBlueboxService,
  CanvasBlueboxStore,
} from './canvas/bluebox_store.js';
import { createCanvasBlueboxRouter } from './canvas/bluebox_routes.js';
import { WorkbenchEventPublisher } from './canvas/agent/event_publisher.js';
import { createWorkbenchEventRouter } from './canvas/agent/event_routes.js';
import { HeaStore, HeaEngine, createHeaRouter } from './event_automations.js';
import {
  canvasHalRetargetRequest,
  createHalProxyRouter,
  deleteHalRule,
  disableCanvasHalRule,
  retargetCanvasHalRule,
} from './hal_proxy.js';
import { createBlackboardRouter } from './blackboard_routes.js';
import { createSupervisionRouter } from './supervision_routes.js';
import { AccessGrantService } from './canvas/agent/access_grants.js';
import { CanvasAgentOperationService } from './canvas/agent/operation_service.js';
import { createCanvasGrantRouter } from './canvas/agent/grant_routes.js';
import { CanvasOperationLedger } from './canvas/agent/operation_ledger.js';
import { CanvasSemanticCompiler } from './canvas/agent/compiler.js';
import { createWorkbenchReferenceResolvers } from './canvas/agent/reference_resolver.js';
import { CanvasBindingStore } from './canvas/agent/binding_store.js';
import { CanvasProposalStore } from './canvas/agent/proposal_store.js';
import { CanvasProposalService } from './canvas/agent/proposal_service.js';
import { createCanvasProposalRouter } from './canvas/agent/proposal_routes.js';
import { CanvasSourceAdapterRegistry } from './canvas/agent/source_registry.js';
import { CanvasSourceProjectionService } from './canvas/agent/source_service.js';
import { createCanvasSourceRouter } from './canvas/agent/source_routes.js';
import { CanvasHandoffService } from './canvas/agent/handoff_service.js';
import { CanvasApprovalOperationService } from './canvas/agent/approval_service.js';
import { CanvasTranscriptApprovalAdapter } from './canvas/agent/approval_transcript_adapter.js';
import { createNagareSourceAdapter } from './canvas/agent/sources/nagare.js';
import { createSopSourceAdapter } from './canvas/agent/sources/sop.js';
import { createSuperloopSourceAdapter } from './canvas/agent/sources/superloop.js';
import { createSuperloopSourceReader } from './canvas/agent/sources/superloop_reader.js';
import { createArtefactRouter } from './artefact_routes.js';
import { createWorkflowRunRouter } from './workflow_run_routes.js';
import { WorkflowRunStore } from './workflow_run_store.js';
import {
  captureScopedBrowserTarget,
  captureWorkflowInvocationTarget,
  createFrozenAgentLifecycleRequest,
} from './workflow_gateway.js';
import { createWorkflowPackageRouter } from './workflow_package_routes.js';
import { ArtefactStore } from './artefact_store.js';
import { OfficeSourceStore } from './office_source_store.js';
import { OfficeImportService } from './office_import_service.js';
import { createOfficeImportRouter } from './office_import_routes.js';
import { WordImportService } from './word_import_service.js';
import { createWordImportRouter } from './word_import_routes.js';
import { createPreviewAssetRouter } from './preview_asset_routes.js';
import { PreviewAssetStore } from './preview_asset_store.js';
import { PreviewJobStore } from './preview_job_store.js';
import { PreviewService } from './preview_service.js';
import {
  KasumiMcpClient,
  callKasumiTool,
  readKasumiArtefact,
} from './kasumi_mcp_client.js';
import {
  createMinatoMcpRouter,
  readNagareWorkflowSource,
  readRegisteredSopSource,
} from './minato_mcp.js';
import { createMinatoRuntimeCallerResolver } from './minato_runtime_caller.js';
import { createMinatoCanvasProvider } from './minato/providers/canvas_provider.js';
import { createMinatoSurfaceProvider } from './minato/providers/surface_provider.js';
import { createMinatoAgentStatus } from './minato/agent_status.js';
import { createMinatoSurfaceV2Provider } from './minato/providers/surface_v2_provider.js';
import { createMinatoSurfaceV3Provider } from './minato/providers/surface_v3_provider.js';
import { createMinatoSuperloopProvider } from './minato/providers/superloop_provider.js';
import { createMinatoShimantoProvider } from './minato/providers/shimanto_provider.js';
import { createMinatoProfileProvider } from './minato/providers/profile_provider.js';
import { createMinatoOperationProvider } from './minato/providers/operation_provider.js';
import { createMinatoWorkflowRunProvider } from './minato/providers/workflow_run_provider.js';
import { MinatoSurfaceService } from './minato/surface_service.js';
import { createMinatoSurfaceRouter } from './minato/surface_routes.js';
import { MinatoSurfaceV2Service } from './minato/surface_v2_service.js';
import { createMinatoSurfaceV2Router } from './minato/surface_v2_routes.js';
import { MinatoSurfaceV3Service } from './minato/surface_v3_service.js';
import { createMinatoSurfaceV3Router } from './minato/surface_v3_routes.js';
import { MinatoModuleRegistry } from './minato/module_registry.js';
import { createOfficialMinatoModuleProvider } from './minato/module_catalog.js';
import { SuperloopCatalog } from './minato/superloop_catalog.js';
import { ShimantoStore } from './minato/shimanto_store.js';
import { createShimantoRouter } from './minato/shimanto_routes.js';
import { MinatoProfileStore } from './minato/profile_store.js';
import { createMinatoProfileRouter } from './minato/profile_routes.js';
import { MinatoSurfaceInstanceStore } from './minato/surface_instance_store.js';
import { MinatoSurfacePortabilityService } from './minato/surface_portability_service.js';
import { createMinatoSurfacePortabilityRouter } from './minato/surface_portability_routes.js';
import { MinatoOperationRegistry } from './minato/operation_registry.js';
import { MinatoOperationLedger } from './minato/operation_ledger.js';
import { MinatoOperationService } from './minato/operation_service.js';
import { createMinatoOperationRouter } from './minato/operation_routes.js';
import {
  createCanvasOperationApprovalVerifier,
  createMinatoOperations,
} from './minato/operation_catalog.js';
import { appendStructuredActivity, readEntries, listProjects } from './project_log.js';
import { parseTranscriptText } from './transcript_policy.js';
import {
  ChatPathAttachmentError,
  composeChatPathTurn,
  validateChatPathAttachments,
} from './chat_path_attachments.js';
import {
  deliverFrontendMessage,
  FrontendConnectorError,
  frontendConnectorErrorPayload,
  probeFrontendTextCapabilities,
} from './hashi_session_chat.js';
import { readFrontendFeed } from './frontend_feed_proxy.js';
import { containsPrivateRequestContent } from './request_privacy_policy.js';
import { createLocalWorkbenchRequestGuard, isCanvasApiPath } from './local_workbench_request.js';
import { createSelfUpdateRouter } from './self_update_routes.js';
import {
  createWorkbenchLanHttpsServer,
  resolveWorkbenchLanHttps,
  resolveWorkbenchListenHost,
} from './workbench_listener.js';
import {
  createAgentGatewayApp,
  createAgentGatewayRuntimeState,
  createAgentGatewaySurfaceGuard,
  resolveAgentGatewayConfig,
  startAgentGateway,
} from './agent_gateway.js';
import { createAgentAccessVerifier } from './agent_access_auth.js';
import { createAgentAccessRouter } from './canvas/agent/agent_access_routes.js';
import { createHttpObservability } from './http_observability.js';
import { readBoundedResponse } from './bounded_response.js';
import debugLogging from '../debug_log.cjs';
import diskHygiene from './disk_hygiene.js';
import { shouldRecordServerRequestCompletion } from './log_diet.js';

const { createWorkbenchDebugLogger } = debugLogging;
const debugLog = createWorkbenchDebugLogger('workbench-server');
const nativeFetch = globalThis.fetch.bind(globalThis);

globalThis.fetch = createHttpObservability({ debugLog }).observedFetch(nativeFetch);

const PORT = Number(process.env.PORT || 3001);
const WORKBENCH_LISTEN_HOST = resolveWorkbenchListenHost();
const HASHI_MDNS_DISCOVERY_DISABLED = ['0', 'false', 'no', 'off'].includes(
  String(process.env.HASHI_WORKBENCH_MDNS_DISCOVERY || '').trim().toLowerCase(),
);
const LEGACY_BRIDGE_U_API = String(process.env.BRIDGE_U_API || '').trim().replace(/\/$/u, '');
const BRIDGE_U_ADMIN_TOKEN = String(process.env.BRIDGE_U_ADMIN_TOKEN || '').trim();
const WORKBENCH_ROOT = fileURLToPath(new URL('../', import.meta.url));
const RUNTIME_RUN_ID = String(
  process.env.HASHI_WORKBENCH_RUN_ID || '',
).trim();
const REPOSITORY_ROOT = String(
  process.env.HASHI_WORKBENCH_REPOSITORY_ROOT
  || WORKBENCH_ROOT,
).trim();
const SOURCE_COMMIT = String(
  process.env.HASHI_WORKBENCH_SOURCE_COMMIT || '',
).trim();
const SOURCE_BRANCH = String(
  process.env.HASHI_WORKBENCH_SOURCE_BRANCH || '',
).trim();
const CONNECTION_GRACE_MS = Math.max(
  0,
  Math.min(
    300_000,
    Math.round(
      Number(
        process.env.HASHI_WORKBENCH_CONNECTION_GRACE_MS
        || 15_000,
      ) || 15_000,
    ),
  ),
);
const CHAT_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const CANVAS_AGENT_OPERATIONS_ENABLED = (
  process.env.HASHI_WORKBENCH_CANVAS_AGENT_OPERATIONS_ENABLED !== '0'
);
const KASUMI_MCP_API = process.env.KASUMI_MCP_API || '';
const KASUMI_APP_DIR = process.env.HASHI_WORKBENCH_KASUMI_APP_DIR
  ? path.resolve(process.env.HASHI_WORKBENCH_KASUMI_APP_DIR)
  : fileURLToPath(new URL('../public/kasumi-app/', import.meta.url));
const WORKBENCH_UI_DIR = process.env.HASHI_WORKBENCH_UI_DIR
  ? path.resolve(process.env.HASHI_WORKBENCH_UI_DIR)
  : '';
// A skipped connection record is reported through the server debug log: without
// a logger the read stays silent and nobody can tell why an instance vanished.
const hashiConnections = new HashiConnectionRegistry({
  log: (event, details) => debugLog.record(event, details),
});
let hashiSseBridge = null;
let hashiAutoDiscovery = null;
const handleGatewayLivenessObservation = ({
  connection,
  status,
  hashiStatus,
  workbenchOnline,
  canStartHashi,
  reasonCode,
}) => {
  if (!connection?.id || !connection?.remote_url) return;
  hashiAutoDiscovery?.observeGatewayLiveness?.(connection.id, connection.remote_url, {
    hashiStatus,
    workbenchOnline,
    canStartHashi,
    reasonCode,
    httpStatus: status,
  });
  if (workbenchOnline === true) {
    hashiSseBridge?.notifyConnectionActive?.(connection.id);
  }
};
// One bridge serves both discovery (the Exchange directory the local Remote
// publishes) and transport (requests handed to the same Remote to relay).
const hashiExchangeRelay = new ExchangeRelayBridge({ registry: hashiConnections });
const hashiGateway = new HashiGatewayClient({
  registry: hashiConnections,
  onGatewayResponse: handleGatewayLivenessObservation,
  exchangeRelay: hashiExchangeRelay,
  onTransportPathChange: ({ connection, transportPath }) => {
    // The selector shows the path the last answered request actually took.
    // Publish it so the label flips (and recovers to direct) without waiting
    // for the slow runtime poll.
    try {
      canvasEvents?.publish?.({
        type: 'hashi.connection_status',
        connection_id: connection.id,
        transport_path: transportPath,
      });
    } catch { /* Event bus may not be initialized during early bootstrap. */ }
  },
});
let hashiMdnsDiscovery = null;
if (!autoDiscoveryEnabled(process.env)) {
  // A fresh install that only sets connections by hand looks offline until
  // someone reads the log; say it out loud once at startup.
  debugLog.record('hashi.connection.auto_discovery_disabled', {
    hint: 'HASHI_WORKBENCH_AUTO_DISCOVERY is unset or 0: only configured Remotes are discovered',
  });
} else {
  // Record the winning mode too: otherwise an operator cannot tell a deliberate
  // environment 0 from a .env that never got copied, and both look like "no
  // Remote found".
  debugLog.record('hashi.connection.auto_discovery_enabled', {
    hint: 'HASHI_WORKBENCH_AUTO_DISCOVERY is set: configured Remotes and mDNS advertisements are discovered',
  });
}
hashiAutoDiscovery = new HashiAutoDiscovery({
  registry: hashiConnections,
  exchangeDirectory: () => hashiExchangeRelay.directory({ fresh: true }),
  advertisementSource: () => hashiMdnsDiscovery?.advertisements() || [],
  onChange({ added, updated, removed, auditChanges, trigger }) {
    resetHashiConnectionCaches();
    debugLog.record('hashi.connection.auto_reconciled', {
      actor: 'automatic_discovery',
      trigger,
      added_connection_ids: added.map((connection) => connection.id),
      updated_connection_ids: updated.map((connection) => connection.id),
      removed_connection_ids: removed.map((connection) => connection.id),
      added_count: added.length,
      updated_count: updated.length,
      removed_count: removed.length,
      changes: auditChanges,
    });
  },
  onProbeResult({ actor, trigger, previous, current, previous_enabled, current_enabled, state_changed }) {
    if (state_changed) {
      try {
        // Minimal public contract only: no Remote URL, no diagnostics, no
        // internal fields. Values stay optional so the publisher can enforce
        // the exact boolean/string types.
        const boolOrUndefined = (value) => (typeof value === 'boolean' ? value : undefined);
        canvasEvents?.publish?.({
          type: 'hashi.connection_status',
          connection_id: current.id,
          discovery_status: {
            instance_online: boolOrUndefined(current.instance_online),
            remote_authenticated: boolOrUndefined(current.remote_authenticated),
            gateway_authenticated: boolOrUndefined(current.gateway_authenticated),
            workbench_online: boolOrUndefined(current.workbench_online),
            gateway_status: typeof current.gateway_status === 'string' ? current.gateway_status : undefined,
            reason_code: typeof current.reason_code === 'string' ? current.reason_code : undefined,
          },
        });
      } catch { /* Event bus may not be initialized during early bootstrap. */ }
      if (current.gateway_status === 'ready' && current.workbench_online === true) {
        hashiSseBridge?.notifyConnectionActive?.(current.id);
      }
    }
    if (!state_changed) return;
    let endpointOrigin = null;
    try { endpointOrigin = new URL(current.remote_url).origin; } catch { /* Candidate is already validated. */ }
    debugLog.record('hashi.connection.discovery_probe', {
      actor,
      trigger,
      instance_id: current.id,
      endpoint_origin: endpointOrigin,
      previous_state: previous ? {
        instance_online: previous.instance_online,
        remote_authenticated: previous.remote_authenticated,
        gateway_authenticated: previous.gateway_authenticated,
        workbench_online: previous.workbench_online,
        gateway_status: previous.gateway_status,
        reason_code: previous.reason_code,
      } : null,
      current_state: {
        instance_online: current.instance_online,
        remote_authenticated: current.remote_authenticated,
        gateway_authenticated: current.gateway_authenticated,
        workbench_online: current.workbench_online,
        gateway_status: current.gateway_status,
        reason_code: current.reason_code,
      },
      previous_enabled,
      current_enabled,
      state_changed,
      http_status: current.http_status,
      remote_http_status: current.remote_http_status,
      timeout_ms: current.timeout_ms,
      latency_ms: current.latency_ms,
      error_type: current.error_type,
    }, {
      severity: current.gateway_status === 'ready' && current.workbench_online !== false
        ? 'info'
        : 'warning',
    });
  },
  onError(error) {
    debugLog.record('hashi.connection.auto_discovery_failed', {
      exception_type: error?.constructor?.name || 'Error',
      error: String(error?.message || error),
    }, { severity: 'warning' });
  },
});
hashiMdnsDiscovery = new HashiMdnsDiscovery({
  onChange(advertisements) {
    debugLog.record('hashi.connection.mdns_changed', {
      advertisement_count: advertisements.length,
      instance_ids: advertisements.map((advertisement) => advertisement.instance_id),
    });
    hashiAutoDiscovery.refresh({ trigger: 'mdns' }).catch((error) => {
      debugLog.record('hashi.connection.mdns_refresh_failed', {
        exception_type: error?.constructor?.name || 'Error',
        error: String(error?.message || error),
      }, { severity: 'warning' });
    });
  },
  onError(error) {
    debugLog.record('hashi.connection.mdns_discovery_failed', {
      exception_type: error?.constructor?.name || 'Error',
      error: String(error?.message || error),
    }, { severity: 'warning' });
  },
});
const readWorkerChatProjection = createChatProjectionReader({ registry: hashiConnections, gateway: hashiGateway });
const conversationPreviewStore = new ConversationPreviewStore();
let publishPreviewChange = () => {};
const conversationPreviewCoordinator = new ConversationPreviewCoordinator({
  store: conversationPreviewStore,
  readProjection: readConversationPreviewProjection,
  onChange(change) { publishPreviewChange(change); },
});

function activeHashiConnection() {
  try {
    return hashiConnections.active();
  } catch (error) {
    debugLog.record('hashi.connection.config_invalid', {
      error: String(error?.message || error),
    }, { severity: 'error' });
    return null;
  }
}

function bridgeMode() {
  if (activeHashiConnection()) return 'remote-gateway';
  if (LEGACY_BRIDGE_U_API) return 'legacy-local';
  return 'offline';
}

function agentRegistryViewOptions() {
  return { authoritativeLive: bridgeMode() === 'remote-gateway' };
}

function getEffectiveAgents() {
  return getRegistryEffectiveAgents(agentRegistryViewOptions());
}

function getRuntimeAgentSummaries() {
  return getRegistryRuntimeAgentSummaries(agentRegistryViewOptions());
}

function getWorkbenchConfigAgents() {
  return getRegistryWorkbenchConfigAgents(agentRegistryViewOptions());
}

function getAgentMap() {
  return getRegistryAgentMap(agentRegistryViewOptions());
}

function bridgeDisplayUrl() {
  const active = activeHashiConnection();
  return active?.remote_url || LEGACY_BRIDGE_U_API || '';
}

function publicHashiState() {
  try {
    // Reading the connection list is also when week-old remotes are forgotten,
    // so no background scanner is needed and a returning instance is simply
    // discovered or added again.
    try { hashiConnections.pruneStale(); } catch { /* pruning must never fail a read */ }
    const state = hashiConnections.publicState();
    return {
      ...state,
      authorization_namespace:fingerprintText(hashiConnections.sharedToken()),
      authenticated_instance_id:state.active_connection ? hashiGateway.observedInstanceId(state.active_connection) : '',
      connection_epoch: bridgeConnectionRevision,
      sse_state: hashiSseBridge?.publicState()?.state || 'disconnected',
      ...(hashiSseBridge?.publicState?.()?.reason
        ? { sse_state_reason: hashiSseBridge.publicState().reason } : {}),
      connections: state.connections.map((connection) => {
        const discoveryStatus = hashiAutoDiscovery.discoveryStatus(connection.id, connection.remote_url);
        return discoveryStatus ? { ...connection, discovery_status: discoveryStatus } : connection;
      }),
    };
  } catch (error) {
    return {
      schema_version: 1,
      mode: 'offline',
      active_connection: null,
      shared_token_configured: Boolean(hashiConnections.sharedToken()),
      connection_epoch: bridgeConnectionRevision,
      connections: [],
      error_code: error?.code || 'hashi_connection_config_invalid',
      error: String(error?.message || error),
    };
  }
}

async function bridgeRequest(apiPath, options = {}, fetchImpl = fetch) {
  // A caller that already validated a target passes its connection id here, so
  // the request cannot be re-pointed at a different instance between the check
  // and the forward (which is what "the active connection moved while I waited"
  // used to do).
  const pinned = options.connection_id ? hashiConnections.get(String(options.connection_id)) : null;
  const body = options.connection_id ? { ...options, connection_id: undefined } : options;
  if (pinned) return hashiGateway.request(apiPath, body, pinned.id, fetchImpl);
  const active = activeHashiConnection();
  if (active) return hashiGateway.request(apiPath, body, active.id, fetchImpl);
  if (LEGACY_BRIDGE_U_API) {
    // The legacy bridge has no gateway in front of it, so it reports its own
    // transport failures as the same controlled 503 the gateway uses.
    return legacyBridgeRequest({
      baseUrl: LEGACY_BRIDGE_U_API, apiPath, options: body, fetchImpl,
    });
  }
  throw new HashiConnectionError(
    'hashi_connection_unavailable',
    'Workbench is offline. Connect a HASHI instance to use agent features.',
    503,
  );
}

function deletionConnectionScope(connection) {
  return connection?.remote_url ? fingerprintText(connection.remote_url) : '';
}

/**
 * Delete requests are fenced to the connection seen by the browser. The
 * browser cannot select a target with these headers: they must match the
 * currently selected connection and its configured endpoint.
 */
function mutationConnectionForRequest(req, operationLabel) {
  const active = activeHashiConnection();
  const requestedId = String(req.get('x-workbench-connection-id') || '').trim().toLowerCase();
  const requestedScope = String(req.get('x-workbench-connection-scope') || '').trim();
  if (!active || !requestedId || !requestedScope
    || requestedId !== active.id || requestedScope !== deletionConnectionScope(active)) {
    throw new HashiConnectionError(
      'hashi_connection_changed',
      `The selected HASHI connection changed. Start the ${operationLabel} again.`,
      409,
    );
  }
  return { id: active.id, scope: requestedScope };
}

function requireMutationConnection(connection, operationLabel) {
  const active = activeHashiConnection();
  const configured = hashiConnections.get(connection.id);
  if (!active || active.id !== connection.id || deletionConnectionScope(configured) !== connection.scope) {
    throw new HashiConnectionError(
      'hashi_connection_changed',
      `The selected HASHI connection changed. Start the ${operationLabel} again.`,
      409,
    );
  }
  return configured;
}

function mutationBridgeRequest(connection, operationLabel) {
  return async (apiPath, options = {}) => {
    requireMutationConnection(connection, operationLabel);
    return hashiGateway.request(apiPath, options, connection.id);
  };
}

function deletionConnectionForRequest(req) {
  return mutationConnectionForRequest(req, 'deletion preview');
}

function deletionBridgeRequest(connection) {
  return mutationBridgeRequest(connection, 'deletion preview');
}

function creationConnectionForRequest(req) {
  return mutationConnectionForRequest(req, 'Agent creation');
}

function creationBridgeRequest(connection) {
  return mutationBridgeRequest(connection, 'Agent creation');
}

function telegramCredentialConnectionForRequest(req) {
  return mutationConnectionForRequest(req, 'Telegram setup');
}

function telegramCredentialBridgeRequest(connection) {
  return mutationBridgeRequest(connection, 'Telegram setup');
}

const upload = createChatUpload({ storage: multer.memoryStorage(), limits: { fileSize: MAX_CHAT_UPLOAD_BYTES } });
const artefactStore = new ArtefactStore();
const officeSourceStore = new OfficeSourceStore();
const officeImportService = new OfficeImportService({
  artefactStore,
  sourceStore: officeSourceStore,
});
const wordImportService = new WordImportService({
  artefactStore,
  sourceStore: officeSourceStore,
});
officeSourceStore.cleanupStaging();
const previewAssetStore = new PreviewAssetStore();
const previewJobStore = new PreviewJobStore();
const canvasStore = new CanvasStore();
const canvasDeviceKeyStore = new CanvasDeviceKeyStore();
const canvasEnterpriseKeyStore = new CanvasEnterpriseKeyStore();
const workflowPackageRoot = path.join(path.dirname(canvasStore.root), 'workflow-packages');
const workflowRunStore = new WorkflowRunStore({
  packageRoot: workflowPackageRoot,
  runsRoot: path.join(path.dirname(canvasStore.root), 'workflow-runs'),
  repositoryRoot: REPOSITORY_ROOT,
  connectionRegistry: hashiConnections,
  hashiGateway,
  debugLog,
});
// Optional HEA storage must never prevent normal Workbench startup.
let heaStore = null;
let heaEngine = null;
try {
  heaStore = new HeaStore({ root: path.dirname(canvasStore.root) });
  heaEngine = new HeaEngine({
    store: heaStore,
    gateway: hashiGateway,
    registry: hashiConnections,
    log: debugLog,
  });
  void heaEngine.start();
} catch (error) {
  heaStore = null;
  heaEngine = null;
  debugLog.record('hea.storage.unavailable', { error_code: 'hea_store_unavailable' }, { severity: 'error' });
}
const canvasEvents = new WorkbenchEventPublisher();
publishPreviewChange = ({ agent_id, revision }) => {
  canvasEvents.publish({ type: 'workbench.conversation_preview.changed', agent_id, revision });
};
hashiSseBridge = new HashiSseBridge({
  registry: hashiConnections,
  events: canvasEvents,
  legacyApiBaseUrl: LEGACY_BRIDGE_U_API,
  onHashiLiveness: handleGatewayLivenessObservation,
  onSessionChange(payload) {
    conversationPreviewCoordinator.invalidate(payload.agent_id);
  },
  debugLog,
});
const rosterLayoutStore = new RosterLayoutStore({
  onChange({ revision, scope_id }) {
    canvasEvents.publish({ type: 'workbench.roster.changed', revision, surface_id: scope_id });
  },
});
const rosterGroupSourceStore = new GroupSourceStore();
// Which Minato issues were already put away, per occurrence. See
// server/minato_issue_dismissals.js for why the occurrence, not the code.
const minatoIssueDismissals = new MinatoIssueDismissals();
const chatUnreadStore = new ChatUnreadStore({
  onChange({ revision }) {
    canvasEvents.publish({ type: 'workbench.chat_unread.changed', revision });
  },
});
const chatDraftAttachmentStore = new ChatDraftAttachmentStore();
const chatDraftStore = new ChatDraftStore({
  attachmentStore: chatDraftAttachmentStore,
  onChange({ revision, scope_fingerprints }) {
    canvasEvents.publish({
      type: 'workbench.chat_draft.changed',
      revision,
      scope_fingerprints,
    });
  },
});
const insightSectionStore = new InsightSectionStore({
  onChange({ revision }) {
    canvasEvents.publish({ type: 'workbench.insight_sections.changed', revision });
  },
});
const agentNotepadStore = new AgentNotepadStore({
  onChange(metadata) { canvasEvents.publish({ type: AGENT_NOTEPAD_EVENT, ...metadata }); },
});
// Auto Draft Reply settings (model endpoint, key, per-agent overrides) are
// Workbench-local: they live in the state directory and never touch HASHI.
const autoDraftReplyStore = new AutoDraftReplyStore({
  log: (event, details) => debugLog.record(event, details),
});
const chatPinStore = new ChatPinStore({
  onChange({ revision, scope_fingerprints }) {
    canvasEvents.publish({
      type: 'workbench.chat_pin.changed',
      revision,
      scope_fingerprints,
    });
  },
});
const canvasService = new CanvasService({
  store: canvasStore,
  events: canvasEvents,
  debugLog,
});
const canvasAgentRoot = path.join(path.dirname(canvasStore.root), 'canvas-agent');
const minatoStateRoot = path.join(path.dirname(canvasStore.root), 'minato');
const minatoSurfaceInstanceStore = new MinatoSurfaceInstanceStore({
  root: minatoStateRoot,
  events: canvasEvents,
  debugLog,
});
const canvasAccessGrants = new AccessGrantService({ root: canvasAgentRoot });
const canvasBlueboxStore = new CanvasBlueboxStore({
  root: path.join(path.dirname(canvasStore.root), 'blueboxes'),
});
const canvasBlueboxService = new CanvasBlueboxService({
  store: canvasBlueboxStore,
  canvasService,
  grants: canvasAccessGrants,
  debugLog,
  events: canvasEvents,
  deviceKeyStore: canvasDeviceKeyStore,
  enterpriseKeyStore: canvasEnterpriseKeyStore,
  artefactExists: (artefactId) => {
    try {
      artefactStore.read(artefactId);
      return true;
    } catch {
      return false;
    }
  },
  agentExists: (agentId) => getAgentMap().has(agentId),
});
const canvasOperationLedger = new CanvasOperationLedger({ root: canvasAgentRoot });
const canvasBindingStore = new CanvasBindingStore({ root: canvasAgentRoot });
const canvasProposalStore = new CanvasProposalStore({ root: canvasAgentRoot });
const canvasSemanticCompiler = new CanvasSemanticCompiler({
  references: createWorkbenchReferenceResolvers({
    getAgentMap,
    artefactStore,
  }),
});
const canvasAgentOperations = new CanvasAgentOperationService({
  blueboxService: canvasBlueboxService,
  canvasService,
  grants: canvasAccessGrants,
  compiler: canvasSemanticCompiler,
  debugLog,
  operationLedger: canvasOperationLedger,
  bindings: canvasBindingStore,
  proposals: canvasProposalStore,
});
const canvasProposalService = new CanvasProposalService({
  bindings: canvasBindingStore,
  canvasService,
  compiler: canvasSemanticCompiler,
  debugLog,
  grants: canvasAccessGrants,
  operationLedger: canvasOperationLedger,
  proposals: canvasProposalStore,
});
const superloopReader = createSuperloopSourceReader({
  root: path.join(REPOSITORY_ROOT, 'superloops'),
});
const canvasSourceAdapters = new CanvasSourceAdapterRegistry({
  adapters: [
    createNagareSourceAdapter({ readWorkflow: readNagareWorkflowSource }),
    createSopSourceAdapter({ readSop: readRegisteredSopSource }),
    createSuperloopSourceAdapter({
      readSuperloop: superloopReader,
    }),
  ],
});
const canvasSourceService = new CanvasSourceProjectionService({
  bindings: canvasBindingStore,
  canvasService,
  compiler: canvasSemanticCompiler,
  debugLog,
  grants: canvasAccessGrants,
  operationLedger: canvasOperationLedger,
  operationService: canvasAgentOperations,
  proposalService: canvasProposalService,
  sources: canvasSourceAdapters,
});
const canvasTranscriptApprovalAdapter = new CanvasTranscriptApprovalAdapter({
  canvasService,
  getAgentMap,
  readAgentMessages: (agentId, { limit = 200 } = {}) => {
    const agent = getAgentMap().get(agentId);
    if (!agent?.transcriptPath) return { messages: [], offset: 0 };
    return readTranscriptRecent(agent.transcriptPath, limit);
  },
});
const canvasApprovalOperations = new CanvasApprovalOperationService({
  canvasService,
  debugLog,
  grants: canvasAccessGrants,
  transcriptAdapter: canvasTranscriptApprovalAdapter,
});
const canvasHandoffService = new CanvasHandoffService({
  canvasService,
  debugLog,
  getAgentMap,
  grants: canvasAccessGrants,
  resolveDocument: (document) => withCurrentArtefactHandles(
    canvasBlueboxService.decorateDocument(document),
    artefactStore,
    { strict: false },
  ),
  sendAgentMessage: (agentId, text, options) => sendBridgeText(
    agentId,
    text,
    { ...options, privateContent: true },
  ),
});
const minatoCanvasProvider = createMinatoCanvasProvider({
  approvalService: canvasApprovalOperations,
  blueboxService: canvasBlueboxService,
  handoffService: canvasHandoffService,
  operationService: canvasAgentOperations,
  proposalService: canvasProposalService,
  sourceService: canvasSourceService,
});
const minatoAgentStatus = createMinatoAgentStatus({
  source: () => {
    const active = activeHashiConnection();
    const endpoint = active?.remote_url || LEGACY_BRIDGE_U_API;
    return endpoint ? JSON.stringify([active?.id || 'legacy-local', endpoint,
      fingerprintText(hashiConnections.sharedToken()), bridgeConnectionRevision]) : '';
  },
  getAgents: () => getEffectiveAgents(),
  refresh: () => fetchBridgeAgents(),
  onChange: () => canvasEvents.publish({ type: 'minato.surface.invalidated', reason: 'agent_status_updated' }),
  onError: error => debugLog.record('minato.surface.agent_status_unavailable', {
    exception_type: error?.constructor?.name || 'Error',
    configured_agent_count: getConfiguredAgents().length,
  }, { severity: 'warning' }),
});
const minatoSurfaceService = new MinatoSurfaceService({
  listProjects,
  readProjectEntries: readEntries,
  listAgents: () => minatoAgentStatus.read(),
  listCanvases: () => canvasService.list(),
  readCanvas: (canvasId) => canvasService.get(canvasId),
  getCanvasBinding: (canvasId) => canvasBindingStore.get(canvasId),
  listArtefacts: () => artefactStore.list(),
  listWorkflowRuns: () => workflowRunStore.list({ limit: 100 }),
  getMinatoInstance: (project) => minatoSurfaceInstanceStore.get(project),
  debugLog,
});
const minatoSurfaceProvider = createMinatoSurfaceProvider({
  surfaceService: minatoSurfaceService,
});
const minatoSuperloopCatalog = new SuperloopCatalog({
  root: path.join(REPOSITORY_ROOT, 'superloops'),
  reader: superloopReader,
});
const minatoSuperloopProvider = createMinatoSuperloopProvider({
  catalog: minatoSuperloopCatalog,
});
const minatoShimantoStore = new ShimantoStore({
  root: minatoStateRoot,
  events: canvasEvents,
  debugLog,
  statusResolver: (member) => {
    if (member.system === 'superloop') {
      try { return minatoSuperloopCatalog.read({ id: member.id, kind: member.kind }).status; }
      catch { return 'unknown'; }
    }
    if (member.system === 'canvas') {
      try { return canvasService.get(member.id)?.document ? 'running' : 'unknown'; }
      catch { return 'unknown'; }
    }
    return 'unknown';
  },
});
const minatoShimantoProvider = createMinatoShimantoProvider({ store: minatoShimantoStore });
const minatoProfileStore = new MinatoProfileStore({
  root: minatoStateRoot,
  events: canvasEvents,
  debugLog,
});
const minatoProfileProvider = createMinatoProfileProvider({ store: minatoProfileStore });
const minatoModuleRegistry = new MinatoModuleRegistry({
  providers: [createOfficialMinatoModuleProvider()],
  debugLog,
});
let minatoSurfaceV3Service = null;
const minatoSurfacePortabilityService = new MinatoSurfacePortabilityService({
  instanceStore: minatoSurfaceInstanceStore,
  profileStore: minatoProfileStore,
  moduleRegistry: minatoModuleRegistry,
  listCanvases: () => canvasService.list(),
  getCanvasBinding: (canvasId) => canvasBindingStore.get(canvasId),
  getSurface: (request) => {
    if (!minatoSurfaceV3Service) {
      const error = new Error('Minato Surface v3 is not ready.');
      error.code = 'MINATO_SURFACE_UNAVAILABLE';
      error.status = 503;
      throw error;
    }
    return minatoSurfaceV3Service.getManifest(request);
  },
  debugLog,
});
const minatoOperationRegistry = new MinatoOperationRegistry({
  operations: createMinatoOperations({
    profileStore: minatoProfileStore,
    shimantoStore: minatoShimantoStore,
    portabilityService: minatoSurfacePortabilityService,
    events: canvasEvents,
    workflowRunStore,
  }),
});
const minatoOperationService = new MinatoOperationService({
  registry: minatoOperationRegistry,
  ledger: new MinatoOperationLedger({ root: minatoStateRoot }),
  approvalVerifier: createCanvasOperationApprovalVerifier({
    readCanvas: (canvasId) => canvasService.get(canvasId),
  }),
  events: canvasEvents,
  debugLog,
});
const minatoOperationProvider = createMinatoOperationProvider({ service: minatoOperationService });
const minatoWorkflowRunProvider = createMinatoWorkflowRunProvider({ store: workflowRunStore });
const minatoSurfaceV2Service = new MinatoSurfaceV2Service({
  baseService: minatoSurfaceService,
  profileStore: minatoProfileStore,
  shimantoStore: minatoShimantoStore,
  operationRegistry: minatoOperationRegistry,
  debugLog,
});
const minatoSurfaceV2Provider = createMinatoSurfaceV2Provider({
  surfaceService: minatoSurfaceV2Service,
});
minatoSurfaceV3Service = new MinatoSurfaceV3Service({
  baseService: minatoSurfaceV2Service,
  moduleRegistry: minatoModuleRegistry,
  debugLog,
});
const minatoSurfaceV3Provider = createMinatoSurfaceV3Provider({
  surfaceService: minatoSurfaceV3Service,
});
const workbenchEventSessionToken = crypto.randomBytes(32).toString('hex');
const minatoCallerResolver = createMinatoRuntimeCallerResolver({
  bridgeAdminToken: BRIDGE_U_ADMIN_TOKEN,
  getAgentMap,
});
const previewService = new PreviewService({
  artefactStore,
  assetStore: previewAssetStore,
  debugLog,
  jobStore: previewJobStore,
});
previewService.start();
const kasumiMcpClient = KASUMI_MCP_API ? new KasumiMcpClient({
  agentId: 'hashi-workbench',
  apiKey: process.env.KASUMI_MCP_KEY || '',
  baseUrl: KASUMI_MCP_API,
  fetchImpl: nativeFetch,
  log: (event, details) => debugLog.record(event, details),
}) : null;

const app = express();
const desktopInstallation = new StandaloneDesktopInstallation({ registry: hashiConnections, gateway: hashiGateway });
const standaloneDesktopService = new StandaloneDesktopService({ installation:desktopInstallation });
const remoteDesktopStreams = [];
const remoteDesktopStreamEnabled = process.env.HASHI_WORKBENCH_REMOTE_DESKTOP_WS !== '0';
const remoteDesktopDeltaEnabled = process.env.HASHI_WORKBENCH_REMOTE_DESKTOP_DELTA !== '0';
void desktopInstallation.prepare().catch(() => {});
// Temporary, default-off read-only LAN log gate for remote diagnostics.
//
// Mounted before the browser-provenance guard below because that guard rejects
// non-local Host headers, which would make a LAN-readable log gate impossible.
// The diag router brings its own rule, because a LAN-readable log gate cannot
// pretend to be a loopback-only endpoint:
//
//   * closed on every start; opening it is a deliberate, time-limited act, and
//     it shuts itself after an hour;
//   * the switch is the Workbench page's: any entry that serves the page (this
//     machine, the LAN address, the tunnel) can flip it. Page provenance is the
//     same CSRF rule the rest of `/api` uses - nothing else can reach these
//     routes;
//   * a caller that is not a Workbench page (bare LAN client, cross-site page,
//     non-browser tool) cannot flip it at all;
//   * while it is open, reads are GET/HEAD only, from the same page or a tab
//     opened on the log address, resolved inside the declared log roots.
//
const diagLogsGate = createDiagLogsGate({
  roots: defaultLogRoots(),
  instanceId: process.env.HASHI_WORKBENCH_INSTANCE_ID || '',
});
// Who is asking, for the writes that must name someone (group source, group
// sync). Workbench publishes two entries (README): the Cloudflare tunnel
// forwards a signed Access assertion; the direct LAN HTTPS listener uses
// Workbench operator sessions. The diagnostics switch itself never asks: it is
// the page's switch, and page provenance is the whole rule. The two are kept
// apart on purpose - a page that may flip a log switch has proved where it ran,
// not who is holding the mouse, and only the second may change state every
// Workbench shares.
const diagAccessVerifier = accessJwtVerifierFromEnv();
const diagOperatorSessions = operatorSessionsFromEnv();
if (diagOperatorSessions.shortSecret) {
  debugLog.record('diag.operator_login.short_secret', {
    hint: `use at least ${OPERATOR_LOGIN_RECOMMENDED_LENGTH} characters for ${OPERATOR_LOGIN_ENV}`,
  }, { severity: 'warning' });
}
let lanHttpsServer = null;
let lanSignInUrl = '';
if (!diagAccessVerifier.configured && !diagOperatorSessions.configured) {
  debugLog.record('diag.trusted_entry.not_configured', {
    hint: 'set WORKBENCH_ACCESS_TEAM_DOMAIN + WORKBENCH_ACCESS_AUD for the tunnel entry, or configure the LAN HTTPS listener with WORKBENCH_OPERATOR_LOGIN_SECRET',
  }, { severity: 'error' });
}
app.use('/api/diag', createDiagLogsRouter({
  gate: diagLogsGate,
  operatorSessions: diagOperatorSessions,
}));
// Always-on, read-only, redacted LAN log API: no switch, no TTL, GET/HEAD only.
// Mounted before the browser-provenance guard because its callers are LAN
// diagnostics Agents rather than Workbench pages. What bounds it is the socket
// (loopback/RFC1918 only, never a forwarded request) plus the fact that it
// parses and redacts every record instead of serving raw bytes.
app.use('/api/diagnostics', createLanLogsRouter({
  rootDir: defaultLogRoots().find((root) => root.label === 'observability')?.dir || '',
  instanceId: process.env.HASHI_WORKBENCH_INSTANCE_ID || '',
  logger: debugLog,
}));
// Check browser provenance before any body parser, upload, or runtime route.
// Native loopback callers and same-origin reverse-proxy clients remain valid.
// Canvas API mounts keep their historical Canvas error codes; every other /api
// surface reports the generic Workbench codes (F17).
app.use('/api', createLocalWorkbenchRequestGuard({
  surface: (req) => (isCanvasApiPath(req.originalUrl || req.url) ? 'canvas' : 'workbench'),
}));
// PCM upload bodies contain private workspace content. Route them before the general request observer.
app.use('/api', createPcmExchangeRouter({
  connectionForRequest: mutationConnectionForRequest,
  bridgeForConnection: mutationBridgeRequest,
  instanceIdForConnection: connection => hashiGateway.observedInstanceId(connection.id),
}));
// Bounded private desktop requests precede the general parser/body observer.
const remoteDesktopProxy = createRemoteDesktopProxy({ registry: hashiConnections, gateway: hashiGateway,
  connectionKeyFor: commandConnectionKey,
  installation: desktopInstallation,
  localBackend: standaloneDesktopService,
  enabled: () => desktopInstallation.config?.enabled === true,
  allowExternal: process.env.HASHI_WORKBENCH_DESKTOP_EXTERNAL !== '0' });
const remoteDesktopClipboard = createRemoteDesktopClipboard({ registry: hashiConnections, gateway: hashiGateway,
  connectionKeyFor: commandConnectionKey,
  installation: desktopInstallation,
  localBackend: standaloneDesktopService,
  enabled: () => desktopInstallation.config?.enabled === true,
  allowExternal: process.env.HASHI_WORKBENCH_DESKTOP_EXTERNAL !== '0',
  fromInstance: hashiGateway.fromInstance });
const remoteDesktopClipboardBodyError = (error, _req, res, _next) => res.status(error.status === 413 ? 413 : 400)
  .set('Cache-Control', 'no-store, private')
  .json({ ok: false, error_code: error.status === 413 ? 'desktop_clipboard_too_large' : 'desktop_invalid_request' });
const remoteDesktopJsonError = (error, _req, res, _next) => res.status(error.status === 413 ? 413 : 400)
  .set('Cache-Control', 'no-store').json({ ok: false, error_code: 'desktop_invalid_request' });
const markLegacyDesktopRoute = successor => (_req, res, next) => {
  res.set('Deprecation', 'true');
  res.set('Link', `<${successor}>; rel="successor-version"`);
  next();
};
app.post('/api/remotedesktop/operation', express.json({ limit: '32kb' }), remoteDesktopProxy, remoteDesktopJsonError);
// Clipboard transfer rides the same session and control lease as input. A dropped
// file arrives as its own bytes, so that body is bounded to what the remote
// side accepts (50 MB) while JSON pushes only ever carry a 10 MB picture.
app.post('/api/remotedesktop/clipboard/push',
  express.raw({ type: 'application/octet-stream', limit: '52mb' }),
  express.json({ limit: '16mb' }), remoteDesktopClipboard.push, remoteDesktopClipboardBodyError);
app.post('/api/remotedesktop/clipboard/pull',
  express.json({ limit: '8kb' }), remoteDesktopClipboard.pull, remoteDesktopClipboardBodyError);
app.post('/api/desktop/operation', markLegacyDesktopRoute('/api/remotedesktop/operation'), express.json({ limit: '32kb' }), remoteDesktopProxy, remoteDesktopJsonError);
const remoteDesktopStatus = (_req, res) => {
  const status = desktopInstallation.status();
  res.set('Cache-Control', 'no-store, private').json({ ok: true, enabled: status.enabled,
    ready: status.ready, preparing: status.preparing, error_code: status.error_code,
    error_detail: status.error_detail || '', bound_instance: status.bound_instance });
};
app.use('/api/remotedesktop/settings', createRemoteDesktopSettingsRouter({
  installation:desktopInstallation, onDisabled:() => {
    for (const stream of remoteDesktopStreams) stream.disconnectAll();
    void standaloneDesktopService.reset();
  },
}));
app.get('/api/remotedesktop/status', remoteDesktopStatus);
app.get('/api/desktop/status', markLegacyDesktopRoute('/api/remotedesktop/status'), remoteDesktopStatus);
app.get('/api/remotedesktop/capabilities', (_req, res) => {
  res.set('Cache-Control', 'no-store, private').json({
    ok: true,
    protocol_version: 2,
    stream_protocol_version: 1,
    transports: remoteDesktopStreamEnabled ? ['websocket', 'http'] : ['http'],
    frame_modes: remoteDesktopStreamEnabled && remoteDesktopDeltaEnabled ? ['delta-tiles', 'full'] : ['full'],
    refresh_profiles: ['auto', 'economy', 'standard', 'smooth', 'ultra_smooth'],
    automatic_transport_recovery: remoteDesktopStreamEnabled,
    legacy_http_route: true,
  });
});
registerMediaServiceRoutes(app,{registry:hashiConnections,gateway:hashiGateway,connectionKeyFor:commandConnectionKey});
// Runtime Settings (HASHI PR #460): a thin schema-forwarding proxy. The
// setting schema lives entirely on the HASHI side; Workbench forwards the
// fixed GET/PATCH/reset operations to the active connection and echoes the
// snapshot. Same-origin only; no setting key is known here.
registerRuntimeSettingsRoutes(app, {
  mutationConnectionForRequest: (req, label) =>
    requireMutationConnection(mutationConnectionForRequest(req, label), label),
  gateway: hashiGateway,
  connectionForRequest: () => {
    const connection = activeHashiConnection();
    if (!connection?.id) {
      throw Object.assign(new Error('no active HASHI connection'), {
        code: 'runtime_settings_backend_unavailable', status: 503,
      });
    }
    return { id: connection.id, scope: 'active', remote_url: connection.remote_url || '' };
  },
  // Per-connection admin token only, resolved by connection id - never the
  // process-global BRIDGE_U_ADMIN_TOKEN. The proxy additionally refuses to
  // attach it unless the hop is confidential (adminTokenTransportAllowed).
  adminTokenFor: (connection) => {
    try {
      return connection?.id ? (hashiConnections.adminToken(connection.id) || '') : '';
    } catch {
      return '';
    }
  },
  debugLog,
});
// Parse the sensitive SDP envelope with its qualified bound before the
// legacy 64 MiB application parser can consume it.
registerLiveVoiceRoutes(app, {
  registry: hashiConnections,
  gateway: hashiGateway,
  connectionKeyFor: commandConnectionKey,
  featureEnabled: !process.env.HASHI_WORKBENCH_LIVE_VOICE || process.env.HASHI_WORKBENCH_LIVE_VOICE === '1',
});
// Independent, default-enabled media path on the authenticated Remote hop.
app.get('/api/call/availability', createCallAvailability({registry: hashiConnections,
  enabled: connectionId => callEnabled(process.env, connectionId)}));
app.post('/api/call/operation', express.json({ limit: '4mb' }),
  createCallProxy({ registry: hashiConnections, gateway: hashiGateway,
    connectionKeyFor: commandConnectionKey, enabled: connectionId => callEnabled(process.env, connectionId), debugLog }),
  createCallJsonErrorHandler({debugLog}));
// Display groups. Default source is this Workbench; with "HASHI groups" the
// instance owns them and the proxy below is the only writer.
// Mount before the general parser so oversized layouts cannot use its 64 MiB limit.
const rosterBridgeRequest = (apiPath, options) => bridgeRequest(apiPath, options);
// Changing where groups come from, and applying a group sync, are machine-wide
// changes: they ask the verified-identity question and nothing else. The
// diagnostics switch's answer is not reused here - see the comment above
// `diagAccessVerifier`.
const operatorIdentityConfigured = diagAccessVerifier.configured === true
  || diagOperatorSessions?.configured === true;
// A deployment that configures no operator identity at all has no administrator
// to be: the check could only ever answer "no", which locks the panel shut on a
// plain local install. There, the served page is the only authority there is.
const askOperator = createInstanceOperator({
  trustedEntry: (request) => diagAccessVerifier.identify(request),
  operatorSessions: diagOperatorSessions,
});
const isInstanceOperator = operatorIdentityConfigured ? askOperator : async () => true;
// The instance's own admin credential for *this* connection. It is asked for by
// id, never "whatever is active now": a request that already validated its
// target must forward with that target's credential even if the active
// connection moves while it waits.
const rosterAdminToken = (connectionId = '') => {
  try {
    const active = activeHashiConnection();
    const id = connectionId || active?.id || '';
    return id ? (hashiConnections.adminToken(id) || '') : '';
  } catch {
    return '';
  }
};
app.use('/api/roster/v1/source',
  express.json({ limit: '16kb' }),
  createGroupSourceRouter({
    store: rosterGroupSourceStore,
    isAllowed: isLocalWorkbenchRequest,
    isOperator: isInstanceOperator,
    // Only a direct HTTPS LAN caller can present the passphrase; the tunnel
    // entry signs in through Access instead. Same rule the sign-in route uses.
    loginAvailable: (req) => Boolean(diagOperatorSessions?.configured && operatorLoginClient(req)),
    log: (event, details) => debugLog.record(event, details),
  }),
);
app.use('/api/roster/v1/sync',
  express.json({ limit: '1mb' }),
  createRosterSyncRouter({
    store: rosterLayoutStore,
    sourceStore: rosterGroupSourceStore,
    getConnection: () => hashiConnections.active(),
    bridgeRequest: rosterBridgeRequest,
    isOperator: isInstanceOperator,
    adminToken: rosterAdminToken,
    getAgents: () => fetchBridgeAgents().then(payload => payload.agents),
    log: (event, details) => debugLog.record(event, details),
  }),
);
app.use('/api/roster/v1/layout',
  express.json({ limit: '1mb' }),
  createRosterLayoutRouter({
    store: rosterLayoutStore,
    getConnection: () => hashiConnections.active(),
    sourceStore: rosterGroupSourceStore,
    bridgeRequest: rosterBridgeRequest,
    adminToken: rosterAdminToken,
    // Shared ("HASHI") groups are an administrator write on the instance, so the
    // ordinary editor route needs the same requester check before it may use the
    // saved instance credential.
    isOperator: isInstanceOperator,
    // The layout keys members by Agent lifecycle; the instance stores names.
    // Translate through this connection's real Agent list, never by guessing.
    getAgents: () => fetchBridgeAgents().then(payload => payload.agents),
    log: (event, details) => debugLog.record(event, details),
  }),
  (error, _req, res, next) => {
    if (!['entity.too.large', 'entity.parse.failed'].includes(error?.type)) return next(error);
    const large = error.type === 'entity.too.large';
    return res.set('Cache-Control', 'no-store').status(large ? 413 : 400).json({
      ok: false, error_code: large ? 'roster_limit_exceeded' : 'roster_request_invalid',
      error: large ? 'Roster request is too large.' : 'Roster request is not valid JSON.',
    });
  },
);
// Workbench-owned announcements use bounded, same-origin state; no broadcast ingress is exposed.
app.use('/api/announcements',
  express.json({ limit: '1mb' }),
  createAnnouncementRouter({ store: new AnnouncementStore() }),
  (error, _req, res, next) => {
    if (!['entity.too.large', 'entity.parse.failed'].includes(error?.type)) return next(error);
    const large = error.type === 'entity.too.large';
    return res.set('Cache-Control', 'no-store').status(large ? 413 : 400).json({
      ok: false, error_code: large ? 'announcement_limit_exceeded' : 'announcement_request_invalid',
    });
  },
);
const fileLibraryStore=new FileLibraryStore();
const fileLibraryCollector=new FileLibraryCollector({store:fileLibraryStore,registry:hashiConnections,gateway:hashiGateway,
  processContent:createFileLibraryProcessor({store:fileLibraryStore,registry:hashiConnections,gateway:hashiGateway})});
app.use('/api/fileshare', createFileShareRouter({store:fileLibraryStore,registry:hashiConnections,gateway:hashiGateway,collector:fileLibraryCollector,
  sourceContext:createFileLibrarySourceContext({registry:hashiConnections,gateway:hashiGateway})}));
app.use('/api/agents/:agentId/agent-document', express.json({ limit: '13mb' }));
app.use('/api/chat/notepad', express.json({ limit: '256kb' }));
app.use(express.json({ limit: '64mb' }));
app.use((req, res, next) => {
  const correlationId = String(req.get('x-hashi-correlation-id') || crypto.randomUUID()).slice(0, 160);
  const started = process.hrtime.bigint();
  req.hashiCorrelationId = correlationId;
  res.set('x-hashi-correlation-id', correlationId);
  const unreadSync = req.path === '/api/chat/unread-state/sync';
  const cfRay = unreadSync ? cloudflareRayId(req.get('cf-ray')) : undefined;
  const overviewRead = req.method === 'GET' && /^\/api\/agents\/[^/]+\/overview$/u.test(req.path);
  const containsPrivateWorkspaceContent = containsPrivateRequestContent(req.path);
  if (req.method !== 'GET') debugLog.record('http.request.started', {
    method: req.method,
    path: req.path,
    query_keys: Object.keys(req.query || {}).sort(),
    content_type: req.get('content-type') || '',
    content_length: Number(req.get('content-length') || 0),
    user_agent: req.get('user-agent') || '',
  }, {
    correlationId,
    content: containsPrivateWorkspaceContent ? undefined : { query: req.query, body: req.body },
  });
  let completed = false;
  let requestAborted = false;
  req.on('aborted', () => {
    requestAborted = true;
    debugLog.record('http.request.input_aborted', {
      method: req.method,
      path: req.path,
      headers_sent: res.headersSent,
      writable_ended: res.writableEnded,
      duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
    }, { severity: overviewRead ? 'info' : 'warning', correlationId });
  });
  res.on('error', (error) => {
    debugLog.record('http.request.response_error', {
      method: req.method,
      path: req.path,
      exception_type: error?.constructor?.name || 'Error',
      error_code: /^[A-Za-z0-9_.:-]{1,120}$/u.test(String(error?.code || ''))
        ? String(error.code) : undefined,
      headers_sent: res.headersSent,
      writable_ended: res.writableEnded,
      duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
    }, { severity: 'error', correlationId });
  });
  const finish = (event) => {
    if (completed) return;
    completed = true;
    const requestPath = unreadSync ? '/api/chat/unread-state/sync' : req.path;
    const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
    // Log diet: healthy fast calls to the fixed-cadence poll routes stay out
    // of workbench-server.jsonl; failures, slow calls and writes keep their row.
    if (!shouldRecordServerRequestCompletion({
      method: req.method, requestPath, status: res.statusCode, durationMs, completionEvent: event,
    })) return;
    debugLog.record(`http.request.${event}`, {
      method: req.method,
      path: requestPath,
      ...(cfRay ? { cf_ray: cfRay } : {}),
      status: res.statusCode,
      request_aborted: requestAborted,
      headers_sent: res.headersSent,
      writable_ended: res.writableEnded,
      writable_finished: res.writableFinished,
      socket_destroyed: Boolean(res.socket?.destroyed),
      duration_ms: durationMs,
    }, {
      severity: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warning' : 'info',
      correlationId,
    });
  };
  res.on('finish', () => finish('completed'));
  res.on('close', () => finish('closed'));
  next();
});

const gpuSampler = createGpuSampler();
const internetReachability = createInternetReachabilityProbe();
internetReachability.start();

function rejectOfflineCloudChatIfNeeded(res, agentId, text) {
  if (internetReachability.isReachable()) return false;
  if (/^\/\S/u.test(String(text || '').trim())) return false;
  const targetAgent = getEffectiveAgents().find(
    (entry) => entry.id === agentId || entry.name === agentId,
  );
  if (!targetAgent || !agentRequiresInternet(targetAgent)) return false;
  res.status(503).json({
    ok: false,
    error_code: 'agent_no_internet',
    error: 'No internet connection. This agent requires internet access. Switch to a local model (Ollama / HLI) or reconnect to the internet.',
  });
  return true;
}

function readTranscriptRecent(filePath, limit = 50, before = 0) {
  if (!fs.existsSync(filePath)) return { messages: [], offset: 0, history_complete: true };
  const text = fs.readFileSync(filePath, 'utf8');
  const messages = parseTranscriptText(text);
  const end = before > 0 ? Math.max(0, messages.length - before) : messages.length;
  return {
    messages: messages.slice(Math.max(0, end - limit), end),
    offset: Buffer.byteLength(text, 'utf8'),
    history_complete: end <= limit,
  };
}

function readTranscriptIncrement(filePath, offset = 0) {
  if (!fs.existsSync(filePath)) return { messages: [], offset: 0 };
  const stat = fs.statSync(filePath);
  let safeOffset = Number(offset) || 0;
  if (safeOffset < 0 || safeOffset > stat.size) safeOffset = 0;

  const fd = fs.openSync(filePath, 'r');
  try {
    const len = stat.size - safeOffset;
    if (len <= 0) return { messages: [], offset: stat.size };
    const buffer = Buffer.alloc(len);
    fs.readSync(fd, buffer, 0, len, safeOffset);
    const slice = buffer.toString('utf8');
    const messages = parseTranscriptText(slice, safeOffset);
    return { messages, offset: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

function conversationPreviewScopeKey() {
  const state = publicHashiState();
  const active = activeHashiConnection();
  return fingerprintText(JSON.stringify([
    bridgeMode(),
    state.authorization_namespace || '',
    state.authenticated_instance_id || '',
    state.active_connection || '',
    active?.remote_url || LEGACY_BRIDGE_U_API || '',
    bridgeMode() === 'offline' ? REPOSITORY_ROOT : '',
    bridgeConnectionRevision,
  ]));
}

async function readConversationProjectionPayload(agent, {
  limit = 60,
  before = 0,
  offset,
  messageCursor,
  sessionId,
  signal,
} = {}) {
  if (bridgeMode() === 'offline') {
    return offset === undefined
      ? readTranscriptRecent(agent.transcriptPath, limit, before)
      : readTranscriptIncrement(agent.transcriptPath, offset);
  }
  let response;
  if (bridgeMode() === 'remote-gateway') {
    response = await readWorkerChatProjection({
      agent,
      limit,
      offset,
      messageCursor,
      sessionId,
      signal,
    });
  } else {
    response = await bridgeRequest(
      legacyPreviewPath(agent.id, { limit, offset, messageCursor }),
      signal ? { signal } : {},
    );
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !Array.isArray(payload.messages)) {
    throw Object.assign(new Error(payload.error_code || payload.error || 'conversation_preview_unavailable'), {
      code: payload.error_code || 'conversation_preview_unavailable',
      status: response.status,
    });
  }
  return payload;
}

async function readConversationPreviewProjection({ scopeKey, agent, entry, signal }) {
  if (scopeKey !== conversationPreviewScopeKey()) {
    throw Object.assign(new Error('conversation_preview_connection_changed'), { code: 'conversation_preview_connection_changed' });
  }
  const primary = conversationSessionScope(agent);
  const indexedAgentSessionId = entry?.agent_session_id || entry?.session_id;
  const readCold = () => readColdPreviewPayload({
    readPage: (before, limit) => readConversationProjectionPayload(agent, { limit, before, signal }),
    readHistory: bridgeMode() === 'offline' ? undefined : async (request) => {
      const response = await bridgeRequest(agentHistoryPath(agent.id, request), signal ? { signal } : {});
      if (response.status === 404 || response.status === 501) {
        await response.body?.cancel().catch(() => {});
        return null;
      }
      if (!response.ok) throw Object.assign(new Error('agent_history_unavailable'), { status: response.status });
      return validateAgentHistoryPayload(await response.json(), request.limit);
    },
  });
  const canPoll = Boolean(entry?.preview || entry?.history_complete)
    && Number.isSafeInteger(entry?.offset) && entry.offset >= 0
    && (!primary.sessionId || !indexedAgentSessionId || primary.sessionId === indexedAgentSessionId)
    && (primary.contextGeneration == null || entry.context_generation == null
      || primary.contextGeneration === Number(entry.context_generation));
  let snapshot = !canPoll;
  // Resolve the live PAO primary on every read. Pinning the cached Session
  // would keep polling historical data after a primary change with stale metadata.
  let payload = canPoll
    ? await readConversationProjectionPayload(agent, {
      offset: entry.offset,
      messageCursor: entry.message_cursor,
      signal,
    })
    : await readCold();
  if (canPoll && (
    payload.cursor_reset === true
    || (Number.isSafeInteger(payload.offset) && payload.offset < entry.offset)
    || (Number.isSafeInteger(entry.message_cursor) && Number.isSafeInteger(payload.message_cursor)
      && payload.message_cursor < entry.message_cursor)
    || (payload.session_id && entry.session_id && payload.session_id !== entry.session_id)
    || (payload.context_generation != null && entry.context_generation != null
      && Number(payload.context_generation) !== Number(entry.context_generation))
    || (entry.transcript_generation && payload.transcript_generation
      && entry.transcript_generation !== payload.transcript_generation)
    || (entry.history_generation != null && payload.history_generation != null
      && entry.history_generation !== Number(payload.history_generation))
  )) {
    payload = await readCold();
    snapshot = true;
  }
  if (scopeKey !== conversationPreviewScopeKey()) {
    throw Object.assign(new Error('conversation_preview_connection_changed'), { code: 'conversation_preview_connection_changed' });
  }
  return { payload, snapshot };
}

function observeConversationPreview(agent, payload, { snapshot = false } = {}) {
  if (!Array.isArray(payload?.messages)) return;
  try {
    conversationPreviewStore.observe(conversationPreviewScopeKey(), agent, payload, { snapshot });
  } catch (error) {
    debugLog.record('conversation.preview_index_write_failed', {
      agent_id: agent?.id || agent?.name || null,
      exception_type: error?.constructor?.name || 'Error',
      error: String(error?.message || error),
    }, { severity: 'warning' });
  }
}


function getSessionInfo(agent) {
  return {
    model: agent.model || 'unknown',
    engine: agent.activeBackend || agent.active_backend || agent.engine || 'unknown',
    effort: agent.effort || '',
    updatedAt: null,
  };
}

let bridgeAgentsRequest = null;
let bridgeConnectionRevision = 0;
let bridgeIdentityLease = '';

async function verifyActiveHashiIdentity({ force = false } = {}) {
  const active = activeHashiConnection();
  if (!active) return '';
  const authorizationNamespace = fingerprintText(hashiConnections.sharedToken());
  const verified = await hashiGateway.verifiedInstanceId(active.id, { force });
  const current = activeHashiConnection();
  const currentAuthorizationNamespace = fingerprintText(hashiConnections.sharedToken());
  if (!current || current.id !== active.id || current.remote_url !== active.remote_url
      || currentAuthorizationNamespace !== authorizationNamespace) {
    throw new HashiConnectionError(
      'hashi_connection_changed',
      'HASHI connection changed while its identity was being verified.',
      409,
    );
  }
  const lease = JSON.stringify([
    active.id,
    active.remote_url,
    authorizationNamespace,
    verified,
  ]);
  if (bridgeIdentityLease && bridgeIdentityLease !== lease) {
    bridgeConnectionRevision += 1;
    conversationPreviewCoordinator.cancel();
    bridgeAgentsRequest = null;
    replaceLiveAgentSnapshot([]);
    backendCatalogueCache.clear();
  }
  bridgeIdentityLease = lease;
  return verified;
}

async function fetchBridgeAgents({ forceIdentity = false } = {}) {
  const authenticatedInstanceId = await verifyActiveHashiIdentity({ force: forceIdentity });
  const connection = activeHashiConnection();
  const authorizationNamespace = fingerprintText(hashiConnections.sharedToken());
  const revision = bridgeConnectionRevision;
  if (bridgeAgentsRequest?.revision === revision) return bridgeAgentsRequest.promise;
  const request = { revision, promise: null };
  request.promise = (async () => {
    try {
      const agentPath = bridgeMode() === 'remote-gateway'
        ? '/api/agents?include_inactive=1'
        : '/api/agents';
      const response = await bridgeRequest(agentPath);
      if (!response.ok) throw new Error(`HASHI /api/agents failed: ${response.status}`);
      const payload = await response.json();
      const authoritativeAgents = Array.isArray(payload?.agents) ? payload.agents : [];
      const assertCurrent = () => {
        const current = activeHashiConnection();
        if (revision !== bridgeConnectionRevision || current?.id !== connection?.id
            || current?.remote_url !== connection?.remote_url
            || fingerprintText(hashiConnections.sharedToken()) !== authorizationNamespace
            || (connection && hashiGateway.observedInstanceId(connection.id) !== authenticatedInstanceId)) {
          throw new HashiConnectionError('hashi_connection_changed', 'Departure source changed.', 409);
        }
      };
      assertCurrent();
      if (connection) {
        try {
          reconcileRosterDepartures({
            store: rosterLayoutStore, payload, connection, authenticatedInstanceId, assertCurrent,
          });
        } catch (error) {
          // Local group storage must not invalidate a healthy authenticated roster.
          // Recheck outside reconciliation: storage may wrap a failed commit fence.
          assertCurrent();
          if (error instanceof HashiConnectionError) throw error;
          try {
            debugLog.record('roster.reconciliation_failed', {
              error_code: error?.code || 'roster_reconciliation_failed',
              exception_type: error?.constructor?.name || 'Error',
            }, { severity: 'warning' });
          } catch { /* Advisory reporting cannot block the Agent roster either. */ }
        }
      }
      assertCurrent();
      replaceLiveAgentSnapshot(authoritativeAgents);
      return { ...payload, agents: authoritativeAgents };
    } catch (error) {
      if (revision === bridgeConnectionRevision) markLiveAgentsUnavailable();
      throw error;
    }
  })();
  bridgeAgentsRequest = request;
  try {
    return await request.promise;
  } finally {
    if (bridgeAgentsRequest === request) bridgeAgentsRequest = null;
  }
}

async function fetchBridgeHealth(options = {}) {
  const response = await bridgeRequest('/api/health', options);
  if (!response.ok) throw new Error(`HASHI /api/health failed: ${response.status}`);
  return response.json();
}

const BACKEND_CATALOGUE_CACHE_MS = 60_000;
const backendCatalogueCache = new ScopedEpochCache({
  ttlMs: BACKEND_CATALOGUE_CACHE_MS,
  maximum: 64,
});

async function captureBackendCatalogueTarget() {
  const active = activeHashiConnection();
  if (active) {
    const authorizationNamespace = fingerprintText(hashiConnections.sharedToken());
    const instanceId = await verifyActiveHashiIdentity({ force: true });
    const current = activeHashiConnection();
    const currentAuthorizationNamespace = fingerprintText(hashiConnections.sharedToken());
    if (!current || current.id !== active.id || current.remote_url !== active.remote_url
        || currentAuthorizationNamespace !== authorizationNamespace) {
      throw new HashiConnectionError(
        'hashi_connection_changed',
        'HASHI connection changed while the backend catalogue target was being captured.',
        409,
      );
    }
    return scopedEpochTarget({
      mode: 'remote-gateway',
      connectionId: active.id,
      endpoint: active.remote_url,
      authorizationNamespace,
      instanceId,
      schemaGeneration: 1,
      epoch: bridgeConnectionRevision,
    });
  }
  if (LEGACY_BRIDGE_U_API) {
    return scopedEpochTarget({
      mode: 'legacy-local',
      connectionId: 'legacy-local',
      endpoint: LEGACY_BRIDGE_U_API,
      authorizationNamespace: fingerprintText(BRIDGE_U_ADMIN_TOKEN || 'legacy-local'),
      instanceId: 'legacy-local',
      schemaGeneration: 1,
      epoch: bridgeConnectionRevision,
    });
  }
  throw new HashiConnectionError(
    'hashi_connection_unavailable',
    'Workbench is offline. Connect a HASHI instance to load the backend catalogue.',
    503,
  );
}

function publicBackendCatalogueTarget(target) {
  return {
    bridge_mode: target.mode,
    connection_id: target.connectionId,
    remote_url: target.endpoint,
    authorization_namespace: target.authorizationNamespace,
    authenticated_instance_id: target.instanceId,
    schema_generation: target.schemaGeneration,
    connection_epoch: target.epoch,
  };
}

async function fetchBridgeBackendCatalogue() {
  const target = await captureBackendCatalogueTarget();
  const payload = await backendCatalogueCache.get(target, async (frozen) => {
    const response = frozen.mode === 'remote-gateway'
      ? await hashiGateway.request('/api/backends/catalogue', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      }, frozen.connectionId)
      : await fetch(`${frozen.endpoint}/api/backends/catalogue`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
    if (!response.ok) {
      throw new Error(`HASHI /api/backends/catalogue failed: ${response.status}`);
    }
    const body = await response.json();
    if (!body || body.ok !== true || !body.backends || typeof body.backends !== 'object') {
      throw new Error('HASHI /api/backends/catalogue returned an invalid payload');
    }
    return body;
  });
  return { payload, target };
}

async function changeBridgeAgentRuntime(agentId, isActive) {
  const action = isActive ? 'start-agent' : 'stop-agent';
  const headers = { 'Content-Type': 'application/json' };
  if (BRIDGE_U_ADMIN_TOKEN) headers['X-Workbench-Token'] = BRIDGE_U_ADMIN_TOKEN;
  const response = await bridgeRequest(`/api/admin/${action}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ agent: agentId }),
  });
  const payload = await response.json().catch(() => ({}));
  const message = String(payload.message || payload.error || '').trim();
  const benignConflict = !response.ok && (
    (isActive && /already (?:running|starting)/i.test(message))
    || (!isActive && /not running/i.test(message))
  );
  if (!response.ok && !benignConflict) {
    const error = new Error(message || `bridge agent lifecycle failed: ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return { ...payload, ok: true, message };
}

function workbenchDeliveryPolicy(telegramMirror, clientId = 'hashi-workbench-v2') {
  return {
    type: 'hashi.frontend-delivery-policy',
    version: 2,
    scope: 'run',
    connector_id: 'session_api',
    client_id: clientId,
    targets: [{
      connector_id: 'telegram',
      role: 'mirror',
      enabled: telegramMirror === true,
    }],
  };
}

function telegramMirrorRequested(value) {
  if (value === false || value === 0) return false;
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return !['false', '0', 'off', 'no'].includes(normalized);
}

async function sendBridgeText(agentId, text, options = {}) {
  // Canvas handoff bodies include grant envelopes and private node content.
  // Bypass the optional content-capturing fetch observer for that path while
  // retaining content-free delivery telemetry in CanvasHandoffService.
  const fetchImpl = options.privateContent === true ? nativeFetch : fetch;
  const clientId = String(options.clientId || 'hashi-workbench-v2').slice(0, 128);
  const canonicalBridgeRequest = (apiPath, requestOptions = {}) => (
    options.bridgeRequest ? options.bridgeRequest(apiPath, requestOptions) : bridgeRequest(apiPath, requestOptions, fetchImpl)
  );
  const capabilities = await probeFrontendTextCapabilities({
    bridgeRequest: canonicalBridgeRequest,
    signal: options.signal,
  });
  const delivery = await deliverFrontendMessage({
    bridgeRequest: canonicalBridgeRequest,
    agentId,
    sessionId: options.sessionId,
    contextGeneration: options.contextGeneration,
    text: String(text || ''),
    files: [],
    idempotencyKey: options.idempotencyKey || options.conversationId || crypto.randomUUID(),
    originatedAt: options.originatedAt,
    sourceMessageId: options.sourceMessageId,
    surface: 'workbench',
    clientId,
    deliveryPolicy: workbenchDeliveryPolicy(
      options.privateContent !== true && options.deliverToTelegram !== false,
      clientId,
    ),
    capabilities,
    signal: options.signal,
  });
  const body = JSON.stringify(delivery);
  return {
    ok: true,
    status: 202,
    contentType: 'application/json; charset=utf-8',
    body,
  };
}


const minatoMcpRouter = createMinatoMcpRouter({
  debugLog,
  projectList: () => ({ projects: listProjects() }),
  listAgents: () => getAgents(),
  logQuery: async ({ project, limit, since }) => {
    const entries = readEntries(project, {
      limit: Math.min(Number(limit || 200), 1000),
      since: since || null,
    });
    return { entries, count: entries.length };
  },
  logAppend: async (payload) => {
    appendStructuredActivity(payload);
    return { ok: true };
  },
  logProjectChat: async ({ agent, project, limit }) => {
    const response = await bridgeRequest(
      `/api/project-chat/${encodeURIComponent(agent)}/${encodeURIComponent(project)}?limit=${Math.max(1, Math.min(Number(limit || 100), 500))}`,
    );
    if (!response.ok) {
      const error = new Error(`Bridge project chat request failed with status ${response.status}`);
      error.status = response.status;
      error.error = await response.text();
      throw error;
    }
    return response.json();
  },
  chatSend: async ({ agentId, text }) => {
    const sourceMessageId = `minato-mcp:${crypto.randomUUID()}`;
    const response = await sendBridgeText(agentId, text, {
      idempotencyKey: sourceMessageId,
      sourceMessageId,
      originatedAt: new Date().toISOString(),
    });
    if (!response.ok) {
      const error = new Error(`Bridge chat request failed with status ${response.status}`);
      error.status = response.status;
      error.error = response.body;
      throw error;
    }
    try {
      return JSON.parse(response.body);
    } catch {
      return { ok: true, raw: response.body };
    }
  },
  chatGetHistory: async ({ agentId, limit }) => {
    const agent = getAgentMap().get(agentId);
    if (!agent) {
      const error = new Error(`agent '${agentId}' not found`);
      error.status = 404;
      throw error;
    }
    return readTranscriptRecent(agent.transcriptPath, Math.max(1, Math.min(Number(limit || 50), 200)));
  },
  chatPoll: async ({ agentId, offset }) => {
    const agent = getAgentMap().get(agentId);
    if (!agent) {
      const error = new Error(`agent '${agentId}' not found`);
      error.status = 404;
      throw error;
    }
    return readTranscriptIncrement(agent.transcriptPath, Math.max(0, Number(offset || 0)));
  },
  kasumiRead: (record) => readKasumiArtefact(kasumiMcpClient, record),
  kasumiCall: (request) => callKasumiTool(kasumiMcpClient, request),
  // The browser port resolves callers from server-held Bridge credentials.
  // The Agent gateway listener sets req.agentPrincipal after its shared-token
  // check, so one router serves both audiences without a second tool surface.
  callerResolver: (req) => (
    req?.agentPrincipal || minatoCallerResolver(req)
  ),
  capabilityProviders: [
    minatoSurfaceProvider,
    minatoSurfaceV2Provider,
    minatoSurfaceV3Provider,
    minatoSuperloopProvider,
    minatoShimantoProvider,
    minatoProfileProvider,
    minatoOperationProvider,
    minatoWorkflowRunProvider,
    ...(CANVAS_AGENT_OPERATIONS_ENABLED ? [minatoCanvasProvider] : []),
  ],
});
app.use('/api/minato/mcp/v1', minatoMcpRouter);

app.use('/api/minato/surface/v1', createMinatoSurfaceRouter({
  service: minatoSurfaceService,
}));
app.use('/api/minato/surface/v2', createMinatoSurfaceV2Router({
  service: minatoSurfaceV2Service,
}));
app.use('/api/minato/surface/v3', createMinatoSurfaceV3Router({
  service: minatoSurfaceV3Service,
}));
app.use('/api/minato/profiles/v1', createMinatoProfileRouter({
  store: minatoProfileStore,
}));
app.use('/api/minato/portability/v1', createMinatoSurfacePortabilityRouter({
  service: minatoSurfacePortabilityService,
}));
app.use('/api/minato/shimanto/v1', createShimantoRouter({
  store: minatoShimantoStore,
}));
app.use('/api/minato/operations/v1', createMinatoOperationRouter({
  service: minatoOperationService,
}));

app.use('/api/preview-assets', createPreviewAssetRouter({
  assetStore: previewAssetStore,
  debugLog,
  previewService,
}));

app.use('/api/artefacts', createArtefactRouter({
  debugLog,
  previewService,
  sourceStore: officeSourceStore,
  store: artefactStore,
}));

app.use('/api/artefact-imports/office', createOfficeImportRouter({
  debugLog,
  service: officeImportService,
}));

app.use('/api/artefact-imports/word', createWordImportRouter({
  debugLog,
  service: wordImportService,
}));

// Deleting a Canvas node must delete its HAL rule in the same operation. This
// runs inside the Canvas command route so an API call cannot bypass the UI
// cascade and leave an invisible rule running.
const deleteHalRulesForCanvas = async (canvasId, nodes) => {
  for (const node of nodes) {
    await deleteHalRule({
      gateway: hashiGateway,
      getActiveConnection: () => activeHashiConnection()?.id || null,
      ruleId: node.data.hal_rule_id,
      canvasId,
      instanceId: node.data.hal_instance_id || '',
    });
  }
};

// A Canvas `sent_to` connection to an Agent is the route HAL dispatches on.
// Saving it has to move the rule on HASHI; the rule list is read first so a
// refusal can be decided before the Canvas revision is written.
const listCanvasHalRules = async () => {
  const connectionId = activeHashiConnection()?.id || null;
  if (!connectionId) throw new Error('hal_hashi_unavailable');
  const response = await hashiGateway.request(
    '/api/v1/hal/rules',
    { method: 'GET', headers: { Accept: 'application/json' } },
    connectionId,
  );
  if (!response.ok) throw new Error('hal_hashi_unavailable');
  let body = null;
  try {
    body = JSON.parse(await response.text());
  } catch {
    body = null;
  }
  if (body?.ok !== true || !Array.isArray(body.rules)) throw new Error('hal_hashi_unavailable');
  return body.rules;
};

const canvasRouterOptions = {
  accessGrantService: canvasAccessGrants,
  artefactStore,
  blueboxService: canvasBlueboxService,
  debugLog,
  deleteHalRules: deleteHalRulesForCanvas,
  disableHalRule: (canvasId, node) => disableCanvasHalRule({
    gateway: hashiGateway,
    getActiveConnection: () => activeHashiConnection()?.id || null,
    ruleId: node.data.hal_rule_id,
    instanceId: node.data.hal_instance_id || '',
    canvasId,
    nodeId: node.id,
  }),
  listHalRules: listCanvasHalRules,
  retargetHalRule: (item) => retargetCanvasHalRule(canvasHalRetargetRequest(item, {
    gateway: hashiGateway,
    getActiveConnection: () => activeHashiConnection()?.id || null,
  })),
  deliverSessionMessage: sendBridgeText,
  deviceKeyStore: canvasDeviceKeyStore,
  enterpriseKeyStore: canvasEnterpriseKeyStore,
  getAgentMap,
  store: canvasService,
  workflowPackageRoot,
};
const canvasApiRouter = createCanvasRouter(canvasRouterOptions);
app.use('/api/canvases', canvasApiRouter);

app.use('/api/canvas-blueboxes', createCanvasBlueboxRouter({
  service: canvasBlueboxService,
}));

app.use('/api/workflow-runs', createWorkflowRunRouter({
  store: workflowRunStore,
  captureTarget: (req) => captureWorkflowInvocationTarget(req, {
    registry: hashiConnections,
    gateway: hashiGateway,
  }),
  debugLog,
}));

app.use('/api/workflow-packages', createWorkflowPackageRouter({
  root: workflowPackageRoot,
  debugLog,
}));

app.use('/api/workbench/events', createWorkbenchEventRouter({
  events: canvasEvents,
  sessionToken: workbenchEventSessionToken,
}));
app.use('/api/event-automations', heaStore && heaEngine ? createHeaRouter({
  store: heaStore,
  engine: heaEngine,
  gateway: hashiGateway,
  getActiveConnection: activeHashiConnection,
  getConnection: id => hashiConnections.get(id),
}) : (_req, res) => res.status(503).json({ ok: false, error_code: 'hea_store_unavailable' }));
const halApiRouter = createHalProxyRouter({
  gateway: hashiGateway,
  getCanvasDocument: (id, options) => canvasService.get(id, options).document,
  getActiveConnection: () => activeHashiConnection()?.id || null,
  listConnections: () => hashiConnections.list(),
  debugLog,
});
app.use('/api/hal', halApiRouter);
// Blackboard M1: the mode's REST surface, proxied to the active HASHI
// connection. Same-origin for the browser; no new port or credential.
app.use('/api/v1/blackboards', createBlackboardRouter({
  gateway: hashiGateway,
  getActiveConnection: activeHashiConnection,
  listConnections: () => hashiConnections.list(),
  debugLog,
}));
// Supervision M1: fleet switches, managed instances and dispatch, forwarded to
// the HASHI instance the console names. Same-origin for the browser.
app.use('/api/v1/supervision', createSupervisionRouter({
  gateway: hashiGateway,
  getActiveConnection: activeHashiConnection,
  listConnections: () => hashiConnections.list(),
  debugLog,
}));
app.use('/api/chat/unread-state', createChatUnreadRouter({ store: chatUnreadStore }));
app.use('/api/chat/drafts', createChatDraftRouter({
  store: chatDraftStore,
  attachmentStore: chatDraftAttachmentStore,
  debugLog,
}));
app.use('/api/chat/pins', createChatPinRouter({ store: chatPinStore }));
app.use('/api/chat/auto-draft-reply', createAutoDraftReplyRouter({
  store: autoDraftReplyStore,
  fetchImpl: nativeFetch,
  log: (event, details) => debugLog.record(event, details),
}));
app.use('/api/chat/insight-sections', createInsightSectionRouter({ store: insightSectionStore }));
app.use('/api/chat/notepad', createAgentNotepadRouter({ store: agentNotepadStore }));
app.use('/api/chat/search', createChatSearchRouter({ service: new ChatSearchService({
  registry: hashiConnections, gateway: hashiGateway, debugLog, fetchImpl: nativeFetch,
  readProjection: createChatProjectionReader({ registry: hashiConnections, gateway: hashiGateway,
    readJson: readSearchJson, fetchImpl: nativeFetch }),
}) }));
const agentAvatarStore = new AgentAvatarStore();
// User (non-bundled) avatar packs are user data: they live in the state
// directory and are served from there, never from the packaged UI bundle.
// A controlled per-asset route rather than a directory mount: the catalogue
// decides what may be published, so a pack folder cannot expose notes, extra
// pages or files from a pack that failed verification.
app.use('/api/user-avatars', createUserAvatarAssetRouter({ store: agentAvatarStore }));
const userProfileStore = new UserProfileStore({ avatarStore: agentAvatarStore });
app.use('/api/user-profile', createUserProfileRouter({
  store: userProfileStore,
}));
app.use('/api/self-update', express.json({ limit: '16kb' }), createSelfUpdateRouter({
  // The auto-update window reuses the /start handler, which needs the real
  // listening port for the update sidecar's readiness probe. Resolved lazily:
  // the server is listening by the time a tick can fire.
  getListeningPort: () => {
    const address = server?.address?.();
    return address && typeof address === 'object' ? address.port : 0;
  },
}));
app.use('/api', createAgentAvatarRouter({
  store: agentAvatarStore,
  getConnection: () => hashiConnections.active(),
  getInstanceIdentity: connection => hashiGateway.verifiedInstanceId(connection.id),
  getCredentialFingerprint: () => fingerprintText(hashiConnections.sharedToken()),
  debugLog,
}));
app.use('/api', createPermissionPromptRouter({
  connectionForRequest: mutationConnectionForRequest,
  bridgeForConnection: mutationBridgeRequest,
}));
app.use('/api', createRunQuestionRouter({
  connectionForRequest: mutationConnectionForRequest,
  bridgeForConnection: mutationBridgeRequest,
}));
app.use('/api', createAgentActivityRouter({
  connectionForRequest: mutationConnectionForRequest,
  bridgeForConnection: mutationBridgeRequest,
}));
app.use('/api', createAgentDocumentRouter({
  connectionForRequest: mutationConnectionForRequest,
  bridgeForConnection: mutationBridgeRequest,
}));

app.use('/api/canvas-agent/grants', createCanvasGrantRouter({
  grants: canvasAccessGrants,
  canvasService,
  getAgentMap,
  debugLog,
}));

app.use('/api/canvas-agent/proposals', createCanvasProposalRouter({
  proposalService: canvasProposalService,
  proposals: canvasProposalStore,
  debugLog,
}));

app.use('/api/canvas-agent/sources', createCanvasSourceRouter({
  bindings: canvasBindingStore,
  canvasService,
  sourceService: canvasSourceService,
}));

if (fs.existsSync(KASUMI_APP_DIR)) {
  app.use('/kasumi-app', express.static(KASUMI_APP_DIR, {
    fallthrough: false,
    index: 'index.html',
    setHeaders(response) {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Cross-Origin-Resource-Policy', 'same-site');
      response.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
          + "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' "
          + "ws://127.0.0.1:* ws://localhost:*; frame-ancestors http://127.0.0.1:* "
          + "http://localhost:*; object-src 'none'; base-uri 'self'",
      );
    },
  }));
}

function resetHashiConnectionCaches() {
  conversationPreviewCoordinator.cancel();
  bridgeConnectionRevision += 1;
  bridgeIdentityLease = '';
  bridgeAgentsRequest = null;
  replaceLiveAgentSnapshot([]);
  hashiSseBridge?.syncActiveConnection({ force: true });
  backendCatalogueCache.clear();
}

function sendHashiConnectionError(res, error) {
  const status = error instanceof HashiConnectionError
    ? error.status
    : (Number.isInteger(Number(error?.status)) ? Number(error.status) : 500);
  return res.status(status).json({
    ok: false,
    error_code: error?.code || 'hashi_connection_failed',
    error: String(error?.message || error),
  });
}

function hashiConnectionAuditView(connection) {
  if (!connection) return null;
  return {
    instance_id: connection.id,
    remote_url: connection.remote_url,
    enabled: connection.enabled,
  };
}

function recordManualHashiConnectionChange(req, action, previous, current) {
  const enabledChanged = action === 'updated'
    && previous?.enabled !== current?.enabled;
  debugLog.record('hashi.connection.manual_changed', {
    actor: 'workbench_api_client',
    actor_identity: null,
    actor_identity_available: false,
    action,
    method: req.method,
    route: req.route?.path || req.path,
    instance_id: current?.id || previous?.id || null,
    previous: hashiConnectionAuditView(previous),
    current: hashiConnectionAuditView(current),
    reason_code: enabledChanged
      ? current?.enabled ? 'manually_enabled' : 'manually_disabled'
      : `manual_${action}`,
  });
}

app.use('/api/hashi/shared-token', createHashiSharedTokenRouter({
  registry: hashiConnections,
  gateway: hashiGateway,
}));

app.get('/api/hashi/connectivity', async (_req, res) => {
  const snapshot = await readPeerConnectivity({ registry: hashiConnections });
  res.set('Cache-Control', 'private, no-store').json(snapshot);
});

app.get('/api/hashi/connections', async (req, res) => {
  try {
    const state = publicHashiState();
    const shouldProbe = ['1', 'true', 'yes'].includes(String(req.query.probe || '').toLowerCase());
    const probes = shouldProbe
      ? await Promise.all(state.connections
        .filter((connection) => connection.enabled)
        .map((connection) => hashiGateway.probe(connection.id)))
      : [];
    return res.json({ ok: true, ...state, probes });
  } catch (error) {
    return sendHashiConnectionError(res, error);
  }
});

app.post('/api/hashi/connections', (req, res) => {
  try {
    const connection = hashiConnections.create(req.body || {});
    resetHashiConnectionCaches();
    recordManualHashiConnectionChange(req, 'created', null, connection);
    return res.status(201).json({ ok: true, connection, ...publicHashiState() });
  } catch (error) {
    return sendHashiConnectionError(res, error);
  }
});

app.patch('/api/hashi/connections/:connectionId', (req, res) => {
  try {
    const previous = hashiConnections.get(req.params.connectionId);
    const connection = hashiConnections.update(req.params.connectionId, req.body || {});
    resetHashiConnectionCaches();
    recordManualHashiConnectionChange(req, 'updated', previous, connection);
    return res.json({ ok: true, connection, ...publicHashiState() });
  } catch (error) {
    return sendHashiConnectionError(res, error);
  }
});

app.delete('/api/hashi/connections/:connectionId', async (req, res) => {
  try {
    const connection = hashiConnections.remove(req.params.connectionId);
    // A skipped record is deleted from its own slot, so a duplicate or
    // malformed row can be cleared while a healthy row with the same id stays:
    // that connection still exists and keeps its credential.
    const stillRegistered = hashiConnections.list().some((item) => item.id === connection.id);
    // A credential that outlives its connection is an orphaned secret, and a
    // re-created connection with the same id would silently inherit it.
    if (!stillRegistered) {
      try { await hashiConnections.forgetAdminToken(connection.id); } catch { /* reported below as removed */ }
    }
    resetHashiConnectionCaches();
    recordManualHashiConnectionChange(req, 'removed', connection, null);
    return res.json({ ok: true, removed: connection.id, ...publicHashiState() });
  } catch (error) {
    return sendHashiConnectionError(res, error);
  }
});

// The target instance's own admin token, saved for ONE connection. It is what
// the command panel offers to that instance when the Remote cannot supply its
// local credential. The value is never returned; only whether it exists.
function sendConnectionAdminTokenError(res, error) {
  const code = String(error?.code || 'connection_admin_token_failed');
  const status = code === 'connection_admin_token_invalid'
    || code === 'connection_admin_token_connection_invalid' ? 400
    : code === 'connection_admin_token_env_locked' ? 409
      : error instanceof HashiConnectionError ? error.status : 500;
  return res.status(status).json({ ok: false, error_code: code, error: String(error?.message || '') });
}

app.put('/api/hashi/connections/:connectionId/admin-token', async (req, res) => {
  try {
    const state = await hashiConnections.setAdminToken(
      req.params.connectionId, req.body?.token, req.body?.expected_remote_url,
    );
    recordManualHashiConnectionChange(req, 'admin-token-saved', null, hashiConnections.get(state.connection_id));
    return res.json({ ok: true, ...state, ...publicHashiState() });
  } catch (error) {
    return sendConnectionAdminTokenError(res, error);
  }
});

app.delete('/api/hashi/connections/:connectionId/admin-token', async (req, res) => {
  try {
    const state = await hashiConnections.clearAdminToken(req.params.connectionId);
    recordManualHashiConnectionChange(req, 'admin-token-cleared', null, hashiConnections.get(state.connection_id));
    return res.json({ ok: true, ...state, ...publicHashiState() });
  } catch (error) {
    return sendConnectionAdminTokenError(res, error);
  }
});

app.post('/api/hashi/connections/:connectionId/select', async (req, res) => {
  try {
    const target = hashiConnections.get(req.params.connectionId);
    if (!target.enabled) {
      throw new HashiConnectionError(
        'hashi_connection_disabled',
        'Disabled HASHI connection cannot be selected.',
        409,
      );
    }
    const probe = await hashiGateway.probe(target.id);
    // A rejected credential keeps its 401/403 and code here: selection is where
    // the operator learns the token is wrong, so a blanket 503 would hide it.
    const selectionError = connectionSelectionError(probe, target);
    if (selectionError) throw selectionError;
    const current = hashiConnections.get(target.id);
    if (current.remote_url !== target.remote_url || current.enabled !== target.enabled) {
      throw new HashiConnectionError(
        'hashi_connection_changed',
        'HASHI connection changed while it was being verified; try again.',
        409,
      );
    }
    const connection = hashiConnections.select(target.id);
    resetHashiConnectionCaches();
    return res.json({ ok: true, connection, probe, ...publicHashiState() });
  } catch (error) {
    return sendHashiConnectionError(res, error);
  }
});

app.post('/api/hashi/connections/:connectionId/probe', async (req, res) => {
  try {
    return res.json({ ok: true, probe: await hashiGateway.probe(req.params.connectionId) });
  } catch (error) {
    return sendHashiConnectionError(res, error);
  }
});

app.post('/api/hashi/connections/:connectionId/start-hashi', express.json({ limit: '4kb' }), async (req, res) => {
  try {
    const connection = hashiConnections.get(req.params.connectionId);
    const reason = String(req.body?.reason || 'workbench_start_inactive_hashi').slice(0, 200);
    const result = await hashiGateway.startHashi(connection.id, { reason });
    if (result.ok) {
      const running = result.body?.status?.hashi_running === true;
      hashiAutoDiscovery.observeGatewayLiveness(connection.id, connection.remote_url, {
        hashiStatus: running ? 'active' : 'starting',
        workbenchOnline: running,
        canStartHashi: true,
        reasonCode: running ? 'authenticated_gateway_ready' : 'hashi_starting',
        httpStatus: result.status,
      });
      if (running) hashiSseBridge?.notifyConnectionActive?.(connection.id);
    }
    return res.status(result.ok ? 200 : (result.status || 503)).json({
      ok: result.ok,
      started: Boolean(result.body?.started),
      already_running: Boolean(result.body?.already_running),
      status: result.body?.status || null,
      error: result.ok ? null : String(result.body?.error || `HTTP ${result.status}`),
      ...publicHashiState(),
    });
  } catch (error) {
    return sendHashiConnectionError(res, error);
  }
});

// Explicit, bounded single-flight recheck reusing the existing discovery owner.
// No new timer, no fetch-on-render; repeated clicks coalesce into the one
// in-flight refresh already guarded by HashiAutoDiscovery.
//
// `connection_id` is the instance the diagnostics panel is showing. The
// recheck must probe that connection — not the active backend — or an offline
// card would stay inside its failed-route cooldown while a different instance
// was probed in its place.
app.post('/api/hashi/discovery/recheck', express.json({ limit: '8kb' }), async (req, res) => {
  try {
    const connectionId = String(req.body?.connection_id || '').trim();
    const refresh = await hashiAutoDiscovery.manualRecheck({ connectionId });
    return res.json({
      ok: true,
      trigger: 'manual',
      connection_id: connectionId,
      probed: refresh?.probed === true,
      skipped: String(refresh?.skipped || ''),
      added: (refresh?.added || []).map((connection) => connection.id),
      updated: (refresh?.updated || []).map((connection) => connection.id),
      removed: (refresh?.removed || []).map((connection) => connection.id),
      ...publicHashiState(),
    });
  } catch (error) {
    return sendHashiConnectionError(res, error);
  }
});

// Single-flight diagnostics runs per connection. Only the explicit

// diagnostics endpoint uses it; no timer or render path touches it.

const diagnosticsInFlight = new Map();

// In-flight key includes the Remote URL so a URL edit (same saved connection
// id, different target) starts a fresh run instead of coalescing with the
// stale-target run.
function diagnosticsInFlightKey(connection) {
  return `${connection?.id || ''}|${String(connection?.remote_url || '').trim()}`;
}

// Explicit, user-triggered local diagnostics. A loopback Remote URL runs the
// real Windows doctor once (bounded, with UAC only for -Repair); a remote
// target or an unresolved controller path returns on-target copy-command
// guidance instead. Never runs on a timer and never blocks other routes.
app.post('/api/hashi/connections/:connectionId/diagnostics', express.json({ limit: '8kb' }), async (req, res) => {

  try {

    const connection = hashiConnections.get(req.params.connectionId);

    const repair = req.body?.repair === true;

    const local = isLocalRemoteUrl(connection.remote_url) && process.platform === 'win32';

    const port = remoteUrlPort(connection.remote_url);

    // Explicit user-triggered, bounded single-flight: rapid repeat clicks

    // coalesce onto the one in-flight run for this connection (local and

    // remote targets alike). No timer or background owner ever calls this

    // path.

    const inFlightKey = diagnosticsInFlightKey(connection);
    if (diagnosticsInFlight.has(inFlightKey)) {

      return res.json({

        ok: true,

        skipped: true,

        reason_code: 'diagnostics_in_flight',

        diagnostics: null,

        probe_status: null,

        repair_applicable: false,

        repair_reason: 'diagnostics_in_flight',

        guidance: diagnosticsGuidance({ connection, port }),

      });

    }

    diagnosticsInFlight.set(inFlightKey, true);

    try {

      // One bounded, explicit route probe for the exact selected target. It

      // runs once per user-triggered diagnostics request and never on a timer,

      // providing fresh evidence for network reachability, gateway

      // availability and authentication even when the target is offline. A

      // probe that cannot run stays honestly unknown.

      //

      // Repair requests probe too: a repair must be judged against the route
      // as it is now, not against the report that made the button appear.
      const probeStatus = await probeDiagnosticsTarget(hashiGateway, connection);

      // Verified route: this PC authenticated to the selected target on the
      // exact port. A target that already answers never gets an advertised
      // firewall repair, even when the local rule's name does not match the
      // template name the doctor looks for.
      //
      // `hashiConnections.get()` returns the saved configuration only; the
      // discovery status is assembled separately for the public state, so the
      // current observation has to be read from its owner as a fallback.
      const cachedStatus = connection?.discovery_status
        || hashiAutoDiscovery.discoveryStatus(connection.id, connection.remote_url);
      const routeEvidence = probeStatus || cachedStatus;
      const routeVerified = routeVerifiedFromStatus(routeEvidence);

      if (!local || port === null) {

        return res.json({

          ok: true,

          local: false,

          reason_code: 'remote_target_or_non_windows',

          diagnostics: null,

          probe_status: probeStatus,

          repair_applicable: false,

          repair_reason: 'repair_unavailable_manual_only',

          guidance: diagnosticsGuidance({ connection, port }),

        });

      }

      const { ctlPath, hashiRoot } = resolveRemoteCtlPathFor(connection.id, process.env);

      if (!ctlPath) {

        return res.json({

          ok: true,

          local: true,

          diagnostics_available: false,

          reason_code: 'ctl_path_unresolved',

          diagnostics: null,

          probe_status: probeStatus,

          repair_applicable: false,

          repair_reason: 'repair_unavailable_manual_only',

          guidance: diagnosticsGuidance({ connection, port }),

        });

      }

      // One bounded, explicit /health observation binds the doctor run to the

      // exact selected instance before any (potentially elevated) work.

      // A repair request that arrives while the target already answers would
      // only run an elevated no-op, or touch rules the working route does not
      // need. Judge it against the route as it is right now and refuse with
      // the evidence that made it unnecessary.
      if (repair && routeVerified) {
        return res.json({
          ok: true,
          local: true,
          diagnostics_available: false,
          repair_requested: true,
          repair_refused: true,
          repair_refused_reason: 'route_verified_no_repair_needed',
          reason_code: 'repair_not_applicable',
          diagnostics: null,
          probe_status: probeStatus,
          repair_applicable: false,
          repair_reason: 'route_verified_no_repair_needed',
          guidance: diagnosticsGuidance({ connection, ctlPath, hashiRoot, port }),
        });
      }

      const health = await fetchLoopbackRemoteHealth({

        remoteUrl: connection.remote_url,

        sharedToken: hashiConnections.sharedToken(),

      });

      const readOnly = await runRemoteDoctor({ ctlPath, hashiRoot, repair: false, port });

      if (!readOnly.ok || !readOnly.parsed) {

        return res.json({

          ok: false,

          execution_failed: true,

          local: true,

          diagnostics_available: true,

          repair_requested: repair,

          reason_code: readOnly.reason_code || 'doctor_execution_failed',

          error: readOnly.timed_out

            ? 'The Windows doctor did not finish in time.'

            : 'The Windows doctor could not produce a diagnostic report.',

          exit_code: readOnly.code,

          timed_out: readOnly.timed_out,

          diagnostics: null,

          probe_status: probeStatus,

          repair_applicable: false,

          repair_reason: 'repair_unavailable_diagnostics_failed',

          stderr: readOnly.stderr.slice(0, 2000),

          guidance: diagnosticsGuidance({ connection, ctlPath, hashiRoot, port }),

        });

      }

      // Another saved connection targeting the exact same endpoint is
      // authoritative knowledge of who owns it; a doctor report governing a
      // different instance must never be attributed here.
      const knownEndpointOwner = String(
        hashiConnections.list().find(
          (candidate) => candidate.id !== connection.id
            && candidate.remote_url === connection.remote_url,
        )?.id || '',
      ).trim();

      const binding = evaluateDoctorBinding({
        connection,
        health,
        doctor: readOnly.parsed,
        hashiRoot,
        knownEndpointOwner,
      });

      // Race protection: the saved connection may have been edited (URL/port
      // change, removal) while the doctor ran. Results are only ever
      // attributed when the saved target still matches the request target.
      const currentConnection = hashiConnections.get(connection.id);
      if (!currentConnection || currentConnection.remote_url !== connection.remote_url) {
        return res.json({
          ok: true,
          local: true,
          diagnostics_available: true,
          connection_changed: true,
          reason_code: 'connection_changed',
          diagnostics: null,
          probe_status: probeStatus,
          repair_applicable: false,
          repair_reason: 'repair_unavailable_conflicting',
          guidance: null,
        });
      }

      if (binding.verdict === 'unverified_local') {
        // Remote /health was unreachable, the doctor still produced a valid
        // local report, and nothing contradicts the selected target. Show it
        // as an unverified local diagnosis: it is never cached as verified
        // Remote health and an explicitly requested repair is refused under
        // the existing identity policy (no automatic retry either).
        return res.json({
          ok: true,
          local: true,
          diagnostics_available: true,
          repair_requested: repair,
          repair_refused: repair,
          unverified_local: true,
          reason_code: binding.reason_code,
          binding,
          exit_code: readOnly.code,
          timed_out: readOnly.timed_out,
          diagnostics: readOnly.parsed,
          probe_status: probeStatus,
          repair_applicable: false,
          repair_reason: 'repair_unavailable_unverified',
          stderr: readOnly.stderr.slice(0, 2000),
          guidance: diagnosticsGuidance({ connection, ctlPath, hashiRoot, port }),
        });
      }

      if (!binding.ok) {
        // Attribution failure: never cache this report under the selected
        // connection and never present it as that instance's own diagnostic
        // state. The previously verified snapshot (if any) remains intact and
        // keeps its real age. No repair runs and nothing retries on its own.
        return res.json({
          ok: true,
          local: true,
          diagnostics_available: true,
          repair_requested: repair,
          repair_refused: repair,
          reason_code: binding.reason_code,
          binding,
          exit_code: readOnly.code,
          timed_out: readOnly.timed_out,
          diagnostics: null,
          probe_status: probeStatus,
          repair_applicable: false,
          repair_reason: 'repair_unavailable_conflicting',
          stderr: readOnly.stderr.slice(0, 2000),
          guidance: diagnosticsGuidance({ connection, ctlPath, hashiRoot, port }),
        });
      }

      // Identity binding verified: attribute the report to the selected
      // instance and update its cached LAN snapshot.
      if (readOnly.parsed?.lan_readiness) {
        hashiAutoDiscovery.captureLanReadiness(
          connection.id,
          connection.remote_url,
          readOnly.parsed.lan_readiness,
        );
      }

      // Repair is only ever advertised and executed when the confirmed
      // diagnosis contains a firewall fault the existing repair action can
      // actually fix. A stale or over-eager repair request is refused
      // honestly instead of pretending to have fixed anything.
      const applicability = repairApplicability({
        binding,
        doctor: readOnly.parsed,
        ctlPath,
        local: true,
        routeVerified,
      });

      if (repair && !applicability.applicable) {
        return res.json({
          ok: true,
          local: true,
          diagnostics_available: true,
          repair_requested: true,
          repair_refused: true,
          repair_refused_reason: applicability.reason,
          reason_code: 'repair_not_applicable',
          binding,
          exit_code: readOnly.code,
          timed_out: readOnly.timed_out,
          diagnostics: readOnly.parsed,
          probe_status: probeStatus,
          repair_applicable: false,
          repair_reason: applicability.reason,
          stderr: readOnly.stderr.slice(0, 2000),
          guidance: diagnosticsGuidance({ connection, ctlPath, hashiRoot, port }),
        });
      }

      let result = readOnly;

      if (repair) {

        result = await runRemoteDoctor({ ctlPath, hashiRoot, repair: true, port });

        if (!result.ok || !result.parsed) {

          return res.json({

            ok: false,

            execution_failed: true,

            local: true,

            diagnostics_available: true,

            repair_requested: true,

            reason_code: result.reason_code || 'doctor_execution_failed',

            error: result.timed_out

              ? 'The Windows repair did not finish in time.'

              : 'The Windows repair could not produce a result.',

            exit_code: result.code,

            timed_out: result.timed_out,

            diagnostics: null,

            probe_status: null,

            repair_applicable: false,

            repair_reason: 'repair_unavailable_diagnostics_failed',

            stderr: result.stderr.slice(0, 2000),

            guidance: diagnosticsGuidance({ connection, ctlPath, hashiRoot, port }),

          });

        }

      }

      const finalApplicability = repairApplicability({
        binding,
        doctor: result.parsed,
        ctlPath,
        local: true,
        routeVerified,
      });

      return res.json({

        ok: true,

        local: true,

        diagnostics_available: true,

        repair_requested: repair,

        repair_refused: false,

        reason_code: binding.reason_code,

        binding,

        exit_code: result.code,

        timed_out: result.timed_out,

        diagnostics: result.parsed,

        repair_outcome: result.parsed?.repair || null,

        probe_status: probeStatus,

        repair_applicable: finalApplicability.applicable,

        repair_reason: finalApplicability.reason,

        stderr: result.stderr.slice(0, 2000),

        guidance: diagnosticsGuidance({ connection, ctlPath, hashiRoot, port }),

      });

    } finally {

      diagnosticsInFlight.delete(inFlightKey);

    }

  } catch (error) {

    return sendHashiConnectionError(res, error);

  }

});

app.get('/api/runtime-summary', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const internetReachable = internetReachability.isReachable();
  try {
    await fetchBridgeAgents({ forceIdentity: true });
    return res.json({
      bridgeMode: bridgeMode(),
      hashi: publicHashiState(),
      runtimeRunId: RUNTIME_RUN_ID,
      sourceCommit: SOURCE_COMMIT,
      sourceBranch: SOURCE_BRANCH,
      internet_reachable: internetReachable,
      agents: getRuntimeAgentSummaries(),
    });
  } catch (error) {
    return res.json({
      bridgeMode: bridgeMode(),
      hashi: publicHashiState(),
      runtimeRunId: RUNTIME_RUN_ID,
      sourceCommit: SOURCE_COMMIT,
      sourceBranch: SOURCE_BRANCH,
      internet_reachable: internetReachable,
      agents: getRuntimeAgentSummaries(),
      warning: String(error.message || error),
    });
  }
});

app.get('/api/conversation-previews', (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const mode = normalizeConversationPreviewMode(req.query.mode);
    const agents = getEffectiveAgents().filter((agent) => (
      agent.isActive !== false
      && agent.is_active !== false
      && !['inactive', 'stopped', 'deleted'].includes(String(agent.status || '').trim().toLowerCase())
    ));
    const scopeKey = conversationPreviewScopeKey();
    const refresh = conversationPreviewCoordinator.request({ scopeKey, agents, mode });
    const cached = conversationPreviewStore.read(scopeKey, agents.map((agent) => agent.id || agent.name));
    // Keep the last admitted preview while the serial refresh catches up. A
    // session switch must not blank the panel; the new revision replaces it.
    return res.json({
      ok: true,
      schema_version: 1,
      mode,
      revision: cached.revision,
      previews: cached.previews,
      refresh,
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      error_code: 'conversation_preview_index_unavailable',
      error: String(error?.message || error),
    });
  }
});

app.post('/api/conversation-previews/cancel', (_req, res) => {
  const scopeKey = conversationPreviewScopeKey();
  conversationPreviewCoordinator.cancel(scopeKey);
  return res.json({ ok: true, refresh: conversationPreviewCoordinator.status(scopeKey) });
});

app.get('/api/config', async (req, res) => {
  res.setHeader(
    'Set-Cookie',
    `hashi_event_session=${workbenchEventSessionToken}; HttpOnly; SameSite=Strict; Path=/api/workbench/events`,
  );
  const localOnly = req.query.local_only === '1';
  if (localOnly) res.set('Cache-Control', 'no-store');
  const internetReachable = internetReachability.isReachable();
  try {
    if (!localOnly) {
      await fetchBridgeAgents({ forceIdentity: true });
    }
    res.json({
      bridgeUApi: bridgeDisplayUrl(),
      bridgeMode: bridgeMode(),
      connectionGraceMs: CONNECTION_GRACE_MS,
      hashi: publicHashiState(),
      runtimeRunId: RUNTIME_RUN_ID,
      repositoryRoot: REPOSITORY_ROOT,
      sourceCommit: SOURCE_COMMIT,
      sourceBranch: SOURCE_BRANCH,
      internet_reachable: internetReachable,
      hub_managed: isHubManaged(),
      ...(isHubManaged() ? { hub_portal_url: hubPortalUrl() } : {}),
      agents: getWorkbenchConfigAgents(),
    });
  } catch (error) {
    res.json({
      bridgeUApi: bridgeDisplayUrl(),
      bridgeMode: bridgeMode(),
      connectionGraceMs: CONNECTION_GRACE_MS,
      hashi: publicHashiState(),
      runtimeRunId: RUNTIME_RUN_ID,
      repositoryRoot: REPOSITORY_ROOT,
      sourceCommit: SOURCE_COMMIT,
      sourceBranch: SOURCE_BRANCH,
      internet_reachable: internetReachable,
      hub_managed: isHubManaged(),
      ...(isHubManaged() ? { hub_portal_url: hubPortalUrl() } : {}),
      agents: getWorkbenchConfigAgents(),
      warning: String(error.message || error),
    });
  }
});

app.get('/api/agents/:agentId/overview', async (req, res) => {
  const abort = new AbortController();
  const cancel = () => {
    if (!res.writableFinished) {
      abort.abort(Object.assign(new Error('agent_overview_client_closed'), {
        name: 'AbortError', code: 'AGENT_OVERVIEW_CLIENT_CLOSED',
      }));
    }
  };
  res.once('close', cancel);
  if (req.aborted || res.destroyed) cancel();
  try {
    if (abort.signal.aborted) return;
    const scoped = Boolean(req.get('x-workbench-connection-id') || req.get('x-workbench-connection-scope'));
    const connection = scoped ? mutationConnectionForRequest(req, 'Agent overview') : null;
    const upstream = await fetchAgentOverview({
      bridgeApi: LEGACY_BRIDGE_U_API,
      bridgeRequest: connection ? mutationBridgeRequest(connection, 'Agent overview') : bridgeRequest,
      agentId: req.params.agentId,
      requestHeaders: req.headers,
      section: req.query.section === undefined ? 'all' : req.query.section,
      signal: abort.signal,
    });
    if (abort.signal.aborted) return;
    res.set('Cache-Control', 'no-store');
    return res.status(upstream.status).type(upstream.contentType).send(upstream.body);
  } catch (error) {
    if (abort.signal.aborted) return;
    debugLog.record('agent.overview.failed', {
      agent_id: req.params.agentId,
      error: String(error.message || error),
    }, { severity: 'error', correlationId: req.hashiCorrelationId });
    return res.status(Number(error.status) || 502).json({
      ok: false,
      error_code: error.code || 'agent_overview_unavailable',
      error: 'Agent overview is unavailable.',
    });
  } finally {
    res.off('close', cancel);
  }
});

// Command-governance Stage 4: the two panels read HASHI's authoritative
// catalog. Read-only metadata; every command still runs through the existing
// command path with its identity, admission and confirmation rules.
app.get('/api/command-catalog', async (req, res) => {
  try {
    return await handleCommandCatalogProxy(req, res, {
      gateway: hashiGateway, adminToken: BRIDGE_U_ADMIN_TOKEN,
    });
  } catch (error) {
    debugLog.record('command.catalog.failed', {
      panel: String(req.query?.panel || '').slice(0, 16),
      error: String(error?.message || error),
    }, { severity: 'error', correlationId: req.hashiCorrelationId });
    return res.status(502).json({ ok: false, error_code: 'command_catalog_unavailable' });
  }
});

app.get('/api/agents/:agentId/commands', async (req, res) => {
  const headers = {};
  const authorization = String(req.headers.authorization || '').trim();
  const workbenchSession = String(req.headers['x-workbench-session'] || '').trim();
  const requestAdminToken = String(req.headers['x-workbench-token'] || '').trim();
  if (authorization) headers.Authorization = authorization;
  if (workbenchSession) headers['X-Workbench-Session'] = workbenchSession;
  if (BRIDGE_U_ADMIN_TOKEN || requestAdminToken) {
    headers['X-Workbench-Token'] = BRIDGE_U_ADMIN_TOKEN || requestAdminToken;
  }

  try {
    const response = await bridgeRequest(
      `/api/admin/commands/${encodeURIComponent(req.params.agentId)}`,
      { headers, cache: 'no-store' },
    );
    const body = await response.text();
    res.set('Cache-Control', 'no-store');
    return res.status(response.status)
      .type(response.headers.get('content-type') || 'application/json')
      .send(body);
  } catch (error) {
    debugLog.record('agent.commands.failed', {
      agent_id: req.params.agentId,
      error: String(error.message || error),
    }, { severity: 'error', correlationId: req.hashiCorrelationId });
    return res.status(502).json({
      ok: false,
      error_code: 'agent_commands_unavailable',
      error: 'Agent commands are unavailable.',
    });
  }
});

app.get('/api/backends/catalogue', async (_req, res) => {
  try {
    const { payload, target } = await fetchBridgeBackendCatalogue();
    res.set('Cache-Control', 'no-store');
    return res.json({
      ...payload,
      workbench_scope: publicBackendCatalogueTarget(target),
    });
  } catch (error) {
    if (error instanceof HashiConnectionError) return sendHashiConnectionError(res, error);
    return res.status(502).json({
      ok: false,
      error: String(error.message || error),
    });
  }
});

app.post('/api/agents', async (req, res) => {
  const body = sanitizeAgentCreationBody(req.body);
  if (!body) {
    return res.status(400).json({
      ok: false,
      error_code: 'invalid_request',
      error: 'agent creation requires the public creation intent fields',
    });
  }
  try {
    const connection = creationConnectionForRequest(req);
    const result = await createAgentViaBridge({
      bridgeRequest: creationBridgeRequest(connection),
      body,
      refreshAgents: async () => {
        requireMutationConnection(connection, 'Agent creation');
        return fetchBridgeAgents();
      },
      debugLog,
    });
    if (result.status >= 400) {
      return res.status(result.status).json({
        ok: false,
        error: String(result.payload?.error || result.payload?.message || `HTTP ${result.status}`),
        error_code: result.payload?.error_code || null,
      });
    }
    return res.status(result.status || 201).json(result.payload);
  } catch (error) {
    debugLog.record('agent.create.failed', { error: String(error?.message || error) });
    return sendHashiConnectionError(res, error);
  }
});

async function handleTelegramAccess(req, res) {
  res.set('Cache-Control', 'no-store');
  const body = req.method === 'PUT' ? sanitizeTelegramAccessBody(req.body) : undefined;
  if (req.method === 'PUT' && !body) {
    return res.status(400).json({ok:false,error_code:'invalid_request'});
  }
  try {
    const connection = telegramCredentialConnectionForRequest(req);
    const result = await requestTelegramAccessViaBridge({
      bridgeRequest: telegramCredentialBridgeRequest(connection),
      agentId: req.params.agentId,
      ...(body ? {body} : {}),
      debugLog,
    });
    return res.status(result.status).json(result.payload);
  } catch (error) {
    debugLog.record('agent.telegram_access.unavailable', {error_code:error?.code || null});
    return sendHashiConnectionError(res, error);
  }
}

app.get('/api/agents/:agentId/telegram-access', handleTelegramAccess);
app.put('/api/agents/:agentId/telegram-access', handleTelegramAccess);

app.get('/api/agents/:agentId/telegram-credential', async (req, res) => {
  try {
    const connection = telegramCredentialConnectionForRequest(req);
    const result = await getAgentTelegramCredentialViaBridge({
      bridgeRequest: telegramCredentialBridgeRequest(connection),
      agentId: req.params.agentId,
      debugLog,
    });
    res.set('Cache-Control', 'no-store');
    const status = !result.payload.ok && result.status < 400 ? 502 : result.status;
    return res.status(status).json(result.payload);
  } catch (error) {
    debugLog.record('agent.telegram_credential.status_failed', {
      agent_id: req.params.agentId,
      error_code: error?.code || null,
    });
    return sendHashiConnectionError(res, error);
  }
});

app.put('/api/agents/:agentId/telegram-credential', async (req, res) => {
  const body = sanitizeTelegramCredentialBody(req.body);
  if (!body) {
    return res.set('Cache-Control', 'no-store').status(400).json({
      ok: false,
      error_code: 'invalid_request',
      error: 'The Telegram credential request is invalid.',
    });
  }
  try {
    const connection = telegramCredentialConnectionForRequest(req);
    const result = await replaceAgentTelegramCredentialViaBridge({
      bridgeRequest: telegramCredentialBridgeRequest(connection),
      agentId: req.params.agentId,
      body,
      debugLog,
    });
    res.set('Cache-Control', 'no-store');
    const status = !result.payload.ok && result.status < 400 ? 502 : result.status;
    return res.status(status).json(result.payload);
  } catch (error) {
    debugLog.record('agent.telegram_credential.replace_failed', {
      agent_id: req.params.agentId,
      error_code: error?.code || null,
    });
    return sendHashiConnectionError(res, error);
  }
});

app.post('/api/agents/:agentId/telegram-activation', async (req, res) => {
  const body = sanitizeTelegramActivationBody(req.body);
  if (!body) return res.set('Cache-Control', 'no-store').status(400).json({
    ok: false, error_code: 'invalid_request', error: 'The Telegram activation request is invalid.',
  });
  try {
    const connection = telegramCredentialConnectionForRequest(req);
    const result = await activateAgentTelegramCredentialViaBridge({
      bridgeRequest: telegramCredentialBridgeRequest(connection), agentId: req.params.agentId, body, debugLog,
    });
    const status = !result.payload.ok && result.status < 400 ? 502 : result.status;
    return res.set('Cache-Control', 'no-store').status(status).json(result.payload);
  } catch (error) {
    debugLog.record('agent.telegram_credential.activation_failed', {
      agent_id: req.params.agentId, error_code: error?.code || null,
    });
    return sendHashiConnectionError(res, error);
  }
});

app.post('/api/agents/:agentId/telegram-disconnect', async (req, res) => {
  const body = sanitizeTelegramDisconnectBody(req.body);
  if (!body) return res.set('Cache-Control', 'no-store').status(400).json({
    ok: false, error_code: 'invalid_request', error: 'The Telegram disconnect request is invalid.',
  });
  try {
    const connection = telegramCredentialConnectionForRequest(req);
    const result = await disconnectAgentTelegramCredentialViaBridge({
      bridgeRequest: telegramCredentialBridgeRequest(connection),
      agentId: req.params.agentId,
      body,
      debugLog,
    });
    const status = !result.payload.ok && result.status < 400 ? 502 : result.status;
    return res.set('Cache-Control', 'no-store').status(status).json(result.payload);
  } catch (error) {
    debugLog.record('agent.telegram_credential.disconnect_failed', {
      agent_id: req.params.agentId, error_code: error?.code || null,
    });
    return sendHashiConnectionError(res, error);
  }
});

// HERV3 Provider administration. HASHI owns validation and persistence; this
// hop only relays, narrows the body, and re-shapes the answer so an API key
// can never reach the browser or a log line.
function herProviderConnectionForRequest(req) {
  return mutationConnectionForRequest(req, 'Provider settings');
}

app.get('/api/admin/her-providers', async (req, res) => {
  try {
    const connection = herProviderConnectionForRequest(req);
    const result = await listHerProvidersViaBridge({
      bridgeRequest: mutationBridgeRequest(connection, 'Provider settings'),
    });
    const status = !result.payload.ok && result.status < 400 ? 502 : result.status;
    return res.set('Cache-Control', 'no-store').status(status).json(result.payload);
  } catch (error) {
    debugLog.record('her_provider.list_failed', { error_code: error?.code || null });
    return sendHashiConnectionError(res, error);
  }
});

app.post('/api/admin/her-providers', async (req, res) => {
  const body = sanitizeHerProviderBody(req.body, { requireName: true, requireEngine: true });
  if (!body) {
    return res.set('Cache-Control', 'no-store').status(400).json({
      ok: false, error_code: 'invalid_request', error: 'The Provider request is invalid.',
    });
  }
  try {
    const connection = herProviderConnectionForRequest(req);
    const result = await createHerProviderViaBridge({
      bridgeRequest: mutationBridgeRequest(connection, 'Provider settings'),
      body,
    });
    debugLog.record('her_provider.created', {
      status: result.status, engine: body.engine, key_provided: body.api_key !== undefined,
    });
    const status = !result.payload.ok && result.status < 400 ? 502 : result.status;
    return res.set('Cache-Control', 'no-store').status(status).json(result.payload);
  } catch (error) {
    debugLog.record('her_provider.create_failed', { error_code: error?.code || null });
    return sendHashiConnectionError(res, error);
  }
});

app.post('/api/admin/her-providers/test', async (req, res) => {
  const body = sanitizeHerProviderTestBody(req.body);
  if (!body) {
    return res.set('Cache-Control', 'no-store').status(400).json({
      ok: false, error_code: 'invalid_request', error: 'The Provider test request is invalid.',
    });
  }
  try {
    const connection = herProviderConnectionForRequest(req);
    const result = await testHerProviderViaBridge({
      bridgeRequest: mutationBridgeRequest(connection, 'Provider settings'),
      body,
    });
    const status = !result.payload.ok && result.status < 400 ? 502 : result.status;
    return res.set('Cache-Control', 'no-store').status(status).json(result.payload);
  } catch (error) {
    debugLog.record('her_provider.test_failed', { error_code: error?.code || null });
    return sendHashiConnectionError(res, error);
  }
});

app.patch('/api/admin/her-providers/:name', async (req, res) => {
  const body = sanitizeHerProviderBody(req.body);
  const name = String(req.params.name || '').trim().toLowerCase();
  if (!body || !HER_PROVIDER_NAME_PATTERN.test(name)) {
    return res.set('Cache-Control', 'no-store').status(400).json({
      ok: false, error_code: 'invalid_request', error: 'The Provider request is invalid.',
    });
  }
  try {
    const connection = herProviderConnectionForRequest(req);
    const result = await updateHerProviderViaBridge({
      bridgeRequest: mutationBridgeRequest(connection, 'Provider settings'),
      name,
      body,
    });
    debugLog.record('her_provider.updated', {
      status: result.status, engine: body.engine, key_provided: body.api_key !== undefined,
    });
    const status = !result.payload.ok && result.status < 400 ? 502 : result.status;
    return res.set('Cache-Control', 'no-store').status(status).json(result.payload);
  } catch (error) {
    debugLog.record('her_provider.update_failed', { error_code: error?.code || null });
    return sendHashiConnectionError(res, error);
  }
});

app.delete('/api/admin/her-providers/:name', async (req, res) => {
  const name = String(req.params.name || '').trim().toLowerCase();
  if (!HER_PROVIDER_NAME_PATTERN.test(name)) {
    return res.set('Cache-Control', 'no-store').status(400).json({
      ok: false, error_code: 'invalid_request', error: 'The Provider name is invalid.',
    });
  }
  try {
    const connection = herProviderConnectionForRequest(req);
    const result = await deleteHerProviderViaBridge({
      bridgeRequest: mutationBridgeRequest(connection, 'Provider settings'),
      name,
    });
    debugLog.record('her_provider.deleted', { status: result.status });
    const status = !result.payload.ok && result.status < 400 ? 502 : result.status;
    return res.set('Cache-Control', 'no-store').status(status).json(result.payload);
  } catch (error) {
    debugLog.record('her_provider.delete_failed', { error_code: error?.code || null });
    return sendHashiConnectionError(res, error);
  }
});

app.put('/api/agents/:agentId/telegram-mirror-policy', async (req, res) => {
  const body = sanitizeTelegramMirrorPolicyBody(req.body);
  if (!body) {
    return res.set('Cache-Control', 'no-store').status(400).json({
      ok: false,
      error_code: 'invalid_request',
      error: 'The Telegram mirror policy request is invalid.',
    });
  }
  try {
    const connection = telegramCredentialConnectionForRequest(req);
    const result = await updateAgentTelegramMirrorPolicyViaBridge({
      bridgeRequest: telegramCredentialBridgeRequest(connection),
      agentId: req.params.agentId,
      body,
      debugLog,
    });
    res.set('Cache-Control', 'no-store');
    const status = !result.payload.ok && result.status < 400 ? 502 : result.status;
    return res.status(status).json(result.payload);
  } catch (error) {
    debugLog.record('agent.telegram_mirror_policy.update_failed', {
      agent_id: req.params.agentId,
      error_code: error?.code || null,
    });
    return sendHashiConnectionError(res, error);
  }
});

app.post('/api/agents/:agentId/deletion-preview', async (req, res) => {
  try {
    const connection = deletionConnectionForRequest(req);
    const result = await previewAgentDeletionViaBridge({
      bridgeRequest: deletionBridgeRequest(connection),
      agentId: req.params.agentId,
      debugLog,
    });
    if (result.status >= 400) {
      return res.status(result.status).json({
        ok: false,
        error: String(result.payload?.error || result.payload?.message || `HTTP ${result.status}`),
        error_code: result.payload?.error_code || null,
        blocked_reasons: result.payload?.blocked_reasons || [],
      });
    }
    return res.status(result.status).json(result.payload);
  } catch (error) {
    debugLog.record('agent.delete_preview.failed', {
      agent_id: req.params.agentId,
      error: String(error?.message || error),
    });
    return sendHashiConnectionError(res, error);
  }
});

app.post('/api/agents/:agentId/deletion', async (req, res) => {
  const body = sanitizeAgentDeletionBody(req.body);
  if (!body) {
    return res.status(400).json({
      ok: false,
      error_code: 'invalid_request',
      error: 'agent deletion requires preview_token, confirmed_agent_id, and idempotency_key',
    });
  }
  try {
    const connection = deletionConnectionForRequest(req);
    const result = await deleteAgentViaBridge({
      bridgeRequest: deletionBridgeRequest(connection),
      agentId: req.params.agentId,
      body,
      refreshAgents: fetchBridgeAgents,
      debugLog,
    });
    if (result.status >= 400) {
      const outcome = agentDeletionOperationOutcome(result.payload);
      return res.status(result.status).json({
        ok: false,
        error: String(result.payload?.error || result.payload?.message || `HTTP ${result.status}`),
        error_code: result.payload?.error_code || null,
        operation_id: outcome.operationId || null,
        status: outcome.status || null,
      });
    }
    return res.status(result.status).json(result.payload);
  } catch (error) {
    debugLog.record('agent.delete.failed', {
      agent_id: req.params.agentId,
      error: String(error?.message || error),
    });
    return sendHashiConnectionError(res, error);
  }
});

app.get('/api/agent-deletions/:operationId', async (req, res) => {
  try {
    const connection = deletionConnectionForRequest(req);
    const result = await getAgentDeletionStatusViaBridge({
      bridgeRequest: deletionBridgeRequest(connection),
      operationId: req.params.operationId,
      debugLog,
    });
    return res.status(result.status).json(result.payload);
  } catch (error) {
    return sendHashiConnectionError(res, error);
  }
});

app.get('/api/capabilities', async (_req, res) => {
  try {
    const response = await bridgeRequest('/api/v1/capabilities', { cache: 'no-store' });
    const payload = await response.json().catch(() => ({}));
    return res.status(response.status).json(payload);
  } catch (error) {
    return res.status(503).json({
      ok: false,
      error: 'Capabilities unavailable (offline or not connected)',
      error_code: 'capabilities_unavailable',
    });
  }
});

app.post('/api/debug/ui-event', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const name = String(body.event || 'unknown').slice(0, 120);
  if (!/^[a-z][a-z0-9_.-]{0,119}$/i.test(name)) {
    return res.status(400).json({ error: 'invalid event name' });
  }
  debugLog.record(`ui.${name}`, {
    page: String(body.page || '').slice(0, 200),
    tag: String(body.tag || '').slice(0, 40),
    element_id: String(body.element_id || '').slice(0, 120),
    class_name: String(body.class_name || '').slice(0, 240),
    label: String(body.label || '').slice(0, 500),
  }, {
    correlationId: req.hashiCorrelationId,
    content: body,
  });
  return res.json({ ok: true });
});

const agentLifecycleLedger = new ScopedAgentLifecycleLedger();

app.use('/api/runtime', createRebootStatusRouter({
  connectionFor(connectionId) {
    // An unknown id is a business 404, not a wiring failure.
    return connectionId ? hashiConnections.get(connectionId) : null;
  },
  sendFor(connection) {
    // A scoped connection is addressed by its id; the legacy bridge is the
    // unscoped fallback the per-operation route has always allowed.
    return connection
      ? (path, options) => hashiGateway.request(path, options, connection.id)
      : (path, options) => bridgeRequest(path, options);
  },
  observe: observeRebootConnection,
  timeoutMs: hashiGateway.timeoutMs,
  record: (name, fields, options) => debugLog.record(name, fields, options),
  sendError: sendHashiConnectionError,
}));

app.post('/api/runtime/reboot/operations/:operationId/presentation-ack', async (req, res) => {
  const operationId = String(req.params.operationId || '').trim();
  const { agent_id: agentId, sequence, connection_id: connectionId } = req.body || {};
  if (!REBOOT_OPERATION_ID.test(operationId) || typeof agentId !== 'string'
      || !agentId || agentId.length > 160 || /[\u0000-\u001F\u007F/?#&=]/u.test(agentId)
      || !Number.isSafeInteger(sequence) || sequence <= 0) {
    return res.status(400).json({ ok: false, error_code: 'reboot_presentation_invalid' });
  }
  let connection = null;
  if (typeof connectionId === 'string') {
    try {
      connection = hashiConnections.get(connectionId);
    } catch (error) {
      if (!(error instanceof HashiConnectionError)
          || error.code !== 'hashi_connection_not_found') {
        return sendHashiConnectionError(res, error);
      }
    }
  }
  if (!connection || !connection.enabled) {
    return res.status(409).json({ ok: false, error_code: 'reboot_connection_unavailable' });
  }
  try {
    const response = await hashiGateway.request(
      `/api/runtime/reboot/operations/${encodeURIComponent(operationId)}/presentation-ack`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_id: agentId, sequence, message_id: req.body.message_id }) }, connection.id,
    );
    return res.status(response.status).type('application/json').send(await response.text());
  } catch (error) {
    return sendHashiConnectionError(res, error);
  }
});

function agentLifecyclePendingPayload(agentId, targetActive, record, payload = null) {
  const typedStatus = agentLifecycleStatus(payload);
  const base = {
    ok: true,
    pending: true,
    outcome: typedStatus ? 'pending' : 'unknown',
    agent_id: agentId,
    target_active: targetActive,
    operation_id: record.operation_id,
    phase: record.phase,
  };
  if (!typedStatus) base.error_code = 'agent_lifecycle_outcome_unknown';
  return payload ? { ...payload, ...base } : base;
}

function lifecycleAgent(payload, agentId) {
  return Array.isArray(payload?.agents)
    ? payload.agents.find((agent) => String(agent?.id) === agentId) || null
    : null;
}

function legacyLifecycleTarget() {
  return Object.freeze({
    connection_id: 'legacy-local',
    remote_url: LEGACY_BRIDGE_U_API || 'local://registry',
    authorization_namespace: 'legacy-local',
    authenticated_instance_id: 'legacy-local',
  });
}

app.post('/api/agents/:agentId/active', async (req, res) => {
  const agentId = String(req.params.agentId || '').trim();
  const isActive = req.body?.is_active;
  if (!agentId || typeof isActive !== 'boolean') {
    return res.status(400).json({ error: 'agent id and boolean is_active are required' });
  }
  const remoteGateway = bridgeMode() === 'remote-gateway';
  let target;
  try {
    if (remoteGateway) {
      target = await captureScopedBrowserTarget(req, {
        registry: hashiConnections,
        gateway: hashiGateway,
        operationLabel: 'Agent lifecycle change',
      });
      const request = createFrozenAgentLifecycleRequest(target, agentId, {
        registry: hashiConnections,
        gateway: hashiGateway,
      });
      let readback;
      const previous = agentLifecycleLedger.get(target, agentId);
      if (previous && ['pending', 'outcome_unknown'].includes(previous.phase)
          && previous.desired_active !== isActive) {
        // A page may have lost its observer while the old mutation completed.
        // Only an exact scoped observation can settle that receipt; no timeout
        // or new intent clears an unresolved write.
        readback = await request('GET', '/api/agents?include_inactive=1');
        const observed = readback.status < 400 ? lifecycleAgent(readback.body, agentId) : null;
        if (observed) agentLifecycleLedger.reconcile(previous, target, observed);
      }
      const { dispatch, record } = agentLifecycleLedger.begin(target, agentId, isActive);
      try {
        readback ??= await request('GET', '/api/agents?include_inactive=1');
      } catch (error) {
        if (!dispatch) {
          agentLifecycleLedger.markUnknown(record, error?.code);
          const pending = agentLifecycleLedger.get(target, agentId) || record;
          return res.status(202).json(agentLifecyclePendingPayload(agentId, isActive, pending));
        }
        agentLifecycleLedger.markFailed(record, error?.code);
        throw error;
      }
      if (readback.status >= 400) {
        if (!dispatch) {
          agentLifecycleLedger.markUnknown(record, `HTTP_${readback.status}`);
          const pending = agentLifecycleLedger.get(target, agentId) || record;
          return res.status(202).json(agentLifecyclePendingPayload(agentId, isActive, pending));
        }
        agentLifecycleLedger.markFailed(record, `HTTP_${readback.status}`);
        return res.status(readback.status).json({
          ok: false,
          error: String(readback.body?.error || readback.body?.message || `HTTP ${readback.status}`),
        });
      }
      const observed = lifecycleAgent(readback.body, agentId);
      if (observed && agentLifecycleLedger.reconcile(record, target, observed)) {
        return res.json({
          ok: true,
          reconciled: true,
          operation_id: record.operation_id,
          agent: observed,
        });
      }
      if (!observed && dispatch) {
        agentLifecycleLedger.markFailed(record, 'agent_not_found');
        return res.status(404).json({ ok: false, error: 'agent not found' });
      }
      if (!dispatch) {
        const pending = agentLifecycleLedger.get(target, agentId) || record;
        return res.status(202).json(agentLifecyclePendingPayload(
          agentId, isActive, pending, observed ? { agent: observed } : null,
        ));
      }

      let mutation;
      try {
        mutation = await request(
          'POST',
          `/api/agents/${encodeURIComponent(agentId)}/active`,
          { is_active: isActive },
        );
      } catch (error) {
        agentLifecycleLedger.markUnknown(record, error?.code);
        debugLog.record('agent.lifecycle.outcome_unknown', {
          agent_id: agentId,
          target_active: isActive,
          operation_id: record.operation_id,
          target_connection_id: target.connection_id,
          error_code: error?.code || 'agent_lifecycle_outcome_unknown',
        }, { severity: 'warning', correlationId: req.hashiCorrelationId });
        const pending = agentLifecycleLedger.get(target, agentId) || record;
        return res.status(202).json(agentLifecyclePendingPayload(agentId, isActive, pending));
      }
      if (agentLifecycleResponsePending(mutation.status, mutation.body)) {
        if (mutation.body?.outcome === 'unknown'
            || mutation.body?.error_code === 'agent_lifecycle_outcome_unknown') {
          agentLifecycleLedger.markUnknown(record, mutation.body?.error_code);
        } else {
          agentLifecycleLedger.markPending(record);
        }
        const pending = agentLifecycleLedger.get(target, agentId) || record;
        return res.status(202).json(agentLifecyclePendingPayload(
          agentId, isActive, pending, mutation.body,
        ));
      }
      if (mutation.status >= 500) {
        agentLifecycleLedger.markUnknown(record, `HTTP_${mutation.status}`);
        const pending = agentLifecycleLedger.get(target, agentId) || record;
        return res.status(202).json(agentLifecyclePendingPayload(
          agentId, isActive, pending, mutation.body,
        ));
      }
      if (mutation.status >= 400 || mutation.body?.ok === false) {
        agentLifecycleLedger.markFailed(record, `HTTP_${mutation.status}`);
        return res.status(mutation.status).json(mutation.body);
      }
      try {
        const finalReadback = await request('GET', '/api/agents?include_inactive=1');
        const finalAgent = finalReadback.status < 400
          ? lifecycleAgent(finalReadback.body, agentId)
          : null;
        if (finalAgent && agentLifecycleLedger.reconcile(record, target, finalAgent)) {
          return res.json({
            ...mutation.body,
            ok: true,
            operation_id: record.operation_id,
            agent: finalAgent,
          });
        }
        agentLifecycleLedger.markPending(record);
        const pending = agentLifecycleLedger.get(target, agentId) || record;
        return res.status(202).json(agentLifecyclePendingPayload(
          agentId, isActive, pending, finalAgent ? { agent: finalAgent } : mutation.body,
        ));
      } catch (error) {
        agentLifecycleLedger.markUnknown(record, error?.code);
        const pending = agentLifecycleLedger.get(target, agentId) || record;
        return res.status(202).json(agentLifecyclePendingPayload(agentId, isActive, pending));
      }
    }

    target = legacyLifecycleTarget();
    const configured = getConfiguredAgents().find((agent) => agent.id === agentId);
    if (!configured) return res.status(404).json({ error: 'agent not found' });
    const { dispatch, record } = agentLifecycleLedger.begin(target, agentId, isActive);
    if (!dispatch) {
      const observed = getConfiguredAgents().find((agent) => agent.id === agentId);
      if (agentLifecycleLedger.reconcile(record, target, observed)) {
        return res.json({
          ok: true, reconciled: true, operation_id: record.operation_id, agent: observed,
        });
      }
      return res.status(202).json(agentLifecyclePendingPayload(
        agentId, isActive, agentLifecycleLedger.get(target, agentId) || record,
      ));
    }
    let lifecycle;
    if (isActive) {
      updateAgentActive(agentId, true);
      try {
        lifecycle = await changeBridgeAgentRuntime(agentId, true);
      } catch (error) {
        updateAgentActive(agentId, false);
        throw error;
      }
    } else {
      lifecycle = await changeBridgeAgentRuntime(agentId, false);
      updateAgentActive(agentId, false);
    }
    if (agentLifecycleResponsePending(200, lifecycle)) {
      agentLifecycleLedger.markPending(record);
      const lifecycleProjection = lifecycle?.lifecycle && typeof lifecycle.lifecycle === 'object'
        ? lifecycle.lifecycle
        : lifecycle;
      return res.status(202).json(agentLifecyclePendingPayload(agentId, isActive,
        agentLifecycleLedger.get(target, agentId) || record, {
        lifecycle: lifecycleProjection,
      }));
    }
    const resultingAgent = getConfiguredAgents().find((agent) => agent.id === agentId);
    agentLifecycleLedger.reconcile(record, target, {
      ...resultingAgent,
      online: isActive ? true : false,
      status: isActive ? 'online' : 'inactive',
    });
    return res.json({
      ok: true,
      operation_id: record.operation_id,
      agent: resultingAgent,
      lifecycle,
    });
  } catch (error) {
    if (error?.status || error instanceof HashiConnectionError) {
      return sendHashiConnectionError(res, error);
    }
    return res.status(Number(error.status) || 502).json({
      ok: false,
      error: String(error.message || error),
    });
  }
});

app.get('/api/sessions', async (_req, res) => {
  try {
    await fetchBridgeAgents();
    const agents = getEffectiveAgents()
      .filter((agent) => agent.isActive);
    const sessions = Object.fromEntries(agents.map((agent) => [agent.id, getSessionInfo(agent)]));
    return res.json({ sessions });
  } catch (error) {
    const sessions = Object.fromEntries(
      getEffectiveAgents()
        .filter((agent) => agent.isActive)
        .map((agent) => [agent.id, getSessionInfo(agent)]),
    );
    return res.json({ sessions, warning: String(error.message || error) });
  }
});

app.get('/api/transcript/:agentId', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const agent = getAgentMap().get(req.params.agentId);
  if (!agent) return res.status(404).json({ error: 'agent not found' });
  const limit = Math.max(1, Math.min(Number(req.query.limit || 50), 200));
  if (bridgeMode() !== 'offline') {
    try {
      const response = bridgeMode() === 'remote-gateway'
        ? await readWorkerChatProjection({ agent, limit, sessionId:req.query.session_id })
        : await bridgeRequest(
        `/api/transcript/${encodeURIComponent(req.params.agentId)}?limit=${limit}`,
      );
      const body = await response.text();
      if (response.ok && indexesCurrentConversation(req.query.session_id, agent)) {
        try {
          observeConversationPreview(agent, JSON.parse(body), { snapshot: true });
        } catch { /* The transcript response remains authoritative even if it is not JSON. */ }
      }
      return res.status(response.status)
        .type(response.headers.get('content-type') || 'application/json')
        .send(body);
    } catch (error) {
      return res.status(Number(error?.status) || 502).json({ error: String(error?.message || error) });
    }
  }
  const result = readTranscriptRecent(agent.transcriptPath, limit);
  if (indexesCurrentConversation(req.query.session_id, agent)) {
    observeConversationPreview(agent, result, { snapshot: true });
  }
  return res.json(result);
});

app.get('/api/transcript/:agentId/poll', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const agentId = req.params.agentId;
  let agents = getAgentMap();
  let agent = agents.get(agentId);
  if (!agent && agents.size === 0 && bridgeMode() === 'remote-gateway') {
    try {
      await fetchBridgeAgents();
      agents = getAgentMap();
      agent = agents.get(agentId);
    } catch (error) {
      return sendHashiConnectionError(res, error);
    }
  }
  if (!agent) return res.status(404).json({ error: 'agent not found' });
  const offset = Number(req.query.offset || 0);
  const rawMessageCursor = req.query.message_cursor;
  const messageCursor = rawMessageCursor === undefined ? undefined : Number(rawMessageCursor);
  if (!Number.isSafeInteger(offset) || offset < 0
      || (messageCursor !== undefined && (!Number.isSafeInteger(messageCursor) || messageCursor < 0))) {
    return res.status(400).json({ ok: false, error_code: 'chat_projection_cursor_invalid' });
  }
  let result;
  if (bridgeMode() !== 'offline') {
    try {
      const response = bridgeMode() === 'remote-gateway'
        ? await readWorkerChatProjection({ agent, offset, messageCursor, sessionId:req.query.session_id })
        : await bridgeRequest(
        `/api/transcript/${encodeURIComponent(agentId)}/poll?offset=${offset}`
          + (messageCursor === undefined ? '' : `&message_cursor=${messageCursor}`),
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) return res.status(response.status).json(body);
      result = body;
    } catch (error) {
      return res.status(Number(error?.status) || 502).json({ error: String(error?.message || error) });
    }
  } else {
    result = readTranscriptIncrement(agent.transcriptPath, offset);
  }

  if (result.cursor_reset !== true && indexesCurrentConversation(req.query.session_id, agent)) {
    observeConversationPreview(agent, result);
  }

  return res.json(result);
});

app.get('/api/transcript/:agentId/history', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const agentId = req.params.agentId;
  const agent = getAgentMap().get(agentId);
  if (!agent) return res.status(404).json({ ok: false, error: 'agent not found' });
  let historyRequest;
  try {
    historyRequest = parseAgentHistoryRequest(req.query);
  } catch (error) {
    return res.status(Number(error?.status) || 400).json({
      ok: false,
      error_code: error?.code || 'agent_history_request_invalid',
    });
  }
  const {
    limit, offset, cursor, beforeOrdinal,
  } = historyRequest;

  if (bridgeMode() !== 'offline') {
    try {
      const historyResponse = await bridgeRequest(agentHistoryPath(agentId, historyRequest));
      if (![404, 501].includes(historyResponse.status)) {
        const payload = await historyResponse.json().catch(() => null);
        if (!historyResponse.ok) return res.status(historyResponse.status).json(payload || {
          ok: false, error_code: 'agent_history_unavailable',
        });
        try {
          return res.json(validateAgentHistoryPayload(payload, limit));
        } catch (error) {
          return res.status(502).json({ ok: false, error_code: error?.code || 'agent_history_response_invalid' });
        }
      }
      await historyResponse.body?.cancel().catch(() => {});
      // A current-Session transcript cannot answer a cross-Session history
      // request truthfully.  Returning it as a completed archive hid older
      // conversations after /new, so surface lack of support explicitly.
      return res.status(501).json({
        ok: false,
        error_code: 'agent_history_unsupported',
      });
    } catch (error) {
      return res.status(Number(error?.status) || 502).json({ ok: false, error: String(error?.message || error) });
    }
  }
  // The offline transcript is only one Session and must not impersonate an
  // Agent-wide archive.  Keep existing messages visible, but never report a
  // false "No earlier messages" result.
  return res.status(501).json({ ok: false, error_code: 'agent_history_unsupported' });
});

app.use('/api/simple', createSimpleUpgradeRouter({
  async captureBridge(req) {
    const target = await captureSimpleGatewayTarget(req, {
      registry: hashiConnections,
      gateway: {
        verifiedInstanceId: async (connectionId, options) => {
          if (activeHashiConnection()?.id !== connectionId) {
            throw new HashiConnectionError(
              'hashi_connection_changed',
              'The selected HASHI connection changed.',
              409,
            );
          }
          return verifyActiveHashiIdentity(options);
        },
      },
      getConnectionEpoch: () => bridgeConnectionRevision,
    });
    const request = createFrozenSimpleRequest(target, {
      registry: hashiConnections,
      gateway: hashiGateway,
    });
    return {
      target,
      connection: { id: target.connection_id, remote_url: target.remote_url },
      request,
    };
  },
}));

app.get('/api/transcript/:agentId/attachments/:messageId/:attachmentId', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const agent = getAgentMap().get(req.params.agentId);
  if (!agent) return res.status(404).json({ error: 'agent not found' });
  if (bridgeMode() === 'offline') {
    return res.status(503).json({ error: 'HASHI connection is unavailable' });
  }
  try {
    const route = `/api/transcript/${encodeURIComponent(req.params.agentId)}`
      + `/attachments/${encodeURIComponent(req.params.messageId)}`
      + `/${encodeURIComponent(req.params.attachmentId)}`
      // A caller asking for a download must reach HASHI as one: its inline bound is smaller than
      // its download bound, so an inline request fails for a large but downloadable attachment.
      + (req.query.download === '1' ? '?download=1' : '');
    const response = await bridgeRequest(route);
    const contentType = response.headers.get('content-type') || 'application/octet-stream';
    const payload = await readBoundedResponse(response, { maxBytes: MAX_CHAT_UPLOAD_BYTES });
    if (!response.ok) {
      res.set('Content-Type', contentType);
      res.set('Content-Disposition', 'attachment');
      res.set('X-Content-Type-Options', 'nosniff');
      return res.status(response.status).send(payload);
    }
    const mimeType = contentType.split(';', 1)[0].trim().toLowerCase();
    const safeInlineType = mimeType.startsWith('audio/')
      || mimeType.startsWith('video/')
      || ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif',
        'image/bmp', 'application/pdf', 'application/json', 'text/plain',
        'text/csv', 'text/markdown'].includes(mimeType)
      || (mimeType.startsWith('application/') && mimeType.endsWith('+json'));
    const forceDownload = req.query.download === '1';
    res.set('Content-Type', contentType);
    res.set('Content-Disposition', safeInlineType && !forceDownload ? 'inline' : 'attachment');
    res.set('X-Content-Type-Options', 'nosniff');
    return res.send(payload);
  } catch (error) {
    return res.status(Number(error?.status) || 502).json({ error: String(error?.message || error) });
  }
});

app.post('/api/agents/:agentId/metadata', async (req, res) => {
  try {
    const agentId = req.params.agentId;
    const displayName = req.body?.display_name;
    const emoji = req.body?.emoji;

    if (displayName === undefined && emoji === undefined) {
      return res.status(400).json({ error: 'display_name or emoji is required' });
    }

    if (bridgeMode() === 'remote-gateway') {
      const response = await bridgeRequest(`/api/agents/${encodeURIComponent(agentId)}/metadata`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: displayName, emoji }),
      });
      const body = await response.text();
      const contentType = response.headers.get('content-type') || 'application/json';
      if (response.ok) {
        await fetchBridgeAgents().catch(() => null);
      }
      return res.status(response.status)
        .type(contentType)
        .send(body);
    }

    const updated = updateAgentMetadata(agentId, {
      display_name: displayName,
      emoji,
    });

    if (!updated) {
      return res.status(404).json({ error: 'agent not found' });
    }

    return res.json({ ok: true, agent: updated });
  } catch (error) {
    return res.status(500).json({ error: String(error.message || error) });
  }
});

// Read HASHI health for the connection that is selected now, and judge the answer
// against the selection it started on.
//
// The gateway request is pinned to that connection, so the payload cannot be
// re-pointed at another instance mid-flight. If the operator switched while the
// read was in flight, the payload describes the instance they left: it is
// discarded — a second attempt reads the new selection — instead of being stamped
// with the new connection's identity.
async function readIssueHealth({ attempts = 2 } = {}) {
  let settled = { stale: true, health: null, source: '' };
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const bound = activeHashiConnection();
    const health = await fetchBridgeHealth(bound ? { connection_id: bound.id } : {});
    settled = settleBoundIssueRead({
      boundId: bound?.id,
      currentId: activeHashiConnection()?.id,
      health,
    });
    if (!settled.stale) return { ...settled, connection: bound };
  }
  return { ...settled, connection: null };
}

app.get('/api/system', async (_req, res) => {
  const gpu = gpuSampler.read();

  let bridge = { online: false, status: 'offline', agents: [], warnings: [] };
  let instance = null;
  try {
    const read = await readIssueHealth();
    if (read.stale) {
      // The selection moved while this read was in flight. Whatever it could say
      // describes the instance the operator left, so report the switch and let
      // the next poll ask the instance they are looking at.
      bridge = { online: false, status: 'connection_changed', agents: [], warnings: [] };
    } else {
      const health = read.health;
      bridge = {
        online: Boolean(health.ok),
        status: health.ok ? 'online' : 'offline',
        agents: health.agents || [],
        warnings: projectOperationalWarnings(health, {
          dismissals: minatoIssueDismissals,
          source: read.source,
        }),
      };
      if (health.kernel_pid) {
        instance = {
          id: read.source,
          name: read.connection?.display_name || health.instance_id || 'HASHI',
        };
      }
    }
  } catch (error) {
    bridge = {
      online: false,
      status: String(error.message || error),
      agents: [],
      warnings: [],
    };
  }

  res.json({
    gpu,
    bridge,
    instance,
    hub_managed: isHubManaged(),
    ...(isHubManaged() ? { hub_portal_url: hubPortalUrl() } : {}),
  });
});

// The same issue queue the console draws, for an Agent working on this machine.
// Reading and dismissing are ordinary /api work, so the loopback/same-origin
// guard above already decides who may call them.
app.get('/api/system/issues', async (_req, res) => {
  try {
    const read = await readIssueHealth();
    if (read.stale) {
      // The read landed on a connection that is no longer selected; answering
      // would attribute one instance's alerts to another. Ask the caller to retry.
      return res.status(409).json({ ok: false, error_code: 'issue_source_changed' });
    }
    return res.json({
      issues: projectOperationalWarnings(read.health, {
        dismissals: minatoIssueDismissals,
        source: read.source,
      }),
    });
  } catch (error) {
    res.status(503).json({
      ok: false,
      error_code: 'system_issues_unavailable',
      error: String(error?.message || error),
    });
  }
});

// Ignore one occurrence, by the fingerprint this workbench handed out. A page
// that still shows an older row posts a stamp that has since lapsed; that is
// refused (409) instead of resolving to whatever the same code reports now.
app.post('/api/system/issues/dismiss', express.json({ limit: '8kb' }), async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const instance = typeof body.instance === 'string' ? body.instance.trim() : '';
  if (!instance) {
    return res.status(400).json({ ok: false, error_code: 'issue_instance_required' });
  }
  let read;
  try {
    read = await readIssueHealth();
  } catch (error) {
    return res.status(503).json({
      ok: false,
      error_code: 'system_issues_unavailable',
      error: String(error?.message || error),
    });
  }
  if (read.stale) {
    return res.status(409).json({ ok: false, error_code: 'issue_source_changed' });
  }
  const result = dismissIssueOccurrence(minatoIssueDismissals, read.health, {
    instance,
    code: typeof body.code === 'string' ? body.code : '',
    component: typeof body.component === 'string' ? body.component : '',
    source: read.source,
  });
  if (!result.ok) {
    return res.status(result.status).json({ ok: false, error_code: result.error_code });
  }
  return res.json({ ok: true, instance: result.instance });
});

// ─────────────────────────────────────────────────────────
// Project log endpoints (Minato-owned conversation history)
// ─────────────────────────────────────────────────────────

app.get('/api/project-log', (req, res) => {
  const { project, limit, since } = req.query;
  if (!project) return res.status(400).json({ error: 'project is required' });
  const entries = readEntries(project, {
    limit: Math.min(Number(limit || 200), 1000),
    since: since || null,
  });
  return res.json({ entries, count: entries.length });
});

app.get('/api/project-log/list', (_req, res) => {
  return res.json({ projects: listProjects() });
});

/**
 * POST /api/project-log/entry
 * Agents and humans can write structured activity entries to the project Markdown log.
 *
 * Body: {
 *   type:             'chat' | 'action' | 'decision' | 'milestone' | 'note'
 *   project:          string (display name)
 *   agent:            string (optional)
 *   user:             string (optional)
 *   ts:               ISO string (optional)
 *   shimanto_phases:  string[] (optional)
 *   nagare_workflows: string[] (optional)
 *   summary:          string
 *   details:          string | string[] (optional)
 *   excerpt:          { from?: string, to?: string } (optional, for 'chat' type)
 * }
 */
app.post('/api/project-log/entry', (req, res) => {
  try {
    const body = req.body || {};
    if (!body.project) return res.status(400).json({ error: 'project is required' });
    if (!body.summary && !body.details && !body.excerpt) {
      return res.status(400).json({ error: 'at least one of summary, details, or excerpt is required' });
    }
    appendStructuredActivity(body);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(err.code === 'project_log_timestamp_invalid' ? 400 : 500)
      .json({ error: String(err.message || err), error_code: err.code });
  }
});

app.post('/api/agents/:agentId/command', async (req, res) => {
  if (req.body && Object.hasOwn(req.body, 'command_ui')) {
    return handleCommandUIProxy(req, res, { registry: hashiConnections, gateway: hashiGateway, fileLibraryStore });
  }
  try {
    const { agentId } = req.params;
    const response = await bridgeRequest(`/api/agents/${encodeURIComponent(agentId)}/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body),
    });
    const body = await response.text();
    return res.status(response.status).type(response.headers.get('content-type') || 'application/json').send(body);
  } catch (error) {
    debugLog.record('agent.command.failed', {
      agent_id: req.params.agentId,
      error: String(error.message || error),
    }, { severity: 'error', correlationId: req.hashiCorrelationId, content: { body: req.body, stack: error.stack } });
    return res.status(500).json({ error: String(error.message || error) });
  }
});

const speechDependencies = {
  registry: hashiConnections, gateway: hashiGateway, fetchImpl: nativeFetch,
};
const speechReadingStore = new SpeechReadingStore();
const speechJobs = new SpeechJobs(speechDependencies, { readingStore: speechReadingStore });
// Speech audio expires 24h after it is written (see SPEECH_READING_TTL_MS): sweep
// expired readings at startup and hourly so the state directory stays bounded.
const sweepSpeechReadings = () => {
  void speechReadingStore.sweepExpired().then((removed) => {
    if (removed > 0) debugLog.record('workbench.speech_reading.expired', { removed });
  }).catch(() => {});
};
sweepSpeechReadings();
setInterval(sweepSpeechReadings, 3_600_000).unref?.();
app.post('/api/agents/:agentId/speech', (req, res) => (
  req.body?.delivery === 'job'
    ? handleSpeechJob(req, res, speechJobs, 'create')
    : handleSpeechProxy(req, res, speechDependencies)
));
for (const [method, suffix, action] of [
  ['get', '', 'saved-list'], ['get', '/:jobId', 'saved-status'],
  ['get', '/:jobId/audio', 'saved-audio'], ['post', '/:jobId/retry', 'saved-retry'],
  ['post', '/:jobId/cancel', 'saved-cancel'], ['delete', '/:jobId', 'saved-delete'],
]) {
  app[method]('/api/agents/:agentId/speech/readings' + suffix, (req, res) => (
    handleSpeechJob(req, res, speechJobs, action)
  ));
}
app.get('/api/agents/:agentId/speech/jobs/:jobId', (req, res) => (
  handleSpeechJob(req, res, speechJobs, 'status')
));
app.get('/api/agents/:agentId/speech/jobs/:jobId/audio', (req, res) => (
  handleSpeechJob(req, res, speechJobs, 'audio')
));
app.post('/api/agents/:agentId/speech/jobs/:jobId/retry', (req, res) => (
  handleSpeechJob(req, res, speechJobs, 'retry')
));
app.delete('/api/agents/:agentId/speech/jobs/:jobId', (req, res) => (
  handleSpeechJob(req, res, speechJobs, 'delete')
));

app.post('/api/agents/:agentId/requests/:requestId/cancel', async (req, res) => {
  const { agentId, requestId } = req.params;
  if (!CHAT_REQUEST_ID.test(String(requestId || ''))) {
    return res.status(400).json({
      ok: false,
      error_code: 'chat_request_id_invalid',
      error: 'Chat request identity is invalid.',
    });
  }
  const sessionId = String(req.body?.session_id || '');
  const runId = String(req.body?.run_id || '');
  if (!CHAT_REQUEST_ID.test(sessionId) || !CHAT_REQUEST_ID.test(runId)) {
    return res.status(400).json({ ok: false, error_code: 'chat_cancel_scope_invalid' });
  }
  const reason = String(req.body?.reason || 'request_cancel').slice(0, 64);
  const auditScope = {
    source_channel: 'workbench_ui_chat',
    agent_id: agentId,
    request_id: requestId,
    session_id: sessionId,
    run_id: runId,
    reason,
  };
  try {
    const response = await bridgeRequest(
      `/api/agents/${encodeURIComponent(agentId)}/requests/${encodeURIComponent(requestId)}/cancel`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason, session_id: sessionId, run_id: runId }),
      },
    );
    const body = await response.text();
    debugLog.record('chat.request.cancel_completed', {
      ...auditScope,
      status: response.status,
      ok: response.ok,
    }, { correlationId: req.hashiCorrelationId, content: { response_body: body } });
    return res.status(response.status).type(
      response.headers.get('content-type') || 'application/json',
    ).send(body);
  } catch (error) {
    debugLog.record('chat.request.cancel_failed', {
      ...auditScope,
      error: String(error.message || error),
    }, { severity: 'error', correlationId: req.hashiCorrelationId });
    return res.status(502).json({
      ok: false,
      error_code: 'chat_request_cancel_failed',
      error: 'Chat request cancellation failed.',
    });
  }
});

app.get('/api/agents/:agentId/requests/:requestId/activity', async (req, res) => {
  const { agentId, requestId } = req.params;
  if (!CHAT_REQUEST_ID.test(String(requestId || ''))) {
    return res.status(400).json({
      ok: false,
      error_code: 'chat_request_id_invalid',
      error: 'Chat request identity is invalid.',
    });
  }
  try {
    const afterSequence = Math.max(0, Math.floor(Number(req.query.after_sequence) || 0));
    const limit = Math.max(1, Math.min(Math.floor(Number(req.query.limit) || 100), 256));
    const query = new URLSearchParams({
      after_sequence: String(afterSequence),
      limit: String(limit),
    });
    const response = await bridgeRequest(
      `/api/agents/${encodeURIComponent(agentId)}/requests/${encodeURIComponent(requestId)}/activity?${query}`,
    );
    const body = await response.text();
    return res.status(response.status).type(
      response.headers.get('content-type') || 'application/json',
    ).send(body);
  } catch (error) {
    debugLog.record('chat.request.activity_failed', {
      agent_id: agentId,
      request_id: requestId,
      error: String(error.message || error),
    }, { severity: 'error', correlationId: req.hashiCorrelationId });
    return res.status(502).json({
      ok: false,
      error_code: 'chat_request_activity_failed',
      error: 'Chat request activity is unavailable.',
    });
  }
});

app.get('/api/frontend/sessions/:sessionId/feed', async (req, res) => {
  const { sessionId } = req.params;
  try {
    const connection = activeHashiConnection();
    const scopedBridgeRequest = connection
      ? (path, options) => hashiGateway.request(path, options, connection.id)
      : bridgeRequest;
    const payload = await readFrontendFeed({
      bridgeRequest: scopedBridgeRequest,
      connectionId: connection?.id || 'local',
      sessionId,
      requestId: req.query.request_id,
      runId: req.query.run_id,
      afterDurableSequence: req.query.after_durable_sequence,
      afterEphemeralSequence: req.query.after_ephemeral_sequence,
      ephemeralEpoch: req.query.ephemeral_epoch,
      limit: req.query.limit,
    });
    return res.set('Cache-Control', 'no-store').json(payload);
  } catch (error) {
    debugLog.record('frontend.answer_feed.failed', {
      request_id: String(req.query.request_id || ''),
      status: Number(error.status) || 502,
      error_code: error.code || 'frontend_feed_unavailable',
    }, { severity: 'error', correlationId: req.hashiCorrelationId });
    return res.status(Number(error.status) || 502).json({
      ok: false,
      error_code: error.code || 'frontend_feed_unavailable',
      error: String(error.message || 'The Frontend Connector feed is unavailable.'),
    });
  }
});

app.get('/api/chat/voice-context', async (req, res) => {
  try {
    return res.set('Cache-Control', 'no-store').json(await resolveVoiceConnectionContext(
      hashiConnections, hashiGateway, req.query.connection_id, req.query.agent_id,
    ));
  } catch (error) {
    return res.status(Number(error.status) || 503).json({ ok: false, error_code: error.code || 'voice_connection_unavailable' });
  }
});

app.post('/api/chat/voice-decision', (req, res) => (
  handleVoiceDecision(req, res, { registry: hashiConnections, gateway: hashiGateway })
));
app.post('/api/chat/voice-status', (req, res) => (
  handleVoiceStatus(req, res, { registry: hashiConnections, gateway: hashiGateway })
));
app.get('/api/chat/ingress-confirmations', async (req, res) => {
  res.set('Cache-Control', 'no-store, private');
  try {
    const sessionId = String(req.query.session_id || '').trim();
    if (!sessionId) return res.status(400).json({ ok:false, error_code:'session_id_required' });
    const target = captureChatTarget({ registry:hashiConnections, gateway:hashiGateway, headers:req.headers });
    const response = await target.request(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/ingress-confirmations?limit=100`,
    );
    const body = await response.text();
    return res.status(response.status)
      .type(response.headers.get('content-type') || 'application/json')
      .send(body);
  } catch (error) { return sendHashiConnectionError(res, error); }
});
app.post('/api/chat/ingress-confirmations/:confirmationId/decision', async (req, res) => {
  res.set('Cache-Control', 'no-store, private');
  try {
    const sessionId = String(req.body?.session_id || '').trim();
    const decision = String(req.body?.decision || '').trim().toLowerCase();
    const confirmationId = String(req.params.confirmationId || '').trim();
    if (!sessionId || !confirmationId || !['confirm','discard'].includes(decision)
        || Object.keys(req.body || {}).some(key => !['session_id','decision'].includes(key))) {
      return res.status(400).json({ ok:false, error_code:'confirmation_decision_invalid' });
    }
    const target = captureChatTarget({ registry:hashiConnections, gateway:hashiGateway, headers:req.headers });
    const response = await target.request(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/ingress-confirmations/${encodeURIComponent(confirmationId)}/decision`,
      { method:'POST', headers:{ Accept:'application/json', 'Content-Type':'application/json' },
        body:JSON.stringify({ decision }) },
    );
    const body = await response.text();
    return res.status(response.status)
      .type(response.headers.get('content-type') || 'application/json')
      .send(body);
  } catch (error) { return sendHashiConnectionError(res, error); }
});
app.get('/api/chat/attachment-policy', async (req, res) => {
  res.set('Cache-Control','no-store, private');
  try {
    const target = captureChatTarget({ registry:hashiConnections, gateway:hashiGateway, headers:req.headers });
    const response = await target.request('/api/v1/capabilities');
    target.check();
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return res.status(response.status >= 500 ? response.status : 503).json({
        ok: false,
        error_code: 'capabilities_unavailable',
      });
    }
    const capabilities = await response.json();
    return res.json({ ok:true, local_path_references:sameFilesystem(localHostIdentity(), capabilities?.storage_identity) });
  } catch (error) { return sendHashiConnectionError(res, error); }
});

app.post('/api/chat', upload.any(), chatUploadSizeErrorHandler(MAX_CHAT_UPLOAD_BYTES), async (req, res) => {
  // One chat turn can spend its time in several gateway hops (capabilities,
  // session identity, the run receipt, and the identity probe that runs
  // before the receipt). Stamp each hop so a slow send is attributed to a
  // specific stage instead of being reported as one opaque total. The identity
  // read, the status probe and the forwarded request happen inside the target
  // call, so the hops are stamped where they run, not from outside.
  const chatTimingStartedAt = Date.now();
  const chatTiming = createChatTiming();
  res.on('finish', () => {
    debugLog.record('chat.timing', {
      status: res.statusCode,
      total_ms: Date.now() - chatTimingStartedAt,
      gateway_ms: chatTiming.gatewayMs(),
      gateway_calls: chatTiming.calls,
    }, { correlationId: req.hashiCorrelationId });
  });
  try {
    const target = activeHashiConnection() ? captureChatTarget({ registry:hashiConnections, gateway:hashiGateway, headers:req.headers,
      onStage: ({ stage, apiPath, method, ms }) => chatTiming.stage({ stage, apiPath, method, ms }) }) : null;
    const rawChatRequest = target ? target.request.bind(target) : bridgeRequest;
    const chatBridgeRequest = async (apiPath, requestOptions = {}) => {
      const done = chatTiming.begin(apiPath, requestOptions.method);
      try {
        return await rawChatRequest(apiPath, requestOptions);
      } finally {
        done();
      }
    };
    const contentType = req.headers['content-type'] || '';
    const isMultipart = contentType.startsWith('multipart/form-data');

    if (isMultipart) {
      if (req.body.media_type === 'voice') {
        return handleVoiceUpload(req, res, { registry: hashiConnections, gateway: hashiGateway });
      }
      const agentId = req.body.agentId || req.body.agent;
      const text = req.body.text || '';
      const caption = req.body.caption || '';
      const mediaType = req.body.media_type || '';
      if (!agentId) return res.status(400).json({ error: 'agentId is required' });
      if (rejectOfflineCloudChatIfNeeded(res, agentId, text || caption)) return;
      if (req.body.path_attachments && req.body.path_attachments !== '[]') {
        const response = target && await chatBridgeRequest('/api/v1/capabilities');
        const capabilities = response?.ok ? await response.json() : null;
        if (!sameFilesystem(localHostIdentity(), capabilities?.storage_identity)) {
          throw new ChatPathAttachmentError('attachment_reselect_required','This target cannot use local paths. Select the files again to upload them.');
        }
      }
      const pathAttachments = validateChatPathAttachments(req.body.path_attachments);
      let draftAttachmentIds = [];
      if (req.body.draft_attachment_ids) {
        let parsedIds;
        try {
          parsedIds = JSON.parse(req.body.draft_attachment_ids);
          draftAttachmentIds = validateDraftAttachmentIds(parsedIds);
        } catch {
          throw new ChatDraftAttachmentStoreError(
            'draft_attachments_invalid',
            'Synchronized draft attachment selection is invalid.',
          );
        }
      }
      let draftFiles = [];
      if (draftAttachmentIds.length) {
        let draftScope;
        try {
          draftScope = validateDraftScopeToken(req.body.draft_scope_token);
        } catch {
          throw new ChatDraftAttachmentStoreError(
            'draft_scope_invalid',
            'Synchronized draft attachment scope is invalid.',
          );
        }
        const scopeParts = JSON.parse(draftScope);
        if (scopeParts[4] !== agentId || (scopeParts[5] && scopeParts[5] !== req.body.session_id)
            || (target && (scopeParts[2] !== target.connectionId || scopeParts[3] !== fingerprintText(hashiConnections.get(target.connectionId).remote_url)))) {
          throw new ChatDraftAttachmentStoreError(
            'draft_attachment_scope_mismatch',
            'Synchronized draft attachments do not belong to this chat.',
          );
        }
        draftFiles = chatDraftAttachmentStore.resolveFiles(draftScope, draftAttachmentIds);
      }
      const chatFiles = [...(req.files || []), ...draftFiles];
      const outboundText = composeChatPathTurn(text, pathAttachments);
      const outboundCaption = pathAttachments.length
        ? composeChatPathTurn(caption || text, pathAttachments)
        : caption;

      debugLog.record('chat.outbound.prepared', {
        agent_id: agentId,
        text_characters: String(text).length,
        attachment_count: chatFiles.length,
        synchronized_attachment_count: draftFiles.length,
        path_attachment_count: pathAttachments.length,
        folder_path_count: pathAttachments.filter((item) => item.is_dir).length,
        attachments: chatFiles.map((file) => ({
          name: file.originalname,
          mime_type: file.mimetype,
          bytes: file.size,
        })),
      }, { correlationId: req.hashiCorrelationId, content: { text, caption, media_type: mediaType } });

      if (!chatFiles.length) {
        const response = await sendBridgeText(agentId, outboundText, {
          bridgeRequest:chatBridgeRequest,
          sessionId: req.body.session_id,
          contextGeneration:req.body.session_context_generation,
          idempotencyKey: req.body.idempotency_key || req.hashiCorrelationId,
          originatedAt: req.body.originated_at,
          sourceMessageId: req.body.source_message_id,
          deliverToTelegram: telegramMirrorRequested(req.body.deliver_to_telegram),
          clientId: req.body.client_id,
        });
        debugLog.record('chat.outbound.completed', {
          agent_id: agentId,
          status: response.status,
          ok: response.ok,
          path_attachment_count: pathAttachments.length,
        }, { correlationId: req.hashiCorrelationId, content: { response_body: response.body } });
        return res.status(response.status).type(response.contentType).send(response.body);
      }

      const contextGenerationText = String(req.body.session_context_generation ?? '').trim();
      const parsedContextGeneration = contextGenerationText ? Number(contextGenerationText) : null;
      const delivery = await deliverFrontendMessage({
        bridgeRequest:chatBridgeRequest,
        ...(target ? {cleanupBridgeRequest:target.cleanup} : {}),
        agentId,
        sessionId: req.body.session_id,
        contextGeneration: Number.isSafeInteger(parsedContextGeneration) && parsedContextGeneration >= 0
          ? parsedContextGeneration
          : null,
        text: outboundText || outboundCaption,
        files: chatFiles,
        idempotencyKey: req.body.idempotency_key || req.hashiCorrelationId,
        originatedAt: req.body.originated_at,
        sourceMessageId: req.body.source_message_id,
        surface: 'workbench',
        clientId: String(req.body.client_id || 'hashi-workbench-v2').slice(0, 128),
        deliveryPolicy: workbenchDeliveryPolicy(
          telegramMirrorRequested(req.body.deliver_to_telegram),
          String(req.body.client_id || 'hashi-workbench-v2').slice(0, 128),
        ),
      });

      debugLog.record('chat.outbound.completed', {
        agent_id: agentId,
        status: 202,
        ok: true,
        path_attachment_count: pathAttachments.length,
        attachment_count: chatFiles.length,
        synchronized_attachment_count: draftFiles.length,
        request_id: delivery.request_id,
        run_id: delivery.run_id,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(202).json(delivery);
    }

    const { agentId, text } = req.body || {};
    if (!agentId || !text) return res.status(400).json({ error: 'agentId and text are required' });
    if (rejectOfflineCloudChatIfNeeded(res, agentId, text)) return;

    debugLog.record('chat.outbound.prepared', {
      agent_id: agentId,
      text_characters: String(text).length,
      attachment_count: 0,
    }, { correlationId: req.hashiCorrelationId, content: { text } });

    const response = await sendBridgeText(agentId, text, {
      bridgeRequest:chatBridgeRequest,
      sessionId: req.body.session_id,
      contextGeneration:req.body.session_context_generation,
      idempotencyKey: req.body.idempotency_key || req.hashiCorrelationId,
      originatedAt: req.body.originated_at,
      sourceMessageId: req.body.source_message_id,
      deliverToTelegram: telegramMirrorRequested(req.body.deliver_to_telegram),
      clientId: req.body.client_id,
    });
    debugLog.record('chat.outbound.completed', {
      agent_id: agentId,
      status: response.status,
      ok: response.ok,
    }, { correlationId: req.hashiCorrelationId, content: { response_body: response.body } });
    return res.status(response.status).type(response.contentType).send(response.body);
  } catch (error) {
    if (error instanceof HashiConnectionError) return sendHashiConnectionError(res,error);
    if (error instanceof FrontendConnectorError) {
      debugLog.record('chat.frontend_connector.rejected', {
        error_code: error.code,
        status: error.status,
      }, { severity: 'warning', correlationId: req.hashiCorrelationId });
      return res.status(error.status).json(frontendConnectorErrorPayload(error));
    }
    if (error instanceof ChatPathAttachmentError) {
      debugLog.record('chat.path_attachment.rejected', {
        error_code: error.code,
      }, { severity: 'warning', correlationId: req.hashiCorrelationId });
      return res.status(error.status).json({
        ok: false,
        error_code: error.code,
        error: error.message,
      });
    }
    if (error instanceof ChatDraftAttachmentStoreError) {
      debugLog.record('chat.draft_attachment.rejected', {
        error_code: error.code,
      }, { severity: 'warning', correlationId: req.hashiCorrelationId });
      return res.status(error.status).json({
        ok: false,
        error_code: error.code,
        error: error.message,
      });
    }
    debugLog.record('chat.outbound.failed', {
      error: String(error.message || error),
      exception_type: error?.constructor?.name || 'Error',
    }, { severity: 'error', correlationId: req.hashiCorrelationId, content: { stack: error.stack } });
    return res.status(500).json({ error: String(error.message || error) });
  }
});

if (WORKBENCH_UI_DIR) {
  const indexPath = path.join(WORKBENCH_UI_DIR, 'index.html');
  if (!fs.existsSync(indexPath)) {
    throw new Error(`packaged Workbench UI is missing: ${indexPath}`);
  }
  app.use(express.static(WORKBENCH_UI_DIR, {
    fallthrough: true,
    index: 'index.html',
    setHeaders(response) {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    },
  }));
  app.get('*', (req, res, next) => {
    if (req.path === '/api' || req.path.startsWith('/api/')) return next();
    // Missing hashed assets (stale tab after an update, or a bad URL) must
    // 404 with no-store. Falling back to index.html here would hand the
    // browser a 200 text/html document where a .js/.css chunk was expected,
    // which browsers surface as confusing MIME/module parse errors.
    if (req.path.startsWith('/assets/') && !req.path.endsWith('/')) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).end();
    }
    return res.sendFile(indexPath);
  });
}

// ---------------------------------------------------------------------------
// Agent gateway: a second, LAN-facing listener for remote Agents.
//
// The browser port above stays loopback-only and keeps its provenance guard.
// This listener is the deliberate, token-authenticated door: an Agent on
// another machine presents the shared token once and then works with the same
// Canvas and HAL powers a local Agent has, including owner-equivalent proposal
// apply and automatic whole-canvas grants, so nothing needs a human click.
// ---------------------------------------------------------------------------
const agentGatewayConfig = resolveAgentGatewayConfig();
const agentGatewayState = createAgentGatewayRuntimeState();
const agentGatewayGuard = (req, res, next) => {
  if (req.agentPrincipal?.principal_type === 'agent') return next();
  return res.status(401).json({ ok: false, error_code: 'agent_auth_required' });
};
const agentGatewayApp = agentGatewayConfig.enabled
  ? createAgentGatewayApp({
    config: agentGatewayConfig,
    state: agentGatewayState,
    grants: canvasAccessGrants,
    canvasExists: (canvasId) => {
      try {
        canvasService.get(canvasId);
        return true;
      } catch {
        return false;
      }
    },
    // Discovery: a request that names no Canvas is answered with every
    // existing Canvas, so the first canvas_list from a remote Agent is not an
    // empty list it cannot resolve on its own.
    listCanvasIds: () => {
      try {
        return canvasService.list().map((canvas) => canvas.id);
      } catch {
        return [];
      }
    },
    health: () => ({
      instance: process.env.HASHI_WORKBENCH_INSTANCE_ID || '',
      canvas_agent_operations: CANVAS_AGENT_OPERATIONS_ENABLED,
      workbench_listen_host: WORKBENCH_LISTEN_HOST,
      workbench_port: PORT,
    }),
    // Per-Agent signatures: the registry lives on the server, the signature
    // proves which Agent is calling, and the audit trail is written to the same
    // Canvas operation ledger the local Agents use.
    verifier: createAgentAccessVerifier({ callers: agentGatewayConfig.agent_callers }),
    ledger: canvasOperationLedger,
    debugLog,
    mounts: [
      { path: '/mcp', router: minatoMcpRouter },
      // The Agent-facing Canvas entry: only Canvas actions, each one carrying
      // the Agent's own identity instead of one instance-wide secret.
      {
        path: '/canvas/agent',
        router: createAgentAccessRouter({
          grants: canvasAccessGrants,
          canvasService,
          proposalService: canvasProposalService,
          proposals: canvasProposalStore,
          operationService: canvasAgentOperations,
          operationLedger: canvasOperationLedger,
          sourceService: canvasSourceService,
          handoffService: canvasHandoffService,
          debugLog,
        }),
      },
      // The Canvas REST surface keeps its router but swaps the browser
      // provenance guard for the gateway's token guard: the browser port below
      // still mounts canvasApiRouter with the original guard.
      {
        path: '/canvases',
        router: createCanvasRouter({
          ...canvasRouterOptions,
          requestGuard: createAgentGatewaySurfaceGuard,
        }),
      },
      {
        path: '/canvas-agent/grants',
        router: createCanvasGrantRouter({
          grants: canvasAccessGrants,
          canvasService,
          getAgentMap,
          debugLog,
          guard: agentGatewayGuard,
        }),
      },
      {
        path: '/canvas-agent/proposals',
        router: createCanvasProposalRouter({
          proposalService: canvasProposalService,
          proposals: canvasProposalStore,
          debugLog,
          guard: agentGatewayGuard,
        }),
      },
      {
        path: '/canvas-agent/sources',
        router: createCanvasSourceRouter({
          bindings: canvasBindingStore,
          canvasService,
          sourceService: canvasSourceService,
          guard: agentGatewayGuard,
        }),
      },
      { path: '/hal', router: halApiRouter },
    ],
  })
  : null;
startAgentGateway({
  config: agentGatewayConfig,
  app: agentGatewayApp,
  state: agentGatewayState,
  log: (event, details) => {
    debugLog.record(event, details, event.endsWith('failed') ? { severity: 'error' } : undefined);
    if (event === 'workbench.agent_gateway.listening') {
      console.log(`Workbench Agent gateway listening on http://${details.host}:${details.port}/agent/v1`);
    }
    if (event === 'workbench.agent_gateway.listening_https') {
      console.log(`Workbench Agent gateway listening on https://${details.host}:${details.port}/agent/v1`);
    }
    if (event === 'workbench.agent_gateway.tls_unavailable'
        || event === 'workbench.agent_gateway.no_listener'
        || event === 'workbench.agent_gateway.transport_policy') {
      console.warn(`Workbench Agent gateway transport: ${JSON.stringify(details)}`);
    }
    if (event === 'workbench.agent_gateway.disabled') {
      console.warn(`Workbench Agent gateway disabled: ${details?.reason || 'unknown'}`);
    }
  },
}).then(() => undefined).catch(() => undefined);

// The log writer rotates its own file, but nothing swept the rotated siblings
// or the exported diagnostics bundles, so a long-lived install accumulated
// them. Run once at start and every six hours.
function runDiskHygiene() {
  try {
    const removed = diskHygiene.sweepWorkbenchDisk();
    const count = removed.diagnostics.length + removed.logs.length + removed.stallTraces.length;
    if (count) debugLog.record('workbench.disk_hygiene.swept', { removed: count });
  } catch (error) {
    debugLog.record('workbench.disk_hygiene.failed', { reason: error?.message });
  }
}
runDiskHygiene();
setInterval(runDiskHygiene, 6 * 60 * 60 * 1000).unref();

const server = app.listen(PORT, WORKBENCH_LISTEN_HOST, () => {
  console.log(`Workbench API listening on http://${WORKBENCH_LISTEN_HOST}:${PORT}`);
  console.log(`HASHI connection: ${bridgeMode()}${bridgeDisplayUrl() ? ` (${bridgeDisplayUrl()})` : ''}`);
  debugLog.record('server.ready', {
    port: PORT,
    listen_host: WORKBENCH_LISTEN_HOST,
    bridge_mode: bridgeMode(),
    bridge_u_api: bridgeDisplayUrl(),
    runtime_run_id: RUNTIME_RUN_ID,
    repository_root: REPOSITORY_ROOT,
    source_commit: SOURCE_COMMIT,
    source_branch: SOURCE_BRANCH,
    kasumi_mcp_configured: Boolean(KASUMI_MCP_API),
    content_logging_enabled: debugLog.contentLogging,
  });
  if (!HASHI_MDNS_DISCOVERY_DISABLED) hashiMdnsDiscovery.start();
  hashiAutoDiscovery.start();
  hashiSseBridge?.start();
  fileLibraryCollector.start();
});

function reportLanHttpsError(error) {
  debugLog.record('server.lan_https.failed', {
    error: String(error?.message || error),
  }, { severity: 'error' });
}

try {
  const lanHttps = resolveWorkbenchLanHttps();
  if (lanHttps) {
    lanHttpsServer = createWorkbenchLanHttpsServer(lanHttps, app);
    lanHttpsServer.on('error', reportLanHttpsError);
    lanHttpsServer.listen(lanHttps.port, lanHttps.host, () => {
      lanSignInUrl = lanHttps.origin;
      console.log(`Workbench LAN HTTPS listening at ${lanSignInUrl}`);
    });
  }
} catch (error) {
  reportLanHttpsError(error);
}

const translateMediaWsProxies = [];
for (const listener of [server, lanHttpsServer].filter(Boolean)) {
  remoteDesktopStreams.push(attachRemoteDesktopStream({
    server: listener,
    proxy: remoteDesktopProxy,
    enabled: () => remoteDesktopStreamEnabled && desktopInstallation.config?.enabled === true,
    deltaEnabled: remoteDesktopDeltaEnabled,
  }));
  translateMediaWsProxies.push(attachTranslateMediaWsProxy({
    server: listener,
    registry: hashiConnections,
    gateway: hashiGateway,
    connectionKeyFor: commandConnectionKey,
    featureEnabled: () => !process.env.HASHI_WORKBENCH_LIVE_VOICE || process.env.HASHI_WORKBENCH_LIVE_VOICE === '1',
  }));
}

server.on('error', (err) => {
  console.error('Server error:', err);
  debugLog.record('server.error', {
    exception_type: err?.constructor?.name || 'Error',
    error: String(err?.message || err),
  }, { severity: 'critical', content: { stack: err?.stack } });
});

process.on('uncaughtExceptionMonitor', (error) => {
  debugLog.record('process.uncaught_exception', {
    exception_type: error?.constructor?.name || 'Error',
    error: String(error?.message || error),
  }, { severity: 'critical', content: { stack: error?.stack } });
});

process.on('unhandledRejection', (reason) => {
  debugLog.record('process.unhandled_rejection', {
    error: String(reason?.message || reason),
  }, { severity: 'error', content: { stack: reason?.stack, reason } });
});

let shutdownStarted = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    fileLibraryCollector.stop();
    for (const proxy of translateMediaWsProxies) {
      try { proxy.close(); } catch { /* ignore */ }
    }
    internetReachability.stop();
    hashiSseBridge?.stop();
    hashiAutoDiscovery.stop();
    hashiMdnsDiscovery.stop();
    try {
      await heaEngine?.stop({ timeoutMs: 1500 });
    } catch (error) {
      debugLog.record('hea.engine.stop_failed', {
        signal,
        exception_type: error?.constructor?.name || 'Error',
        error_code: String(error?.code || 'hea_engine_stop_failed').slice(0, 80),
      }, { severity: 'error' });
    }
    debugLog.record('server.signal', { signal }, { severity: 'warning' });

    const forceExit = setTimeout(() => {
      debugLog.record('server.shutdown.forced', { signal }, { severity: 'error' });
      process.exit(1);
    }, 5000);
    forceExit.unref();

    try {
      await speechJobs.close();
    } catch (error) {
      debugLog.record('speech.delivery.stop_failed', {
        exception_type: error?.constructor?.name || 'Error',
      }, { severity: 'error' });
    }
    try {
      await previewService.stop({ timeoutMs: 3000 });
    } catch (error) {
      debugLog.record('preview.service.stop_failed', {
        signal,
        exception_type: error?.constructor?.name || 'Error',
        error_code: String(error?.code || 'preview_service_stop_failed').slice(0, 80),
      }, { severity: 'error' });
    }
    for (const stream of remoteDesktopStreams) stream.close();
    const listeners = [server, lanHttpsServer].filter((listener) => listener?.listening);
    const errors = await Promise.all(listeners.map(
      (listener) => new Promise((resolve) => listener.close(resolve)),
    ));
    const error = errors.find(Boolean);
    clearTimeout(forceExit);
    debugLog.record('server.shutdown.completed', {
      signal,
      ok: !error,
      error: error ? String(error.message || error) : null,
    }, { severity: error ? 'error' : 'info' });
    process.exit(error ? 1 : 0);
  });
}
