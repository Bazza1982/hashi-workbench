import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createBrowserUuid } from '../../browserId.js';
import { startVisiblePolling } from '../workbench-runtime/visiblePolling.js';
import EditableAgentIdentity from './EditableAgentIdentity.jsx';
import AgentDocumentDialog, { agentDocumentLabel } from './AgentDocumentDialog.jsx';
import TelegramAccessSection from './TelegramAccessSection.jsx';
import AllowedBackendsField from './AllowedBackendsField.jsx';
import AvatarControls from '../agent-avatar/AvatarControls.jsx';
import {
  creationBackendOptions,
  creationEffortsForBackend,
  creationModeForBackend,
  creationProviderOptions,
  defaultCreationEffortForBackend,
  effortOptionsForModel,
  isHerBackend,
  modelOptionsForBackend,
} from '../chat-panel/modelCataloguePolicy.js';
import { agentCreationLifecycleStatus, agentStatusTone, agentRegistryStatus, supportsAgentDeletion,
  allowedBackendsForSubmit,
} from './agentRegistryPolicy.js';
import { agentLifecycleFor, agentLifecyclePendingText } from '../workbench-runtime/agentLifecyclePolicy.js';
import { isAgentActive } from '../workbench-runtime/runtimePolicy.js';
import { selectRosterRegistryAgents as selectRegistryAgents } from '../roster/rosterIntegrationPolicy.js';
import { RosterControls, RosterSections } from '../roster/RosterSections.jsx';
import { formatAgentRegistryText, getAgentRegistryText, telegramConnectionText } from './agentRegistryText.js';
import {
  MANAGED_MENU_HEIGHT_WITH_GAP,
  resolveManagedMenuFit,
  scrollContainerRect,
} from './managedMenuPlacement.js';
import {
  agentDeletionBlockedReasons,
  agentDeletionCanProceed,
  agentDeletionFactCode,
  agentDeletionFactText,
  agentDeletionOperationOutcome,
  agentDeletionPreviewFacts,
  agentDeletionReasonCode,
  agentDeletionRecoveryDays,
} from '../../../shared/agent_deletion_contract.js';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import InstanceRestartActions from '../workbench-shell/InstanceRestartActions.jsx';
import UserProfile, { UserProfileToggle } from '../user-profile/UserProfile.jsx';

const FILTERS = Object.freeze(['all', 'active', 'degraded', 'inactive']);

const BLOCKED_REASON_TEXT_KEYS = Object.freeze({
  agent_active: 'deleteAgentBlockedActive',
  agent_running: 'deleteAgentBlockedRunning',
  background_jobs: 'deleteAgentBlockedJobs',
  delayed_work: 'deleteAgentBlockedDelayed',
  last_active_agent: 'deleteAgentBlockedLastActive',
  agent_transfer: 'deleteAgentBlockedTransfer',
});

const PREVIEW_FACT_TEXT_KEYS = Object.freeze({
  configuration: 'deleteAgentWillDeleteConfig',
  workspace: 'deleteAgentWillDeleteWorkspace',
  schedules: 'deleteAgentWillDeleteTasks',
  agent_secrets: 'deleteAgentWillDeleteSecrets',
  audit_receipt: 'deleteAgentWillRetainReceipt',
  archived_conversations: 'deleteAgentWillRetainHistory',
});

