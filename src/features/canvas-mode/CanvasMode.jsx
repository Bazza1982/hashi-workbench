import { agentStatusTone } from '../agent-registry/agentRegistryPolicy.js';
import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useReactFlow,
} from '@xyflow/react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { canvasColorModeForTheme } from '../../themeCatalog.js';
import { createBrowserUuid } from '../../browserId.js';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';

import {
  applyCanvasPolish,
  compileCanvasWorkflow,
  controlCanvasWorkflowRun,
  convertCanvasPackage,
  createCanvas,
  createCanvasFromTemplate,
  decideCanvasApproval,
  decideCanvasWorkflowApproval,
  dispatchCanvasApprovalApprover,
  dispatchCanvasApprovalRequester,
  downloadPortableText,
  enrollEnterprise,
  exportCanvasBluebox,
  exportCanvasPortable,
  exportCanvasWorkflowPackage,
  getEnterpriseStatus,
  importCanvasPortable,
  importCanvasBluebox,
  importCanvasWorkflowPackage,
  loadCanvas,
  loadRecentCanvasSelection,
  rememberCanvasSelection,
  loadCanvasWorkflowArtifacts,
  loadCanvasWorkflowRun,
  listCanvasWorkflowRuns,
  packageCanvasBluebox,
  parseCanvasPolish,
  pinPolishAdvice,
  prepareCanvasPolish,
  previewCanvasPortable,
  previewCanvasBluebox,
  queueCanvasMutation,
  redoCanvasEdit,
  requestCanvasApproval,
  resetCanvasApproval,
  rewrapProtectedCanvasClient,
  runCanvasCommand,
  saveCanvasBlueboxVersion,
  savePortableText,
  saveCanvasCopy,
  sendCanvasSelection,
  submitCanvasWorkflowRun,
  syncCanvasApproval,
  tidyCanvasLayout,
  unenrollEnterprise,
  undoCanvasEdit,
  waitForCanvasMutations,
} from './canvasApi.js';
import CanvasBlueboxDialog from './CanvasBlueboxDialog.jsx';
import CanvasBlueboxImportDialog from './CanvasBlueboxImportDialog.jsx';
import CanvasConfirmDialog from './CanvasConfirmDialog.jsx';
import CanvasEnterpriseDialog from './CanvasEnterpriseDialog.jsx';
import CanvasImportDialog from './CanvasImportDialog.jsx';
import CanvasPolishDialog from './CanvasPolishDialog.jsx';
import CanvasRecoveryDialog from './CanvasRecoveryDialog.jsx';
import {
  classifyFetchFailure,
  fileMenuErrorDetail,
  fileMenuErrorText,
} from './fileMenuMessages.js';
import {
  AgentNode,
  ApprovalNode,
  ArtefactNode,
  GroupNode,
  HalNode,
  MessageNode,
  NoteNode,
  ResultNode,
  TaskNode,
} from './CanvasNodes.jsx';
import {
  approvalStatus,
  evaluateApproval,
  resetApprovalRuntimeData,
} from '../../../shared/canvas_approval_contract.js';
import CanvasContextMenu from './CanvasContextMenu.jsx';
import CanvasChecksPanel from './CanvasChecksPanel.jsx';
import HeaLegacyBadge from './HeaLegacyBadge.jsx';
import CanvasInspector from './CanvasInspector.jsx';
import CanvasNodeList from './CanvasNodeList.jsx';
import CanvasNodeShelf from './CanvasNodeShelf.jsx';
import CanvasSelectionPanel from './CanvasSelectionPanel.jsx';
import CanvasNotice, { canvasNoticeKind } from './CanvasNotice.jsx';
import CanvasToolbar from './CanvasToolbar.jsx';
import useCanvasSidePanel from './useCanvasSidePanel.js';
import CanvasProposalReview from './agent-operations/CanvasProposalReview.jsx';
import CanvasAccessGrantDialog from './agent-operations/CanvasAccessGrantDialog.jsx';
import CanvasSourceStatus from './agent-operations/CanvasSourceStatus.jsx';
import useCanvasAgentProposals from './agent-operations/useCanvasAgentProposals.js';
import useCanvasAgentActivity from './agent-operations/useCanvasAgentActivity.js';
import useCanvasSourceStatus from './agent-operations/useCanvasSourceStatus.js';
import {
  buildReparentItems,
  findGroupDropTarget,
  orderedVisibleCanvasNodes,
} from './canvasGrouping.js';
import {
  CANVAS_EDGE_RELATIONS,
  CANVAS_DEFAULT_ID,
  canvasEdgeFlowEndpoints,
  canvasEdgePresentation,
  canvasNodeStackLayer,
  canvasNodeSummary,
  contentNodes,
  readStoredActiveCanvasId,
  writeStoredActiveCanvasId,
  takeCanvasNavigationRequest,
  isEditableTarget,
  nextCanvasPosition,
} from './canvasPolicy.js';
import {
  collectCanvasHygiene,
  isHygieneBlockingHandoff,
  readHygieneStrictMode,
  writeHygieneStrictMode,
} from './canvasHygiene.js';
import { formatCanvasText, getCanvasText } from './canvasText.js';
import {
  halNodeBindingSignature,
  halNodeWorkflowState,
  halWorkflowFingerprint,
  requestHalCanvasActivation,
  reconcileCanvasRules,
  resetHalNodeBinding,
} from './canvasHalBinding.js';
import {
  halNodeScriptState,
  halRouteEdgeStates,
  halRouteEdges,
} from '../../../shared/canvas_hal_workflow.js';
import SendContextReview from './SendContextReview.jsx';
import { emitDebugUiEvent } from '../../uiObservability.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';

const NODE_TYPES = Object.freeze({
  agent: AgentNode,
  approval: ApprovalNode,
  artefact: ArtefactNode,
  group: GroupNode,
  hal: HalNode,
  message: MessageNode,
  note: NoteNode,
  result: ResultNode,
  task: TaskNode,
});

const DEFAULT_EDGE_OPTIONS = Object.freeze({
  type: 'smoothstep',
});

const CANVAS_DRAFT_AUTOSAVE_DELAY_MS = 2_000;
// HAL has no push channel into Workbench, so an open Canvas with automation
// re-reads its rule state on a bounded cadence. Only a changed fingerprint
// replaces state, so a quiet board costs two small local GETs and no renders.
const HAL_WORKFLOW_POLL_MS = 20_000;

/** Which connections could be HAL routes, in a comparable form. */
function halRouteSignature(document) {
  return (document?.edges || [])
    .filter((edge) => edge.relation === 'sent_to')
    .map((edge) => `${edge.source}->${edge.target}`)
    .sort()
    .join('|');
}
const HAL_NODE_STATE_LABEL_KEY = Object.freeze({
  enabled: 'halNodeStateEnabled',
  enabled_inactive: 'halNodeStateInactive',
  enabled_no_canvas: 'halNodeStateNoCanvas',
  disabled: 'halNodeStateDisabled',
  unbound: 'halNodeStateUnbound',
  unverified: 'halNodeStateUnverified',
});

/**
 * A route save that failed after HAL already stored the new destination cannot
 * reuse the "the previous route is still in effect" wording: the proxy reports
 * what it read back, and the notice has to match it.
 */
const HAL_ROUTE_FAILURE_LABEL_KEY = Object.freeze({
  hal_route_not_saved: 'halRouteNotSaved',
  hal_route_restored_previous: 'halRouteRestoredPrevious',
  hal_route_restored_stopped: 'halRouteRestoredStopped',
  hal_route_state_unconfirmed: 'halRouteStateUnconfirmed',
  hal_route_superseded: 'halRouteSuperseded',
  hal_route_rewritten_running: 'halRouteRewrittenRunning',
  hal_route_rewritten_stopped: 'halRouteRewrittenStopped',
  hal_route_rewritten_draft: 'halRouteRewrittenDraft',
});

// A saved connection is not a running automation. These notices are about the
// saved state, so they are shown even though the command itself succeeded.
const HAL_ROUTE_NOTICE_LABEL_KEY = Object.freeze({
  hal_route_still_stopped: 'halRouteStillStopped',
});

function requestId(prefix = 'canvas-ui') {
  return `${prefix}-${createBrowserUuid()}`;
}

function flowEdges(edges) {
  return edges.map((edge) => {
    const presentation = canvasEdgePresentation(edge.relation);
    const flow = canvasEdgeFlowEndpoints(edge);
    return {
      ...edge,
      source: flow.source,
      target: flow.target,
      ariaLabel: [
        `flow: ${flow.source} → ${flow.target}`,
        `semantic: ${flow.semanticSource} ${presentation.relation} ${flow.semanticTarget}`,
      ].join('; '),
      className: presentation.className,
      data: {
        relation: presentation.relation,
        semanticSource: flow.semanticSource,
        semanticTarget: flow.semanticTarget,
        flowReversed: flow.reversed,
      },
      interactionWidth: 28,
      markerEnd: flow.directed
        ? {
          type: MarkerType.ArrowClosed,
          color: presentation.color,
          width: 20,
          height: 20,
        }
        : undefined,
      pathOptions: {
        borderRadius: 16,
        offset: 24,
      },
      type: 'smoothstep',
    };
  });
}

function persistedEdge(edge) {
  return {
    id: edge.id,
    source: edge.data?.semanticSource || edge.source,
    target: edge.data?.semanticTarget || edge.target,
    relation: edge.data?.relation || edge.relation || 'related',
  };
}

const EMPTY_CANVAS_HISTORY = Object.freeze({
  undo_available: false,
  redo_available: false,
  undo_count: 0,
  redo_count: 0,
});

