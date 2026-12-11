import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { playAudioFeedback } from './audioFeedback.js';
import {
  clearedUnreadAgentIds,
  feedbackPresentation,
  mergeFeedbackBanner,
  requestFeedbackEvents,
  requestPhaseSnapshot,
} from './feedbackPolicy.js';
import { experienceTemplate, getExperienceText } from './experienceText.js';
import { showSystemNotification } from './notificationFeedback.js';

export function useWorkbenchFeedback({
  stateMap,
  agents,
  activeAgentId,
  view,
  language,
  preferences,
  bridgeOnline,
  onOpenChat,
  unreadByAgent,
}) {
  const [banners, setBanners] = useState([]);
  const previousRequests = useRef(null);
  const previousBridgeOnline = useRef(null);
  const previousUnread = useRef(null);
  const unreadRef = useRef(unreadByAgent || {});
  unreadRef.current = unreadByAgent || {};
  const seen = useRef(new Set());
  const text = useMemo(() => getExperienceText(language), [language]);
  const names = useMemo(() => Object.fromEntries((agents || []).map((agent) => [
    agent.id,
    agent.displayName || agent.name || agent.id,
  ])), [agents]);

  const dismissBanner = useCallback((id) => {
    setBanners((current) => current.filter((banner) => banner.id !== id));
  }, []);

  const present = useCallback((event) => {
    if (!event?.id || seen.current.has(event.id)) return;
    seen.current.add(event.id);
    if (event.type === 'answer_complete' && Number(unreadRef.current[event.agentId]?.count) <= 0) return;
    const presentation = feedbackPresentation(event, {
      visibility: document.visibilityState,
      view,
      activeAgentId,
    });
    if (!presentation.sound && !presentation.banner && !presentation.system) return;

    const name = names[event.agentId] || event.agentId || 'HASHI';
    const failed = event.type === 'request_failed' || event.type === 'connection_lost';
    const restored = event.type === 'connection_restored';
    const copy = event.type === 'answer_complete'
      ? { title: experienceTemplate(text.answerReadyTitle, { name }), body: text.answerReadyBody }
      : event.type === 'request_failed'
        ? { title: experienceTemplate(text.requestFailedTitle, { name }), body: text.requestFailedBody }
        : event.type === 'connection_lost'
          ? { title: text.connectionLostTitle, body: text.connectionLostBody }
          : { title: text.connectionRestoredTitle, body: text.connectionRestoredBody };
    if (presentation.sound && preferences.sound) {
      void playAudioFeedback(failed ? 'failed' : restored ? 'restored' : 'complete', { force: true });
    }
    if (presentation.system && preferences.systemNotifications) {
      const target = new URL(globalThis.location?.href || '/');
      if (event.agentId) target.hash = `#wb/chats/${encodeURIComponent(event.agentId)}`;
      void showSystemNotification({ ...copy, tag: event.id, url: target.href });
    }
    if (!presentation.banner || !preferences.banners) return;

    const banner = {
      ...event,
      ...copy,
      tone: failed ? 'danger' : restored ? 'success' : 'information',
    };
    if (event.agentId) {
      banner.actionLabel = text.open;
      banner.action = () => {
        onOpenChat(event.agentId);
        dismissBanner(event.id);
      };
    }
    setBanners((current) => mergeFeedbackBanner(current, banner));
  }, [activeAgentId, dismissBanner, names, onOpenChat, preferences.banners, preferences.sound, preferences.systemNotifications, text, view]);

  useEffect(() => {
    const next = requestPhaseSnapshot(stateMap);
    for (const event of requestFeedbackEvents(previousRequests.current, next)) present(event);
    previousRequests.current = next;
  }, [present, stateMap]);

  useEffect(() => {
    const cleared = new Set(clearedUnreadAgentIds(previousUnread.current, unreadByAgent || {}));
    previousUnread.current = unreadByAgent || {};
    if (cleared.size) setBanners((current) => current.filter((banner) => !cleared.has(banner.agentId)));
  }, [unreadByAgent]);

  useEffect(() => {
    if (typeof bridgeOnline !== 'boolean') return;
    if (typeof previousBridgeOnline.current === 'boolean' && previousBridgeOnline.current !== bridgeOnline) {
      present({
        id: `bridge:${bridgeOnline ? 'restored' : 'lost'}:${Date.now()}`,
        type: bridgeOnline ? 'connection_restored' : 'connection_lost',
      });
    }
    previousBridgeOnline.current = bridgeOnline;
  }, [bridgeOnline, present]);

  return { banners, dismissBanner, text };
}