function formatBytes(bytes) {
  if (bytes == null || isNaN(bytes)) return '0 B';
  const num = Number(bytes);
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function previewFactLabel(fact, text) {
  const value = agentDeletionFactText(fact);
  const key = PREVIEW_FACT_TEXT_KEYS[agentDeletionFactCode(fact)];
  return key && text[key] ? text[key] : value;
}

function agentManagementRequestHeaders(connectionId, connectionScope) {
  const scope = String(connectionScope || '').trim();
  return {
    'Content-Type': 'application/json',
    'X-Workbench-Connection-Id': String(connectionId || '').trim(),
    'X-Workbench-Connection-Scope': scope ? fingerprintText(scope) : '',
  };
}

function deletionRequestHeaders(connectionId, connectionScope) {
  return agentManagementRequestHeaders(connectionId, connectionScope);
}

function telegramCredentialErrorText(payload, text, fallback = text.telegramSaveFailed) {
  const messages = {
    invalid_request: text.telegramInvalid,
    telegram_token_invalid: text.telegramInvalid,
    telegram_token_rejected: text.telegramRejected,
    telegram_verification_unavailable: text.telegramVerificationUnavailable,
    telegram_owner_not_configured: text.telegramOwnerMissing,
    telegram_credential_shared: text.telegramShared,
    telegram_replace_confirmation_required: text.telegramStateChanged,
    credential_state_changed: text.telegramStateChanged,
    telegram_mirror_policy_changed: text.telegramMirrorStateChanged,
    telegram_mirror_policy_save_failed: text.telegramMirrorSaveFailed,
    telegram_credential_unavailable: text.telegramBackendUnavailable,
    agent_not_found: text.empty,
    hashi_connection_changed: text.telegramStateChanged,
  };
  return messages[payload?.error_code] || fallback;
}

export default function AgentRegistry({
  agentLifecycle,
  agents,
  backendCatalogue,
  selected,
  language,
  ui,
  refreshing,
  onRefresh,
  instanceLabel = 'HASHI',
  restartAction = null,
  restartProgress = null,
  systemRestartAvailability = {},
  onSystemRestart,
  showSystemActions = true,
  onSelectionChange,
  onSaveIdentity,
  onToggleActive,
  onTrackAgentLifecycle,
  onAgentDeleted,
  readOnly = false,
  connectionId = '',
  connectionScope = '',
  roster = null,
  userProfile = null,
  systemSettings = null,
  defaultOpen = false,
  openAddOnMount = false,
  presentation = 'default',
  initialAgentId = '',
  initialAction = 'manage',
  internetReachable = true,
}) {
  const text = getAgentRegistryText(language);
  const drawerPresentation = presentation === 'drawer';
  const focusedAgent = drawerPresentation && initialAgentId && agents.find(agent => agent.id === initialAgentId);
  const [query, setQuery] = useState(initialAgentId || '');
  const [status, setStatus] = useState('all');
  const [expanded, setExpanded] = useState(Boolean(initialAgentId));
  const [registryOpen, setRegistryOpen] = useState(defaultOpen || drawerPresentation);
  const [userProfileOpen, setUserProfileOpen] = useState(false);
  const [managedAgentId, setManagedAgentId] = useState(initialAction === 'manage' ? initialAgentId || null : null);
  const [managedMenuPlacement, setManagedMenuPlacement] = useState('below');
  const [managedMenuMaxHeight, setManagedMenuMaxHeight] = useState(null);
  const applyManagedMenuFit = (fit) => {
    setManagedMenuPlacement(fit.placement);
    setManagedMenuMaxHeight(fit.maxHeight ?? null);
  };
  const managedMenuRef = useRef(null);
  const handledInitialTargetRef = useRef(false);
  const [avatarAgentId, setAvatarAgentId] = useState(null);
  const [documentAgentId, setDocumentAgentId] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [addName, setAddName] = useState('');
  const [addDisplayName, setAddDisplayName] = useState('');
  const [addBackend, setAddBackend] = useState('');
  const [addExtraBackends, setAddExtraBackends] = useState([]);
  const [addProvider, setAddProvider] = useState('');
  const [addModel, setAddModel] = useState('');
  const [addEffort, setAddEffort] = useState('');
  const [addSubmitting, setAddSubmitting] = useState(false);
  const [addError, setAddError] = useState('');
  const [addNotice, setAddNotice] = useState('');
  const [addNoticeAgentId, setAddNoticeAgentId] = useState(null);
  const addAttemptRef = useRef(0);

  const [canDeleteAgent, setCanDeleteAgent] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteStep, setDeleteStep] = useState(1);
  const [deletePreview, setDeletePreview] = useState(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleteTypedId, setDeleteTypedId] = useState('');
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteNotice, setDeleteNotice] = useState('');
  const [deleteTracking, setDeleteTracking] = useState(false);
  const deletePollTimerRef = useRef(null);
  const deleteAttemptRef = useRef(0);
  const [telegramTarget, setTelegramTarget] = useState(null);
  const [telegramStatus, setTelegramStatus] = useState(null);
  const [telegramLoading, setTelegramLoading] = useState(false);
  const [telegramSaving, setTelegramSaving] = useState(false);
  const [telegramSaveUncertain, setTelegramSaveUncertain] = useState(false);
  const [telegramActivationSaving, setTelegramActivationSaving] = useState(false);
  const [telegramMirrorPolicy, setTelegramMirrorPolicy] = useState('inherit');
  const [telegramMirrorSaving, setTelegramMirrorSaving] = useState(false);
  const [telegramDisconnecting, setTelegramDisconnecting] = useState(false);
  const [telegramError, setTelegramError] = useState('');
  const [telegramNotice, setTelegramNotice] = useState('');
  const telegramAttemptRef = useRef(0);
  const telegramTokenInputRef = useRef(null);
  const connectionFenceRef = useRef('');
  const connectionScopeFingerprint = connectionScope ? fingerprintText(String(connectionScope).trim()) : '';
  const connectionFence = `${String(connectionId || '').trim()}:${connectionScopeFingerprint}`;

  useLayoutEffect(() => {
    if (!drawerPresentation || focusedAgent || !managedAgentId || typeof window === 'undefined') return;
    const menu = managedMenuRef.current;
    const card = menu?.closest('.agent-selector');
    if (!menu || !card) return;
    const cardRect = card.getBoundingClientRect();
    const measured = menu.getBoundingClientRect().height;
    const menuHeightWithGap = (measured || (MANAGED_MENU_HEIGHT_WITH_GAP - 8)) + 8;
    applyManagedMenuFit(resolveManagedMenuFit({
      cardRect,
      scrollerRect: scrollContainerRect(card),
      viewportHeight: window.innerHeight,
      menuHeight: menuHeightWithGap,
    }));
  }, [agents, canDeleteAgent, drawerPresentation, focusedAgent, language, managedAgentId, readOnly]);

  useEffect(() => {
    if (!addNoticeAgentId) return;
    const noticeLifecycle = agentLifecycleFor(agentLifecycle, addNoticeAgentId);
    if (noticeLifecycle?.pending) return;
    if (noticeLifecycle?.error) {
      setAddNotice(text.createStartedFailed);
      setAddNoticeAgentId(null);
      return;
    }
    const createdAgent = agents.find((agent) => agent.id === addNoticeAgentId);
    if (createdAgent?.isActive && createdAgent?.online) {
      setAddNotice('');
      setAddNoticeAgentId(null);
      return;
    }
    const createdStatus = String(createdAgent?.status || createdAgent?.worker_phase || '').toLowerCase();
    if (createdAgent && (createdStatus === 'failed' || createdAgent?.isActive === false)) {
      setAddNotice(text.createStartedFailed);
      setAddNoticeAgentId(null);
    }
  }, [addNoticeAgentId, agentLifecycle, agents, text.createStartedFailed]);

  const resetDeleteDialog = useCallback(() => {
    setDeleteTarget(null);
    setDeletePreview(null);
    setDeleteStep(1);
    setDeleteLoading(false);
    setDeleteError('');
    setDeleteNotice('');
    setDeleteTypedId('');
    setDeleteSubmitting(false);
    setDeleteTracking(false);
  }, []);

  const resetTelegramDialog = useCallback(() => {
    telegramAttemptRef.current += 1;
    if (telegramTokenInputRef.current) telegramTokenInputRef.current.value = '';
    setTelegramTarget(null);
    setTelegramStatus(null);
    setTelegramActivationSaving(false);
    setTelegramLoading(false);
    setTelegramSaving(false);
    setTelegramSaveUncertain(false);
    setTelegramMirrorPolicy('inherit');
    setTelegramMirrorSaving(false);
    setTelegramDisconnecting(false);
    setTelegramError('');
    setTelegramNotice('');
  }, []);

  useEffect(() => {
    const previousFence = connectionFenceRef.current;
    connectionFenceRef.current = connectionFence;
    addAttemptRef.current += 1;
    deleteAttemptRef.current += 1;
    telegramAttemptRef.current += 1;
    if (deletePollTimerRef.current) {
      clearTimeout(deletePollTimerRef.current);
      deletePollTimerRef.current = null;
    }
    if (previousFence && previousFence !== connectionFence) {
      resetDeleteDialog();
      resetTelegramDialog();
      setAvatarAgentId(null);
      setDocumentAgentId(null);
      setAddOpen(false);
      setAddSubmitting(false);
      setAddError('');
      setAddNotice('');
      setAddNoticeAgentId(null);
    }

    let cancelled = false;
    setCanDeleteAgent(false);
    if (readOnly) {
      resetTelegramDialog();
      setDocumentAgentId(null);
      return () => { cancelled = true; };
    }
    if (typeof fetch === 'function') {
      fetch('/api/capabilities')
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (cancelled || !data) return;
          setCanDeleteAgent(supportsAgentDeletion(data));
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [connectionFence, readOnly, resetDeleteDialog, resetTelegramDialog]);

  useEffect(() => () => {
    if (deletePollTimerRef.current) clearTimeout(deletePollTimerRef.current);
  }, []);

  const openDeleteDialog = async (agent) => {
    const requestFence = connectionFence;
    const requestHeaders = deletionRequestHeaders(connectionId, connectionScope);
    deleteAttemptRef.current += 1;
    setDeleteTarget(agent);
    setDeleteStep(1);
    setDeletePreview(null);
    setDeleteLoading(true);
    setDeleteError('');
    setDeleteNotice('');
    setDeleteTypedId('');
    try {
      const response = await fetch(`/api/agents/${encodeURIComponent(agent.id)}/deletion-preview`, {
        method: 'POST',
        headers: requestHeaders,
      });
      const data = await response.json().catch(() => ({}));
      if (connectionFenceRef.current !== requestFence) return;
      if (!response.ok) {
        const messages = {
          agent_not_found: text.empty,
          agent_active: text.deleteAgentBlockedActive,
          agent_running: text.deleteAgentBlockedRunning,
          background_jobs: text.deleteAgentBlockedJobs,
          delayed_work: text.deleteAgentBlockedDelayed,
          last_active_agent: text.deleteAgentBlockedLastActive,
          agent_transfer: text.deleteAgentBlockedTransfer,
        };
        setDeleteError(messages[agentDeletionReasonCode(data.error_code)] || data.error || text.deleteAgentPreviewFailed);
        return;
      }
      if (data.can_delete === true && !String(data.preview_token || '').trim()) {
        setDeleteError(text.deleteAgentPreviewFailed);
        return;
      }
      setDeletePreview(data);
    } catch (_err) {
      setDeleteError(text.deleteAgentPreviewFailed);
    } finally {
      setDeleteLoading(false);
    }
  };

  const closeDeleteDialog = () => {
    if (deleteSubmitting || deleteTracking) return;
    deleteAttemptRef.current += 1;
    if (deletePollTimerRef.current) {
      clearTimeout(deletePollTimerRef.current);
      deletePollTimerRef.current = null;
    }
    resetDeleteDialog();
  };

  const openTelegramDialog = async (agent) => {
    const requestFence = connectionFence;
    const requestHeaders = agentManagementRequestHeaders(connectionId, connectionScope);
    const attempt = telegramAttemptRef.current + 1;
    telegramAttemptRef.current = attempt;
    setManagedAgentId(null);
    setTelegramTarget(agent);
    setTelegramStatus(null);
    setTelegramActivationSaving(false);
    setTelegramLoading(true);
    setTelegramSaving(false);
    setTelegramSaveUncertain(false);
    setTelegramMirrorPolicy('inherit');
    setTelegramMirrorSaving(false);
    setTelegramDisconnecting(false);
    setTelegramError('');
    setTelegramNotice('');
    try {
      const response = await fetch(
        `/api/agents/${encodeURIComponent(agent.id)}/telegram-credential`,
        { method: 'GET', headers: requestHeaders, cache: 'no-store' },
      );
      const payload = await response.json().catch(() => ({}));
      if (
        telegramAttemptRef.current !== attempt
        || connectionFenceRef.current !== requestFence
      ) return;
      if (!response.ok || payload.ok !== true) {
        setTelegramError(
          telegramCredentialErrorText(payload, text, text.telegramStatusFailed),
        );
        return;
      }
      setTelegramStatus(payload);
      if (['inherit', 'always_on', 'always_off'].includes(payload.mirror_policy)) {
        setTelegramMirrorPolicy(payload.mirror_policy);
      }
    } catch (_error) {
      if (
        telegramAttemptRef.current === attempt
        && connectionFenceRef.current === requestFence
      ) setTelegramError(text.telegramStatusFailed);
    } finally {
      if (telegramAttemptRef.current === attempt) setTelegramLoading(false);
    }
  };

  useEffect(() => {
    if (handledInitialTargetRef.current || readOnly || initialAction !== 'telegram' || !initialAgentId) return;
    const target = agents.find((agent) => agent.id === initialAgentId);
    if (!target) return;
    handledInitialTargetRef.current = true;
    void openTelegramDialog(target);
  }, [initialAgentId, initialAction, agents, readOnly]);

  const closeTelegramDialog = () => {
    if (telegramSaving || telegramMirrorSaving || telegramActivationSaving || telegramDisconnecting) return;
    resetTelegramDialog();
  };

  const submitTelegramCredential = async (event) => {
    event.preventDefault();
    if (!telegramTarget || !telegramStatus || telegramSaving || telegramMirrorSaving || telegramActivationSaving || telegramDisconnecting || telegramSaveUncertain) return;
    const token = String(telegramTokenInputRef.current?.value || '').trim();
    if (!token) {
      setTelegramError(text.telegramInvalid);
      return;
    }
    const requestFence = connectionFence;
    const requestHeaders = agentManagementRequestHeaders(connectionId, connectionScope);
    const attempt = telegramAttemptRef.current + 1;
    telegramAttemptRef.current = attempt;
    const body = JSON.stringify({
      token,
      expected_revision: telegramStatus.credential_revision,
      replace_existing: telegramStatus.configured === true,
    });
    if (telegramTokenInputRef.current) telegramTokenInputRef.current.value = '';
    setTelegramSaving(true);
    setTelegramError('');
    setTelegramNotice('');
    try {
      const response = await fetch(
        `/api/agents/${encodeURIComponent(telegramTarget.id)}/telegram-credential`,
        {
          method: 'PUT',
          headers: requestHeaders,
          body,
          cache: 'no-store',
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (
        telegramAttemptRef.current !== attempt
        || connectionFenceRef.current !== requestFence
      ) return;
      if (!response.ok || payload.ok !== true) {
        if (response.status === 408 || response.status >= 500 || response.ok) {
          setTelegramSaveUncertain(true);
          setTelegramError(text.telegramSaveUncertain);
        } else {
          setTelegramError(telegramCredentialErrorText(payload, text));
        }
        return;
      }
      setTelegramStatus(payload);
      if (['inherit', 'always_on', 'always_off'].includes(payload.mirror_policy)) {
        setTelegramMirrorPolicy(payload.mirror_policy);
      }
      const username = String(payload.verified_bot?.username || '').trim();
      setTelegramNotice(
        payload.warning_code === 'credential_saved_durability_unconfirmed'
          ? text.telegramSavedDurabilityWarning
          : username
          ? formatAgentRegistryText(text.telegramSavedBot, { username })
          : text.telegramSaved,
      );
    } catch (_error) {
      if (
        telegramAttemptRef.current === attempt
        && connectionFenceRef.current === requestFence
      ) {
        setTelegramSaveUncertain(true);
        setTelegramError(text.telegramSaveUncertain);
      }
    } finally {
      if (telegramAttemptRef.current === attempt) setTelegramSaving(false);
    }
  };

  useEffect(() => {
    if (!telegramTarget || telegramSaving || telegramMirrorSaving || telegramActivationSaving
        || telegramDisconnecting || telegramSaveUncertain || readOnly
        || !['pending', 'activating', 'connecting'].includes(telegramStatus?.activation_status)
        || typeof telegramStatus?.activation_retry_allowed !== 'boolean') return undefined;
    const fence = connectionFence;
    const headers = agentManagementRequestHeaders(connectionId, connectionScope);
    const controller = new AbortController();
    let disposed = false;
    const stop = startVisiblePolling(async () => {
      const attempt = telegramAttemptRef.current;
      const response = await fetch(
        `/api/agents/${encodeURIComponent(telegramTarget.id)}/telegram-credential`,
        { method: 'GET', headers, cache: 'no-store', signal: controller.signal },
      );
      const payload = await response.json().catch(() => ({}));
      if (!disposed && response.ok && payload.ok === true
          && telegramAttemptRef.current === attempt && connectionFenceRef.current === fence) {
        setTelegramStatus(payload);
      }
    }, 2000, { environment: window });
    return () => { disposed = true; stop(); controller.abort(); };
  }, [telegramTarget?.id, telegramStatus?.activation_status,
    telegramStatus?.activation_retry_allowed, telegramSaving, telegramMirrorSaving,
    telegramActivationSaving, telegramDisconnecting, telegramSaveUncertain, connectionFence, connectionId, connectionScope, readOnly]);

  const activateSavedTelegramCredential = async () => {
    if (!telegramTarget || !telegramStatus?.activation_retry_allowed
        || !telegramStatus.activation_lifecycle_id || telegramSaving || telegramMirrorSaving
        || telegramActivationSaving || telegramDisconnecting || telegramSaveUncertain) return;
    const fence = connectionFence;
    const attempt = ++telegramAttemptRef.current;
    const headers = agentManagementRequestHeaders(connectionId, connectionScope);
    setTelegramActivationSaving(true);
    setTelegramError('');
    try {
      const response = await fetch(
        `/api/agents/${encodeURIComponent(telegramTarget.id)}/telegram-activation`,
        { method: 'POST', headers, cache: 'no-store', body: JSON.stringify({
          expected_revision: telegramStatus.credential_revision,
          expected_lifecycle_id: telegramStatus.activation_lifecycle_id,
        }) },
      );
      const payload = await response.json().catch(() => ({}));
      if (telegramAttemptRef.current !== attempt || connectionFenceRef.current !== fence) return;
      if (!response.ok || payload.ok !== true) {
        setTelegramStatus(previous => ({ ...previous, activation_retry_allowed: false }));
        setTelegramError(telegramCredentialErrorText(payload, text, text.telegramActivationUnknown));
        return;
      }
      setTelegramStatus(payload);
    } catch (_error) {
      if (telegramAttemptRef.current === attempt && connectionFenceRef.current === fence) {
        setTelegramStatus(previous => ({ ...previous, activation_retry_allowed: false }));
        setTelegramError(text.telegramActivationUnknown);
      }
    } finally {
      if (telegramAttemptRef.current === attempt) setTelegramActivationSaving(false);
    }
  };

  const submitTelegramMirrorPolicy = async () => {
    if (
      !telegramTarget
      || !telegramStatus
      || telegramSaving
      || telegramMirrorSaving
      || telegramActivationSaving
      || telegramDisconnecting
      || !['inherit', 'always_on', 'always_off'].includes(telegramMirrorPolicy)
      || typeof telegramStatus.mirror_policy_revision !== 'string'
    ) return;
    const requestFence = connectionFence;
    const requestHeaders = agentManagementRequestHeaders(connectionId, connectionScope);
    const attempt = telegramAttemptRef.current + 1;
    telegramAttemptRef.current = attempt;
    setTelegramMirrorSaving(true);
    setTelegramError('');
    setTelegramNotice('');
    try {
      const response = await fetch(
        `/api/agents/${encodeURIComponent(telegramTarget.id)}/telegram-mirror-policy`,
        {
          method: 'PUT',
          headers: requestHeaders,
          body: JSON.stringify({
            policy: telegramMirrorPolicy,
            expected_revision: telegramStatus.mirror_policy_revision,
          }),
          cache: 'no-store',
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (
        telegramAttemptRef.current !== attempt
        || connectionFenceRef.current !== requestFence
      ) return;
      if (!response.ok || payload.ok !== true) {
        setTelegramError(
          telegramCredentialErrorText(payload, text, text.telegramMirrorSaveFailed),
        );
        return;
      }
      setTelegramStatus(payload);
      setTelegramMirrorPolicy(payload.mirror_policy);
      setTelegramNotice(
        payload.warning_code === 'mirror_policy_saved_durability_unconfirmed'
          ? text.telegramMirrorSavedDurabilityWarning
          : text.telegramMirrorSaved,
      );
    } catch (_error) {
      if (
        telegramAttemptRef.current === attempt
        && connectionFenceRef.current === requestFence
      ) setTelegramError(text.telegramMirrorSaveFailed);
    } finally {
      if (telegramAttemptRef.current === attempt) setTelegramMirrorSaving(false);
    }
  };

  const disconnectTelegramCredential = async () => {
    if (
      !telegramTarget
      || !telegramStatus
      || telegramStatus.manageable === false
      || telegramSaving
      || telegramMirrorSaving
      || telegramActivationSaving
      || telegramSaveUncertain
      || telegramDisconnecting
      || readOnly
    ) return;
    if (!window.confirm(text.telegramDisconnectConfirm)) return;
    const requestFence = connectionFence;
    const requestHeaders = agentManagementRequestHeaders(connectionId, connectionScope);
    const attempt = telegramAttemptRef.current + 1;
    telegramAttemptRef.current = attempt;
    setTelegramDisconnecting(true);
    setTelegramError('');
    setTelegramNotice('');
    try {
      const response = await fetch(
        `/api/agents/${encodeURIComponent(telegramTarget.id)}/telegram-disconnect`,
        {
          method: 'POST',
          headers: requestHeaders,
          body: JSON.stringify({
            expected_revision: telegramStatus.credential_revision,
          }),
          cache: 'no-store',
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (
        telegramAttemptRef.current !== attempt
        || connectionFenceRef.current !== requestFence
      ) return;
      if (!response.ok || payload.ok !== true) {
        const code = payload?.error_code;
        if (code === 'telegram_credential_shared') setTelegramError(text.telegramDisconnectShared);
        else if (code === 'credential_state_changed') setTelegramError(text.telegramDisconnectStateChanged);
        else setTelegramError(text.telegramDisconnectFailed);
        return;
      }
      // The removed token must not linger in the form, and the dialog must
      // reflect the disconnected state before the authoritative refresh lands.
      if (telegramTokenInputRef.current) telegramTokenInputRef.current.value = '';
      setTelegramStatus(payload);
      if (['inherit', 'always_on', 'always_off'].includes(payload.mirror_policy)) {
        setTelegramMirrorPolicy(payload.mirror_policy);
      }
      // The success note deliberately stays visible: local removal is not a
      // platform-side revocation and the user must see that distinction.
      // Backend warnings (durability / runtime stop receipt) are appended so a
      // partially confirmed removal is never presented as a clean one.
      const disconnectWarnings = [];
      for (const code of Array.isArray(payload.warning_codes) ? payload.warning_codes : [payload.warning_code]) {
        if (code === 'credential_removed_durability_unconfirmed') {
          disconnectWarnings.push(text.telegramDisconnectDurabilityWarning);
        } else if (code === 'runtime_disconnect_unconfirmed') {
          disconnectWarnings.push(text.telegramDisconnectRuntimeWarning);
        }
      }
      setTelegramNotice(
        [text.telegramDisconnectSuccess, ...disconnectWarnings].join('\n'),
      );
      // Re-read the authoritative credential state so the dialog and the
      // registry converge on the backend's post-disconnect projection.
      try {
        const refresh = await fetch(
          `/api/agents/${encodeURIComponent(telegramTarget.id)}/telegram-credential`,
          { method: 'GET', headers: requestHeaders, cache: 'no-store' },
        );
        const fresh = await refresh.json().catch(() => ({}));
        if (
          telegramAttemptRef.current === attempt
          && connectionFenceRef.current === requestFence
          && refresh.ok
          && fresh.ok === true
        ) setTelegramStatus(fresh);
      } catch {
        // Keep the disconnect response when the refresh cannot be confirmed.
      }
    } catch (_error) {
      if (
        telegramAttemptRef.current === attempt
        && connectionFenceRef.current === requestFence
      ) setTelegramError(text.telegramDisconnectFailed);
    } finally {
      if (telegramAttemptRef.current === attempt) setTelegramDisconnecting(false);
    }
  };

  const deletionError = useCallback((payload, fallback) => {
    const errorMessages = {
      agent_active: text.deleteAgentBlockedActive,
      agent_running: text.deleteAgentBlockedRunning,
      background_jobs: text.deleteAgentBlockedJobs,
      delayed_work: text.deleteAgentBlockedDelayed,
      last_active_agent: text.deleteAgentBlockedLastActive,
      agent_transfer: text.deleteAgentBlockedTransfer,
      config_conflict: text.configConflict,
      confirmation_mismatch: text.invalidName,
      preview_expired: text.deleteAgentFailed,
    };
    return errorMessages[agentDeletionReasonCode(payload?.error_code)] || payload?.error || fallback;
  }, [text]);

  const finishDeletedAgent = useCallback(async (agentId, attempt) => {
    if (deleteAttemptRef.current !== attempt) return;
    setDeleteTracking(false);
    setDeleteSubmitting(false);
    setDeleteNotice(formatAgentRegistryText(text.deleteAgentSuccess, { name: agentId }));
    try {
      if (onAgentDeleted) await onAgentDeleted(agentId);
      else await onRefresh?.();
    } catch (_error) {
      if (deleteAttemptRef.current === attempt) setDeleteError(text.deleteAgentFailed);
      return;
    }
    if (deleteAttemptRef.current !== attempt) return;
    deletePollTimerRef.current = setTimeout(() => {
      if (deleteAttemptRef.current === attempt) resetDeleteDialog();
    }, 1000);
  }, [onAgentDeleted, onRefresh, resetDeleteDialog, text]);

  const trackDeleteOperation = useCallback((operationId, agentId, requestFence, requestHeaders, attempt) => {
    const poll = async () => {
      if (deleteAttemptRef.current !== attempt || connectionFenceRef.current !== requestFence) return;
      try {
        const response = await fetch(`/api/agent-deletions/${encodeURIComponent(operationId)}`, {
          headers: requestHeaders,
        });
        const payload = await response.json().catch(() => ({}));
        const outcome = agentDeletionOperationOutcome(payload);
        if (deleteAttemptRef.current !== attempt || connectionFenceRef.current !== requestFence) return;

        if (outcome.phase === 'succeeded') {
          await finishDeletedAgent(agentId, attempt);
          return;
        }
        if (outcome.phase === 'failed') {
          setDeleteTracking(false);
          setDeleteError(deletionError(payload, text.deleteAgentFailed));
          return;
        }
        if (!response.ok && payload?.error_code === 'hashi_connection_changed') {
          setDeleteTracking(false);
          setDeleteError(deletionError(payload, text.deleteAgentFailed));
          return;
        }
      } catch (_error) {
        // A temporary status-read failure must not turn a pending deletion into success.
      }
      if (deleteAttemptRef.current === attempt && connectionFenceRef.current === requestFence) {
        setDeleteNotice(text.deleteAgentCleanupPending);
        deletePollTimerRef.current = setTimeout(() => { void poll(); }, 1200);
      }
    };
    void poll();
  }, [deletionError, finishDeletedAgent, text.deleteAgentCleanupPending]);

  const confirmDeleteAgent = async () => {
    if (!deleteTarget || !deletePreview || deleteSubmitting) return;
    if (!agentDeletionCanProceed(deletePreview)) return;
    if (deleteTypedId.trim() !== deleteTarget.id) return;

    const target = deleteTarget;
    const requestFence = connectionFence;
    const requestHeaders = deletionRequestHeaders(connectionId, connectionScope);
    const attempt = deleteAttemptRef.current + 1;
    deleteAttemptRef.current = attempt;
    setDeleteSubmitting(true);
    setDeleteError('');
    setDeleteNotice('');

    try {
      const idempotencyKey = createBrowserUuid();

      const response = await fetch(`/api/agents/${encodeURIComponent(target.id)}/deletion`, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify({
          preview_token: deletePreview.preview_token,
          confirmed_agent_id: deleteTypedId.trim(),
          idempotency_key: idempotencyKey,
        }),
      });

      const payload = await response.json().catch(() => ({}));
      if (connectionFenceRef.current !== requestFence || deleteAttemptRef.current !== attempt) return;
      const outcome = agentDeletionOperationOutcome(payload);
      if (!response.ok && outcome.phase !== 'pending') {
        setDeleteError(deletionError(payload, text.deleteAgentFailed));
        return;
      }

      if (outcome.phase === 'succeeded') {
        await finishDeletedAgent(target.id, attempt);
        return;
      }
      if (outcome.phase === 'failed') {
        setDeleteError(deletionError(payload, text.deleteAgentFailed));
        return;
      }
      if (!outcome.operationId) {
        setDeleteError(text.deleteAgentFailed);
        return;
      }
      setDeleteTracking(true);
      setDeleteNotice(text.deleteAgentCleanupPending);
      trackDeleteOperation(outcome.operationId, target.id, requestFence, requestHeaders, attempt);
    } catch (_err) {
      if (deleteAttemptRef.current === attempt) setDeleteError(text.deleteAgentFailed);
    } finally {
      if (deleteAttemptRef.current === attempt) setDeleteSubmitting(false);
    }
  };
  const registry = useMemo(
    () => selectRegistryAgents(agents, { query, status, selected, expanded, internetReachable }, roster?.layout),
    [agents, expanded, internetReachable, query, selected, status, roster?.layout],
  );
  const deleteWillRemove = agentDeletionPreviewFacts(deletePreview, 'will_delete');
  const deleteWillRetain = agentDeletionPreviewFacts(deletePreview, 'will_retain');
  const deleteBlockedReasons = agentDeletionBlockedReasons(deletePreview);
  const deleteCanProceed = agentDeletionCanProceed(deletePreview);
  const deleteRecoveryDays = agentDeletionRecoveryDays(deletePreview);
  const deleteWorkspace = deletePreview?.workspace && typeof deletePreview.workspace === 'object'
    ? deletePreview.workspace
    : null;

  const creationBackends = creationBackendOptions(backendCatalogue);
  const allowedBackendSelection = allowedBackendsForSubmit(
    addBackend, addExtraBackends, creationBackends,
  );
  const addCreationMode = creationModeForBackend(backendCatalogue, addBackend);
  const addProviders = creationProviderOptions(backendCatalogue, addBackend);
  const selectedProvider = addProviders.find((row) => row.id === addProvider) || addProviders[0];
  const addModels = addCreationMode === 'provider_model' ? (selectedProvider?.models || [])
    : addBackend && !isHerBackend(addBackend)
    ? modelOptionsForBackend(backendCatalogue, addBackend)
    : [];
  const defaultModel = selectedProvider?.default_model || backendCatalogue?.[addBackend]?.default_model;
  const selectedModel = addModels.includes(addModel) ? addModel
    : addModels.includes(defaultModel) ? defaultModel : addModels[0] || '';
  const addEfforts = addCreationMode === 'effort'
    ? creationEffortsForBackend(backendCatalogue, addBackend)
    : addBackend && !isHerBackend(addBackend)
      ? effortOptionsForModel(backendCatalogue, addBackend, selectedModel, {}, selectedProvider?.id || '')
      : [];
  const selectedEffort = addEfforts.includes(addEffort) ? addEffort : addEfforts[0] || '';

  const openAddAgent = () => {
    if (readOnly) return;
    if (!creationBackends.length) {
      setAddError(text.addAgentOffline);
      return;
    }
    const preferred = creationBackends.includes('her-v3') ? 'her-v3' : creationBackends[0];
    setAddBackend(preferred);
    setAddProvider('');
    setAddModel('');
    setAddEffort(defaultCreationEffortForBackend(backendCatalogue, preferred));
    setAddName('');
    setAddDisplayName('');
    setAddError('');
    setAddNotice('');
    setAddNoticeAgentId(null);
    // A finished form must not hand its extras to the next Agent.
    setAddExtraBackends([]);
    setAddOpen(true);
  };

  useEffect(() => {
    if (!openAddOnMount) return;
    setRegistryOpen(true);
    openAddAgent();
    // This is intentionally a mount-time drawer action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAddOnMount]);

  const selectAddBackend = (backend) => {
    setAddBackend(backend);
    setAddProvider('');
    setAddModel('');
    setAddEffort(defaultCreationEffortForBackend(backendCatalogue, backend));
  };

  const closeAddAgent = () => {
    if (addSubmitting) return;
    setAddOpen(false);
    setAddExtraBackends([]);
    setAddError('');
  };

  const submitAddAgent = async (startAfter) => {
    if (readOnly) return;
    const name = addName.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) {
      setAddError(text.invalidName);
      return;
    }
    if (!addBackend) {
      setAddError(text.backendUnavailable);
      return;
    }
    setAddSubmitting(true);
    setAddError('');
    setAddNotice('');
    setAddNoticeAgentId(null);
    const requestFence = connectionFence;
    const requestHeaders = agentManagementRequestHeaders(connectionId, connectionScope);
    const attempt = addAttemptRef.current + 1;
    addAttemptRef.current = attempt;
    try {
      const body = {
        name,
        display_name: addDisplayName.trim() || name,
        backend: addBackend,
        model: ['model', 'provider_model'].includes(addCreationMode) ? (selectedModel || null) : null,
        ...(addCreationMode === 'provider_model' ? { provider: selectedProvider?.id } : {}),
        effort: selectedEffort || null,
        ...(allowedBackendSelection.length ? { allowed_backends: allowedBackendSelection } : {}),
        is_active: Boolean(startAfter),
      };
      const response = await fetch('/api/agents', {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => ({}));
      if (connectionFenceRef.current !== requestFence || addAttemptRef.current !== attempt) return;
      if (!response.ok) {
        const messages = {
          agent_exists: text.duplicateAgent,
          workspace_exists: text.workspaceExists,
          config_conflict: text.configConflict,
          invalid_agent_name: text.invalidName,
          invalid_display_name: text.invalidDisplayName,
          invalid_backend: text.backendUnavailable,
          invalid_provider: text.invalidProvider,
          invalid_model: text.invalidModel,
          invalid_effort: isHerBackend(addBackend) ? text.invalidHerEffort : text.invalidEffort,
        };
        setAddError(messages[payload.error_code] || String(payload.error || text.createFailed));
        return;
      }
      await onRefresh?.();
      if (connectionFenceRef.current !== requestFence || addAttemptRef.current !== attempt) return;
      if (startAfter) {
        const lifecycleStatus = response.status === 202 && !payload.lifecycle
          ? 'pending'
          : agentCreationLifecycleStatus(payload.lifecycle);
        if (lifecycleStatus === 'pending') {
          setAddNotice(`${name}: ${agentLifecyclePendingText({ pending: true, targetActive: true }, text)}`);
          setAddNoticeAgentId(name);
          onTrackAgentLifecycle?.(name, true);
        } else if (lifecycleStatus !== 'succeeded') {
          setAddNotice(text.createStartedFailed);
        }
      }
      setAddOpen(false);
      setAddName('');
      setAddDisplayName('');
    } catch (_error) {
      if (connectionFenceRef.current === requestFence && addAttemptRef.current === attempt) {
        setAddError(text.createFailed);
      }
    } finally {
      if (addAttemptRef.current === attempt) setAddSubmitting(false);
    }
  };

  const anyLifecycleError = agentLifecycle instanceof Map
    ? Array.from(agentLifecycle.values()).some((entry) => entry?.error)
    : Boolean(agentLifecycle?.error);

  return (
    <section
      className={`agent-registry ${registryOpen ? 'is-open' : 'is-collapsed'} ${drawerPresentation ? 'is-drawer' : ''}${focusedAgent ? ' is-focused' : ''}`}
      aria-labelledby={drawerPresentation ? undefined : 'agent-registry-title'}
      aria-label={drawerPresentation ? text.title : undefined}
    >
      <div className="agent-registry-toolbar">
        <div className="agent-registry-heading">
          {!drawerPresentation ? <h2 id="agent-registry-title">{text.title}</h2> : null}
          <span className="agent-registry-count" aria-live="polite">
            {formatAgentRegistryText(text.results, { count: registry.total })}
          </span>
          <span className="agent-registry-count">
            {formatAgentRegistryText(text.selectedResults, { count: selected.length })}
          </span>
        </div>
        <div className="agent-registry-utilities">
          {userProfile ? <UserProfileToggle
            controller={userProfile}
            language={language}
            fallbackLabel={ui.you}
            variant="registry"
            open={userProfileOpen}
            onToggle={() => setUserProfileOpen((current) => !current)}
            panelId="user-profile-panel-registry"
          /> : null}
          {systemSettings}
          <button
            type="button"
            className="agent-registry-add"
            data-ui-variant="secondary"
            disabled={readOnly || !creationBackends.length}
            onClick={openAddAgent}
            title={creationBackends.length ? text.addAgentTitle : text.addAgentOffline}
          >
            {drawerPresentation ? text.addAgentTitle : text.addAgent}
          </button>
          <RosterControls roster={roster} agents={agents} language={language} presence={readOnly ? 'offline' : 'online'} />
          {!drawerPresentation ? <button
            type="button"
            className="agent-registry-disclosure"
            aria-expanded={registryOpen}
            aria-controls="agent-registry-content"
            onClick={() => setRegistryOpen((current) => !current)}
          >
            {registryOpen ? text.hideRegistry : text.showRegistry}
          </button> : null}
          {showSystemActions ? <InstanceRestartActions
            ui={ui} compact instanceLabel={instanceLabel} restartAction={restartAction}
            restartProgress={restartProgress}
            canHotRestart={systemRestartAvailability.hot === true}
            canColdRestart={systemRestartAvailability.cold === true}
            onRestart={onSystemRestart}
          /> : null}
        </div>
      </div>

      {userProfile && userProfileOpen ? <UserProfile
        controller={userProfile}
        language={language}
        fallbackLabel={ui.you}
        presentation="registry"
        panelId="user-profile-panel-registry"
      /> : null}

      {anyLifecycleError ? (
        <p className="agent-lifecycle-error" role="alert">{text.lifecycleFailed}</p>
      ) : null}
      {addNotice ? <p className="agent-create-notice" role="status">{addNotice}</p> : null}

      {registryOpen ? <div id="agent-registry-content" className="agent-registry-content">
      <div className="agent-registry-controls">
        <label className="agent-registry-search">
          <span>{text.search}</span>
          <input
            type="search"
            aria-label={text.search}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setExpanded(false);
            }}
            placeholder={text.search}
          />
        </label>
        {drawerPresentation ? (
          <label className="agent-registry-filter-select">
            <span className="agent-registry-visually-hidden">{text.filter}</span>
            <select
              aria-label={text.filter}
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setExpanded(false);
              }}
            >
              {FILTERS.map((filter) => (
                <option key={filter} value={filter}>{text[filter]}</option>
              ))}
            </select>
          </label>
        ) : (
          <div className="agent-registry-filters" role="group" aria-label={text.filter}>
            {FILTERS.map((filter) => (
              <button
                key={filter}
                type="button"
                className="agent-registry-filter"
                aria-pressed={status === filter}
                onClick={() => {
                  setStatus(filter);
                  setExpanded(false);
                }}
              >
                {text[filter]}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="selector" role="list">
        <RosterSections roster={focusedAgent ? null : roster} agents={agents} language={language} view="registry" query={query}
          presence={readOnly ? 'offline' : 'online'}
          revealAgentId={initialAgentId} revealRequest={initialAgentId ? 1 : 0}>
        {(focusedAgent ? [focusedAgent] : registry.visible).map((agent) => {
          const checked = selected.includes(agent.id);
          const name = agent.displayName || agent.name || agent.id;
          const usable = isAgentActive(agent);
          const state = agentRegistryStatus(agent, { internetReachable });
          const stateLabel = text[state];
          // A failure is only actionable with its reason: HASHI sends
          // status_reason with status "failed", and the registry shows it
          // verbatim rather than reducing every failure to "needs attention".
          const stateDetail = state === 'degraded' ? String(agent.statusReason || agent.status_reason || '').trim() : '';
          const lifecycle = agentLifecycleFor(agentLifecycle, agent.id);
          return (
            <div key={agent.id} data-agent-id={agent.id} className={`agent-selector ${usable ? '' : 'inactive'}`} role="listitem">
              <input
                type="checkbox"
                checked={checked}
                disabled={readOnly || !usable}
                aria-label={formatAgentRegistryText(text.select, { name })}
                onChange={(event) => onSelectionChange(agent.id, event.target.checked)}
              />
              <div className="agent-registry-identity">
                <EditableAgentIdentity agent={agent} onSave={onSaveIdentity} ui={ui} compact connectionId={connectionId} connectionScope={connectionScope} locale={language}
                  initialEditing={initialAction === 'rename' && agent.id === initialAgentId} />
                <span className="agent-registry-meta" dir="auto">
                  <span>{agent.role || agent.id}</span>
                  <span>{ui.backend}: {agent.activeBackend || agent.engine || ui.unknownModel}</span>
                  <span>{ui.model}: {agent.model || ui.unknownModel}</span>
                </span>
              </div>
              <span className="agent-registry-state">
                <span className={`status-dot ${agentStatusTone(agent, state)}`} />
                <span className="agent-state-label">{stateLabel}</span>
                {stateDetail ? <span className="agent-state-detail" dir="auto">{stateDetail}</span> : null}
              </span>
              <div className="agent-actions">
                {!focusedAgent ? <button
                  type="button"
                  className="agent-actions-trigger"
                  aria-expanded={managedAgentId === agent.id}
                  onClick={(event) => {
                    if (managedAgentId === agent.id) {
                      setManagedAgentId(null);
                      return;
                    }
                    const card = event.currentTarget.closest('.agent-selector');
                    const cardRect = card?.getBoundingClientRect();
                    if (drawerPresentation && cardRect && typeof window !== 'undefined') {
                      applyManagedMenuFit(resolveManagedMenuFit({
                        cardRect,
                        scrollerRect: card ? scrollContainerRect(card) : null,
                        viewportHeight: window.innerHeight,
                      }));
                    } else {
                      applyManagedMenuFit({ placement: 'below', maxHeight: null });
                    }
                    setManagedAgentId(agent.id);
                  }}
                >
                  {text.manage}
                </button> : null}
                {focusedAgent || managedAgentId === agent.id ? (
                  <div
                    ref={managedMenuRef}
                    className={`agent-actions-menu is-${managedMenuPlacement}${managedMenuMaxHeight ? ' is-clamped' : ''}`}
                    style={managedMenuMaxHeight ? { maxHeight: `${managedMenuMaxHeight}px` } : undefined}
                  >
                  <button
                    type="button"
                    className={`agent-toggle-btn ${usable ? 'deactivate' : 'activate'}`}
                    disabled={readOnly || Boolean(lifecycle?.pending)}
                    onClick={() => {
                      setManagedAgentId(null);
                      onToggleActive?.(agent.id, !usable);
                    }}
                  >
                    {lifecycle?.pending
                      ? agentLifecyclePendingText(lifecycle, text)
                      : usable ? ui.deactivate : ui.activate}
                  </button>
                  {lifecycle?.error ? <span className="agent-lifecycle-error" role="alert">{text.lifecycleFailed}</span> : null}
                  <button type="button" className="agent-avatar-btn"
                    onClick={() => { setManagedAgentId(null); setAvatarAgentId(agent.id); }}>
                    {ui.avatarManagement}
                  </button>
                  {!readOnly ? (
                    <button
                      type="button"
                      className="agent-telegram-btn"
                      disabled={Boolean(lifecycle?.pending)}
                      onClick={() => void openTelegramDialog(agent)}
                    >
                      {text.telegramSetup}
                    </button>
                  ) : null}
                  {!readOnly ? (
                    <>
                      <span className="agent-actions-divider" role="separator" aria-orientation="horizontal" />
                      <span className="agent-actions-section-label">{text.advancedActions}</span>
                      <button type="button" className="agent-telegram-btn" disabled={Boolean(lifecycle?.pending)}
                        onClick={() => { setManagedAgentId(null); setDocumentAgentId(agent.id); }}>
                        {agentDocumentLabel(language)}
                      </button>
                      {canDeleteAgent ? <button
                        type="button"
                        className="agent-delete-btn"
                        disabled={Boolean(lifecycle?.pending)}
                        onClick={() => {
                          setManagedAgentId(null);
                          void openDeleteDialog(agent);
                        }}
                      >
                        {text.deleteAgent}
                      </button> : null}
                    </>
                  ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
        </RosterSections>
        {!registry.total && !roster?.layout?.groups.length ? <p className="agent-registry-empty">{text.empty}</p> : null}
      </div>

      {registry.hasMore ? (
        <button
          type="button"
          className="agent-registry-more"
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? text.showFewer : text.showAll}
        </button>
      ) : null}
      </div> : null}
      {addOpen ? (
        <div
          className="agent-create-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="agent-create-title"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(0, 0, 0, 0.45)',
            padding: '16px',
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') closeAddAgent();
          }}
        >
          <div
            style={{
              background: 'var(--ui-surface, #ffffff)',
              color: 'var(--ui-text, #111111)',
              borderRadius: '12px',
              padding: '20px',
              maxWidth: '480px',
              width: '100%',
              maxHeight: 'min(85vh, 640px)',
              overflowY: 'auto',
            }}
          >
            <h3 id="agent-create-title">{text.addAgentTitle}</h3>
            <label className="agent-create-field" style={{ display: 'block', marginBottom: '10px' }}>
              <span>{text.agentName}</span>
              <input
                type="text"
                value={addName}
                autoFocus
                disabled={addSubmitting}
                placeholder={text.agentNameHint}
                onChange={(event) => setAddName(event.target.value)}
                style={{ display: 'block', width: '100%', marginTop: '4px' }}
              />
            </label>
            <label className="agent-create-field" style={{ display: 'block', marginBottom: '10px' }}>
              <span>{text.displayName}</span>
              <input
                type="text"
                value={addDisplayName}
                disabled={addSubmitting}
                onChange={(event) => setAddDisplayName(event.target.value)}
                style={{ display: 'block', width: '100%', marginTop: '4px' }}
              />
            </label>
            <label className="agent-create-field" style={{ display: 'block', marginBottom: '10px' }}>
              <span>{text.backend}</span>
              <select
                value={addBackend}
                disabled={addSubmitting || !creationBackends.length}
                onChange={(event) => selectAddBackend(event.target.value)}
                style={{ display: 'block', width: '100%', marginTop: '4px' }}
              >
                {creationBackends.map((backend) => (
                  <option key={backend} value={backend}>{backend}</option>
                ))}
              </select>
            </label>
            <AllowedBackendsField
              backends={creationBackends}
              defaultBackend={addBackend}
              selected={addExtraBackends}
              disabled={addSubmitting}
              text={text}
              onChange={setAddExtraBackends}
            />
            {addCreationMode === 'provider_model' ? (
              <label className="agent-create-field" style={{ display: 'block', marginBottom: '10px' }}>
                <span>{text.provider}</span>
                <select value={selectedProvider?.id || ''} disabled={addSubmitting}
                  onChange={(event) => { setAddProvider(event.target.value); setAddModel(''); setAddEffort(''); }}
                  style={{ display: 'block', width: '100%', marginTop: '4px' }}>
                  {addProviders.map((provider) => <option key={provider.id} value={provider.id}>
                    {provider.label || provider.id}
                  </option>)}
                </select>
              </label>
            ) : null}
            {addCreationMode === 'effort' ? (
              <label className="agent-create-field" style={{ display: 'block', marginBottom: '10px' }}>
                <span>{text.herEffort}</span>
                <select
                  value={selectedEffort}
                  disabled={addSubmitting}
                  onChange={(event) => setAddEffort(event.target.value)}
                  style={{ display: 'block', width: '100%', marginTop: '4px' }}
                >
                  {addEfforts.map((effort) => (
                    <option key={effort} value={effort}>{effort}</option>
                  ))}
                </select>
              </label>
            ) : (
              <>
                {addModels.length > 0 ? (
                  <label className="agent-create-field" style={{ display: 'block', marginBottom: '10px' }}>
                    <span>{text.model}</span>
                    <select
                      value={selectedModel}
                      disabled={addSubmitting}
                      onChange={(event) => { setAddModel(event.target.value); setAddEffort(''); }}
                      style={{ display: 'block', width: '100%', marginTop: '4px' }}
                    >
                      {addModels.map((model) => (
                        <option key={model} value={model}>{model}</option>
                      ))}
                    </select>
                  </label>
                ) : null}
                {addEfforts.length > 0 ? (
                  <label className="agent-create-field" style={{ display: 'block', marginBottom: '10px' }}>
                    <span>{text.effort}</span>
                    <select
                      value={selectedEffort}
                      disabled={addSubmitting}
                      onChange={(event) => setAddEffort(event.target.value)}
                      style={{ display: 'block', width: '100%', marginTop: '4px' }}
                    >
                      {addEfforts.map((effort) => (
                        <option key={effort} value={effort}>{effort}</option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </>
            )}
            {addError ? <p className="agent-create-error" role="alert">{addError}</p> : null}
            <div className="agent-create-actions" style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '12px' }}>
              <button
                type="button"
                data-ui-variant="quiet"
                disabled={addSubmitting}
                onClick={closeAddAgent}
              >
                {text.cancel}
              </button>
              <button
                type="button"
                data-ui-variant="secondary"
                disabled={addSubmitting}
                onClick={() => void submitAddAgent(false)}
              >
                {addSubmitting ? text.creating : text.create}
              </button>
              <button
                type="button"
                data-ui-variant="primary"
                disabled={addSubmitting}
                onClick={() => void submitAddAgent(true)}
              >
                {addSubmitting ? text.creating : text.createAndStart}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {telegramTarget ? (
        <div
          className="agent-telegram-dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="agent-telegram-title"
          onKeyDown={(event) => {
            if (event.key === 'Escape') closeTelegramDialog();
          }}
        >
          <form
            className="agent-telegram-dialog-surface"
            onSubmit={(event) => void submitTelegramCredential(event)}
          >
            <h3 id="agent-telegram-title">
              {formatAgentRegistryText(text.telegramTitle, {
                name: telegramTarget.displayName || telegramTarget.name || telegramTarget.id,
              })}
            </h3>
            <p className="agent-telegram-intro">{text.telegramIntro}</p>

            {telegramLoading ? (
              <p className="agent-telegram-status" role="status">
                {text.telegramStatusLoading}
              </p>
            ) : null}

            {telegramStatus ? (
              <p className="agent-telegram-status" role="status">
                <span
                  className={`status-dot ${telegramStatus.bidirectional_ready === true ? 'green' : 'yellow'}`}
                  aria-hidden="true"
                />
                {telegramStatus.configured
                  ? text.telegramConfigured
                  : text.telegramNotConfigured}
              </p>
            ) : null}

            {telegramStatus?.manageable ? (
              <>
                <label className="agent-telegram-field">
                  <span>{text.telegramToken}</span>
                  <input
                    ref={telegramTokenInputRef}
                    type="password"
                    name={`telegram-token-${telegramTarget.id}`}
                    autoComplete="new-password"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    autoFocus
                    disabled={telegramSaving || telegramMirrorSaving || telegramActivationSaving || telegramSaveUncertain}
                    placeholder={text.telegramTokenHint}
                  />
                </label>
                <p className="agent-telegram-privacy">{text.telegramPrivacy}</p>
                <p className="agent-telegram-connection" role="status">
                  {telegramConnectionText(telegramStatus, text)}
                </p>
                {telegramStatus.activation_retry_allowed && telegramStatus.activation_lifecycle_id ? (
                  <button type="button" className="agent-telegram-activate"
                    disabled={telegramSaving || telegramMirrorSaving || telegramActivationSaving || telegramSaveUncertain}
                    onClick={activateSavedTelegramCredential}>
                    {telegramActivationSaving ? text.telegramActivating : text.telegramActivateSaved}
                  </button>
                ) : null}
                {telegramStatus.activation_required === 'agent_restart'
                    && (!telegramStatus.activation_lifecycle_id || typeof telegramStatus.activation_retry_allowed !== 'boolean')
                    && (!telegramStatus.activation_status || telegramStatus.activation_status === 'pending') ? (
                  <p className="agent-telegram-restart">
                    {formatAgentRegistryText(text.telegramRestartRequired, {
                      agent: telegramTarget.displayName || telegramTarget.name || telegramTarget.id,
                    })}
                  </p>
                ) : null}
                <div className="agent-telegram-actions">
                  <button
                    type="submit"
                    data-ui-variant="primary"
                    disabled={telegramSaving || telegramMirrorSaving || telegramActivationSaving || telegramSaveUncertain}
                  >
                    {telegramSaving
                      ? text.telegramSaving
                      : telegramStatus.configured
                        ? text.telegramReplace
                        : text.telegramSave}
                  </button>
                </div>
              </>
            ) : null}

            {telegramStatus?.mirror_policy_revision ? (
              <fieldset
                className="agent-telegram-mirror"
                disabled={telegramSaving || telegramMirrorSaving || telegramActivationSaving}
              >
                <legend>{text.telegramMirrorTitle}</legend>
                <div className="agent-telegram-mirror-control">
                  <select
                    aria-label={text.telegramMirrorTitle}
                    value={telegramMirrorPolicy}
                    onChange={(event) => setTelegramMirrorPolicy(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void submitTelegramMirrorPolicy();
                      }
                    }}
                  >
                    <option value="inherit">{text.telegramMirrorInherit}</option>
                    <option value="always_on">{text.telegramMirrorAlwaysOn}</option>
                    <option value="always_off">{text.telegramMirrorAlwaysOff}</option>
                  </select>
                  <button
                    type="button"
                    data-ui-variant="secondary"
                    disabled={
                      telegramSaving
                      || telegramMirrorSaving
                      || telegramActivationSaving
                      || telegramMirrorPolicy === telegramStatus.mirror_policy
                    }
                    onClick={() => void submitTelegramMirrorPolicy()}
                  >
                    {telegramMirrorSaving
                      ? text.telegramMirrorSaving
                      : text.telegramMirrorSave}
                  </button>
                </div>
                <p className="agent-telegram-mirror-help">
                  {telegramMirrorPolicy === 'inherit'
                    ? telegramStatus.instance_mirror_enabled
                      ? text.telegramMirrorInstanceOn
                      : text.telegramMirrorInstanceOff
                    : telegramMirrorPolicy === 'always_on'
                      ? text.telegramMirrorAlwaysOnHelp
                      : text.telegramMirrorAlwaysOffHelp}
                </p>
                <p className="agent-telegram-mirror-help">
                  {text.telegramMirrorPrimaryNote}
                </p>
              </fieldset>
            ) : telegramStatus ? (
              <p className="agent-telegram-mirror-unavailable">
                {text.telegramMirrorUnavailable}
              </p>
            ) : null}

            {telegramStatus ? <TelegramAccessSection agentId={telegramTarget.id}
              connectionId={connectionId} connectionScope={connectionScope} language={language} readOnly={readOnly}
              onOwnerConfigured={() => void openTelegramDialog(telegramTarget)} /> : null}

            {telegramStatus?.shared_reference ? (
              <p className="agent-telegram-error" role="alert">{text.telegramShared}</p>
            ) : null}
            {telegramStatus && !telegramStatus.authorized_user_configured ? (
              <p className="agent-telegram-error" role="alert">
                {text.telegramOwnerMissing}
              </p>
            ) : null}
            {telegramError ? (
              <p className="agent-telegram-error" role="alert">{telegramError}</p>
            ) : null}
            {telegramNotice ? (
              <p className="agent-telegram-notice" role="status">{telegramNotice}</p>
            ) : null}



            <div className="agent-telegram-actions">
              {telegramStatus && telegramStatus.manageable !== false && telegramStatus.configured === true ? (
                <button
                  type="button"
                  className="agent-telegram-disconnect"
                  data-ui-variant="quiet"
                  disabled={readOnly || telegramLoading || telegramSaving || telegramMirrorSaving || telegramActivationSaving || telegramSaveUncertain || telegramDisconnecting}
                  onClick={() => void disconnectTelegramCredential()}
                >
                  {text.telegramDisconnect}
                </button>
              ) : null}
              <button
                type="button"
                data-ui-variant="quiet"
                disabled={telegramLoading || telegramSaving || telegramMirrorSaving || telegramActivationSaving || telegramDisconnecting}
                onClick={() => openTelegramDialog(telegramTarget)}
              >
                {text.telegramRefresh}
              </button>
              <button
                type="button"
                data-ui-variant="quiet"
                disabled={telegramSaving || telegramMirrorSaving || telegramActivationSaving || telegramDisconnecting}
                onClick={closeTelegramDialog}
              >
                {text.telegramClose}
              </button>

            </div>
          </form>
        </div>
      ) : null}
      {deleteTarget ? (
        <div
          className="agent-delete-dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="agent-delete-title"
          onKeyDown={(event) => {
            if (event.key === 'Escape') closeDeleteDialog();
          }}
        >
          <div className="agent-delete-dialog-surface">
            <h3 id="agent-delete-title" style={{ margin: '0 0 var(--ui-space-3) 0' }}>
              {text.deleteAgentTitle}
            </h3>

            {deleteNotice ? (
              <p className="agent-delete-notice" role="status">
                {deleteNotice}
              </p>
            ) : null}

            {deleteError ? (
              <p className="agent-delete-error" role="alert">
                {deleteError}
              </p>
            ) : null}

            {deleteLoading ? (
              <p role="status" style={{ color: 'var(--ui-text-secondary)' }}>
                {text.deleteAgentLoadingPreview}
              </p>
            ) : null}

            {!deleteLoading && deletePreview && deleteStep === 1 ? (
              <div className="agent-delete-preview-step">
                <p style={{ color: 'var(--ui-status-danger)', fontWeight: 500, margin: '0 0 var(--ui-space-3) 0' }}>
                  {text.deleteAgentWarning}
                </p>

                {!deleteCanProceed && deleteBlockedReasons.length > 0 ? (
                  <div className="agent-delete-blocked" role="alert">
                    <strong>{text.deleteAgentBlockedSummary}</strong>
                    <ul style={{ margin: 0, paddingInlineStart: 'var(--ui-space-3)' }}>
                      {deleteBlockedReasons.map((reason) => {
                        const reasonKey = BLOCKED_REASON_TEXT_KEYS[reason];
                        return (
                          <li key={reason}>
                            {reasonKey && text[reasonKey] ? text[reasonKey] : reason}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}

                <details className="agent-delete-scope">
                  <summary>{text.deleteAgentScope}</summary>
                  <div className="agent-delete-scope-content">
                  {deleteWorkspace ? <div style={{ marginBottom: 'var(--ui-space-2)' }}>
                    <strong>{text.deleteAgentManagedWorkspace}:</strong>{' '}
                    <span>
                      {formatAgentRegistryText(text.deleteAgentFiles, {
                        count: deleteWorkspace.total_files ?? deleteWorkspace.file_count ?? 0,
                        bytes: formatBytes(deleteWorkspace.total_bytes ?? deleteWorkspace.bytes ?? 0),
                      })}
                    </span>
                  </div> : null}

                  {deleteWillRemove.length ? <div style={{ marginBottom: 'var(--ui-space-2)' }}>
                    <strong>{text.deleteAgentWillDelete}:</strong>
                    <ul style={{ margin: 'var(--ui-space-1) 0', paddingInlineStart: 'var(--ui-space-3)' }}>
                      {deleteWillRemove.map((fact, index) => (
                        <li key={`${agentDeletionFactText(fact)}:${index}`}>{previewFactLabel(fact, text)}</li>
                      ))}
                    </ul>
                  </div> : null}

                  {deleteWillRetain.length ? <div style={{ marginBottom: 'var(--ui-space-2)' }}>
                    <strong>{text.deleteAgentWillRetain}:</strong>
                    <ul style={{ margin: 'var(--ui-space-1) 0', paddingInlineStart: 'var(--ui-space-3)' }}>
                      {deleteWillRetain.map((fact, index) => (
                        <li key={`${agentDeletionFactText(fact)}:${index}`}>{previewFactLabel(fact, text)}</li>
                      ))}
                    </ul>
                  </div> : null}

                  {deleteRecoveryDays !== null ? <div style={{ color: 'var(--ui-text-muted)', marginTop: 'var(--ui-space-2)' }}>
                    {deleteRecoveryDays > 0
                      ? formatAgentRegistryText(text.deleteAgentRecovery, { days: deleteRecoveryDays })
                      : text.deleteAgentRecoveryNone}
                  </div> : null}
                  </div>
                </details>

                <div className="agent-delete-actions">
                  {deleteCanProceed ? (
                    <>
                      <button
                        type="button"
                        data-ui-variant="quiet"
                        onClick={closeDeleteDialog}
                      >
                        {text.cancel}
                      </button>
                    <button
                      type="button"
                      data-ui-variant="danger"
                      onClick={() => setDeleteStep(2)}
                    >
                      {text.deleteAgentProceed}
                    </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-ui-variant="secondary"
                      onClick={closeDeleteDialog}
                    >
                      {text.deleteAgentClose}
                    </button>
                  )}
                </div>
              </div>
            ) : null}

            {!deleteLoading && deleteStep === 2 && !deleteTracking ? (
              <div className="agent-delete-confirm-step">
                <p style={{ margin: '0 0 var(--ui-space-3) 0' }}>
                  {formatAgentRegistryText(text.deleteAgentConfirmPrompt, { name: deleteTarget.id })}
                </p>

                <input
                  type="text"
                  value={deleteTypedId}
                  autoFocus
                  disabled={deleteSubmitting}
                  placeholder={deleteTarget.id}
                  onChange={(e) => setDeleteTypedId(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && deleteTypedId.trim() === deleteTarget.id && !deleteSubmitting) {
                      void confirmDeleteAgent();
                    }
                  }}
                  style={{
                    display: 'block',
                    width: '100%',
                    padding: 'var(--ui-space-2) var(--ui-space-3)',
                    borderRadius: 'var(--ui-radius-control)',
                    border: 'var(--ui-border-width-subtle) solid var(--ui-border-strong)',
                    background: 'var(--ui-surface-control)',
                    color: 'var(--ui-text-primary)',
                    fontFamily: 'monospace',
                    fontSize: 'var(--ui-font-size-control)',
                    marginBottom: 'var(--ui-space-3)',
                  }}
                />

                <div className="agent-delete-actions">
                  <button
                    type="button"
                    data-ui-variant="quiet"
                    disabled={deleteSubmitting}
                    onClick={() => setDeleteStep(1)}
                  >
                    {text.back}
                  </button>
                  <button
                    type="button"
                    data-ui-variant="quiet"
                    disabled={deleteSubmitting}
                    onClick={closeDeleteDialog}
                  >
                    {text.cancel}
                  </button>
                  <button
                    type="button"
                    data-ui-variant="danger"
                    disabled={deleteSubmitting || deleteTypedId.trim() !== deleteTarget.id}
                    onClick={() => void confirmDeleteAgent()}
                  >
                    {deleteSubmitting ? text.deleteAgentDeleting : text.deleteAgentConfirmButton}
                  </button>
                </div>
              </div>
            ) : null}

            {deleteTracking ? (
              <div className="agent-delete-confirm-step" role="status">
                <p style={{ margin: 0 }}>{text.deleteAgentCleanupPending}</p>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {documentAgentId && !readOnly && agents.some((agent) => agent.id === documentAgentId) ? (
        <AgentDocumentDialog key={`${connectionFence}:${documentAgentId}`}
          agentId={documentAgentId} connectionId={connectionId} connectionScope={connectionScope}
          language={language} onClose={() => setDocumentAgentId(null)} />
      ) : null}
      {avatarAgentId && agents.some((agent) => agent.id === avatarAgentId) ? (
        <AvatarControls
          key={`${connectionFence}:${avatarAgentId}`}
          agent={agents.find((agent) => agent.id === avatarAgentId)}
          connectionId={connectionId}
          connectionScope={connectionScope}
          labels={ui}
          locale={language}
          presentation="dialog"
          openRequest={1}
          onPickerOpenChange={(open) => { if (!open) setAvatarAgentId(null); }}
        />
      ) : null}
    </section>
  );
}