function CanvasEditor({
  agents,
  language,
  theme,
  hashi,
  connectionId,
  connectionScope,
  readOnly = false,
}) {
  const text = useMemo(() => getCanvasText(language), [language]);
  const reactFlow = useReactFlow();
  const [activeCanvasId, setActiveCanvasId] = useState(
    () => readStoredActiveCanvasId() || CANVAS_DEFAULT_ID,
  );
  const activeCanvasIdRef = useRef(readStoredActiveCanvasId() || CANVAS_DEFAULT_ID);
  const [switcherBusy, setSwitcherBusy] = useState(false);
  const [hygieneStrict, setHygieneStrict] = useState(() => readHygieneStrictMode());
  const [canvasDocument, setCanvasDocument] = useState(null);
  const documentRef = useRef(null);
  const launchCanvasRef = useRef(undefined);
  const draftConflictRef = useRef(false);
  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [ruleDeleteError, setRuleDeleteError] = useState('');
  const [halRouteError, setHalRouteError] = useState('');
  const [halRouteNotice, setHalRouteNotice] = useState('');
  const [halActivationFailed, setHalActivationFailed] = useState(false);
  // Notices derived from live data (the unverified-workflow banner) have no
  // state of their own to clear, so they remember being dismissed for this
  // Canvas and status instead of reappearing on the next poll.
  const [dismissedNotices, setDismissedNotices] = useState(() => new Set());
  const dismissNotice = useCallback((key) => {
    setDismissedNotices((previous) => (previous.has(key) ? previous : new Set(previous).add(key)));
  }, []);
  const halActivationRef = useRef(null);
  // What HAL reports about THIS Canvas's automation. `status` is `unknown`
  // whenever HAL could not be read — a short disconnect must say "not checked"
  // instead of showing the last picture as if it were still true.
  //
  // Rules and status are read separately on purpose: a rule list that loads
  // while `/status` fails still tells us which script HAL runs, but not whether
  // HASHI would dispatch it. `statusKnown` keeps that difference visible
  // instead of letting a failed status read look like "no active Canvas".
  const [halWorkflow, setHalWorkflow] = useState({
    status: 'unknown', rules: [], rulesReadable: false, activeCanvasId: null, statusKnown: false, fingerprint: '',
  });
  const halWorkflowRef = useRef({
    status: 'unknown', rules: [], rulesReadable: false, activeCanvasId: null, statusKnown: false, fingerprint: '',
  });
  const halWorkflowRevisionRef = useRef(0);
  // A command that moved a rule on HASHI invalidates the projected rule text;
  // the submit path refreshes through this ref instead of depending on the
  // whole HAL state machine.
  const refreshHalWorkflowRef = useRef(null);
  const [halWorkflowRevision, setHalWorkflowRevision] = useState(0);
  const [saveState, setSaveState] = useState('saved');
  const [fileMenuState, setFileMenuState] = useState(null);
  const [workflowRun, setWorkflowRun] = useState(null);
  const workflowRunBusyRef = useRef(false);
  const [importPreview, setImportPreview] = useState(null);
  const importDialogRef = useRef(null);
  const [recoveryDialog, setRecoveryDialog] = useState(null);
  const recoveryDialogRef = useRef(null);
  const [enterpriseDialog, setEnterpriseDialog] = useState(null);
  const enterpriseDialogRef = useRef(null);
  const [lastProtectedContainer, setLastProtectedContainer] = useState(null);
  const [canvasActionDialog, setCanvasActionDialog] = useState(null);
  const canvasActionDialogRef = useRef(null);
  const [blueboxDialog, setBlueboxDialog] = useState(null);
  const blueboxDialogRef = useRef(null);
  const [blueboxImportPreview, setBlueboxImportPreview] = useState(null);
  const blueboxImportDialogRef = useRef(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [recovered, setRecovered] = useState(false);
  const [selectedNodeIds, setSelectedNodeIds] = useState([]);
  const [selectedEdgeIds, setSelectedEdgeIds] = useState([]);
  const selectionRef = useRef({ nodeIds: [], edgeIds: [] });
  const nodeDraftsRef = useRef(new Map());
  const draftTimersRef = useRef(new Map());
  const [showShelf, setShowShelf] = useState(false);
  const [showList, setShowList] = useState(false);
  const [panelMode, setPanelMode] = useState(null);
  const [proposalPreview, setProposalPreview] = useState(null);
  const [grantDialogOpen, setGrantDialogOpen] = useState(false);
  const checksButtonRef = useRef(null);
  const grantReturnFocusRef = useRef(null);
  const grantDialogWasOpenRef = useRef(false);
  const canvasSurfaceRef = useRef(null);
  const sidePanelResize = useCanvasSidePanel();
  const [interactionMode, setInteractionMode] = useState('pan');
  const [nodeMenu, setNodeMenu] = useState(null);
  const [dropTargetGroupId, setDropTargetGroupId] = useState(null);
  const [review, setReview] = useState(null);
  const [deliveryState, setDeliveryState] = useState(null);
  const [polish, setPolish] = useState(null);
  const polishDialogRef = useRef(null);
  const [copyState, setCopyState] = useState(null);
  const [viewportToRestore, setViewportToRestore] = useState(null);
  const [canvasHistory, setCanvasHistory] = useState(EMPTY_CANVAS_HISTORY);
  const dragStart = useRef(new Map());
  const dialogRef = useRef(null);
  const returnFocusRef = useRef(null);
  const reviewOpen = review !== null;

  const closeReview = useCallback(() => {
    setReview(null);
    setDeliveryState(null);
    globalThis.queueMicrotask(() => returnFocusRef.current?.focus?.());
  }, []);

  const openGrantDialog = useCallback(() => {
    grantReturnFocusRef.current = checksButtonRef.current
      || globalThis.document?.activeElement
      || null;
    setGrantDialogOpen(true);
  }, []);

  const closeGrantDialog = useCallback(() => {
    setGrantDialogOpen(false);
  }, []);

  useEffect(() => {
    if (grantDialogOpen) {
      grantDialogWasOpenRef.current = true;
      return;
    }
    if (!grantDialogWasOpenRef.current) return;
    grantDialogWasOpenRef.current = false;
    const remembered = grantReturnFocusRef.current;
    const target = remembered?.isConnected ? remembered : checksButtonRef.current;
    target?.focus?.({ preventScroll: true });
  }, [grantDialogOpen]);

  useEffect(() => {
    if (!reviewOpen || !dialogRef.current) return undefined;
    const dialog = dialogRef.current;
    const selector = [
      'button:not([disabled])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      'input:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');
    const focusable = () => [...dialog.querySelectorAll(selector)];
    (focusable()[0] || dialog).focus();

    const trapFocus = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeReview();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (!items.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = items[0];
      const last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener('keydown', trapFocus);
    return () => dialog.removeEventListener('keydown', trapFocus);
  }, [closeReview, reviewOpen]);

  const applyDocument = useCallback((document, history = null) => {
    const previousCanvasId = documentRef.current?.id || null;
    if (previousCanvasId === document.id && nodeDraftsRef.current.size) {
      const persistedNodeIds = new Set(document.nodes.map((node) => node.id));
      if ([...nodeDraftsRef.current.keys()].some((id) => !persistedNodeIds.has(id))) {
        draftConflictRef.current = true;
      }
    }
    documentRef.current = document;
    setCanvasDocument(document);
    if (history) setCanvasHistory(history);
    else if (previousCanvasId && previousCanvasId !== document.id) {
      setCanvasHistory(EMPTY_CANVAS_HISTORY);
    }
    const selectedNodes = new Set(selectionRef.current.nodeIds);
    const selectedEdges = new Set(selectionRef.current.edgeIds);
    setNodes(document.nodes.map((node) => {
      const draft = nodeDraftsRef.current.get(node.id);
      return {
        ...node,
        data: draft ? { ...node.data, ...draft.patch } : node.data,
        selected: selectedNodes.has(node.id),
      };
    }));
    setEdges(flowEdges(document.edges).map((edge) => ({
      ...edge,
      selected: selectedEdges.has(edge.id),
    })));
  }, []);

  const switchCanvas = useCallback((canvasId, { remember = true } = {}) => {
    const nextId = canvasId || CANVAS_DEFAULT_ID;
    if (nextId !== activeCanvasIdRef.current) draftConflictRef.current = false;
    activeCanvasIdRef.current = nextId;
    setActiveCanvasId(nextId);
    writeStoredActiveCanvasId(nextId);
    if (remember && !readOnly) {
      void rememberCanvasSelection(nextId).catch(() => {
        emitDebugUiEvent('canvas.recent_selection_unavailable', {});
      });
    }
  }, [readOnly]);

  const applyHalWorkflow = useCallback((next) => {
    halWorkflowRef.current = next;
    setHalWorkflow(next);
    halWorkflowRevisionRef.current += 1;
    setHalWorkflowRevision(halWorkflowRevisionRef.current);
  }, []);

  // Re-read what HAL reports for this Canvas: its rules, their exact bindings,
  // and which Canvas is active. Reused by activation, reconnection, the bounded
  // poll, and the explicit "Refresh workflow" action, so all four agree.
  const refreshHalWorkflow = useCallback(async () => {
    const canvasId = activeCanvasIdRef.current || CANVAS_DEFAULT_ID;
    let rulesReadable = false;
    let statusKnown = false;
    let rules = [];
    let activeCanvasId = null;
    try {
      const [rulesResponse, statusResponse] = await Promise.all([
        fetch('/api/hal/rules', { headers: { Accept: 'application/json' } }),
        fetch('/api/hal/status', { headers: { Accept: 'application/json' } }),
      ]);
      const rulesBody = rulesResponse.ok ? await rulesResponse.json().catch(() => null) : null;
      if (rulesBody?.ok === true && Array.isArray(rulesBody.rules)) {
        rulesReadable = true;
        rules = rulesBody.rules;
      }
      const statusBody = statusResponse.ok ? await statusResponse.json().catch(() => null) : null;
      if (statusBody?.ok === true && Object.prototype.hasOwnProperty.call(statusBody, 'active_canvas_id')) {
        const reported = statusBody.active_canvas_id;
        // A JSON null is HAL's confirmed answer ("no active Canvas"); a missing
        // or non-string field is not an answer at all.
        if (typeof reported === 'string' || reported === null) {
          statusKnown = true;
          activeCanvasId = typeof reported === 'string' && reported.trim() ? reported : null;
        }
      }
    } catch {
      rulesReadable = false;
      statusKnown = false;
    }
    if (activeCanvasIdRef.current !== canvasId) return;
    const ready = rulesReadable && statusKnown;
    const fingerprint = halWorkflowFingerprint({
      rules, canvasId, activeCanvasId, halReadable: rulesReadable, halStatusKnown: statusKnown,
    });
    const previous = halWorkflowRef.current;
    if (fingerprint === previous.fingerprint
      && previous.status === (ready ? 'ready' : 'unknown')) return;
    applyHalWorkflow({
      status: ready ? 'ready' : 'unknown',
      rules,
      rulesReadable,
      activeCanvasId,
      statusKnown,
      fingerprint,
    });
  }, [applyHalWorkflow]);

  // A dropped event stream means HAL's live state can no longer be confirmed.
  // Keep what was last read for context, but stop presenting it as current.
  const markHalWorkflowUnverified = useCallback(() => {
    if (halWorkflowRef.current.status === 'unknown') return;
    applyHalWorkflow({
      ...halWorkflowRef.current,
      status: 'unknown',
      rulesReadable: false,
      statusKnown: false,
      fingerprint: 'unverified',
    });
  }, [applyHalWorkflow]);

  useEffect(() => {
    refreshHalWorkflowRef.current = refreshHalWorkflow;
  }, [refreshHalWorkflow]);

  const activateHalCanvas = useCallback((canvasId) => {
    setHalActivationFailed(false);
    // Serialize only HAL activation requests so a slow reply from the previous
    // selection cannot make that Canvas active again. Editing never waits here.
    const activation = Promise.resolve(halActivationRef.current).then(async () => {
      if (halActivationRef.current !== activation) return;
      const receipt = await requestHalCanvasActivation({ canvasId });
      if (halActivationRef.current !== activation || activeCanvasIdRef.current !== canvasId) return;
      setHalActivationFailed(!receipt);
      if (receipt) {
        void reconcileCanvasRules({ canvasId, nodes: documentRef.current?.nodes });
        void refreshHalWorkflow();
      }
    });
    halActivationRef.current = activation;
  }, [refreshHalWorkflow]);

  const openCanvasById = useCallback(async (canvasId) => {
    const nextId = canvasId || CANVAS_DEFAULT_ID;
    if (nextId === activeCanvasIdRef.current && documentRef.current?.id === nextId) {
      return;
    }
    setReview(null);
    setDeliveryState(null);
    setSwitcherBusy(true);
    setLoading(true);
    setLoadError(null);
    try {
      const previousId = activeCanvasIdRef.current || CANVAS_DEFAULT_ID;
      // F101: only the outgoing Canvas can hold queued mutations; waiting on
      // the target Canvas queue added latency without protecting anything.
      await waitForCanvasMutations(previousId);
      const result = await loadCanvas(nextId);
      nodeDraftsRef.current.clear();
      selectionRef.current = { nodeIds: [], edgeIds: [] };
      setSelectedNodeIds([]);
      setSelectedEdgeIds([]);
      switchCanvas(result.document.id);
      applyDocument(result.document, result.history);
      activateHalCanvas(result.document.id);
      setRecovered(Boolean(result.recovered));
      setSaveState('saved');
      setViewportToRestore(result.document.viewport);
      setFileMenuState({
        status: 'switched',
        title: result.document.title,
      });
    } catch (error) {
      setLoadError(error);
      setFileMenuState({ status: 'switch_failed' });
    } finally {
      setLoading(false);
      setSwitcherBusy(false);
    }
  }, [activateHalCanvas, applyDocument, switchCanvas]);

  const refresh = useCallback(async (options = {}) => {
    const quiet = options?.quiet === true;
    const discardDrafts = options?.discardDrafts === true;
    const canvasId = activeCanvasIdRef.current || CANVAS_DEFAULT_ID;
    if (!quiet) setLoading(true);
    setLoadError(null);
    try {
      await waitForCanvasMutations(canvasId);
      const result = await loadCanvas(canvasId);
      // F100: a delayed refresh result must belong to the still-selected Canvas;
      // drafts are preserved and re-merged by applyDocument.
      if (activeCanvasIdRef.current !== canvasId) return;
      if (result.document?.id !== canvasId) throw new Error('Canvas reload returned the wrong document');
      if (discardDrafts) {
        for (const timer of draftTimersRef.current.values()) globalThis.clearTimeout(timer);
        draftTimersRef.current.clear();
        nodeDraftsRef.current.clear();
        draftConflictRef.current = false;
        setFileMenuState((current) => current?.status === 'reload_failed' ? null : current);
      }
      applyDocument(result.document, result.history);
      switchCanvas(result.document.id, { remember: false });
      if (discardDrafts) activateHalCanvas(result.document.id);
      setRecovered(Boolean(result.recovered));
      setSaveState('saved');
      setViewportToRestore(result.document.viewport);
    } catch (error) {
      if (discardDrafts) {
        if (activeCanvasIdRef.current === canvasId) setFileMenuState({ status: 'reload_failed' });
        return;
      }
      // F102: only a missing Canvas falls back to the default one; other
      // failures must stay visible instead of silently switching documents.
      if (activeCanvasIdRef.current !== CANVAS_DEFAULT_ID && error?.status === 404) {
        switchCanvas(CANVAS_DEFAULT_ID, { remember: false });
        try {
          const fallback = await loadCanvas(CANVAS_DEFAULT_ID);
          applyDocument(fallback.document, fallback.history);
          activateHalCanvas(fallback.document.id);
          setRecovered(Boolean(fallback.recovered));
          setSaveState('saved');
          setViewportToRestore(fallback.document.viewport);
          setLoadError(null);
          return;
        } catch (fallbackError) {
          setLoadError(fallbackError);
          return;
        }
      }
      setLoadError(error);
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [activateHalCanvas, applyDocument, switchCanvas]);

  // Explicit "Refresh workflow": re-read the Canvas (drafts and layout stay as
  // they are) and re-read HAL. It never writes a rule and never toggles one, so
  // a refresh can not quietly change what is running.
  const refreshWorkflowForInspector = useCallback(async () => {
    await refresh({ quiet: true });
    await refreshHalWorkflow();
  }, [refresh, refreshHalWorkflow]);

  const agentProposals = useCanvasAgentProposals({
    canvasId: activeCanvasId,
    onCanvasChanged: refresh,
  });
  const canvasSource = useCanvasSourceStatus(activeCanvasId);
  const agentActivity = useCanvasAgentActivity();

  useEffect(() => {
    let active = true;
    setLoading(true);
    if (launchCanvasRef.current === undefined) {
      launchCanvasRef.current = takeCanvasNavigationRequest();
    }
    const launchId = launchCanvasRef.current;
    let canvasId = launchId || activeCanvasIdRef.current;
    const selection = launchId || readOnly
      ? Promise.resolve(null) : loadRecentCanvasSelection().catch(() => null);
    selection.then((recentId) => {
      canvasId = recentId || canvasId || CANVAS_DEFAULT_ID;
      return waitForCanvasMutations(canvasId);
    }).then(() => loadCanvas(canvasId))
      .then(async (result) => {
        if (!active) return;
        applyDocument(result.document, result.history);
        switchCanvas(result.document.id, { remember: Boolean(launchId) });
        activateHalCanvas(result.document.id);
        setRecovered(Boolean(result.recovered));
        setSaveState('saved');
        setViewportToRestore(result.document.viewport);
      })
      .catch(async (error) => {
        if (!active) return;
        // F102: only a deleted/missing Canvas falls back to the default one.
        if (canvasId !== CANVAS_DEFAULT_ID && error?.status === 404) {
          try {
            const fallback = await loadCanvas(CANVAS_DEFAULT_ID);
            if (!active) return;
            applyDocument(fallback.document, fallback.history);
            switchCanvas(fallback.document.id, { remember: false });
            activateHalCanvas(fallback.document.id);
            setRecovered(Boolean(fallback.recovered));
            setSaveState('saved');
            setViewportToRestore(fallback.document.viewport);
            setLoadError(null);
            return;
          } catch {
            // fall through
          }
        }
        setLoadError(error);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [activateHalCanvas, applyDocument, readOnly, switchCanvas]);

  useEffect(() => {
    if (loading || !viewportToRestore) return;
    void reactFlow.setViewport(viewportToRestore, { duration: 0 });
    setViewportToRestore(null);
  }, [loading, reactFlow, viewportToRestore]);

  const submitCommand = useCallback((command, {
    id = requestId(),
    isDraft = false,
  } = {}) => {
    const canvasId = activeCanvasIdRef.current || CANVAS_DEFAULT_ID;
    return queueCanvasMutation(canvasId, async () => {
      const current = documentRef.current;
      if (!current) throw new Error('Canvas is not loaded');
      if (draftConflictRef.current) throw new Error('Canvas has a pending conflict');
      setSaveState('saving');
      setHalRouteNotice('');
      try {
        const result = await runCanvasCommand(current.id, current.revision, command, id);
        applyDocument(result.document, result.history);
        setSaveState('saved');
        // The command succeeded, but a saved connection whose rule is stopped
        // does not dispatch. Say it rather than letting a retry read as done.
        setHalRouteNotice(
          Array.isArray(result?.hal_route_warnings)
            && result.hal_route_warnings.some((code) => HAL_ROUTE_NOTICE_LABEL_KEY[code])
            ? result.hal_route_warnings.find((code) => HAL_ROUTE_NOTICE_LABEL_KEY[code])
            : '',
        );
        if (result?.hal_routes?.length || result?.hal_rules_deleted) {
          // This command moved or removed rules on HASHI; re-read them so the
          // board never keeps projecting the previous route.
          void refreshHalWorkflowRef.current?.();
        }
        return result;
      } catch (error) {
        const hasDraftConflict = error.status === 409 && (isDraft || nodeDraftsRef.current.size);
        if (hasDraftConflict) draftConflictRef.current = true;
        setSaveState(error.status === 409 ? 'conflict' : 'error');
        if (error?.body?.document) {
          applyDocument(error.body.document, error.body.history);
        } else if (hasDraftConflict && error.code === 'canvas_revision_conflict') {
          const latest = await loadCanvas(canvasId).catch(() => null);
          if (latest?.document?.id === canvasId && activeCanvasIdRef.current === canvasId) {
            applyDocument(latest.document, latest.history);
          }
        }
        throw error;
      }
    });
  }, [applyDocument]);

  const runApprovalAction = useCallback((nodeId, action, payload = {}) => {
    const canvasId = activeCanvasIdRef.current || CANVAS_DEFAULT_ID;
    return queueCanvasMutation(canvasId, async () => {
      const current = documentRef.current;
      if (!current) throw new Error('Canvas is not loaded');
      setSaveState('saving');
      try {
        let result;
        if (action === 'request') {
          result = await requestCanvasApproval(
            current.id,
            nodeId,
            current.revision,
            payload,
          );
        } else if (action === 'dispatch_requester') {
          result = await dispatchCanvasApprovalRequester(
            current.id,
            nodeId,
            current.revision,
          );
        } else if (action === 'dispatch_approver') {
          result = await dispatchCanvasApprovalApprover(
            current.id,
            nodeId,
            payload.slotId,
            current.revision,
          );
        } else if (action === 'decide') {
          result = await decideCanvasApproval(
            current.id,
            nodeId,
            current.revision,
            payload,
          );
        } else if (action === 'reset') {
          result = await resetCanvasApproval(current.id, nodeId, current.revision);
        } else if (action === 'sync') {
          result = await syncCanvasApproval(current.id, nodeId, current.revision);
        } else {
          throw new Error(`Unknown approval action: ${action}`);
        }
        applyDocument(result.document, result.history);
        setSaveState('saved');
        return result;
      } catch (error) {
        if (error?.body?.document) applyDocument(error.body.document, error.body.history);
        setSaveState(error.status === 409 ? 'conflict' : 'error');
        throw error;
      }
    });
  }, [applyDocument]);

  const fileMenuBusy = fileMenuState?.status === 'exporting'
    || fileMenuState?.status === 'importing'
    || fileMenuState?.status === 'previewing'
    || fileMenuState?.status === 'confirming'
    || fileMenuState?.status === 'creating'
    || fileMenuState?.status === 'duplicating'
    || fileMenuState?.status === 'converting'
    || fileMenuState?.status === 'compiling'
    || fileMenuState?.status === 'importing_workflow_package'
    || fileMenuState?.status === 'exporting_bluebox'
    || fileMenuState?.status === 'previewing_bluebox'
    || fileMenuState?.status === 'importing_bluebox';

  const applyImportedDocument = useCallback((document, {
    title,
    warningCount = 0,
    mode = 'create',
  } = {}) => {
    nodeDraftsRef.current.clear();
    setCanvasHistory(EMPTY_CANVAS_HISTORY);
    selectionRef.current = { nodeIds: [], edgeIds: [] };
    setSelectedNodeIds([]);
    setSelectedEdgeIds([]);
    switchCanvas(document.id);
    applyDocument(document);
    activateHalCanvas(document.id);
    setRecovered(false);
    setSaveState('saved');
    setViewportToRestore(document.viewport);
    setImportPreview(null);
    setFileMenuState({
      status: 'imported',
      title: title || document.title,
      warningCount,
      mode,
    });
  }, [activateHalCanvas, applyDocument, switchCanvas]);

  const exportPublicWorkflow = useCallback(async () => {
    const current = documentRef.current;
    if (!current || fileMenuBusy) return;
    setFileMenuState({ status: 'exporting' });
    try {
      const result = await exportCanvasPortable(current.id, {
        format: 'public_json',
        localeHint: language,
      });
      if (!result?.portable) {
        const error = new Error('Export response missing portable document.');
        error.code = 'canvas_export_failed';
        throw error;
      }
      const content = `${JSON.stringify(result.portable, null, 2)}\n`;
      downloadPortableText(
        result.filename,
        content,
        result.content_type || 'application/vnd.hashi.canvas+json',
      );
      setFileMenuState({
        status: 'exported',
        filename: result.filename,
        protected: false,
      });
    } catch (error) {
      const classified = classifyFetchFailure(error);
      setFileMenuState({
        status: 'export_failed',
        errorCode: classified.code,
        errorStatus: classified.status,
        format: 'public_json',
      });
    }
  }, [fileMenuBusy, language]);

  const convertIntentPackage = useCallback(async (target = 'generic', { copyClipboard = false } = {}) => {
    const current = documentRef.current;
    if (!current || fileMenuBusy) return;
    const hasSelection = selectionRef.current.nodeIds.length > 0;
    const scope = hasSelection ? 'selection' : 'whole';
    const items = hasSelection
      ? contentNodes(
        (reactFlow.getNodes?.() || current.nodes || []).filter(
          (node) => selectionRef.current.nodeIds.includes(node.id),
        ),
      ).map((node) => ({
        node_id: node.id,
        mode: node.type === 'artefact' ? 'reference' : 'full',
      }))
      : undefined;
    setFileMenuState({ status: 'converting', target });
    try {
      const result = await convertCanvasPackage(current.id, {
        target,
        scope,
        items,
        nodeIds: items?.map((item) => item.node_id),
        localeHint: language,
        includePortable: true,
      });
      const packageText = result.package_text
        || `${JSON.stringify(result.package, null, 2)}\n`;
      downloadPortableText(
        result.filename,
        packageText,
        result.content_type || 'application/vnd.hashi.canvas-convert+json',
      );
      if (copyClipboard && result.clipboard_text && globalThis.navigator?.clipboard?.writeText) {
        try {
          await globalThis.navigator.clipboard.writeText(result.clipboard_text);
        } catch {
          // download still succeeded
        }
      }
      setFileMenuState({
        status: 'converted',
        filename: result.filename,
        target: result.target,
        clipboard: Boolean(copyClipboard),
      });
    } catch (error) {
      const classified = classifyFetchFailure(error);
      setFileMenuState({
        status: 'convert_failed',
        errorCode: classified.code || error?.code || 'canvas_convert_failed',
        errorStatus: classified.status || error?.status,
        target,
      });
    }
  }, [fileMenuBusy, language, reactFlow]);

  const compileExecutableWorkflow = useCallback(async () => {
    const current = documentRef.current;
    if (!current || fileMenuBusy) return;
    setFileMenuState({ status: 'compiling' });
    try {
      await waitForCanvasMutations(current.id);
      const latest = await loadCanvas(current.id);
      applyDocument(latest.document, latest.history);
      const result = await compileCanvasWorkflow(current.id, latest.document.revision);
      setFileMenuState({
        status: 'compiled',
        packageSha256: result.package_sha256,
        reused: Boolean(result.reused),
      });
    } catch (error) {
      const classified = classifyFetchFailure(error);
      setFileMenuState({
        status: 'compile_failed',
        errorCode: classified.code || error?.code || 'workflow_compile_failed',
        errorStatus: classified.status || error?.status,
      });
    }
  }, [applyDocument, fileMenuBusy]);

  useEffect(() => {
    let cancelled = false;
    const terminal = (status) => ['completed', 'failed', 'aborted'].includes(status);
    const restore = async () => {
      try {
        // F48: the server filters by Canvas before the result cap, so an older
        // run still restores for its own Canvas.
        const result = await listCanvasWorkflowRuns(activeCanvasId, 100);
        const latest = result.runs?.[0] || null;
        if (!latest) {
          if (!cancelled) setWorkflowRun(null);
          return;
        }
        let artifacts = [];
        let artifactsError = null;
        if (terminal(latest.status)) {
          // F49: a failed artifact read must not hide the restored run.
          try {
            artifacts = (await loadCanvasWorkflowArtifacts(latest.run_id)).artifacts || [];
          } catch (error) {
            artifactsError = error?.code || 'workflow_artifacts_unavailable';
          }
        }
        if (!cancelled) {
          setWorkflowRun({
            ...latest,
            artifacts,
            ...(artifactsError ? { projectionError: artifactsError } : {}),
          });
        }
      } catch {
        if (!cancelled) setWorkflowRun(null);
      }
    };
    void restore();
    return () => { cancelled = true; };
  }, [activeCanvasId]);

  const startExecutableWorkflow = useCallback(async (mode) => {
    const current = documentRef.current;
    if (!current || readOnly || fileMenuBusy || workflowRunBusyRef.current) return;
    if (mode === 'live' && !globalThis.confirm(text.runWorkflowConfirm)) return;
    workflowRunBusyRef.current = true;
    setFileMenuState({ status: 'compiling' });
    try {
      const importedPackageSha256 = fileMenuState?.status === 'workflow_package_imported'
        ? fileMenuState.packageSha256
        : '';
      let packageSha256 = importedPackageSha256;
      let submissionIdentity = `package:${packageSha256.slice(0, 16)}`;
      if (!packageSha256) {
        await waitForCanvasMutations(current.id);
        const latest = await loadCanvas(current.id);
        applyDocument(latest.document, latest.history);
        const compiled = await compileCanvasWorkflow(current.id, latest.document.revision);
        packageSha256 = compiled.package_sha256;
        submissionIdentity = `canvas:${current.id}:r${latest.document.revision}`;
      }
      const randomId = createBrowserUuid();
      const result = await submitCanvasWorkflowRun({
        submissionId: `${submissionIdentity}:${mode}:${randomId}`,
        packageSha256,
        mode,
        confirmed: mode === 'live',
        canvasId: current.id,
        invocationScope: mode === 'live' ? {
          connection_id: String(connectionId || ''),
          endpoint_fingerprint: fingerprintText(String(connectionScope || '')),
          authorization_namespace: String(hashi?.authorization_namespace || ''),
          authenticated_instance_id: String(hashi?.authenticated_instance_id || '')
            .trim().toLowerCase(),
        } : null,
      });
      setWorkflowRun({ ...result, artifacts: [] });
      setFileMenuState({
        status: 'run_submitted',
        mode,
        packageSha256,
        runId: result.run_id,
      });
    } catch (error) {
      const classified = classifyFetchFailure(error);
      setFileMenuState({
        status: 'run_failed',
        errorCode: classified.code || error?.code || 'workflow_run_failed',
        errorStatus: classified.status || error?.status,
      });
    } finally {
      workflowRunBusyRef.current = false;
    }
  }, [
    applyDocument,
    connectionId,
    connectionScope,
    fileMenuBusy,
    fileMenuState,
    hashi?.authenticated_instance_id,
    hashi?.authorization_namespace,
    readOnly,
    text.runWorkflowConfirm,
  ]);

  useEffect(() => {
    const runId = workflowRun?.run_id;
    const terminal = (status) => ['completed', 'failed', 'aborted'].includes(status);
    // F49: a terminal run still polls while its artifact projection is unresolved
    // (including restored historical runs); polling stops once it resolves.
    if (!runId || (terminal(workflowRun?.status) && !workflowRun?.projectionError)) {
      return undefined;
    }
    let cancelled = false;
    let timer = null;
    const poll = async () => {
      try {
        const next = await loadCanvasWorkflowRun(runId);
        if (cancelled) return;
        let artifacts = workflowRun?.artifacts || [];
        let artifactsError = null;
        if (terminal(next.status)) {
          try {
            artifacts = (await loadCanvasWorkflowArtifacts(next.run_id)).artifacts || [];
          } catch (error) {
            artifactsError = error?.code || 'workflow_artifacts_unavailable';
          }
        }
        if (cancelled) return;
        setWorkflowRun((current) => {
          const merged = { ...(current || {}), ...next, artifacts };
          if (artifactsError) merged.projectionError = artifactsError;
          else delete merged.projectionError;
          return merged;
        });
        if (!(terminal(next.status) && !artifactsError)) {
          timer = globalThis.setTimeout(poll, terminal(next.status) ? 1500 : 750);
        }
      } catch (error) {
        if (!cancelled) {
          setWorkflowRun((currentRun) => ({
            ...currentRun,
            projectionError: error?.code || 'workflow_run_poll_failed',
          }));
          timer = globalThis.setTimeout(poll, 1500);
        }
      }
    };
    timer = globalThis.setTimeout(poll, 150);
    return () => {
      cancelled = true;
      if (timer) globalThis.clearTimeout(timer);
    };
  }, [workflowRun?.run_id, workflowRun?.status, workflowRun?.projectionError]);

  const controlExecutableWorkflow = useCallback(async (action) => {
    if (!workflowRun?.run_id) return;
    try {
      const next = await controlCanvasWorkflowRun(workflowRun.run_id, action, 'Workbench user control');
      setWorkflowRun((currentRun) => ({ ...currentRun, ...next }));
    } catch (error) {
      setWorkflowRun((currentRun) => ({
        ...currentRun,
        projectionError: error?.code || 'workflow_control_failed',
      }));
    }
  }, [workflowRun?.run_id]);

  const decideExecutableWorkflowApproval = useCallback(async (approvalId, outcome) => {
    if (!workflowRun?.run_id) return;
    try {
      await decideCanvasWorkflowApproval(workflowRun.run_id, approvalId, outcome);
      const next = await loadCanvasWorkflowRun(workflowRun.run_id);
      setWorkflowRun((currentRun) => ({ ...currentRun, ...next }));
    } catch (error) {
      setWorkflowRun((currentRun) => ({
        ...currentRun,
        projectionError: error?.code || 'workflow_approval_failed',
      }));
    }
  }, [workflowRun?.run_id]);

  const exportExecutableWorkflowPackage = useCallback(async () => {
    const packageSha256 = workflowRun?.package_sha256 || fileMenuState?.packageSha256;
    if (!packageSha256 || fileMenuBusy) return;
    setFileMenuState({ status: 'exporting_workflow_package', packageSha256 });
    try {
      const result = await exportCanvasWorkflowPackage(packageSha256);
      downloadPortableText(
        result.filename,
        `${JSON.stringify(result.package, null, 2)}\n`,
        'application/vnd.hashi.workflow+json',
      );
      setFileMenuState({
        status: 'workflow_package_exported',
        filename: result.filename,
        packageSha256,
      });
    } catch (error) {
      const classified = classifyFetchFailure(error);
      setFileMenuState({
        status: 'workflow_package_export_failed',
        errorCode: classified.code || error?.code || 'workflow_package_export_failed',
        errorStatus: classified.status || error?.status,
        packageSha256,
      });
    }
  }, [fileMenuBusy, fileMenuState?.packageSha256, workflowRun?.package_sha256]);

  const importExecutableWorkflowPackage = useCallback(async (file) => {
    if (!file || fileMenuBusy) return;
    setFileMenuState({ status: 'importing_workflow_package' });
    try {
      if (file.size > 64 * 1024 * 1024) {
        const error = new Error('Workflow package is too large.');
        error.code = 'workflow_package_too_large';
        throw error;
      }
      const portable = JSON.parse(await file.text());
      const result = await importCanvasWorkflowPackage(portable);
      setWorkflowRun(null);
      setFileMenuState({
        status: 'workflow_package_imported',
        filename: file.name,
        packageSha256: result.package_sha256,
        workflowId: result.manifest?.workflow_id || '',
      });
    } catch (error) {
      const classified = classifyFetchFailure(error);
      setFileMenuState({
        status: 'workflow_package_import_failed',
        errorCode: classified.code || error?.code || 'workflow_package_invalid',
        errorStatus: classified.status || error?.status,
      });
    }
  }, [fileMenuBusy]);

  const exportProtectedWorkflow = useCallback(async () => {
    const current = documentRef.current;
    if (!current || fileMenuBusy) return;
    setFileMenuState({ status: 'exporting' });
    try {
      const result = await exportCanvasPortable(current.id, {
        format: 'protected',
        localeHint: language,
      });
      if (!result?.protected) {
        const error = new Error('Export response missing protected container.');
        error.code = 'canvas_export_failed';
        throw error;
      }
      const content = `${JSON.stringify(result.protected, null, 2)}\n`;
      downloadPortableText(
        result.filename,
        content,
        result.content_type || 'application/vnd.hashi.canvas-protected+json',
      );
      setLastProtectedContainer(result.protected);
      setRecoveryDialog({
        mode: 'export',
        recoveryKey: result.recovery_key || '',
        recoveryHint: '',
      });
      setFileMenuState({
        status: 'exported_protected',
        filename: result.filename,
        protected: true,
        hasEnterpriseWrap: Boolean(result.has_enterprise_wrap),
      });
    } catch (error) {
      const classified = classifyFetchFailure(error);
      setFileMenuState({
        status: 'export_failed',
        errorCode: classified.code,
        errorStatus: classified.status,
        format: 'protected',
      });
    }
  }, [fileMenuBusy, language]);

  const closeImportPreview = useCallback(() => {
    setImportPreview(null);
    setFileMenuState(null);
  }, []);

  const closeRecoveryDialog = useCallback(() => {
    setRecoveryDialog(null);
  }, []);

  const beginImportPreview = useCallback(async (portable, recoveryKey) => {
    const preview = await previewCanvasPortable(portable, { recoveryKey });
    if (preview.protected || portable?.format === 'hashi-canvas-protected') {
      setLastProtectedContainer(portable);
    }
    setImportPreview({
      portable,
      recoveryKey: recoveryKey || null,
      summary: preview.summary,
      warnings: preview.warnings || [],
      title_conflicts: preview.title_conflicts || [],
      title: preview.summary?.title || portable.title || 'Imported Canvas',
      mode: 'create',
      status: 'ready',
      protected: Boolean(preview.protected),
      unlocked_by: preview.unlocked_by || null,
    });
    setRecoveryDialog(null);
    setFileMenuState({ status: 'preview_ready' });
  }, []);

  const openEnterpriseDialog = useCallback(async () => {
    try {
      const status = await getEnterpriseStatus();
      setEnterpriseDialog({
        enterprise: status.enterprise || { enrolled: false },
        form: { orgId: '', enterpriseSecret: '', adminLabel: '' },
        busy: false,
      });
    } catch {
      setEnterpriseDialog({
        enterprise: { enrolled: false },
        form: { orgId: '', enterpriseSecret: '', adminLabel: '' },
        busy: false,
      });
    }
  }, []);

  const submitEnterpriseEnroll = useCallback(async () => {
    if (!enterpriseDialog) return;
    setEnterpriseDialog((current) => (current ? { ...current, busy: true } : current));
    try {
      const result = await enrollEnterprise({
        orgId: enterpriseDialog.form.orgId,
        enterpriseSecret: enterpriseDialog.form.enterpriseSecret,
        adminLabel: enterpriseDialog.form.adminLabel,
      });
      setEnterpriseDialog(null);
      setFileMenuState({
        status: 'enterprise_enrolled',
        orgId: result.enterprise?.org_id,
      });
    } catch {
      setEnterpriseDialog((current) => (current ? { ...current, busy: false } : current));
      setFileMenuState({ status: 'enterprise_failed' });
    }
  }, [enterpriseDialog]);

  const submitEnterpriseUnenroll = useCallback(async () => {
    setEnterpriseDialog((current) => (current ? { ...current, busy: true } : current));
    try {
      await unenrollEnterprise({ confirm: true });
      setEnterpriseDialog(null);
      setFileMenuState({ status: 'enterprise_unenrolled' });
    } catch {
      setEnterpriseDialog((current) => (current ? { ...current, busy: false } : current));
      setFileMenuState({ status: 'enterprise_failed' });
    }
  }, []);

  const bindProtectedToDevice = useCallback(async () => {
    if (!lastProtectedContainer) return;
    setFileMenuState({ status: 'rewrapping' });
    try {
      const result = await rewrapProtectedCanvasClient(lastProtectedContainer, {
        action: 'bind_device',
      });
      setLastProtectedContainer(result.protected);
      downloadPortableText(
        result.filename || 'bound.hashicanvas',
        `${JSON.stringify(result.protected, null, 2)}\n`,
        result.content_type || 'application/vnd.hashi.canvas-protected+json',
      );
      setFileMenuState({ status: 'bind_device_succeeded' });
    } catch {
      setFileMenuState({ status: 'rewrap_failed' });
    }
  }, [lastProtectedContainer]);

  const createTransferPackage = useCallback(async () => {
    if (!lastProtectedContainer) return;
    const approval = globalThis.prompt?.(text.transferApprovalLabel, '');
    if (approval == null) return;
    setFileMenuState({ status: 'rewrapping' });
    try {
      const result = await rewrapProtectedCanvasClient(lastProtectedContainer, {
        action: 'transfer_package',
        adminApproval: approval,
      });
      setLastProtectedContainer(result.protected);
      downloadPortableText(
        result.filename || 'transfer.hashicanvas',
        `${JSON.stringify(result.protected, null, 2)}\n`,
        result.content_type || 'application/vnd.hashi.canvas-protected+json',
      );
      setFileMenuState({ status: 'transfer_succeeded' });
    } catch {
      setFileMenuState({ status: 'rewrap_failed' });
    }
  }, [lastProtectedContainer, text.transferApprovalLabel]);

  const openRenameCanvas = useCallback(() => {
    const current = documentRef.current;
    if (!current) return;
    setRenameDraft(current.title || text.newCanvasDefaultTitle);
    setCanvasActionDialog({ type: 'rename' });
  }, [text.newCanvasDefaultTitle]);

  const confirmRenameCanvas = useCallback(async () => {
    const current = documentRef.current;
    const title = String(renameDraft || '').trim();
    if (!current || !title) return;
    if (title === current.title) {
      setCanvasActionDialog(null);
      return;
    }
    setCanvasActionDialog((dialog) => (dialog ? { ...dialog, busy: true } : dialog));
    try {
      await submitCommand({
        type: 'rename_canvas',
        payload: { title },
      }, {
        inverse: {
          type: 'rename_canvas',
          payload: { title: current.title },
        },
      });
      setCanvasActionDialog(null);
      setFileMenuState({ status: 'renamed', title });
    } catch {
      setCanvasActionDialog(null);
      setFileMenuState({ status: 'rename_failed' });
    }
  }, [renameDraft, submitCommand]);

  const createNewCanvas = useCallback(async () => {
    if (fileMenuBusy) return;
    setFileMenuState({ status: 'creating' });
    try {
      const result = await createCanvas({ title: text.newCanvasDefaultTitle });
      nodeDraftsRef.current.clear();
      selectionRef.current = { nodeIds: [], edgeIds: [] };
      setSelectedNodeIds([]);
      setSelectedEdgeIds([]);
      switchCanvas(result.document.id);
      applyDocument(result.document);
      activateHalCanvas(result.document.id);
      setRecovered(false);
      setSaveState('saved');
      setViewportToRestore(result.document.viewport);
      setFileMenuState({
        status: 'created',
        title: result.document.title,
      });
    } catch {
      setFileMenuState({ status: 'create_failed' });
    }
  }, [activateHalCanvas, applyDocument, fileMenuBusy, switchCanvas, text.newCanvasDefaultTitle]);

  const createFromTemplate = useCallback(async (templateId) => {
    if (fileMenuBusy || !templateId) return;
    setFileMenuState({ status: 'creating', templateId });
    try {
      const result = await createCanvasFromTemplate({ templateId });
      nodeDraftsRef.current.clear();
      selectionRef.current = { nodeIds: [], edgeIds: [] };
      setSelectedNodeIds([]);
      setSelectedEdgeIds([]);
      switchCanvas(result.document.id);
      applyDocument(result.document);
      activateHalCanvas(result.document.id);
      setRecovered(false);
      setSaveState('saved');
      setViewportToRestore(result.document.viewport);
      setFileMenuState({
        status: 'created_from_template',
        title: result.document.title,
        templateId: result.template_id || templateId,
      });
    } catch (error) {
      setFileMenuState({
        status: 'template_failed',
        errorCode: error?.code || 'canvas_template_failed',
      });
    }
  }, [activateHalCanvas, applyDocument, fileMenuBusy, switchCanvas]);

  const duplicateCurrentCanvas = useCallback(async () => {
    const current = documentRef.current;
    if (!current || fileMenuBusy) return;
    setFileMenuState({ status: 'duplicating' });
    const snapshot = {
      ...current,
      viewport: reactFlow.getViewport(),
      nodes: nodes.map((node) => ({
        id: node.id,
        type: node.type,
        position: node.position,
        data: node.data,
        ...(node.parentId ? { parentId: node.parentId } : {}),
      })),
      edges: edges.map(persistedEdge),
    };
    try {
      const result = await saveCanvasCopy(
        current.id,
        snapshot,
        `${current.title} — ${text.duplicateCanvasSuffix}`,
      );
      nodeDraftsRef.current.clear();
      selectionRef.current = { nodeIds: [], edgeIds: [] };
      setSelectedNodeIds([]);
      setSelectedEdgeIds([]);
      switchCanvas(result.document.id);
      applyDocument(result.document);
      activateHalCanvas(result.document.id);
      setRecovered(false);
      setSaveState('saved');
      setViewportToRestore(result.document.viewport);
      setFileMenuState({
        status: 'duplicated',
        title: result.document.title,
      });
    } catch {
      setFileMenuState({ status: 'duplicate_failed' });
    }
  }, [
    activateHalCanvas,
    applyDocument,
    edges,
    fileMenuBusy,
    nodes,
    reactFlow,
    switchCanvas,
    text.duplicateCanvasSuffix,
  ]);

  const openClearCanvas = useCallback(() => {
    const current = documentRef.current;
    if (!current?.nodes?.length) {
      setFileMenuState({ status: 'clear_empty' });
      return;
    }
    setCanvasActionDialog({ type: 'clear' });
  }, []);

  const confirmClearCanvas = useCallback(async () => {
    const current = documentRef.current;
    if (!current?.nodes?.length) {
      setCanvasActionDialog(null);
      setFileMenuState({ status: 'clear_empty' });
      return;
    }
    setCanvasActionDialog((dialog) => (dialog ? { ...dialog, busy: true } : dialog));
    const snapshotNodes = current.nodes.map((node) => ({
      id: node.id,
      type: node.type,
      position: node.position,
      data: node.data,
      ...(node.parentId ? { parentId: node.parentId } : {}),
    }));
    const snapshotEdges = current.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      relation: edge.relation || 'related',
    }));
    try {
      await submitCommand({
        type: 'clear_canvas',
        payload: {},
      }, {
        inverse: {
          type: 'restore_items',
          payload: {
            nodes: snapshotNodes,
            edges: snapshotEdges,
          },
        },
      });
      selectionRef.current = { nodeIds: [], edgeIds: [] };
      setSelectedNodeIds([]);
      setSelectedEdgeIds([]);
      setCanvasActionDialog(null);
      setFileMenuState({ status: 'cleared' });
    } catch (error) {
      setCanvasActionDialog(null);
      setFileMenuState({
        status: 'clear_failed',
        removedRules: Number(error?.body?.hal_rules_deleted) || 0,
      });
    }
  }, [submitCommand]);

  const tidyLayout = useCallback(async () => {
    const current = documentRef.current;
    if (!current?.nodes?.length) {
      setFileMenuState({ status: 'tidy_unchanged' });
      return;
    }
    const selected = selectedNodeIds.length > 1 ? selectedNodeIds : null;
    const measurements = reactFlow.getNodes().map((node) => ({
      id: node.id,
      width: Number(node.measured?.width || node.width),
      height: Number(node.measured?.height || node.height),
    })).filter((item) => (
      Number.isFinite(item.width) && item.width >= 32
      && Number.isFinite(item.height) && item.height >= 24
    ));
    try {
      const result = await queueCanvasMutation(current.id, async () => {
        setSaveState('saving');
        const response = await tidyCanvasLayout(
          current.id,
          current.revision,
          selected,
          measurements,
        );
        applyDocument(response.document, response.history);
        setSaveState('saved');
        return response;
      });
      if (result.outcome !== 'applied') {
        setFileMenuState({ status: 'tidy_unchanged' });
        return;
      }
      setFileMenuState({ status: 'tidied' });
      globalThis.queueMicrotask(() => {
        reactFlow.fitView({ padding: 0.2, duration: 0 });
      });
    } catch (error) {
      if (error?.body?.document) applyDocument(error.body.document, error.body.history);
      setSaveState(error?.status === 409 ? 'conflict' : 'error');
      setFileMenuState({ status: 'tidy_failed' });
    }
  }, [applyDocument, reactFlow, selectedNodeIds]);

  const importPublicWorkflow = useCallback(async (file) => {
    if (!file || fileMenuBusy) return;
    setFileMenuState({ status: 'previewing' });
    try {
      const raw = await file.text();
      let portable;
      try {
        portable = JSON.parse(raw);
      } catch {
        setFileMenuState({
          status: 'import_failed',
          errorCode: 'canvas_portable_invalid_json',
        });
        return;
      }
      try {
        await beginImportPreview(portable);
      } catch (error) {
        if (error?.code === 'canvas_recovery_key_required' || error?.status === 401) {
          setRecoveryDialog({
            mode: 'import',
            portable,
            recoveryKey: '',
            recoveryHint: error?.body?.recovery_hint?.hint || '',
            busy: false,
          });
          setFileMenuState({ status: 'recovery_required' });
          return;
        }
        throw error;
      }
    } catch (error) {
      const classified = classifyFetchFailure(error);
      setFileMenuState({
        status: 'import_failed',
        errorCode: classified.code === 'canvas_export_failed'
          ? 'canvas_import_failed'
          : classified.code,
        errorStatus: classified.status,
      });
      setImportPreview(null);
    }
  }, [beginImportPreview, fileMenuBusy]);

  const beginBlueboxImportPreview = useCallback(async (portable, recoveryKey) => {
    const preview = await previewCanvasBluebox(portable, { recoveryKey });
    setBlueboxImportPreview({
      portable,
      recoveryKey: recoveryKey || null,
      summary: preview.summary,
      warnings: preview.warnings || [],
      allowed_modes: preview.allowed_modes || ['create'],
      default_mode: preview.default_mode || 'create',
      mode: preview.default_mode || 'create',
      title: preview.summary?.name || 'Imported Bluebox',
      operationId: `canvas-bluebox-import-${createBrowserUuid()}`,
      status: 'ready',
      protected: Boolean(preview.protected),
      unlocked_by: preview.unlocked_by || null,
    });
    setRecoveryDialog(null);
    setFileMenuState({ status: 'bluebox_preview_ready' });
  }, []);

  const importBlueboxFile = useCallback(async (file) => {
    if (!file || fileMenuBusy) return;
    setFileMenuState({ status: 'previewing_bluebox' });
    try {
      if (file.size > 8 * 1024 * 1024) {
        throw Object.assign(new Error('Bluebox file is too large.'), {
          code: 'bluebox_portable_limit_exceeded',
        });
      }
      let portable;
      try {
        portable = JSON.parse(await file.text());
      } catch {
        throw Object.assign(new Error('Bluebox file is not valid JSON.'), {
          code: 'bluebox_portable_invalid_json',
        });
      }
      try {
        await beginBlueboxImportPreview(portable);
      } catch (error) {
        if (error?.code === 'canvas_recovery_key_required' || error?.status === 401) {
          setRecoveryDialog({
            mode: 'bluebox_import',
            portable,
            recoveryKey: '',
            recoveryHint: error?.body?.recovery_hint?.hint || '',
            busy: false,
          });
          setFileMenuState({ status: 'recovery_required' });
          return;
        }
        throw error;
      }
    } catch (error) {
      const classified = classifyFetchFailure(error);
      setBlueboxImportPreview(null);
      setFileMenuState({
        status: 'bluebox_import_failed',
        errorCode: classified.code || error?.code || 'bluebox_import_failed',
        errorStatus: classified.status || error?.status,
      });
    }
  }, [beginBlueboxImportPreview, fileMenuBusy]);

  const submitRecoveryImport = useCallback(async () => {
    if (!recoveryDialog || !['import', 'bluebox_import'].includes(recoveryDialog.mode)) return;
    const key = String(recoveryDialog.recoveryKey || '').trim();
    if (!key) return;
    setRecoveryDialog((current) => (current ? { ...current, busy: true } : current));
    setFileMenuState({ status: 'previewing' });
    try {
      if (recoveryDialog.mode === 'bluebox_import') {
        setFileMenuState({ status: 'previewing_bluebox' });
        await beginBlueboxImportPreview(recoveryDialog.portable, key);
      } else {
        await beginImportPreview(recoveryDialog.portable, key);
      }
    } catch (error) {
      setRecoveryDialog((current) => (current ? { ...current, busy: false } : current));
      const classified = classifyFetchFailure(error);
      const isBlueboxImport = recoveryDialog.mode === 'bluebox_import';
      setFileMenuState({
        status: isBlueboxImport ? 'bluebox_import_failed' : 'import_failed',
        errorCode: classified.code || (isBlueboxImport
          ? 'bluebox_recovery_key_invalid'
          : 'canvas_recovery_key_invalid'),
        errorStatus: classified.status,
      });
    }
  }, [beginBlueboxImportPreview, beginImportPreview, recoveryDialog]);

  const updateImportTitle = useCallback((title) => {
    setImportPreview((current) => (current ? { ...current, title } : current));
  }, []);

  const updateImportMode = useCallback((mode) => {
    setImportPreview((current) => (current ? { ...current, mode } : current));
  }, []);

  const confirmImportWorkflow = useCallback(async () => {
    if (!importPreview?.portable || importPreview.status === 'confirming') return;
    const mode = importPreview.mode === 'replace' ? 'replace' : 'create';
    const title = String(importPreview.title || '').trim();
    if (!title) return;
    const current = documentRef.current;
    setImportPreview((currentPreview) => (
      currentPreview ? { ...currentPreview, status: 'confirming' } : currentPreview
    ));
    setFileMenuState({ status: 'confirming' });
    try {
      const recoveryKey = importPreview.recoveryKey || undefined;
      // Re-preview with final title so title conflicts stay accurate in the response path.
      await previewCanvasPortable(importPreview.portable, { title, recoveryKey });
      if (mode === 'replace') {
        if (!current) {
          throw Object.assign(new Error('Canvas is not loaded'), { code: 'canvas_not_loaded' });
        }
        const result = await importCanvasPortable(importPreview.portable, {
          title,
          mode: 'replace',
          targetCanvasId: current.id,
          expectedRevision: current.revision,
          recoveryKey,
        });
        applyImportedDocument(result.document, {
          title: result.document.title,
          warningCount: Array.isArray(result.warnings) ? result.warnings.length : 0,
          mode: 'replace',
        });
        return;
      }
      const result = await importCanvasPortable(importPreview.portable, {
        title,
        mode: 'create',
        recoveryKey,
      });
      applyImportedDocument(result.document, {
        title: result.document.title,
        warningCount: Array.isArray(result.warnings) ? result.warnings.length : 0,
        mode: 'create',
      });
    } catch (error) {
      if (error?.code === 'canvas_revision_conflict') {
        setImportPreview(null);
        setSaveState('conflict');
        setFileMenuState({
          status: 'import_conflict',
          errorCode: 'canvas_revision_conflict',
        });
        return;
      }
      setImportPreview((currentPreview) => (
        currentPreview ? { ...currentPreview, status: 'ready' } : currentPreview
      ));
      const classified = classifyFetchFailure(error);
      setFileMenuState({
        status: 'import_failed',
        errorCode: classified.code === 'canvas_export_failed'
          ? 'canvas_import_failed'
          : classified.code,
        errorStatus: classified.status,
        removedRules: Number(error?.body?.hal_rules_deleted) || 0,
      });
    }
  }, [applyImportedDocument, importPreview]);

  const confirmBlueboxImport = useCallback(async () => {
    const preview = blueboxImportPreview;
    if (!preview?.portable || preview.status === 'confirming') return;
    const mode = preview.mode === 'insert' ? 'insert' : 'create';
    const current = documentRef.current;
    if (mode === 'insert' && !current) return;
    setBlueboxImportPreview((value) => (
      value ? { ...value, status: 'confirming' } : value
    ));
    setFileMenuState({ status: 'importing_bluebox' });
    try {
      let target = current;
      if (mode === 'insert') {
        await waitForCanvasMutations(current.id);
        target = (await loadCanvas(current.id)).document;
      }
      const result = await importCanvasBluebox(preview.portable, {
        mode,
        operationId: preview.operationId,
        targetCanvasId: mode === 'insert' ? target.id : undefined,
        expectedRevision: mode === 'insert' ? target.revision : undefined,
        title: mode === 'create' ? String(preview.title || '').trim() : undefined,
        recoveryKey: preview.recoveryKey || undefined,
      });
      if (mode === 'create') {
        applyImportedDocument(result.document, {
          title: result.document.title,
          warningCount: result.warnings?.length || 0,
          mode: 'create',
        });
      } else {
        nodeDraftsRef.current.clear();
        applyDocument(result.document, result.history);
        setSaveState('saved');
        selectionRef.current = { nodeIds: result.imported_node_ids || [], edgeIds: [] };
        setSelectedNodeIds(result.imported_node_ids || []);
        setSelectedEdgeIds([]);
        globalThis.queueMicrotask(() => reactFlow.fitView({ padding: 0.2, duration: 0 }));
      }
      setBlueboxImportPreview(null);
      setFileMenuState({
        status: 'bluebox_imported',
        name: result.version?.name || result.bluebox?.name || preview.summary?.name,
        warningCount: result.warnings?.length || 0,
        mode,
      });
    } catch (error) {
      setBlueboxImportPreview((value) => (
        value ? { ...value, status: 'ready' } : value
      ));
      const classified = classifyFetchFailure(error);
      if (error?.code === 'canvas_revision_conflict') setSaveState('conflict');
      setFileMenuState({
        status: 'bluebox_import_failed',
        errorCode: classified.code || error?.code || 'bluebox_import_failed',
        errorStatus: classified.status || error?.status,
      });
    }
  }, [
    applyDocument,
    applyImportedDocument,
    blueboxImportPreview,
    reactFlow,
  ]);

  const clearCommittedDraft = useCallback((nodeId, patch) => {
    const currentDraft = nodeDraftsRef.current.get(nodeId);
    if (!currentDraft) return;
    const remaining = { ...currentDraft.patch };
    for (const [key, value] of Object.entries(patch)) {
      if (Object.is(remaining[key], value)) delete remaining[key];
    }
    if (Object.keys(remaining).length) {
      nodeDraftsRef.current.set(nodeId, { node: currentDraft.node, patch: remaining });
    } else {
      nodeDraftsRef.current.delete(nodeId);
    }
  }, []);

  const commitNodeData = useCallback((nodeId, patch) => {
    const pendingTimer = draftTimersRef.current.get(nodeId);
    if (pendingTimer) globalThis.clearTimeout(pendingTimer);
    draftTimersRef.current.delete(nodeId);
    const existing = documentRef.current?.nodes.find((node) => node.id === nodeId);
    if (!existing || draftConflictRef.current) return Promise.resolve(false);
    // Editing a HAL node's script is a deliberate local draft. Record the
    // script HAL holds right now, so a later HAL-side save is neither mistaken
    // for this edit nor silently overwritten by it.
    let nextPatch = patch;
    if (existing.type === 'hal'
      && Object.prototype.hasOwnProperty.call(patch, 'text')
      && typeof existing.data?.hal_saved_text !== 'string') {
      const rule = halWorkflowRef.current.rules.find(
        (candidate) => candidate.rule_id === existing.data?.hal_rule_id,
      ) || null;
      nextPatch = {
        ...patch,
        hal_saved_text: typeof rule?.script === 'string'
          ? rule.script
          : String(existing.data?.text || ''),
      };
    }
    if (Object.entries(nextPatch).every(([key, value]) => Object.is(existing.data[key] ?? '', value))) {
      clearCommittedDraft(nodeId, nextPatch);
      return Promise.resolve(true);
    }
    // Return the real persistence result so callers that must wait (HAL
    // migration pauses the legacy rule only AFTER the binding is durably
    // committed) can observe success vs failure. The promise resolves (never
    // rejects) so the non-awaited autosave path never surfaces an unhandled
    // rejection.
    return submitCommand({
      type: 'update_node',
      payload: { node_id: nodeId, patch: { data: nextPatch } },
    }, {
      isDraft: nodeDraftsRef.current.has(nodeId),
      inverse: {
        type: 'update_node',
        payload: {
          node_id: nodeId,
          patch: { data: Object.fromEntries(Object.keys(nextPatch).map((key) => [key, existing.data[key] ?? ''])) },
        },
      },
    }).then(() => {
      clearCommittedDraft(nodeId, nextPatch);
      return true;
    }).catch(() => false);
  }, [clearCommittedDraft, submitCommand]);

  const updateNodeDraft = useCallback((nodeId, patch) => {
    const draft = nodeDraftsRef.current.get(nodeId);
    const node = draft?.node || documentRef.current?.nodes.find((item) => item.id === nodeId);
    if (!node) return;
    nodeDraftsRef.current.set(nodeId, {
      node,
      patch: { ...draft?.patch, ...patch },
    });
    const pendingTimer = draftTimersRef.current.get(nodeId);
    if (pendingTimer) globalThis.clearTimeout(pendingTimer);
    draftTimersRef.current.set(nodeId, globalThis.setTimeout(() => {
      const draft = nodeDraftsRef.current.get(nodeId);
      if (draft) void commitNodeData(nodeId, draft.patch);
    }, CANVAS_DRAFT_AUTOSAVE_DELAY_MS));
    setNodes((current) => current.map((node) => (
      node.id === nodeId ? { ...node, data: { ...node.data, ...patch } } : node
    )));
  }, [commitNodeData]);

  useEffect(() => () => {
    for (const timer of draftTimersRef.current.values()) globalThis.clearTimeout(timer);
    draftTimersRef.current.clear();
    for (const [nodeId, draft] of nodeDraftsRef.current.entries()) {
      void commitNodeData(nodeId, draft.patch);
    }
  }, [commitNodeData]);

  const reloadCanvas = useCallback(() => {
    void refresh({ discardDrafts: true });
  }, [refresh]);

  useEffect(() => {
    let mounted = true;
    const syncFromServer = (event) => {
      const canvasId = activeCanvasIdRef.current;
      let revision = 0;
      if (event) {
        try {
          const update = JSON.parse(event.data);
          if (update.canvas_id !== canvasId || !Number.isSafeInteger(update.revision)) return;
          revision = update.revision;
        } catch {
          return;
        }
      }
      const mayApply = () => mounted
        && canvasId === activeCanvasIdRef.current
        && documentRef.current?.id === canvasId
        && !nodeDraftsRef.current.size
        && !dragStart.current.size
        && !canvasActionDialogRef.current
        && !draftConflictRef.current;
      void waitForCanvasMutations(canvasId).then(async () => {
        if (!mayApply() || (revision && revision <= documentRef.current.revision)) return;
        const bindingsBefore = halNodeBindingSignature(documentRef.current?.nodes);
        const routesBefore = halRouteSignature(documentRef.current);
        const { document, history, recovered } = await loadCanvas(canvasId);
        await queueCanvasMutation(canvasId, () => {
          if (!mayApply() || document.revision <= documentRef.current.revision) return;
          applyDocument(document, history);
          setRecovered(Boolean(recovered));
        });
        // Only a document change that re-points (or adds/removes) a HAL binding
        // can change the automation picture; a drag or a note edit must not
        // trigger another HAL read.
        if (halNodeBindingSignature(document.nodes) !== bindingsBefore
          || halRouteSignature(document) !== routesBefore) {
          // A binding or a route connection changed, and either can move a
          // rule on HASHI. Re-read so the projected script and route stay true.
          void refreshHalWorkflow();
        }
      }).catch(() => {
        // The event is advisory. Reconnection, focus, or explicit reload can refresh the Canvas.
      });
    };
    const revalidate = () => syncFromServer();
    // A (re)connected stream is the moment HAL state can be confirmed again:
    // the Canvas reload and the HAL re-read converge together.
    const revalidateAll = () => {
      revalidate();
      void refreshHalWorkflow();
    };
    const revalidateWhenVisible = () => {
      if (globalThis.document.visibilityState !== 'hidden') revalidateAll();
    };
    const unsubscribe = subscribeWorkbenchEvent(
      ['canvas.updated', 'canvas.agent.proposal.applied'],
      syncFromServer,
      { onOpen: revalidateAll, onClose: markHalWorkflowUnverified },
    );
    globalThis.addEventListener('online', revalidateAll);
    globalThis.addEventListener('focus', revalidateWhenVisible);
    globalThis.document.addEventListener('visibilitychange', revalidateWhenVisible);
    return () => {
      mounted = false;
      unsubscribe();
      globalThis.removeEventListener('online', revalidateAll);
      globalThis.removeEventListener('focus', revalidateWhenVisible);
      globalThis.document.removeEventListener('visibilitychange', revalidateWhenVisible);
    };
  }, [applyDocument, markHalWorkflowUnverified, refreshHalWorkflow]);

  const activeCanvasHasHal = useMemo(
    () => (canvasDocument?.nodes || []).some((node) => node.type === 'hal'),
    [canvasDocument],
  );

  useEffect(() => {
    if (loading || !canvasDocument?.id || !activeCanvasHasHal) return undefined;
    void refreshHalWorkflow();
    const timer = globalThis.setInterval(() => {
      if (globalThis.document?.visibilityState === 'hidden') return;
      void refreshHalWorkflow();
    }, HAL_WORKFLOW_POLL_MS);
    return () => globalThis.clearInterval(timer);
  }, [activeCanvasHasHal, canvasDocument?.id, loading, refreshHalWorkflow]);

  // Switching HASHI instance invalidates the previous instance's picture: drop
  // it to "not checked" first, then read the new connection's rules.
  useEffect(() => {
    if (!connectionId) return;
    markHalWorkflowUnverified();
    void refreshHalWorkflow();
  }, [connectionId, markHalWorkflowUnverified, refreshHalWorkflow]);

  const agentMap = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const approvalBlockedNodeIds = useMemo(() => {
    const approvalById = new Map(
      nodes.filter((node) => node.type === 'approval').map((node) => [node.id, node]),
    );
    return new Set(edges.filter((edge) => {
      if (edge.relation !== 'depends_on') return false;
      const gate = approvalById.get(edge.target);
      return gate && approvalStatus(gate.data) !== 'approved';
    }).map((edge) => edge.source));
  }, [edges, nodes]);
  const proposalDiffNodeKinds = useMemo(() => {
    const diff = proposalPreview?.proposal?.diff;
    const kinds = new Map();
    for (const item of diff?.nodes_updated || []) kinds.set(item.after?.id, 'updated');
    for (const item of diff?.nodes_moved || []) {
      if (!kinds.has(item.id)) kinds.set(item.id, 'moved');
    }
    for (const item of diff?.nodes_removed || []) kinds.set(item.id, 'removed');
    for (const item of diff?.nodes_added || []) kinds.set(item.id, 'added');
    return kinds;
  }, [proposalPreview]);
  const proposalGhostNodes = useMemo(() => {
    const currentIds = new Set(nodes.map((node) => node.id));
    return (proposalPreview?.preview_document?.nodes || [])
      .filter((node) => (
        !currentIds.has(node.id) && proposalDiffNodeKinds.get(node.id) === 'added'
      ))
      .map((node) => ({
        ...node,
        connectable: false,
        draggable: false,
        focusable: false,
        selectable: false,
      }));
  }, [nodes, proposalDiffNodeKinds, proposalPreview]);
  const renderedNodes = useMemo(() => orderedVisibleCanvasNodes([
    ...nodes,
    ...proposalGhostNodes,
  ]).map((node) => {
    const proposalChange = proposalDiffNodeKinds.get(node.id);
    const proposalGhost = proposalChange === 'added'
      && proposalGhostNodes.some((candidate) => candidate.id === node.id);
    const agent = node.type === 'agent' ? agentMap.get(node.data.agent_id) : null;
    const approval = node.type === 'approval' ? evaluateApproval(node.data) : null;
    const memberCount = node.type === 'group'
      ? nodes.filter((candidate) => candidate.parentId === node.id).length
      : 0;
    const runProjectsCurrentCanvas = workflowRun?.canvas_id === canvasDocument?.id;
    const runtimeStep = node.type === 'task' && runProjectsCurrentCanvas
      ? workflowRun?.steps?.[node.id]
      : null;
    const runtimeArtifact = runProjectsCurrentCanvas && ['artefact', 'result'].includes(node.type)
      ? workflowRun?.artifacts?.find((item) => item.key === (node.data.artefact_id || node.id))
      : null;
    const runtimeStatus = runtimeStep?.status || (runtimeArtifact ? 'completed' : '');
    // Rendered-only view of HAL: never persisted into the node, so a poll or a
    // reconnect can update what the board says without touching the document,
    // its layout, or the user's unsaved edits.
    const halRule = node.type === 'hal'
      ? (halWorkflow.rules.find(
        (candidate) => candidate.rule_id === node.data?.hal_rule_id,
      ) || null)
      : null;
    const halState = node.type === 'hal'
      ? halNodeWorkflowState({
        node,
        rule: halRule,
        canvasId: canvasDocument?.id || activeCanvasId,
        activeCanvasId: halWorkflow.activeCanvasId,
        halReadable: halWorkflow.rulesReadable === true,
        halStatusKnown: halWorkflow.statusKnown === true,
      })
      : '';
    // The script a HAL node *shows* is the one HAL actually runs; the Canvas
    // copy stays the editable draft and is only shown when it differs because
    // someone edited it here. A stale copy must not masquerade as the truth.
    const halScriptState = node.type === 'hal'
      ? halNodeScriptState({
        node,
        rule: halWorkflow.rulesReadable === true ? halRule : null,
      })
      : null;
    const stackLayer = canvasNodeStackLayer(node);
    return {
      ...node,
      className: [
        node.className,
        proposalChange ? 'canvas-proposal-diff-node' : '',
        proposalChange ? `is-${proposalChange}` : '',
        proposalGhost ? 'is-ghost' : '',
      ].filter(Boolean).join(' '),
      zIndex: node.selected ? Math.max(1000, stackLayer) : stackLayer,
      data: {
        ...node.data,
        ...(halScriptState ? {
          text: halScriptState.script,
          halScriptSource: halScriptState.mode,
          halScriptDraftLabel: halScriptState.mode === 'draft' ? text.halScriptDraftBadge : '',
        } : {}),
        ...(agent ? {
          display_name: agent.displayName || agent.name || agent.id,
          emoji: agent.emoji || 'ðŸ¤–',
          online: Boolean(agent.online),
          statusTone: agentStatusTone(agent),
          title: node.data.title || agent.displayName || agent.name || agent.id,
        } : {}),
        emptyContentLabel: text.emptyContent,
        agentInstructionLabel: text.agentInstructions,
        agentInstructionPlaceholder: text.agentInstructionsPlaceholder,
        approvalBlockedLabel: text.approvalBlockedBadge,
        approvalPolicyLabel: text.approvalPolicy,
        approvalPolicyName: node.data.approval_policy?.preset === 'agent_then_human'
          ? text.approvalPresetAgentHuman
          : node.data.approval_policy?.preset === 'independent_agent'
            ? text.approvalPresetAgent
            : text.approvalPresetHuman,
        approvalProgressLabel: approval
          ? formatCanvasText(text.approvalProgress, {
            approved: approval.approvals,
            required: approval.required,
          })
          : '',
        approvalQuestionMissingLabel: text.approvalQuestionMissing,
        approvalStatus: approval?.status || '',
        approvalStatusLabel: approval ? (text[`approvalStatus_${approval.status}`] || approval.status) : '',
        artefactLabel: text.addArtefact,
        blockedByApproval: approvalBlockedNodeIds.has(node.id),
        blueboxBadgeLabel: text.blueboxBadge,
        blueboxImportedLabel: text.blueboxImportedCopy,
        blueboxModifiedLabel: text.blueboxModified,
        blueboxSavedLabel: text.blueboxSaved,
        groupCollapsed: Boolean(node.data.collapsed),
        groupCollapsedLabel: text.groupCollapsed,
        groupDropTarget: node.id === dropTargetGroupId,
        groupHint: text.groupHint,
        halState,
        halStateLabel: halState ? (text[HAL_NODE_STATE_LABEL_KEY[halState]] || '') : '',
        groupMemberCountLabel: formatCanvasText(text.groupMemberCount, { count: memberCount }),
        previewAudioLabel: text.previewAudio,
        previewDocumentLabel: text.previewDocument,
        previewDraftLabel: text.previewDraft,
        previewEmptyLabel: text.previewEmpty,
        previewFailedLabel: text.previewFailed,
        previewFormalLabel: text.previewFormal,
        previewImageLabel: text.previewImage,
        previewNotesLabel: text.previewNotes,
        previewPendingLabel: text.previewPending,
        previewResourceLabel: text.previewResource,
        previewReviewedLabel: text.previewReviewed,
        previewSpreadsheetLabel: text.previewSpreadsheet,
        previewTranscriptLabel: text.previewTranscript,
        previewTranslationLabel: text.previewTranslation,
        previewUnavailableLabel: text.previewUnavailable,
        previewVideoLabel: text.previewVideo,
        proposalChangeLabel: proposalChange
          ? text[`proposalNodes${proposalChange[0].toUpperCase()}${proposalChange.slice(1)}`]
          : '',
        referenceMissingLabel: text.referenceMissing,
        revisionLabel: text.artefactRevision,
        runtimeArtifactSha256: runtimeArtifact?.sha256 || '',
        runtimeStatus,
        runtimeStatusLabel: runtimeStatus ? (text[`workflowStatus_${runtimeStatus}`] || runtimeStatus) : '',
        ...(runtimeArtifact?.preview_text ? {
          preview_text: runtimeArtifact.preview_text,
          ...(node.type === 'result' ? { text: runtimeArtifact.preview_text } : {}),
        } : {}),
        rtl: language === 'ar',
        statusLabel: text.taskStatus,
        offlineLabel: text.offline,
        onlineLabel: text.online,
        sourceLabel: text.source,
        textLabel: text.nodeText,
        onCommit: proposalGhost ? () => undefined : commitNodeData,
        onDraft: proposalGhost ? () => undefined : updateNodeDraft,
        fileShareLanguage: language,
        proposalGhost,
      },
    };
  }), [
    agentMap,
    approvalBlockedNodeIds,
    canvasDocument?.id,
    commitNodeData,
    dropTargetGroupId,
    halWorkflow,
    language,
    nodes,
    proposalDiffNodeKinds,
    proposalGhostNodes,
    text,
    updateNodeDraft,
    workflowRun,
  ]);
  const renderedNodeIds = useMemo(
    () => new Set(renderedNodes.map((node) => node.id)),
    [renderedNodes],
  );
  const renderedEdges = useMemo(() => {
    const diff = proposalPreview?.proposal?.diff;
    const removedIds = new Set((diff?.edges_removed || []).map((edge) => edge.id));
    const updatedIds = new Set((diff?.edges_updated || []).map((edge) => edge.after?.id));
    const currentIds = new Set(edges.map((edge) => edge.id));
    // A `sent_to` line HAL no longer dispatches on stays on the board — it is
    // the user's own drawing, not something to delete behind their back — but
    // it must stop looking like the live path, or the topology promises a
    // dispatch that will not happen.
    const routeStates = halRouteEdgeStates({
      nodes,
      rules: halWorkflow.rules,
      edges,
      canvasId: canvasDocument?.id || activeCanvasId,
    });
    const currentEdges = edges.filter((edge) => (
      renderedNodeIds.has(edge.source) && renderedNodeIds.has(edge.target)
    )).map((edge) => {
      const kind = removedIds.has(edge.id)
        ? 'removed'
        : updatedIds.has(edge.id)
          ? 'updated'
          : null;
      const stale = routeStates.get(edge.id) === 'stale';
      if (!kind && !stale) return edge;
      const className = [
        edge.className,
        kind ? 'canvas-proposal-diff-edge' : null,
        kind ? `is-${kind}` : null,
        stale ? 'canvas-hal-route-stale' : null,
      ].filter(Boolean).join(' ');
      return {
        ...edge,
        className,
        data: { ...edge.data, ...(stale ? { halRouteStale: true } : {}) },
        ...(stale ? {
          label: text.halRouteEdgeStale,
          ariaLabel: `${edge.ariaLabel}; history: ${text.halRouteEdgeStale}`,
        } : {}),
      };
    });
    const addedEdges = flowEdges(proposalPreview?.preview_document?.edges || [])
      .filter((edge) => (
        !currentIds.has(edge.id)
        && renderedNodeIds.has(edge.source)
        && renderedNodeIds.has(edge.target)
      ))
      .map((edge) => ({
        ...edge,
        className: [edge.className, 'canvas-proposal-diff-edge', 'is-added', 'is-ghost']
          .filter(Boolean).join(' '),
        focusable: false,
        selectable: false,
      }));
    // A route HAL reports that this document does not draw yet — HAL changed
    // its own script, or the rule was retargeted elsewhere. Render it so the
    // topology never disagrees with what will actually run. Never persisted,
    // never selectable: the document is still edited through its own edges.
    const routeEdges = flowEdges(halRouteEdges({
      nodes,
      rules: halWorkflow.rules,
      edges,
      canvasId: canvasDocument?.id || activeCanvasId,
    }))
      .filter((edge) => renderedNodeIds.has(edge.source) && renderedNodeIds.has(edge.target))
      .map((edge) => ({
        ...edge,
        className: [edge.className, 'canvas-hal-route-edge'].filter(Boolean).join(' '),
        focusable: false,
        selectable: false,
      }));
    return [...currentEdges, ...routeEdges, ...addedEdges];
  }, [
    activeCanvasId,
    canvasDocument?.id,
    edges,
    halWorkflow,
    nodes,
    proposalPreview,
    renderedNodeIds,
    text,
  ]);

  const saveConflictCopy = useCallback(async () => {
    if (!canvasDocument || copyState?.status === 'saving') return;
    setCopyState({ status: 'saving' });
    const recoveryNodes = new Map(nodes.map((node) => [node.id, node]));
    for (const [id, draft] of nodeDraftsRef.current) {
      const node = recoveryNodes.get(id) || draft.node;
      recoveryNodes.set(id, { ...node, data: { ...node.data, ...draft.patch } });
    }
    const snapshot = {
      ...canvasDocument,
      viewport: reactFlow.getViewport(),
      nodes: [...recoveryNodes.values()].map((node) => ({
        id: node.id,
        type: node.type,
        position: node.position,
        data: node.data,
        ...(recoveryNodes.has(node.parentId) ? { parentId: node.parentId } : {}),
      })),
      edges: edges.map(persistedEdge),
    };
    try {
      const result = await saveCanvasCopy(
        canvasDocument.id,
        snapshot,
        `${canvasDocument.title} — ${text.copySuffix}`,
      );
      setCopyState({ status: 'saved', id: result.document.id });
    } catch {
      setCopyState({ status: 'failed' });
    }
  }, [canvasDocument, copyState?.status, edges, nodes, reactFlow, text.copySuffix]);

  const createNode = useCallback((type, data) => {
    const current = documentRef.current;
    if (!current) return Promise.resolve(null);
    const node = {
      id: `${type}-${createBrowserUuid()}`,
      type,
      position: nextCanvasPosition(current.nodes.length),
      data,
    };
    return submitCommand({ type: 'create_node', payload: { node } }, {
      inverse: { type: 'delete_nodes', payload: { node_ids: [node.id] } },
    }).then(() => {
      selectionRef.current = { nodeIds: [node.id], edgeIds: [] };
      setSelectedNodeIds([node.id]);
      setSelectedEdgeIds([]);
      reactFlow.fitView({ nodes: [{ id: node.id }], padding: 0.35, duration: 0, maxZoom: 1.2 });
      return node;
    }).catch(() => null);
  }, [reactFlow, submitCommand]);

  const addAgentNode = useCallback((agent) => {
    const existing = documentRef.current?.nodes.find(
      (node) => node.type === 'agent' && node.data.agent_id === agent.id,
    );
    if (existing) {
      reactFlow.fitView({ nodes: [{ id: existing.id }], padding: 0.35, duration: 0, maxZoom: 1.2 });
      return Promise.resolve(existing);
    }
    return createNode('agent', {
      agent_id: agent.id,
      custom_instructions: '',
      display_name: agent.displayName || agent.name || agent.id,
      emoji: agent.emoji || 'ðŸ¤–',
      online: Boolean(agent.online),
      title: agent.displayName || agent.name || agent.id,
    });
  }, [createNode, reactFlow]);

  const deleteCanvasItems = useCallback((nodeIdValues, edgeIdValues = []) => {
    const current = documentRef.current;
    if (!current) return Promise.resolve(null);
    const nodeIds = new Set(nodeIdValues);
    const edgeIds = new Set(edgeIdValues);
    const removedNodes = current.nodes.filter((node) => nodeIds.has(node.id));
    const removedEdges = current.edges.filter((edge) => (
      edgeIds.has(edge.id) || nodeIds.has(edge.source) || nodeIds.has(edge.target)
    ));
    if (removedNodes.length) {
      // One path for both sides: the server command route validates the
      // command, deletes the linked HAL rules and only then applies the
      // deletion. Deleting the rules here first meant a rejected command
      // (stale revision, conflict) still lost its automation.
      return submitCommand({
        type: 'delete_nodes',
        payload: { node_ids: removedNodes.map((node) => node.id) },
      }, {
        inverse: { type: 'restore_items', payload: { nodes: removedNodes, edges: removedEdges } },
      });
    }
    if (removedEdges.length) {
      return submitCommand({
        type: 'delete_edges',
        payload: { edge_ids: removedEdges.map((edge) => edge.id) },
      }, {
        inverse: { type: 'restore_items', payload: { nodes: [], edges: removedEdges } },
      });
    }
    return Promise.resolve(null);
  }, [submitCommand]);

  const confirmDeleteCanvasItems = useCallback((nodeIdValues, edgeIdValues = []) => {
    const current = documentRef.current;
    if (!current) return Promise.resolve(null);
    const nodeIds = new Set(nodeIdValues);
    const hasLinkedHal = current.nodes.some(
      (node) => nodeIds.has(node.id) && node.type === 'hal' && Boolean(node.data?.hal_rule_id),
    );
    // Kept as an explicit predicate: only linked HAL nodes trigger the extra
    // confirmation. The rule deletion itself happens in the server command
    // route, after the command has been validated; this dialog only has to say
    // that the automation goes with the node.
    if (hasLinkedHal && typeof window !== 'undefined' && !window.confirm(text.halDeleteWarning)) {
      return Promise.resolve(null);
    }
    setRuleDeleteError('');
    return deleteCanvasItems(nodeIdValues, edgeIdValues).catch((error) => {
      setRuleDeleteError(String(error?.message || error?.code || 'hal_rule_delete_failed'));
      return null;
    });
  }, [deleteCanvasItems, text]);

  const deleteSelection = useCallback(() => {
    void confirmDeleteCanvasItems(
      selectionRef.current.nodeIds,
      selectionRef.current.edgeIds,
    ).catch(() => undefined);
  }, [confirmDeleteCanvasItems]);

  const duplicateNode = useCallback((nodeId) => {
    const current = documentRef.current;
    const source = current?.nodes.find((node) => node.id === nodeId);
    if (!source) return Promise.resolve(null);
    const duplicate = {
      ...source,
      id: `${source.type}-${createBrowserUuid()}`,
      position: {
        x: source.position.x + 40,
        y: source.position.y + 40,
      },
      data: {
        ...(source.type === 'approval'
          ? resetApprovalRuntimeData(source.data)
          : source.type === 'hal'
            ? resetHalNodeBinding(source.data)
            : source.data),
        title: `${source.data.title || source.type} — ${text.duplicateSuffix}`,
      },
    };
    return submitCommand({ type: 'create_node', payload: { node: duplicate } }, {
      inverse: { type: 'delete_nodes', payload: { node_ids: [duplicate.id] } },
    }).then(() => {
      selectionRef.current = { nodeIds: [duplicate.id], edgeIds: [] };
      setSelectedNodeIds([duplicate.id]);
      setSelectedEdgeIds([]);
      reactFlow.fitView({
        nodes: [{ id: duplicate.id }],
        padding: 0.35,
        duration: 0,
        maxZoom: 1.2,
      });
      return duplicate;
    });
  }, [reactFlow, submitCommand, text.duplicateSuffix]);

  const renameNode = useCallback((nodeId, title) => {
    const existing = documentRef.current?.nodes.find((node) => node.id === nodeId);
    if (!existing || existing.data.title === title) return Promise.resolve(existing || null);
    return submitCommand({
      type: 'update_node',
      payload: { node_id: nodeId, patch: { data: { title } } },
    }, {
      inverse: {
        type: 'update_node',
        payload: {
          node_id: nodeId,
          patch: { data: { title: existing.data.title || '' } },
        },
      },
    });
  }, [submitCommand]);

  const reparentCanvasNodes = useCallback((nodeIds, parentId, options = {}) => {
    const sourceNodes = options.sourceNodes || documentRef.current?.nodes || [];
    const items = buildReparentItems(sourceNodes, nodeIds, parentId);
    if (!items.length) return Promise.resolve(null);
    const inverseItems = options.inverseItems || items.map((item) => {
      const existing = sourceNodes.find((node) => node.id === item.node_id);
      return {
        node_id: item.node_id,
        parent_id: existing?.parentId || null,
        position: { ...existing.position },
      };
    });
    return submitCommand({
      type: 'reparent_nodes',
      payload: { items },
    }, {
      inverse: {
        type: 'reparent_nodes',
        payload: { items: inverseItems },
      },
    });
  }, [submitCommand]);

  const toggleGroup = useCallback((groupId) => {
    const groupNode = documentRef.current?.nodes.find((node) => node.id === groupId);
    if (!groupNode || groupNode.type !== 'group') return Promise.resolve(null);
    const collapsed = !Boolean(groupNode.data.collapsed);
    return submitCommand({
      type: 'update_node',
      payload: { node_id: groupId, patch: { data: { collapsed } } },
    }, {
      inverse: {
        type: 'update_node',
        payload: {
          node_id: groupId,
          patch: { data: { collapsed: Boolean(groupNode.data.collapsed) } },
        },
      },
    }).then((result) => {
      selectionRef.current = { nodeIds: [groupId], edgeIds: [] };
      setSelectedNodeIds([groupId]);
      setSelectedEdgeIds([]);
      setNodes((current) => current.map((node) => ({
        ...node,
        selected: node.id === groupId,
      })));
      setEdges((current) => current.map((edge) => ({ ...edge, selected: false })));
      return result;
    });
  }, [submitCommand]);

  const dissolveGroup = useCallback((groupId) => {
    const current = documentRef.current;
    const groupNode = current?.nodes.find((node) => node.id === groupId);
    if (!current || !groupNode || groupNode.type !== 'group') return Promise.resolve(null);
    const children = current.nodes.filter((node) => node.parentId === groupId);
    const groupEdges = current.edges.filter((edge) => (
      edge.source === groupId || edge.target === groupId
    ));
    return submitCommand({
      type: 'dissolve_group',
      payload: { group_id: groupId },
    }, {
      inverse: {
        type: 'restore_group',
        payload: { group: groupNode, children, edges: groupEdges },
      },
    }).then((result) => {
      const childIds = children.map((node) => node.id);
      selectionRef.current = { nodeIds: childIds, edgeIds: [] };
      setSelectedNodeIds(childIds);
      setSelectedEdgeIds([]);
      setNodes((items) => items.map((node) => ({
        ...node,
        selected: childIds.includes(node.id),
      })));
      setEdges((items) => items.map((edge) => ({ ...edge, selected: false })));
      return result;
    });
  }, [submitCommand]);

  const openBlueboxDialog = useCallback((groupId, mode = 'package') => {
    const group = documentRef.current?.nodes.find((node) => node.id === groupId);
    if (!group || group.type !== 'group') return Promise.resolve(null);
    const bluebox = group.data?.bluebox || null;
    setBlueboxDialog({
      mode: mode === 'version' && bluebox ? 'version' : 'package',
      groupId,
      bluebox,
      name: bluebox?.name || group.data?.title || '',
      purpose: bluebox?.purpose || group.data?.text || '',
      inputHint: bluebox?.input_hint || '',
      outputHint: bluebox?.output_hint || '',
      note: '',
      busy: false,
      error: '',
    });
    return Promise.resolve(null);
  }, []);

  const openBlueboxExportDialog = useCallback((format = 'public_json') => {
    const current = documentRef.current;
    if (!current || fileMenuBusy) return;
    setBlueboxDialog({
      mode: 'export',
      groupId: null,
      bluebox: null,
      exportFormat: format,
      name: current.title || '',
      purpose: '',
      inputHint: '',
      outputHint: '',
      note: '',
      busy: false,
      error: '',
    });
  }, [fileMenuBusy]);

  const closeBlueboxDialog = useCallback(() => {
    setBlueboxDialog((current) => (current?.busy ? current : null));
  }, []);

  const submitBlueboxDialog = useCallback(async () => {
    const form = blueboxDialog;
    const current = documentRef.current;
    if (!form || !current || form.busy || !String(form.name || '').trim()) return;
    let saved = null;
    let fileSaved = false;
    setBlueboxDialog((value) => ({ ...value, busy: true, error: '' }));
    try {
      await waitForCanvasMutations(current.id);
      const values = {
        name: form.name.trim(),
        purpose: form.purpose.trim(),
        inputHint: form.inputHint.trim(),
        outputHint: form.outputHint.trim(),
        note: form.note.trim(),
      };
      if (form.mode === 'version') {
        saved = await saveCanvasBlueboxVersion(form.bluebox.reference, values);
      } else {
        saved = await packageCanvasBluebox({
          ...values,
          canvasId: current.id,
          groupId: form.groupId,
        });
      }
      if (form.mode === 'export') {
        setFileMenuState({ status: 'exporting_bluebox' });
        const exported = await exportCanvasBluebox(saved.bluebox.reference, {
          format: form.exportFormat,
          localeHint: language,
        });
        const isProtected = Boolean(exported.protected);
        const payload = isProtected ? exported.protected : exported.portable;
        const saveResult = await savePortableText(
          exported.filename,
          `${JSON.stringify(payload, null, 2)}\n`,
          exported.content_type,
        );
        if (saveResult.canceled) {
          setFileMenuState({ status: 'bluebox_export_canceled' });
        } else {
          fileSaved = true;
          setFileMenuState({
            status: 'bluebox_exported',
            filename: saveResult.filename || exported.filename,
            protected: isProtected,
          });
          if (isProtected && exported.recovery_key) {
            setRecoveryDialog({
              mode: 'export',
              recoveryKey: exported.recovery_key,
              recoveryHint: '',
              bluebox: true,
            });
          }
        }
      }
      const latest = await loadCanvas(current.id);
      applyDocument(latest.document, latest.history);
      setBlueboxDialog(null);
    } catch (error) {
      if (form.mode === 'export') {
        if (fileSaved) {
          setBlueboxDialog(null);
          return;
        }
        setFileMenuState({
          status: saved ? 'bluebox_export_saved_only' : 'bluebox_export_failed',
          errorCode: error?.code || 'bluebox_export_failed',
        });
        if (saved) {
          setBlueboxDialog(null);
          return;
        }
      }
      setBlueboxDialog((value) => ({
        ...value,
        busy: false,
        error: error?.code || 'bluebox_request_failed',
        // F72: surface the actionable server message (e.g. version limit).
        errorDetail: error?.message ? String(error.message) : '',
      }));
    }
  }, [applyDocument, blueboxDialog, language]);

  const copyBlueboxReference = useCallback(async (reference) => {
    if (!reference) return;
    await navigator.clipboard.writeText(reference);
  }, []);

  const closeNodeMenu = useCallback(() => setNodeMenu(null), []);

  const openNodeMenu = useCallback((event, node) => {
    event.preventDefault();
    const liveNode = documentRef.current?.nodes.find((candidate) => candidate.id === node.id);
    if (!liveNode) return;
    if (!selectionRef.current.nodeIds.includes(node.id)) {
      selectionRef.current = { nodeIds: [node.id], edgeIds: [] };
      setSelectedNodeIds([node.id]);
      setSelectedEdgeIds([]);
      setNodes((current) => current.map((candidate) => ({
        ...candidate,
        selected: candidate.id === node.id,
      })));
      setEdges((current) => current.map((edge) => ({ ...edge, selected: false })));
    }
    setNodeMenu({
      label: liveNode.data.title || liveNode.data.display_name || liveNode.type,
      nodeId: liveNode.id,
      x: event.clientX,
      y: event.clientY,
    });
  }, []);

  const stepHistory = useCallback((direction) => {
    const available = direction === 'undo'
      ? canvasHistory.undo_available
      : canvasHistory.redo_available;
    if (!available) return;
    const canvasId = activeCanvasIdRef.current || CANVAS_DEFAULT_ID;
    void queueCanvasMutation(canvasId, async () => {
      const current = documentRef.current;
      if (!current) return;
      setSaveState('saving');
      try {
        const result = direction === 'undo'
          ? await undoCanvasEdit(current.id, current.revision)
          : await redoCanvasEdit(current.id, current.revision);
        nodeDraftsRef.current.clear();
        applyDocument(result.document, result.history);
        setSaveState('saved');
      } catch (error) {
        if (error?.body?.document) applyDocument(error.body.document, error.body.history);
        setSaveState(error?.status === 409 ? 'conflict' : 'error');
      }
    });
  }, [applyDocument, canvasHistory.redo_available, canvasHistory.undo_available]);

  const undo = useCallback(() => stepHistory('undo'), [stepHistory]);
  const redo = useCallback(() => stepHistory('redo'), [stepHistory]);

  const buildReviewItems = useCallback((scope, explicitNodeIds = null) => {
    const currentNodes = reactFlow.getNodes();
    let sourceNodes;
    if (Array.isArray(explicitNodeIds) && explicitNodeIds.length) {
      sourceNodes = contentNodes(currentNodes.filter((node) => explicitNodeIds.includes(node.id)));
    } else if (scope === 'whole') {
      sourceNodes = contentNodes(currentNodes);
    } else {
      sourceNodes = contentNodes(currentNodes.filter(
        (node) => selectionRef.current.nodeIds.includes(node.id),
      ));
    }
    return sourceNodes.map((node) => ({
      id: node.id,
      mode: node.type === 'artefact' ? 'reference' : 'full',
      ...canvasNodeSummary(node),
    }));
  }, [reactFlow]);

  const collectReviewHygiene = useCallback((items) => {
    const document = documentRef.current || { nodes: [], edges: [] };
    return collectCanvasHygiene(document, {
      nodeIds: items.map((item) => item.id),
    }).filter((hint) => hint.code !== 'empty_selection');
  }, []);

  const toggleHygieneStrict = useCallback((enabled) => {
    const next = Boolean(enabled);
    setHygieneStrict(next);
    writeHygieneStrictMode(next);
  }, []);

  const openReview = useCallback((targetAgentId = null, explicitNodeIds = null, options = {}) => {
    const hasExplicit = Array.isArray(explicitNodeIds) && explicitNodeIds.length;
    const hasSelection = selectionRef.current.nodeIds.length > 0;
    const scope = options.scope
      || (hasExplicit || hasSelection ? 'selection' : 'whole');
    const items = buildReviewItems(scope, hasExplicit ? explicitNodeIds : null);
    const requested = agentMap.get(targetAgentId);
    const preferred = (
      requested && requested.isActive !== false ? requested : null
    ) || agents.find((agent) => agent.isActive !== false && agent.online)
      || agents.find((agent) => agent.isActive !== false);
    if (!items.length || !preferred) return;
    const hygiene = collectReviewHygiene(items);
    returnFocusRef.current = document.activeElement;
    setDeliveryState(null);
    setReview({
      deliveryRequestId: requestId('canvas-delivery'),
      instruction: '',
      items,
      scope,
      hygiene,
      hygieneStrict,
      hygieneBlocked: isHygieneBlockingHandoff(hygiene, { strict: hygieneStrict }),
      targetAgentId: preferred.id,
    });
  }, [agentMap, agents, buildReviewItems, collectReviewHygiene, hygieneStrict]);

  const changeReviewScope = useCallback((nextScope) => {
    setReview((current) => {
      if (!current) return current;
      const scope = nextScope === 'whole' ? 'whole' : 'selection';
      const items = buildReviewItems(scope);
      if (!items.length) return current;
      const hygiene = collectReviewHygiene(items);
      return {
        ...current,
        scope,
        items,
        hygiene,
        hygieneStrict,
        hygieneBlocked: isHygieneBlockingHandoff(hygiene, { strict: hygieneStrict }),
        deliveryRequestId: requestId('canvas-delivery'),
      };
    });
    setDeliveryState(null);
  }, [buildReviewItems, collectReviewHygiene, hygieneStrict]);

  const closePolish = useCallback(() => {
    setPolish(null);
  }, []);

  const openPolish = useCallback((options = {}) => {
    const hasSelection = selectionRef.current.nodeIds.length > 0;
    const scope = options.scope
      || (hasSelection ? 'selection' : 'whole');
    const items = buildReviewItems(scope);
    const preferred = agents.find((agent) => agent.isActive !== false && agent.online)
      || agents.find((agent) => agent.isActive !== false);
    if (!items.length || !preferred) {
      setFileMenuState({ status: 'polish_unavailable' });
      return;
    }
    setPolish({
      step: 'request',
      scope,
      items,
      targetAgentId: preferred.id,
      operatorNote: '',
      proposalText: '',
      proposal: null,
      preview: null,
      kind: null,
      busy: false,
      busyAction: null,
      requestStatus: null,
      applyStatus: null,
      error: null,
    });
  }, [agents, buildReviewItems]);

  const changePolishScope = useCallback((nextScope) => {
    setPolish((current) => {
      if (!current) return current;
      const scope = nextScope === 'whole' ? 'whole' : 'selection';
      const items = buildReviewItems(scope);
      if (!items.length) return { ...current, error: text.polishEmptyScope };
      return {
        ...current,
        scope,
        items,
        error: null,
      };
    });
  }, [buildReviewItems, text.polishEmptyScope]);

  const sendPolishRequest = useCallback(async () => {
    if (!polish || !documentRef.current) return;
    const agent = agentMap.get(polish.targetAgentId);
    if (!agent?.online) {
      setPolish((current) => (current ? {
        ...current,
        requestStatus: 'failed',
        error: text.agentUnavailable,
      } : current));
      return;
    }
    setPolish((current) => (current ? {
      ...current,
      busy: true,
      busyAction: 'send',
      error: null,
      requestStatus: null,
    } : current));
    try {
      const prepared = await prepareCanvasPolish(documentRef.current.id, {
        scope: polish.scope,
        instruction: polish.operatorNote,
        items: polish.items.map((item) => ({ node_id: item.id, mode: item.mode })),
        nodeIds: polish.items.map((item) => item.id),
      });
      const result = await sendCanvasSelection({
        agentId: polish.targetAgentId,
        canvasId: documentRef.current.id,
        expectedRevision: documentRef.current.revision,
        instruction: prepared.instruction,
        items: prepared.items,
        nodeIds: prepared.node_ids,
        scope: prepared.scope,
      });
      if (result.delivery?.status !== 'accepted' || !result.ok) {
        setPolish((current) => (current ? {
          ...current,
          busy: false,
          busyAction: null,
          requestStatus: 'failed',
          error: text.polishRequestFailed,
        } : current));
        return;
      }
      setPolish((current) => (current ? {
        ...current,
        busy: false,
        busyAction: null,
        requestStatus: 'sent',
        step: 'proposal',
        error: null,
      } : current));
    } catch (error) {
      setPolish((current) => (current ? {
        ...current,
        busy: false,
        busyAction: null,
        requestStatus: 'failed',
        error: error?.message || text.polishRequestFailed,
      } : current));
    }
  }, [agentMap, polish, text.agentUnavailable, text.polishRequestFailed]);

  const parsePolishReply = useCallback(async () => {
    if (!polish || !documentRef.current) return;
    setPolish((current) => (current ? {
      ...current,
      busy: true,
      busyAction: 'parse',
      error: null,
      applyStatus: null,
    } : current));
    try {
      const result = await parseCanvasPolish(documentRef.current.id, polish.proposalText);
      setPolish((current) => (current ? {
        ...current,
        busy: false,
        busyAction: null,
        kind: result.kind,
        proposal: result.proposal,
        preview: result.preview,
        error: null,
      } : current));
    } catch (error) {
      setPolish((current) => (current ? {
        ...current,
        busy: false,
        busyAction: null,
        kind: null,
        proposal: error?.body?.proposal || null,
        preview: error?.body?.preview || null,
        error: error?.message || text.polishParseFailed,
      } : current));
    }
  }, [polish, text.polishParseFailed]);

  const applyPolishProposal = useCallback(async () => {
    if (!polish?.proposal?.commands?.length || !documentRef.current) return;
    setPolish((current) => (current ? {
      ...current,
      busy: true,
      busyAction: 'apply',
      error: null,
    } : current));
    try {
      await waitForCanvasMutations(documentRef.current.id);
      const result = await applyCanvasPolish(documentRef.current.id, {
        expectedRevision: documentRef.current.revision,
        commands: polish.proposal.commands,
      });
      applyDocument(result.document, result.history);
      setSaveState('saved');
      setPolish((current) => (current ? {
        ...current,
        busy: false,
        busyAction: null,
        applyStatus: 'applied',
        error: null,
      } : current));
      setFileMenuState({
        status: 'polish_applied',
        title: result.document.title,
      });
    } catch (error) {
      setPolish((current) => (current ? {
        ...current,
        busy: false,
        busyAction: null,
        applyStatus: null,
        error: error?.code === 'canvas_revision_conflict'
          ? text.polishConflict
          : (error?.message || text.polishApplyFailed),
      } : current));
    }
  }, [applyDocument, polish, text.polishApplyFailed, text.polishConflict]);

  const pinPolishNaturalAdvice = useCallback(async () => {
    if (!polish?.proposal?.natural_language || !documentRef.current) return;
    setPolish((current) => (current ? {
      ...current,
      busy: true,
      busyAction: 'pin',
      error: null,
    } : current));
    try {
      await waitForCanvasMutations(documentRef.current.id);
      const result = await pinPolishAdvice(documentRef.current.id, {
        expectedRevision: documentRef.current.revision,
        naturalLanguage: polish.proposal.natural_language,
        summary: polish.proposal.summary || text.polishAdviceTitle,
        agentId: polish.targetAgentId,
      });
      applyDocument(result.document, result.history);
      setSaveState('saved');
      setPolish((current) => (current ? {
        ...current,
        busy: false,
        busyAction: null,
        applyStatus: 'pinned',
        error: null,
      } : current));
    } catch (error) {
      setPolish((current) => (current ? {
        ...current,
        busy: false,
        busyAction: null,
        error: error?.message || text.polishPinFailed,
      } : current));
    }
  }, [applyDocument, polish, text.polishAdviceTitle, text.polishPinFailed]);

  const confirmSend = useCallback(async () => {
    if (!review) return;
    const agent = agentMap.get(review.targetAgentId);
    const targetNode = documentRef.current?.nodes.find(
      (node) => node.type === 'agent' && node.data.agent_id === review.targetAgentId,
    );
    if (!agent?.online) {
      setDeliveryState('agent-unavailable');
      return;
    }
    const hygiene = collectReviewHygiene(review.items);
    if (isHygieneBlockingHandoff(hygiene, { strict: hygieneStrict })) {
      setDeliveryState('hygiene-blocked');
      setReview((current) => (current ? {
        ...current,
        hygiene,
        hygieneStrict,
        hygieneBlocked: true,
      } : current));
      return;
    }
    setDeliveryState('pending');
    try {
      const persistentInstruction = String(targetNode?.data.custom_instructions || '').trim();
      const oneTimeInstruction = String(review.instruction || '').trim();
      const instruction = [
        persistentInstruction
          ? `[PERSISTENT AGENT WORKFLOW INSTRUCTION]\n${persistentInstruction}\n[/PERSISTENT AGENT WORKFLOW INSTRUCTION]`
          : '',
        oneTimeInstruction,
      ].filter(Boolean).join('\n\n');
      const result = await sendCanvasSelection({
        agentId: review.targetAgentId,
        canvasId: documentRef.current.id,
        expectedRevision: documentRef.current.revision,
        instruction,
        items: review.items.map((item) => ({ node_id: item.id, mode: item.mode })),
        nodeIds: review.items.map((item) => item.id),
        scope: review.scope || 'selection',
        request_id: review.deliveryRequestId,
      });
      if (result.delivery?.status !== 'accepted' || !result.ok) {
        setDeliveryState(['pending', 'unknown'].includes(result.delivery?.status) ? 'unknown' : 'failed');
        return;
      }
      setDeliveryState('accepted');
      try {
        if (targetNode) {
          for (const sourceId of review.items.map((item) => item.id)) {
            if (sourceId === targetNode.id) continue;
            const existing = documentRef.current.edges.find(
              (edge) => edge.source === sourceId
                && edge.target === targetNode.id
                && edge.relation === 'sent_to',
            );
            if (existing) continue;
            const edge = {
              id: `edge-${createBrowserUuid()}`,
              source: sourceId,
              target: targetNode.id,
              relation: 'sent_to',
            };
            // Delivery feedback, not an automation route: sending this context
            // to an Agent must never re-point a HAL rule.
            await submitCommand({
              type: 'create_edge',
              payload: { edge, hal_route: false },
            }, {
              inverse: { type: 'delete_edges', payload: { edge_ids: [edge.id] } },
            });
          }
        }
      } catch {
        // Delivery is authoritative; a local relationship-save failure must not
        // invite the operator to send the same context a second time.
      }
    } catch (error) {
      const persistedStatus = error.body?.delivery?.status;
      if (error.code === 'canvas_agent_unavailable') {
        setDeliveryState('agent-unavailable');
      } else if (error.code === 'canvas_approval_required') {
        setDeliveryState('approval-blocked');
      } else if (error.code === 'canvas_context_too_large') {
        setDeliveryState('too-large');
      } else if (error.code === 'canvas_delivery_unknown' || ['pending', 'unknown'].includes(persistedStatus)) {
        setDeliveryState('unknown');
      } else {
        setDeliveryState('failed');
      }
    }
  }, [agentMap, collectReviewHygiene, hygieneStrict, review, submitCommand]);

  const canvasHygieneHints = useMemo(() => {
    if (!canvasDocument) return [];
    return collectCanvasHygiene(canvasDocument).filter((hint) => hint.code !== 'empty_selection');
  }, [canvasDocument]);

  const handleNodeChanges = useCallback((changes) => {
    setNodes((current) => applyNodeChanges(changes, current));
  }, []);

  const handleNodeClick = useCallback((_event, node) => {
    void node;
  }, []);

  const handleEdgeChanges = useCallback((changes) => {
    setEdges((current) => applyEdgeChanges(changes, current));
  }, []);

  const reportHalRouteFailure = useCallback((error) => {
    if (!error) return;
    const code = String(error.code || error.message || 'hal_route_failed');
    setHalRouteError({ code });
    // The Canvas keeps its previous state; make sure the badge does not keep
    // presenting a picture taken before the refused edit.
    void refreshHalWorkflow();
  }, [refreshHalWorkflow]);

  const handleConnect = useCallback((connection) => {
    if (!connection.source || !connection.target || connection.source === connection.target) return;
    const edge = {
      id: `edge-${createBrowserUuid()}`,
      source: connection.source,
      target: connection.target,
      relation: 'related',
    };
    setEdges((current) => addEdge(flowEdges([edge])[0], current));
    setHalRouteError('');
    submitCommand({ type: 'create_edge', payload: { edge } }, {
      inverse: { type: 'delete_edges', payload: { edge_ids: [edge.id] } },
    }).catch((error) => {
      // A refused save must not leave a line the server never stored.
      setEdges((current) => current.filter((item) => item.id !== edge.id));
      reportHalRouteFailure(error);
    });
  }, [reportHalRouteFailure, submitCommand]);

  const commitEdgeRelation = useCallback((edgeId, relation) => {
    const existing = documentRef.current?.edges.find((edge) => edge.id === edgeId);
    if (!existing || existing.relation === relation) return;
    setHalRouteError('');
    submitCommand({
      type: 'update_edge',
      payload: { edge_id: edgeId, relation },
    }, {
      inverse: {
        type: 'update_edge',
        payload: { edge_id: edgeId, relation: existing.relation },
      },
    }).catch((error) => {
      setEdges((current) => current.map((edge) => (
        edge.id === edgeId ? flowEdges([existing])[0] : edge
      )));
      reportHalRouteFailure(error);
    });
  }, [reportHalRouteFailure, submitCommand]);

  const handleDragStart = useCallback((_event, node) => {
    const current = reactFlow.getNodes();
    const moving = node.selected ? current.filter((candidate) => candidate.selected) : [node];
    dragStart.current = new Map(moving.map((candidate) => [candidate.id, {
      parentId: candidate.parentId || null,
      position: { ...candidate.position },
    }]));
  }, [reactFlow]);

  const handleDrag = useCallback((_event, node) => {
    if (node.type === 'group') {
      setDropTargetGroupId(null);
      return;
    }
    const currentNodes = reactFlow.getNodes();
    const target = findGroupDropTarget(
      currentNodes,
      node.id,
      [...dragStart.current.keys()].filter((id) => id !== node.id),
    );
    setDropTargetGroupId(target?.id || null);
  }, [reactFlow]);

  const handleDragStop = useCallback((_event, node) => {
    const currentNodes = reactFlow.getNodes();
    const movingIds = [...dragStart.current.keys()];
    const liveNode = currentNodes.find((candidate) => candidate.id === node.id) || node;
    const targetGroup = node.type === 'group'
      ? null
      : findGroupDropTarget(
        currentNodes,
        node.id,
        movingIds.filter((id) => id !== node.id),
      );
    const targetParentId = targetGroup?.id || null;
    const parentChanged = node.type !== 'group'
      && (liveNode.parentId || null) !== targetParentId;
    const positions = currentNodes
      .filter((candidate) => dragStart.current.has(candidate.id))
      .filter((candidate) => !(parentChanged && candidate.id === node.id))
      .filter((candidate) => {
        const before = dragStart.current.get(candidate.id);
        return before.position.x !== candidate.position.x
          || before.position.y !== candidate.position.y;
      })
      .map((candidate) => ({ id: candidate.id, position: candidate.position }));
    const movedIds = new Set(positions.map((position) => position.id));
    const previous = [...dragStart.current.entries()]
      .filter(([id]) => movedIds.has(id))
      .map(([id, before]) => ({ id, position: before.position }));
    const primaryBefore = dragStart.current.get(node.id);
    dragStart.current = new Map();
    setDropTargetGroupId(null);
    if (parentChanged && primaryBefore) {
      reparentCanvasNodes([node.id], targetParentId, {
        sourceNodes: currentNodes,
        inverseItems: [{
          node_id: node.id,
          parent_id: primaryBefore.parentId,
          position: primaryBefore.position,
        }],
      }).catch(() => undefined);
    }
    if (positions.length) {
      submitCommand({ type: 'move_nodes', payload: { positions } }, {
        inverse: { type: 'move_nodes', payload: { positions: previous } },
      }).catch(() => undefined);
    }
    if (node.type !== 'agent') {
      const draggedNode = reactFlow.getNode(node.id);
      const target = draggedNode
        ? reactFlow.getIntersectingNodes(draggedNode, false)
          .find((candidate) => candidate.type === 'agent')
        : null;
      if (target) openReview(target.data.agent_id, movingIds);
    }
  }, [openReview, reactFlow, reparentCanvasNodes, submitCommand]);

  const handleSelection = useCallback(({ nodes: selectedNodes, edges: selectedEdges }) => {
    const nodeIds = selectedNodes.map((node) => node.id);
    const edgeIds = selectedEdges.map((edge) => edge.id);
    const newlySelectedNodeIds = nodeIds.filter(
      (nodeId) => !selectionRef.current.nodeIds.includes(nodeId),
    );
    selectionRef.current = { nodeIds, edgeIds };
    setSelectedNodeIds(nodeIds);
    setSelectedEdgeIds(edgeIds);
  }, []);

  const syncSelectionFromFlow = useCallback(() => {
    handleSelection({
      nodes: reactFlow.getNodes().filter((node) => node.selected),
      edges: reactFlow.getEdges().filter((edge) => edge.selected),
    });
  }, [handleSelection, reactFlow]);

  const selectNodeFromList = useCallback((nodeId) => {
    selectionRef.current = { nodeIds: [nodeId], edgeIds: [] };
    setSelectedNodeIds([nodeId]);
    setSelectedEdgeIds([]);
    setNodes((current) => current.map((node) => ({ ...node, selected: node.id === nodeId })));
    setEdges((current) => current.map((edge) => ({ ...edge, selected: false })));
    reactFlow.fitView({ nodes: [{ id: nodeId }], padding: 0.35, duration: 0, maxZoom: 1.2 });
  }, [reactFlow]);

  const handleMoveEnd = useCallback((_event, viewport) => {
    const current = documentRef.current?.viewport;
    if (!current) return;
    const unchanged = Math.abs(current.x - viewport.x) < 0.01
      && Math.abs(current.y - viewport.y) < 0.01
      && Math.abs(current.zoom - viewport.zoom) < 0.001;
    if (!unchanged) {
      submitCommand({ type: 'set_viewport', payload: { viewport } }, {
        recordHistory: false,
        id: requestId('canvas-viewport'),
      }).catch(() => undefined);
    }
  }, [submitCommand]);

  const handleKeyDown = useCallback((event) => {
    if (event.target.closest?.('[role="dialog"]')) return;
    if (isEditableTarget(event.target)) return;
    if (event.key === 'Escape' && panelMode) {
      event.preventDefault();
      const returnTarget = ['checks', 'proposals', 'source'].includes(panelMode)
        ? checksButtonRef.current
        : canvasSurfaceRef.current;
      setPanelMode(null);
      globalThis.queueMicrotask(() => returnTarget?.focus({ preventScroll: true }));
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo(); else undo();
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      deleteSelection();
    }
  }, [deleteSelection, panelMode, redo, undo]);

  const selectedNode = nodes.find((node) => selectedNodeIds.length === 1 && node.id === selectedNodeIds[0]);
  const selectedEdge = canvasDocument?.edges.find((edge) => (
    selectedNodeIds.length === 0 && selectedEdgeIds.length === 1 && edge.id === selectedEdgeIds[0]
  ));
  const agentNodes = canvasDocument?.nodes.filter((node) => node.type === 'agent') || [];
  const groupNodes = canvasDocument?.nodes.filter((node) => node.type === 'group') || [];
  const selectedContent = canvasDocument
    ? contentNodes(canvasDocument.nodes.filter((node) => selectedNodeIds.includes(node.id)))
    : [];
  const selectedPanelNodes = canvasDocument?.nodes.filter(
    (node) => selectedNodeIds.includes(node.id),
  ) || [];
  const selectedPanelEdges = canvasDocument?.edges.filter(
    (edge) => selectedEdgeIds.includes(edge.id),
  ) || [];
  const selectionIdentity = [
    ...selectedNodeIds.map((id) => `n:${id}`),
    ...selectedEdgeIds.map((id) => `e:${id}`),
  ].sort().join('|');
  const selectionCount = selectedNodeIds.length + selectedEdgeIds.length;
  useEffect(() => {
    setPanelMode((current) => {
      if (!selectionCount) {
        return ['checks', 'proposals', 'source'].includes(current) ? current : null;
      }
      if (['proposals', 'source'].includes(current)) return current;
      return selectionCount === 1 ? 'inspector' : 'selection';
    });
  }, [selectionCount, selectionIdentity]);
  const inspectorPanelOpen = panelMode === 'inspector' && Boolean(selectedNode || selectedEdge);
  const selectionPanelOpen = panelMode === 'selection' && selectionCount > 1;
  const checksPanelOpen = panelMode === 'checks';
  const proposalsPanelOpen = panelMode === 'proposals';
  const sourcePanelOpen = panelMode === 'source';
  const sidePanelOpen = inspectorPanelOpen
    || selectionPanelOpen
    || checksPanelOpen
    || proposalsPanelOpen
    || sourcePanelOpen;
  const closeSidePanel = () => {
    const returnTarget = checksPanelOpen || proposalsPanelOpen || sourcePanelOpen
      ? checksButtonRef.current
      : canvasSurfaceRef.current;
    setPanelMode(null);
    globalThis.queueMicrotask(() => returnTarget?.focus({ preventScroll: true }));
  };
  const selectedAgentLive = review ? agentMap.get(review.targetAgentId) : null;
  const nodeMenuNode = nodeMenu
    ? canvasDocument.nodes.find((node) => node.id === nodeMenu.nodeId)
    : null;
  const nodeMenuGroupOptions = nodeMenuNode
    ? groupNodes
      .filter((groupNode) => (
        groupNode.id !== nodeMenuNode.id && groupNode.id !== nodeMenuNode.parentId
      ))
      .map((groupNode) => ({
        id: groupNode.id,
        label: groupNode.data.title || groupNode.id,
      }))
    : [];
  const agentTargets = agents.filter((agent) => agent.isActive !== false).map((agent) => {
    const node = agentNodes.find((candidate) => candidate.data.agent_id === agent.id);
    return {
      id: agent.id,
      label: agent.displayName || agent.name || node?.data.display_name || agent.id,
      nodeId: node?.id || null,
      online: Boolean(agent.online),
    };
  }).sort((left, right) => Number(right.online) - Number(left.online));
  if (loading) {
    return <main className="canvas-layout canvas-state" aria-live="polite">{text.loading}</main>;
  }

  if (loadError || !canvasDocument) {
    return (
      <main className="canvas-layout canvas-state" role="alert">
        <strong>{text.error}</strong>
        <button type="button" onClick={refresh}>{text.retry}</button>
      </main>
    );
  }

  const halUnverifiedKey = `hal:${activeCanvasId}:${halWorkflow.status}`;
  return (
    <main className="canvas-layout" onKeyDown={handleKeyDown}>
      <CanvasToolbar
        activeCanvasId={activeCanvasId}
        blueboxOrigin={canvasDocument?.bluebox_origin || null}
        canClearCanvas={Boolean(canvasDocument?.nodes?.length)}
        canvasTitle={canvasDocument?.title}
        checksButtonRef={checksButtonRef}
        checksOpen={checksPanelOpen}
        copyState={copyState}
        fileMenuState={fileMenuState}
        interactionMode={interactionMode}
        onAddGroup={() => createNode('group', { title: text.addGroup, text: '' })}
        onAddNote={() => createNode('note', { title: text.addNote, text: '' })}
        onClearCanvas={openClearCanvas}
        onDelete={deleteSelection}
        onDuplicateCanvas={duplicateCurrentCanvas}
        onConvertGeneric={() => convertIntentPackage('generic')}
        onConvertNagare={() => convertIntentPackage('nagare', { copyClipboard: true })}
        onConvertSuperloop={() => convertIntentPackage('superloop', { copyClipboard: true })}
        onCompileWorkflow={compileExecutableWorkflow}
        onDryRunWorkflow={() => startExecutableWorkflow('deterministic')}
        onRunWorkflow={() => startExecutableWorkflow('live')}
        onExportProtected={exportProtectedWorkflow}
        onExportPublic={exportPublicWorkflow}
        onExportBlueboxProtected={() => openBlueboxExportDialog('protected')}
        onExportBlueboxPublic={() => openBlueboxExportDialog('public_json')}
        onExportWorkflowPackage={exportExecutableWorkflowPackage}
        onFit={() => reactFlow.fitView({ padding: 0.2, duration: 0 })}
        onImportPublic={importPublicWorkflow}
        onImportBluebox={importBlueboxFile}
        onImportWorkflowPackage={importExecutableWorkflowPackage}
        onNewCanvas={createNewCanvas}
        onNewFromTemplate={createFromTemplate}
        onOpenCanvas={openCanvasById}
        onOpenEnterprise={openEnterpriseDialog}
        onOpenAgentAccess={openGrantDialog}
        onInteractionModeChange={setInteractionMode}
        canGiveToAgent={Boolean(canvasDocument?.nodes?.length) && Boolean(agentTargets.length)}
        canPolish={Boolean(canvasDocument?.nodes?.length) && Boolean(agentTargets.length)}
        hygieneCount={canvasHygieneHints.length}
        onGiveToAgent={() => openReview(null, null, {
          scope: selectedContent.length ? 'selection' : 'whole',
        })}
        onOpenPolish={() => openPolish({
          scope: selectedContent.length ? 'selection' : 'whole',
        })}
        onToggleChecks={() => setPanelMode((current) => (
          current === 'checks' ? null : 'checks'
        ))}
        onToggleProposals={() => setPanelMode((current) => (
          current === 'proposals' ? null : 'proposals'
        ))}
        onToggleSource={() => setPanelMode((current) => (
          current === 'source' ? null : 'source'
        ))}
        onRedo={redo}
        onRefresh={reloadCanvas}
        onRenameCanvas={openRenameCanvas}
        onSaveCopy={saveConflictCopy}
        onTidyLayout={tidyLayout}
        onToggleList={() => setShowList((visible) => !visible)}
        onToggleShelf={() => setShowShelf((visible) => !visible)}
        onUndo={undo}
        redoAvailable={Boolean(canvasHistory.redo_available)}
        saveState={draftConflictRef.current ? 'conflict' : saveState}
        selectionAvailable={Boolean(selectedNodeIds.length || selectedEdgeIds.length)}
        showList={showList}
        showShelf={showShelf}
        proposalCount={agentProposals.proposals.filter((proposal) => (
          ['ready', 'conflicted'].includes(proposal.status)
        )).length}
        proposalsOpen={proposalsPanelOpen}
        sourceOpen={sourcePanelOpen}
        sourceStatus={canvasSource.binding?.source
          ? canvasSource.binding.sync_state
          : null}
        switcherBusy={switcherBusy || loading}
        text={text}
        tidyAvailable={Boolean(canvasDocument?.nodes?.some((node) => !node.parentId))}
        undoAvailable={Boolean(canvasHistory.undo_available)}
        workflowPackageAvailable={Boolean(
          workflowRun?.package_sha256 || fileMenuState?.packageSha256,
        )}
      />
      <div className="canvas-notice-stack">
        <CanvasNotice kind="status" noticeKey="halActivationFailed" noticeToken={halActivationFailed} dismissLabel={text.close} onDismiss={() => setHalActivationFailed(false)}>
      {halActivationFailed ? (
        <div className="canvas-notice" role="status">{text.halCanvasActivationUnconfirmed}</div>
      ) : null}
        </CanvasNotice>
        <CanvasNotice kind="status" noticeKey={halUnverifiedKey} dismissLabel={text.close} onDismiss={() => dismissNotice(halUnverifiedKey)}>
      {activeCanvasHasHal && halWorkflow.status !== 'ready' && !dismissedNotices.has(halUnverifiedKey) ? (
        <div className="canvas-notice" role="status" data-testid="hal-workflow-unverified">
          <span>{text.halWorkflowUnverified}</span>
          <button type="button" onClick={() => void refreshHalWorkflow()}>
            {text.halRefreshWorkflow}
          </button>
        </div>
      ) : null}
        </CanvasNotice>
        <CanvasNotice kind="alert" noticeKey="ruleDeleteError" dismissLabel={text.close} onDismiss={() => setRuleDeleteError('')}>
      {ruleDeleteError ? (
        <div className="canvas-notice" role="alert">
          {formatCanvasText(text.halDeleteRuleFailed, { reason: ruleDeleteError })}
        </div>
      ) : null}
        </CanvasNotice>
        <CanvasNotice kind="alert" noticeKey="halRouteError" dismissLabel={text.close} onDismiss={() => setHalRouteError('')}>
      {halRouteError ? (
        <div className="canvas-notice" role="alert" data-testid="hal-route-error">
          {HAL_ROUTE_FAILURE_LABEL_KEY[halRouteError.code]
            ? text[HAL_ROUTE_FAILURE_LABEL_KEY[halRouteError.code]]
            : formatCanvasText(text.halRouteFailed, { reason: halRouteError.code })}
        </div>
      ) : null}
        </CanvasNotice>
        <CanvasNotice kind="status" noticeKey="halRouteNotice" noticeToken={halRouteNotice} dismissLabel={text.close} onDismiss={() => setHalRouteNotice('')}>
      {halRouteNotice ? (
        <div className="canvas-notice" role="status" data-testid="hal-route-notice">
          {text[HAL_ROUTE_NOTICE_LABEL_KEY[halRouteNotice]]}
        </div>
      ) : null}
        </CanvasNotice>
        <CanvasNotice kind={canvasNoticeKind(fileMenuState?.status)} noticeKey={fileMenuState?.status} noticeToken={fileMenuState} dismissLabel={text.close} onDismiss={() => setFileMenuState(null)}>
      {fileMenuState?.status === 'switched' ? (
        <div className="canvas-notice" role="status">
          {formatCanvasText(text.canvasSwitcherOpened, { title: fileMenuState.title })}
        </div>
      ) : fileMenuState?.status === 'switch_failed' ? (
        <div className="canvas-notice" role="alert">{text.canvasSwitcherOpenFailed}</div>
      ) : fileMenuState?.status === 'reload_failed' ? (
        <div className="canvas-notice" role="alert">{text.reloadFailed}</div>
      ) : fileMenuState?.status === 'polish_applied' ? (
        <div className="canvas-notice" role="status">{text.polishApplied}</div>
      ) : fileMenuState?.status === 'polish_unavailable' ? (
        <div className="canvas-notice" role="alert">{text.polishUnavailable}</div>
      ) : fileMenuState?.status === 'converted' ? (
        <div className="canvas-notice" role="status">
          {formatCanvasText(text.convertSucceeded, {
            filename: fileMenuState.filename,
            target: fileMenuState.target || 'generic',
          })}
          {fileMenuState.clipboard ? ` ${text.convertClipboardHint}` : ''}
        </div>
      ) : fileMenuState?.status === 'convert_failed' ? (
        <div className="canvas-notice" role="alert">
          <div>{fileMenuErrorText(text, fileMenuState.errorCode, { fallbackKey: 'convertFailed' })}</div>
          {fileMenuErrorDetail(fileMenuState.errorCode, fileMenuState.errorStatus) ? (
            <small className="canvas-notice-detail">
              {fileMenuErrorDetail(fileMenuState.errorCode, fileMenuState.errorStatus)}
            </small>
          ) : null}
        </div>
      ) : fileMenuState?.status === 'compiled' ? (
        <div className="canvas-status-banner success" role="status">
          {formatCanvasText(text.compileWorkflowSucceeded, {
            hash: fileMenuState.packageSha256?.slice(0, 12) || '',
          })}
        </div>
      ) : fileMenuState?.status === 'compile_failed' ? (
        <div className="canvas-status-banner error" role="alert">
          <div>{text.compileWorkflowFailed}</div>
          {fileMenuState.errorCode ? <small>{fileMenuState.errorCode}</small> : null}
        </div>
      ) : fileMenuState?.status === 'run_submitted' ? (
        <div className="canvas-status-banner success" role="status">
          {formatCanvasText(text.workflowRunSubmitted, {
            run: fileMenuState.runId?.slice(0, 15) || '',
          })}
        </div>
      ) : fileMenuState?.status === 'run_failed' ? (
        <div className="canvas-status-banner error" role="alert">
          <div>{text.workflowRunFailed}</div>
          {fileMenuState.errorCode ? <small>{fileMenuState.errorCode}</small> : null}
        </div>
      ) : fileMenuState?.status === 'workflow_package_exported' ? (
        <div className="canvas-status-banner success" role="status">
          {formatCanvasText(text.exportWorkflowPackageSucceeded, {
            filename: fileMenuState.filename,
          })}
        </div>
      ) : fileMenuState?.status === 'workflow_package_export_failed' ? (
        <div className="canvas-status-banner error" role="alert">
          <div>{text.exportWorkflowPackageFailed}</div>
          {fileMenuState.errorCode ? <small>{fileMenuState.errorCode}</small> : null}
        </div>
      ) : fileMenuState?.status === 'workflow_package_imported' ? (
        <div className="canvas-status-banner success" role="status">
          {formatCanvasText(text.importWorkflowPackageSucceeded, {
            filename: fileMenuState.filename,
            hash: fileMenuState.packageSha256?.slice(0, 12) || '',
          })}
        </div>
      ) : fileMenuState?.status === 'workflow_package_import_failed' ? (
        <div className="canvas-status-banner error" role="alert">
          <div>{text.importWorkflowPackageFailed}</div>
          {fileMenuState.errorCode ? <small>{fileMenuState.errorCode}</small> : null}
        </div>
      ) : fileMenuState?.status === 'created_from_template' ? (
        <div className="canvas-notice" role="status">
          {formatCanvasText(text.templateCreated, { title: fileMenuState.title })}
        </div>
      ) : fileMenuState?.status === 'template_failed' ? (
        <div className="canvas-notice" role="alert">{text.templateCreateFailed}</div>
      ) : null}
        </CanvasNotice>
        <CanvasNotice kind="status" noticeKey="recovered" noticeToken={recovered} dismissLabel={text.close} onDismiss={() => setRecovered(false)}>
      {recovered ? <div className="canvas-notice" role="status">{text.recovered}</div> : null}
        </CanvasNotice>
        <CanvasNotice kind={copyState?.status === 'failed' ? 'alert' : 'status'} noticeKey={copyState?.status} noticeToken={copyState} dismissLabel={text.close} onDismiss={() => setCopyState(null)}>
      {copyState?.status === 'saved' ? (
        <div className="canvas-notice" role="status">{formatCanvasText(text.copySaved, { id: copyState.id })}</div>
      ) : copyState?.status === 'failed' ? (
        <div className="canvas-notice" role="alert">{text.copyFailed}</div>
      ) : null}
        </CanvasNotice>
        <CanvasNotice kind={canvasNoticeKind(fileMenuState?.status)} noticeKey={fileMenuState?.status} noticeToken={fileMenuState} dismissLabel={text.close} onDismiss={() => setFileMenuState(null)}>
      {fileMenuState?.status === 'bluebox_exported' ? (
        <div className="canvas-notice is-success" role="status">
          {formatCanvasText(text.blueboxExported, { filename: fileMenuState.filename })}
          {fileMenuState.protected ? ` ${text.protectedBadge}` : ''}
        </div>
      ) : fileMenuState?.status === 'bluebox_export_canceled' ? (
        <div className="canvas-notice" role="status">{text.blueboxExportCanceled}</div>
      ) : fileMenuState?.status === 'bluebox_export_saved_only' ? (
        <div className="canvas-notice" role="alert">{text.blueboxExportSavedOnly}</div>
      ) : fileMenuState?.status === 'bluebox_export_failed' ? (
        <div className="canvas-notice" role="alert">{text.blueboxExportFailed}</div>
      ) : fileMenuState?.status === 'bluebox_imported' ? (
        <div className="canvas-notice is-success" role="status">
          {formatCanvasText(text.blueboxImportSucceeded, { name: fileMenuState.name })}
          {fileMenuState.warningCount > 0
            ? ` ${formatCanvasText(text.importWarnings, { count: fileMenuState.warningCount })}`
            : ''}
        </div>
      ) : fileMenuState?.status === 'bluebox_import_failed' ? (
        <div className="canvas-notice" role="alert">
          <div>{text.blueboxImportFailed}</div>
          {fileMenuState.errorCode ? <small>{fileMenuState.errorCode}</small> : null}
        </div>
      ) : fileMenuState?.status === 'exported' || fileMenuState?.status === 'exported_protected' ? (
        <div className="canvas-notice" role="status">
          {formatCanvasText(
            fileMenuState.protected ? text.exportProtectedSucceeded : text.exportSucceeded,
            { filename: fileMenuState.filename },
          )}
          {fileMenuState.protected ? ` ${text.protectedBadge}` : ''}
          {fileMenuState.hasEnterpriseWrap ? ` · enterprise` : ''}
        </div>
      ) : fileMenuState?.status === 'export_failed' ? (
        <div className="canvas-notice" role="alert">
          <div>{fileMenuErrorText(text, fileMenuState.errorCode, { fallbackKey: 'exportFailed' })}</div>
          {fileMenuErrorDetail(fileMenuState.errorCode, fileMenuState.errorStatus) ? (
            <small className="canvas-notice-detail">
              {fileMenuErrorDetail(fileMenuState.errorCode, fileMenuState.errorStatus)}
            </small>
          ) : null}
        </div>
      ) : fileMenuState?.status === 'imported' ? (
        <div className="canvas-notice is-success" role="status">
          {formatCanvasText(
            fileMenuState.mode === 'replace' ? text.importReplacedSucceeded : text.importSucceeded,
            { title: fileMenuState.title },
          )}
          {fileMenuState.warningCount > 0
            ? ` ${formatCanvasText(text.importWarnings, { count: fileMenuState.warningCount })}`
            : ''}
        </div>
      ) : fileMenuState?.status === 'import_conflict' ? (
        <div className="canvas-notice" role="alert">{text.importConflict}</div>
      ) : fileMenuState?.status === 'import_failed' ? (
        <div className="canvas-notice" role="alert">
          <div>
            {fileMenuState.removedRules
              ? formatCanvasText(text.importHalRemovalPartial, { count: fileMenuState.removedRules })
              : fileMenuErrorText(text, fileMenuState.errorCode, { fallbackKey: 'importFailed' })}
          </div>
          {fileMenuErrorDetail(fileMenuState.errorCode, fileMenuState.errorStatus) ? (
            <small className="canvas-notice-detail">
              {fileMenuErrorDetail(fileMenuState.errorCode, fileMenuState.errorStatus)}
            </small>
          ) : null}
        </div>
      ) : fileMenuState?.status === 'enterprise_enrolled' ? (
        <div className="canvas-notice is-success" role="status">
          {formatCanvasText(text.enterpriseEnrollSucceeded, { org: fileMenuState.orgId })}
        </div>
      ) : fileMenuState?.status === 'enterprise_unenrolled' ? (
        <div className="canvas-notice" role="status">{text.enterpriseUnenrollSucceeded}</div>
      ) : fileMenuState?.status === 'enterprise_failed' ? (
        <div className="canvas-notice" role="alert">{text.enterpriseEnrollFailed}</div>
      ) : fileMenuState?.status === 'bind_device_succeeded' ? (
        <div className="canvas-notice is-success" role="status">{text.bindDeviceSucceeded}</div>
      ) : fileMenuState?.status === 'transfer_succeeded' ? (
        <div className="canvas-notice is-success" role="status">{text.transferSucceeded}</div>
      ) : fileMenuState?.status === 'rewrap_failed' ? (
        <div className="canvas-notice" role="alert">{text.rewrapFailed}</div>
      ) : fileMenuState?.status === 'renamed' ? (
        <div className="canvas-notice is-success" role="status">
          {formatCanvasText(text.renameCanvasSucceeded, { title: fileMenuState.title })}
        </div>
      ) : fileMenuState?.status === 'rename_failed' ? (
        <div className="canvas-notice" role="alert">{text.renameCanvasFailed}</div>
      ) : fileMenuState?.status === 'created' ? (
        <div className="canvas-notice is-success" role="status">
          {formatCanvasText(text.newCanvasSucceeded, { title: fileMenuState.title })}
        </div>
      ) : fileMenuState?.status === 'create_failed' ? (
        <div className="canvas-notice" role="alert">{text.newCanvasFailed}</div>
      ) : fileMenuState?.status === 'duplicated' ? (
        <div className="canvas-notice is-success" role="status">
          {formatCanvasText(text.duplicateCanvasSucceeded, { title: fileMenuState.title })}
        </div>
      ) : fileMenuState?.status === 'duplicate_failed' ? (
        <div className="canvas-notice" role="alert">{text.duplicateCanvasFailed}</div>
      ) : fileMenuState?.status === 'cleared' ? (
        <div className="canvas-notice is-success" role="status">{text.clearCanvasSucceeded}</div>
      ) : fileMenuState?.status === 'clear_failed' ? (
        <div className="canvas-notice" role="alert">
          {fileMenuState.removedRules
            ? formatCanvasText(text.clearCanvasPartial, { count: fileMenuState.removedRules })
            : text.clearCanvasFailed}
        </div>
      ) : fileMenuState?.status === 'clear_empty' ? (
        <div className="canvas-notice" role="status">{text.clearCanvasEmpty}</div>
      ) : fileMenuState?.status === 'tidied' ? (
        <div className="canvas-notice is-success" role="status">{text.tidyLayoutSucceeded}</div>
      ) : fileMenuState?.status === 'tidy_unchanged' ? (
        <div className="canvas-notice" role="status">{text.tidyLayoutUnchanged}</div>
      ) : fileMenuState?.status === 'tidy_failed' ? (
        <div className="canvas-notice" role="alert">{text.tidyLayoutFailed}</div>
      ) : null}
        </CanvasNotice>
      </div>
      {workflowRun ? (
        <section className={`canvas-workflow-run is-${workflowRun.status}`} aria-live="polite">
          <div>
            <strong>{text.workflowRunHeading}</strong>
            <span>{text[`workflowStatus_${workflowRun.status}`] || workflowRun.status}</span>
            <code>{workflowRun.run_id?.slice(0, 15)}</code>
            {workflowRun.artifacts?.length ? (
              <span>{formatCanvasText(text.workflowRunArtifacts, { count: workflowRun.artifacts.length })}</span>
            ) : null}
          </div>
          <div className="canvas-workflow-run-actions">
            {workflowRun.approvals?.filter((approval) => approval.status === 'pending').map((approval) => (
              <span className="canvas-workflow-approval" key={approval.approval_id}>
                <span>{approval.question}</span>
                <button
                  type="button"
                  data-ui-variant="primary"
                  onClick={() => void decideExecutableWorkflowApproval(approval.approval_id, 'approve')}
                >
                  {text.workflowApprove}
                </button>
                <button
                  type="button"
                  data-ui-variant="danger"
                  onClick={() => void decideExecutableWorkflowApproval(approval.approval_id, 'reject')}
                >
                  {text.workflowReject}
                </button>
              </span>
            ))}
            {['running', 'launching'].includes(workflowRun.status) ? (
              <button type="button" onClick={() => void controlExecutableWorkflow('pause')}>
                {text.workflowPause}
              </button>
            ) : null}
            {workflowRun.status === 'paused'
              && !workflowRun.approvals?.some((approval) => approval.status === 'pending') ? (
              <button type="button" onClick={() => void controlExecutableWorkflow('resume')}>
                {text.workflowResume}
              </button>
            ) : null}
            {!['completed', 'failed', 'aborted'].includes(workflowRun.status) ? (
              <button type="button" data-ui-variant="danger" onClick={() => void controlExecutableWorkflow('stop')}>
                {text.workflowStop}
              </button>
            ) : null}
          </div>
          {workflowRun.projectionError ? <small role="alert">{workflowRun.projectionError}</small> : null}
        </section>
      ) : null}

      {lastProtectedContainer ? (
        <div className="canvas-notice" role="region" aria-label={text.protectedBadge}>
          <button type="button" data-ui-variant="quiet" onClick={bindProtectedToDevice}>
            {text.bindDeviceAction}
          </button>
          <button type="button" data-ui-variant="quiet" onClick={createTransferPackage}>
            {text.transferPackageAction}
          </button>
        </div>
      ) : null}

      <CanvasImportDialog
        dialogRef={importDialogRef}
        onCancel={closeImportPreview}
        onConfirm={confirmImportWorkflow}
        onModeChange={updateImportMode}
        onTitleChange={updateImportTitle}
        preview={importPreview}
        text={text}
      />
      <CanvasBlueboxImportDialog
        dialogRef={blueboxImportDialogRef}
        onCancel={() => {
          setBlueboxImportPreview(null);
          setFileMenuState(null);
        }}
        onConfirm={confirmBlueboxImport}
        onModeChange={(mode) => setBlueboxImportPreview((value) => (
          value ? { ...value, mode } : value
        ))}
        onTitleChange={(title) => setBlueboxImportPreview((value) => (
          value ? { ...value, title } : value
        ))}
        preview={blueboxImportPreview}
        text={text}
      />
      {recoveryDialog ? (
        <CanvasRecoveryDialog
          dialogRef={recoveryDialogRef}
          mode={recoveryDialog.mode}
          busy={Boolean(recoveryDialog.busy)}
          recoveryKey={recoveryDialog.recoveryKey}
          recoveryHint={recoveryDialog.recoveryHint}
          onCancel={closeRecoveryDialog}
          onChange={(value) => setRecoveryDialog((current) => (
            current ? { ...current, recoveryKey: value } : current
          ))}
          onConfirm={recoveryDialog.mode === 'export' ? closeRecoveryDialog : submitRecoveryImport}
          text={text}
        />
      ) : null}
      {enterpriseDialog ? (
        <CanvasEnterpriseDialog
          dialogRef={enterpriseDialogRef}
          enterprise={enterpriseDialog.enterprise}
          form={enterpriseDialog.form}
          busy={Boolean(enterpriseDialog.busy)}
          onCancel={() => setEnterpriseDialog(null)}
          onChange={(patch) => setEnterpriseDialog((current) => (
            current ? { ...current, form: { ...current.form, ...patch } } : current
          ))}
          onEnroll={submitEnterpriseEnroll}
          onUnenroll={submitEnterpriseUnenroll}
          text={text}
        />
      ) : null}
      {canvasActionDialog?.type === 'clear' ? (
        <CanvasConfirmDialog
          dialogRef={canvasActionDialogRef}
          busy={Boolean(canvasActionDialog.busy)}
          danger
          title={text.clearCanvasTitle}
          description={text.clearCanvasDescription}
          confirmLabel={text.clearCanvasConfirm}
          onCancel={() => setCanvasActionDialog(null)}
          onConfirm={confirmClearCanvas}
          text={text}
        />
      ) : null}
      {canvasActionDialog?.type === 'rename' ? (
        <div className="canvas-dialog-backdrop" role="presentation">
          <section
            ref={canvasActionDialogRef}
            className="canvas-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={text.renameCanvasTitle}
            tabIndex={-1}
          >
            <header>
              <strong>{text.renameCanvasTitle}</strong>
              <button
                type="button"
                data-ui-variant="quiet"
                onClick={() => setCanvasActionDialog(null)}
                disabled={Boolean(canvasActionDialog.busy)}
              >
                {text.close}
              </button>
            </header>
            <label>
              <span>{text.renameCanvasLabel}</span>
              <input
                className="nodrag nopan nowheel"
                type="text"
                maxLength={240}
                value={renameDraft}
                disabled={Boolean(canvasActionDialog.busy)}
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void confirmRenameCanvas();
                  }
                }}
              />
            </label>
            <footer>
              <button
                type="button"
                data-ui-variant="quiet"
                onClick={() => setCanvasActionDialog(null)}
                disabled={Boolean(canvasActionDialog.busy)}
              >
                {text.cancel}
              </button>
              <button
                type="button"
                data-ui-variant="primary"
                disabled={Boolean(canvasActionDialog.busy) || !String(renameDraft || '').trim()}
                onClick={() => void confirmRenameCanvas()}
              >
                {text.renameCanvasConfirm}
              </button>
            </footer>
          </section>
        </div>
      ) : null}

      {agentActivity.createdCanvas
        && agentActivity.createdCanvas.canvasId !== canvasDocument.id ? (
          <div className="canvas-notice is-success canvas-agent-created-notice" role="status">
            <span>{text.agentCanvasCreated}</span>
            <button
              type="button"
              onClick={() => {
                const canvasId = agentActivity.createdCanvas.canvasId;
                agentActivity.dismissCreatedCanvas();
                void openCanvasById(canvasId);
              }}
            >
              {text.agentCanvasOpen}
            </button>
            <button
              type="button"
              data-ui-variant="quiet"
              aria-label={text.close}
              onClick={agentActivity.dismissCreatedCanvas}
            >
              <CanvasIcon name="close" />
            </button>
          </div>
        ) : null}

      <div
        className={`canvas-workspace${showShelf ? ' shelf-open' : ''}${sidePanelOpen ? ' inspector-open' : ''}`}
        style={{ '--canvas-side-panel-width': `${sidePanelResize.width}px` }}
      >
        <HeaLegacyBadge canvasId={canvasDocument.id} text={text} />
        {showShelf ? (
          <CanvasNodeShelf
            agents={agents}
            onAddAgent={addAgentNode}
            onCreateNode={createNode}
            text={text}
          />
        ) : null}

        <section
          ref={canvasSurfaceRef}
          className={`canvas-surface ${interactionMode}-mode`}
          aria-label={text.canvasA11y}
          tabIndex={-1}
        >
          <ReactFlow
            nodes={renderedNodes}
            edges={renderedEdges}
            nodeTypes={NODE_TYPES}
            defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
            colorMode={canvasColorModeForTheme(theme)}
            onNodesChange={handleNodeChanges}
            onEdgesChange={handleEdgeChanges}
            onConnect={handleConnect}
            onNodeClick={handleNodeClick}
            onNodeDragStart={handleDragStart}
            onNodeDrag={handleDrag}
            onNodeDragStop={handleDragStop}
            onNodeContextMenu={openNodeMenu}
            onPaneClick={closeNodeMenu}
            onSelectionChange={handleSelection}
            onSelectionEnd={syncSelectionFromFlow}
            onMoveStart={closeNodeMenu}
            onMoveEnd={handleMoveEnd}
            panOnDrag={interactionMode === 'pan'}
            selectionOnDrag={interactionMode === 'select'}
            selectionMode={SelectionMode.Partial}
            selectionKeyCode={null}
            nodesDraggable={interactionMode === 'pan'}
            nodesConnectable={interactionMode === 'pan'}
            deleteKeyCode={null}
            nodesFocusable
            edgesFocusable
            disableKeyboardA11y={false}
            minZoom={0.2}
            maxZoom={2}
            ariaLabelConfig={{
              'node.a11yDescription.default': text.nodeA11y,
              'edge.a11yDescription.default': text.edgeA11y,
            }}
          />
          {!nodes.length ? (
            <div className="canvas-empty">
              <strong>{text.emptyTitle}</strong>
              <p>{text.emptyBody}</p>
            </div>
          ) : null}
        </section>

        {inspectorPanelOpen ? (
          <CanvasInspector
            agentMap={agentMap}
            canvasEdges={canvasDocument?.edges || []}
            canvasId={canvasDocument?.id || activeCanvasId || CANVAS_DEFAULT_ID}
            canvasNodes={canvasDocument?.nodes || []}
            connectionId={connectionId}
            edgeRelations={CANVAS_EDGE_RELATIONS}
            hygieneStrict={hygieneStrict}
            onApprovalAction={runApprovalAction}
            onClose={closeSidePanel}
            onCommitEdgeRelation={commitEdgeRelation}
            onCommitNodeData={commitNodeData}
            onRefreshWorkflow={refreshWorkflowForInspector}
            halWorkflowRevision={halWorkflowRevision}
            onPackageBluebox={(groupId) => openBlueboxDialog(groupId, 'package')}
            onSaveBlueboxVersion={(groupId) => openBlueboxDialog(groupId, 'version')}
            onSelectNode={selectNodeFromList}
            onUpdateNodeDraft={updateNodeDraft}
            resize={sidePanelResize}
            selectedEdge={selectedEdge}
            selectedNode={selectedNode}
            text={text}
          />
        ) : null}
        {selectionPanelOpen ? (
          <CanvasSelectionPanel
            onClose={closeSidePanel}
            onSelectNode={selectNodeFromList}
            resize={sidePanelResize}
            selectedEdges={selectedPanelEdges}
            selectedNodes={selectedPanelNodes}
            text={text}
          />
        ) : null}
        {checksPanelOpen ? (
          <CanvasChecksPanel
            hints={canvasHygieneHints}
            hygieneStrict={hygieneStrict}
            onClose={closeSidePanel}
            onToggleHygieneStrict={toggleHygieneStrict}
            resize={sidePanelResize}
            text={text}
          />
        ) : null}
        {proposalsPanelOpen ? (
          <CanvasProposalReview
            action={agentProposals.action}
            currentRevision={canvasDocument.revision}
            detail={agentProposals.detail}
            error={agentProposals.error}
            locale={language}
            onApply={agentProposals.apply}
            onClose={closeSidePanel}
            onDiscard={agentProposals.discard}
            onPreview={setProposalPreview}
            onRebase={agentProposals.rebase}
            onSelect={agentProposals.select}
            proposals={agentProposals.proposals}
            resize={sidePanelResize}
            selectedId={agentProposals.selectedId}
            state={agentProposals.state}
            text={text}
          />
        ) : null}
        {sourcePanelOpen ? (
          <CanvasSourceStatus
            binding={canvasSource.binding}
            error={canvasSource.error}
            onCheck={canvasSource.check}
            onClose={closeSidePanel}
            onDetach={canvasSource.detach}
            resize={sidePanelResize}
            state={canvasSource.state}
            text={text}
          />
        ) : null}
      </div>

      {showList ? (
        <CanvasNodeList
          nodes={canvasDocument.nodes}
          onClose={() => setShowList(false)}
          onSelect={selectNodeFromList}
          text={text}
        />
      ) : null}

      <SendContextReview
        agentTargets={agentTargets}
        deliveryState={deliveryState}
        dialogRef={dialogRef}
        hygieneStrict={hygieneStrict}
        onClose={closeReview}
        onConfirm={confirmSend}
        onScopeChange={changeReviewScope}
        review={review}
        setReview={setReview}
        targetAgentOnline={Boolean(selectedAgentLive?.online)}
        text={text}
      />
      <CanvasPolishDialog
        agentTargets={agentTargets}
        dialogRef={polishDialogRef}
        onClose={closePolish}
        onScopeChange={changePolishScope}
        polish={polish ? {
          ...polish,
          onSendRequest: sendPolishRequest,
          onParseProposal: parsePolishReply,
          onApplyProposal: applyPolishProposal,
          onPinAdvice: pinPolishNaturalAdvice,
        } : null}
        setPolish={setPolish}
        targetAgentOnline={Boolean(
          polish?.targetAgentId
            ? agentMap.get(polish.targetAgentId)?.online
            : agentTargets.some((agent) => agent.online),
        )}
        text={text}
      />
      {grantDialogOpen ? (
        <CanvasAccessGrantDialog
          agents={agents}
          canvasId={canvasDocument.id}
          locale={language}
          onClose={closeGrantDialog}
          returnFocusRef={grantReturnFocusRef}
          selectedNodeIds={selectedNodeIds}
          text={text}
        />
      ) : null}
      {nodeMenu && nodeMenuNode ? (
        <CanvasContextMenu
          key={nodeMenu.nodeId}
          agentOptions={agentTargets}
          canSend
          currentParentId={nodeMenuNode.parentId || null}
          defaultTitle={nodeMenuNode.data.title || nodeMenuNode.data.display_name || nodeMenuNode.type}
          groupCollapsed={Boolean(nodeMenuNode.data.collapsed)}
          groupOptions={nodeMenuGroupOptions}
          isBluebox={Boolean(nodeMenuNode.data?.bluebox)}
          isGroup={nodeMenuNode.type === 'group'}
          menu={nodeMenu}
          onClose={closeNodeMenu}
          onDelete={() => confirmDeleteCanvasItems([nodeMenu.nodeId])}
          onDissolveGroup={() => dissolveGroup(nodeMenu.nodeId)}
          onCopyBlueboxReference={() => copyBlueboxReference(nodeMenuNode.data?.bluebox?.reference)}
          onDuplicate={() => duplicateNode(nodeMenu.nodeId)}
          onMoveToGroup={(groupId) => reparentCanvasNodes([nodeMenu.nodeId], groupId)}
          onPackageBluebox={() => openBlueboxDialog(nodeMenu.nodeId, 'package')}
          onRename={(title) => renameNode(nodeMenu.nodeId, title)}
          onRemoveFromGroup={() => reparentCanvasNodes([nodeMenu.nodeId], null)}
          onSend={(targetAgentId) => openReview(targetAgentId, [nodeMenu.nodeId])}
          onSaveBlueboxVersion={() => openBlueboxDialog(nodeMenu.nodeId, 'version')}
          onToggleGroup={() => toggleGroup(nodeMenu.nodeId)}
          text={text}
        />
      ) : null}
      <CanvasBlueboxDialog
        dialog={blueboxDialog}
        dialogRef={blueboxDialogRef}
        onClose={closeBlueboxDialog}
        onSubmit={submitBlueboxDialog}
        setDialog={setBlueboxDialog}
        text={text}
      />
    </main>
  );
}

export default function CanvasMode(props) {
  return (
    <ReactFlowProvider>
      <CanvasEditor {...props} />
    </ReactFlowProvider>
  );
}
