import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  applyCanvasAgentProposal,
  discardCanvasAgentProposal,
  listCanvasAgentProposals,
  loadCanvasAgentProposal,
  rebaseCanvasAgentProposal,
} from '../canvasApi.js';
import { subscribeCanvasAgentEvent } from './canvasAgentEvents.js';

const PROPOSAL_EVENTS = Object.freeze([
  'canvas.agent.proposal.created',
  'canvas.agent.proposal.rebased',
  'canvas.agent.proposal.applied',
  'canvas.agent.proposal.discarded',
  'canvas.events.reset',
]);

function relevantProposal(proposals, selectedId) {
  if (selectedId && proposals.some((proposal) => proposal.proposal_id === selectedId)) {
    return selectedId;
  }
  return proposals.find((proposal) => ['ready', 'conflicted'].includes(proposal.status))
    ?.proposal_id || proposals[0]?.proposal_id || null;
}

export default function useCanvasAgentProposals({
  canvasId,
  onCanvasChanged,
} = {}) {
  const [proposals, setProposals] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [state, setState] = useState('loading');
  const [action, setAction] = useState(null);
  const [error, setError] = useState(null);
  const selectedIdRef = useRef(null);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const refresh = useCallback(async ({ quiet = false } = {}) => {
    if (!canvasId) return [];
    if (!quiet) setState('loading');
    try {
      const result = await listCanvasAgentProposals(canvasId);
      const next = Array.isArray(result.proposals) ? result.proposals : [];
      setProposals(next);
      setSelectedId((current) => relevantProposal(next, current));
      setError(null);
      setState('ready');
      return next;
    } catch (nextError) {
      setError(nextError);
      setState('error');
      return [];
    }
  }, [canvasId]);

  useEffect(() => {
    setProposals([]);
    setSelectedId(null);
    setDetail(null);
    setError(null);
    void refresh();
  }, [canvasId, refresh]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return undefined;
    }
    let active = true;
    setState('loading-detail');
    loadCanvasAgentProposal(selectedId)
      .then((result) => {
        if (!active || selectedIdRef.current !== selectedId) return;
        setDetail(result);
        setError(null);
        setState('ready');
      })
      .catch((nextError) => {
        if (!active) return;
        setError(nextError);
        setState('error');
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  useEffect(() => {
    if (!canvasId) return undefined;
    let closed = false;
    const onEvent = (event) => {
      if (closed) return;
      try {
        const payload = JSON.parse(event.data || '{}');
        if (payload.type === 'canvas.events.reset' || payload.canvas_id === canvasId) {
          void refresh({ quiet: true });
        }
      } catch {
        void refresh({ quiet: true });
      }
    };
    const unsubscribe = subscribeCanvasAgentEvent(PROPOSAL_EVENTS, onEvent);
    return () => {
      closed = true;
      unsubscribe();
    };
  }, [canvasId, refresh]);

  const runAction = useCallback(async (name, operation) => {
    setAction(name);
    setError(null);
    try {
      const result = await operation();
      await refresh({ quiet: true });
      return result;
    } catch (nextError) {
      setError(nextError);
      throw nextError;
    } finally {
      setAction(null);
    }
  }, [refresh]);

  const apply = useCallback(async (proposal) => {
    const result = await runAction('apply', () => applyCanvasAgentProposal(
      proposal.proposal_id,
      {
        expectedRevision: proposal.base_revision,
        confirmed: true,
      },
    ));
    await onCanvasChanged?.();
    return result;
  }, [onCanvasChanged, runAction]);

  const rebase = useCallback((proposal) => runAction(
    'rebase',
    () => rebaseCanvasAgentProposal(proposal.proposal_id),
  ), [runAction]);

  const discard = useCallback((proposal) => runAction(
    'discard',
    () => discardCanvasAgentProposal(proposal.proposal_id),
  ), [runAction]);

  return {
    action,
    apply,
    detail,
    discard,
    error,
    proposals,
    rebase,
    refresh,
    select: setSelectedId,
    selectedId,
    state,
  };
}
