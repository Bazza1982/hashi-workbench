import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  composerFocusGraceRemaining, composerInputState, hasComposerComposition, isComposerInputProtected,
  subscribeComposerSettled,
} from './useComposerIme.js';
import { recordComposerImeDiagnostic as diagnoseIme } from './composerImeDiagnostics.js';
import { refreshReadingMenus } from '../command-menu/commandMenuPolicy.js';
import { conversationMessageKey, conversationSummary } from '../chat-mode/conversationPolicy.js';
import {
  LATEST_EDGE_TOLERANCE, SCROLL_GESTURE_GRACE_MS, SCROLL_USER_KEYS, captureConversationAnchor,
  captureListAnchor, conversationFollowAction, distanceFromLatest,
  expandReadingWindowForOlderHistory, latestConversationWindow, reconcileReadingMessages,
  restoreConversationAnchor, restoreListAnchor,
} from './conversationScrollPolicy.js';
import { emitDebugUiEvent } from '../../uiObservability.js';

function scrollDiagnostic(event, details = {}) {
  try { emitDebugUiEvent(`chat_scroll.${event}`, details); }
  catch { /* scrolling must never depend on diagnostics */ }
}

// When a question is taller than the viewport, show the prompt first.
// Keep the normal follow policy for readers who have scrolled away.
function followPosition(element) {
  if (element.dataset?.questionPending) {
    const card = element.querySelector('form.run-question-card');
    if (card) {
      if (card.contains(element.ownerDocument.activeElement)) return element.scrollTop;
      const top = card.getBoundingClientRect().top - element.getBoundingClientRect().top;
      return element.scrollTop + Math.max(0, top - 8);
    }
  }
  return element.scrollHeight;
}

// The composer field inside this panel while it owns the native input session.
// Only the focused field is interesting: an idle composer never loses an input
// session to a scroll write.
function focusedComposerField(element) {
  const active = element?.ownerDocument?.activeElement;
  if (!active || String(active.tagName || '').toLowerCase() !== 'textarea') return null;
  const scope = element.closest?.('[data-chat-agent-id]') || element;
  return scope.contains(active) ? active : null;
}

function assignScrollTop(element, value, reason, details = {}) {
  if (!element) return;
  const before = element.scrollTop;
  element.scrollTop = value;
  const after = element.scrollTop;
  if (Math.abs(after - before) >= 1) {
    const composer = focusedComposerField(element);
    if (composer) {
      // A transcript that jumps under a focused field is part of the input
      // session's story, so the ring carries it with the incident trail. A
      // write that leaves the pane where it was is not a jump.
      diagnoseIme(composer, 'chat_scroll_write', 'applied', {
        ...composerInputState(composer),
        scroll_reason: reason,
        scroll_top: Math.round(before),
        distance_from_latest: Math.round(distanceFromLatest(element)),
      });
    }
    scrollDiagnostic('programmatic_position', {
      reason,
      before_scroll_top: Math.round(before),
      after_scroll_top: Math.round(after),
      scroll_height: Math.round(element.scrollHeight || 0),
      client_height: Math.round(element.clientHeight || 0),
      ...details,
    });
  }
}

/** Keep reading stable even when the upstream bounded message window rotates. */
export function useConversationScroll(
  messages, isTyping, visible = true, scrollRequest = 0, followLatest = true, historyWindowRequest = 0,
) {
  const chatRef = useRef(null);
  const contentRef = useRef(null);
  const following = useRef(followLatest);
  const readingTop = useRef(0);
  const lastRequest = useRef(scrollRequest);
  const lastHistoryWindowRequest = useRef(historyWindowRequest);
  const wasVisible = useRef(false);
  // The transcript version the last follow write answered. Leaving it alone is
  // how a re-render of the same content is told apart from new content.
  const followedVersion = useRef(null);
  const [readingWindow, setReadingWindow] = useState(null);
  const [composerTick, setComposerTick] = useState(0);
  const readingCorrectionAnchor = useRef(null);
  // 组合结束时重跑一次跟随，补上被延期的那次滚动。
  useLayoutEffect(() => {
    const doc = chatRef.current?.ownerDocument;
    if (!doc) return undefined;
    return subscribeComposerSettled(doc, () => setComposerTick(value => value + 1));
  }, []);
  useLayoutEffect(() => { following.current = followLatest && !readingWindow; }, [followLatest, readingWindow]);
  const liveWindow = useMemo(() => latestConversationWindow(messages), [messages]);
  const visibleMessages = useMemo(() => {
    if (!followLatest) return liveWindow;
    const visibleWindow = readingWindow?.messages || liveWindow;
    return readingWindow ? refreshReadingMenus(visibleWindow, liveWindow) : visibleWindow;
  }, [readingWindow, liveWindow, followLatest]);
  useLayoutEffect(() => {
    if (!followLatest || !readingWindow) return;
    // Correct existing rows while preserving the frozen window and reading
    // anchor. New live messages still wait until the user returns to latest.
    const menus = refreshReadingMenus(readingWindow.messages, messages);
    const next = reconcileReadingMessages(menus, messages);
    const changed = next.some((item, index) => item !== readingWindow.messages[index])
      || next.length !== readingWindow.messages.length;
    if (!changed) return;
    const updated = { ...readingWindow, messages: next };
    const anchor = visible ? captureConversationAnchor(chatRef.current) : null;
    if (anchor?.key) {
      const replacement = next.find(message => message.messageRef === anchor.key
        || message.canonicalMessageRef === anchor.key || message.identityAliases?.includes(anchor.key));
      if (replacement?.messageRef) anchor.key = replacement.messageRef;
    }
    readingCorrectionAnchor.current = { window: updated, anchor };
    setReadingWindow(current => current === readingWindow ? updated : current);
  }, [messages, followLatest, readingWindow, visible]);
  useLayoutEffect(() => {
    const pending = readingCorrectionAnchor.current;
    if (!pending || pending.window !== readingWindow) return;
    restoreConversationAnchor(chatRef.current, pending.anchor);
    if (chatRef.current && pending.anchor) readingTop.current = chatRef.current.scrollTop;
    readingCorrectionAnchor.current = null;
  }, [readingWindow]);
  const latest = useMemo(() => conversationSummary(messages), [messages]);
  const contentVersion = useMemo(() => JSON.stringify(messages.map(m => [m.messageRef || m.optimisticId, m.revision, m.content, m.commandUI?.revision])), [messages]);
  useLayoutEffect(() => {
    if (historyWindowRequest === lastHistoryWindowRequest.current) return;
    lastHistoryWindowRequest.current = historyWindowRequest;
    if (!followLatest) return;
    setReadingWindow((current) => {
      // A reader who is still following has no frozen window yet. Freeze one
      // here, otherwise "load older" silently does nothing once the live
      // window already sits above the oldest loaded message.
      const next = expandReadingWindowForOlderHistory({
        readingWindow: current,
        liveWindow,
        messages,
        contentVersion,
        latestKey: conversationMessageKey(latest.message),
        latestTime: latest.time,
      });
      if (next !== current) {
        scrollDiagnostic('older_history_page_added', {
          message_count: next.messages.length,
          live_message_count: messages.length,
          frozen_from_following: !current,
        });
      }
      return next;
    });
  }, [historyWindowRequest, messages, followLatest, liveWindow, contentVersion, latest]);
  const hasNewMessages = Boolean(followLatest && readingWindow && contentVersion !== readingWindow.contentVersion);

  const gestureUntil = useRef(0);
  const resume = useCallback((reason = 'resume') => {
    const element = chatRef.current;
    const wasFollowing = following.current;
    gestureUntil.current = 0;
    following.current = true;
    setReadingWindow(null);
    if (element?.clientHeight) assignScrollTop(element, element.scrollHeight, reason, {
      was_following: wasFollowing,
      message_count: messages.length,
    });
    scrollDiagnostic('follow_resumed', { reason, was_following: wasFollowing, message_count: messages.length });
  }, [messages.length]);
  const jumpToLatest = useCallback(() => {
    chatRef.current?.focus({ preventScroll: true });
    scrollDiagnostic('jump_to_latest', { message_count: messages.length, had_new_messages: hasNewMessages });
    resume('jump_to_latest');
  }, [resume, messages.length, hasNewMessages]);

  const userScrolling = useRef(false);
  const userScrollStartedAt = useRef(null);
  const gestureStartTop = useRef(0);
  const gestureLeavesLatest = useRef(false);
  const pointerHeld = useRef(false);
  const isLeavingLatest = useCallback((element) => (
    Date.now() <= gestureUntil.current
    && (gestureLeavesLatest.current || element.dataset?.questionPending === 'true'
      || element.scrollTop < gestureStartTop.current - LATEST_EDGE_TOLERANCE)
  ), []);

  const onScroll = useCallback(() => {
    const element = chatRef.current;
    if (!visible || !element?.clientHeight) return;
    const distance = distanceFromLatest(element);
    if (!followLatest) {
      // Historical scrolling must not overwrite the retained live reading anchor.
      userScrolling.current = false;
      userScrollStartedAt.current = null;
      return;
    }
    const scope = element.closest?.('[data-chat-agent-id]') || element;
    const userInitiated = pointerHeld.current || isLeavingLatest(element);
    const action = conversationFollowAction({
      distance: Math.round(distance),
      following: following.current,
      userInitiated,
    });
    if (action === 'resume') {
      scrollDiagnostic('user_returned_to_latest', {
        scroll_top: Math.round(element.scrollTop),
        distance_from_latest: Math.round(distance),
        reading_ms: userScrollStartedAt.current == null ? 0 : Date.now() - userScrollStartedAt.current,
        trigger: userInitiated ? 'user_gesture' : 'layout',
      });
      resume('user_returned_to_latest');
      userScrolling.current = false;
      userScrollStartedAt.current = null;
      return;
    }
    if (action === 'none') {
      userScrolling.current = false;
      userScrollStartedAt.current = null;
      return;
    }
    readingTop.current = element.scrollTop;
    if (action === 'stick') {
      // Content growth, image decode, Markdown reflow or the composer settling
      // must never look like the reader scrolled away. Stay pinned to latest,
      // but never write while IME composition / keyboard grace owns the pane:
      // the existing composer settlement path performs the deferred scroll.
      if (isComposerInputProtected(scope)) {
        scrollDiagnostic('conversation_follow_deferred', {
          reason: 'passive_growth',
          distance_from_latest: Math.round(distance),
          message_count: liveWindow.length,
        });
        following.current = true;
        return;
      }
      assignScrollTop(element, followPosition(element), 'follow_passive_growth', {
        distance_from_latest: Math.round(distance),
        message_count: liveWindow.length,
      });
      following.current = true;
      return;
    }
    if (action === 'pause' && following.current) {
      following.current = false;
      userScrollStartedAt.current = Date.now();
      // Leaving the latest edge must not insert every retained message above
      // the reader. Older history is added only by ChatTranscript at the top.
      const windowMessages = liveWindow;
      setReadingWindow({
        messages: windowMessages,
        contentVersion,
        latestKey: conversationMessageKey(latest.message),
        latestTime: latest.time,
      });
      scrollDiagnostic('follow_paused', {
        reason: 'user_scroll',
        trigger: pointerHeld.current ? 'pointer_drag' : 'gesture',
        scroll_top: Math.round(element.scrollTop),
        scroll_height: Math.round(element.scrollHeight || 0),
        client_height: Math.round(element.clientHeight || 0),
        distance_from_latest: Math.round(distance),
        user_scrolling: userScrolling.current,
        composer_protected: isComposerInputProtected(scope),
        reading_window_frozen: true,
        message_count: windowMessages.length,
        latest_key: conversationMessageKey(latest.message),
      });
    }
    userScrolling.current = false;
  }, [visible, liveWindow, latest, contentVersion, resume, followLatest, isLeavingLatest]);

  useLayoutEffect(() => {
    const element = chatRef.current;
    if (!visible || !element) return undefined;
    const doc = element.ownerDocument;
    let touchPoint = null;
    const markUser = (event, leavesLatest = false) => {
      const now = Date.now();
      if (now > gestureUntil.current) gestureStartTop.current = element.scrollTop;
      gestureLeavesLatest.current = leavesLatest;
      userScrolling.current = true;
      gestureUntil.current = now + SCROLL_GESTURE_GRACE_MS;
      scrollDiagnostic('user_gesture', {
        gesture_type: event?.type || 'unknown',
        scroll_top: Math.round(element.scrollTop),
        distance_from_latest: Math.round(distanceFromLatest(element)),
      });
    };
    const onWheel = (event) => markUser(event, event.deltaY < 0);
    const onTouchStart = (event) => {
      touchPoint = event.touches.length === 1 ? event.touches[0] : null;
    };
    const onTouchMove = (event) => {
      if (event.touches.length !== 1 || !touchPoint) return;
      const touch = event.touches[0];
      if (touch.identifier !== touchPoint.identifier) return;
      const deltaY = touch.clientY - touchPoint.clientY;
      const deltaX = touch.clientX - touchPoint.clientX;
      if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) <= LATEST_EDGE_TOLERANCE) return;
      touchPoint = touch;
      // A finger moving down scrolls toward older messages. Record that intent
      // before the browser scrolls, since a reply chunk can change scrollTop first.
      if (Math.abs(deltaY) > Math.abs(deltaX)) markUser(event, deltaY > 0);
    };
    const onPointerDown = (event) => { pointerHeld.current = event.pointerType !== 'touch'; };
    const onPointerUp = () => { pointerHeld.current = false; };
    const onKeyDown = (event) => {
      if (!SCROLL_USER_KEYS.has(event.key)) return;
      const active = doc?.activeElement;
      // Only the transcript that actually owns focus may claim scroll intent;
      // a keydown in another AgentPanel must not pause this one.
      if (!active || !element.contains(active)) return;
      const tag = String(active?.tagName || '').toLowerCase();
      // Typing in the composer must not count as transcript scrolling.
      if (['input', 'textarea', 'select'].includes(tag) || active?.isContentEditable) return;
      markUser(event);
    };
    element.addEventListener('wheel', onWheel, { passive: true });
    element.addEventListener('touchstart', onTouchStart, { passive: true });
    element.addEventListener('touchmove', onTouchMove, { passive: true });
    // A scrollbar drag or text-selection autoscroll keeps the pointer down.
    element.addEventListener('pointerdown', onPointerDown, { passive: true });
    doc?.addEventListener('pointerup', onPointerUp, { passive: true });
    doc?.addEventListener('pointercancel', onPointerUp, { passive: true });
    // Element-scoped: only a focused descendant of this transcript bubbles here.
    element.addEventListener('keydown', onKeyDown, { passive: true });
    return () => {
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('touchstart', onTouchStart);
      element.removeEventListener('touchmove', onTouchMove);
      element.removeEventListener('pointerdown', onPointerDown);
      doc?.removeEventListener('pointerup', onPointerUp);
      doc?.removeEventListener('pointercancel', onPointerUp);
      element.removeEventListener('keydown', onKeyDown);
      pointerHeld.current = false;
    };
  }, [visible]);

  useLayoutEffect(() => {
    const element = chatRef.current;
    if (!visible || !element) { wasVisible.current = false; return; }
    if (!followLatest) { wasVisible.current = false; return; }
    // 输入框与 .chat 是同一个会话面板里的兄弟节点；以面板为作用域判断组合保护。
    const scope = element.closest?.('[data-chat-agent-id]') || element;
    if (isComposerInputProtected(scope)) {
      // 正在中文组合或键盘刚弹出：先不改滚动位置，等组合落定后由 composerTick 重跑。
      wasVisible.current = true;
      scrollDiagnostic('conversation_follow_deferred', { message_count: messages.length });
      // 组合落定会通知重跑；只有键盘升起的宽限期不会自己收尾，到期补一次。
      if (!hasComposerComposition(scope)) {
        const remaining = composerFocusGraceRemaining(scope);
        if (remaining > 0) {
          const timer = setTimeout(() => setComposerTick(value => value + 1), remaining + 16);
          return () => clearTimeout(timer);
        }
      }
      return;
    }
    // Reading clientHeight can force layout while the IME owns the field.
    if (!element.clientHeight) { wasVisible.current = false; return; }
    if (scrollRequest !== lastRequest.current) {
      lastRequest.current = scrollRequest;
      resume('external_scroll_request');
    }
    if (following.current && !isLeavingLatest(element)) {
      // Typing in a focused field re-renders this panel and moves the transcript
      // a few pixels; rewriting scrollTop to chase that moves the pane under the
      // native input session and drops the iOS candidate bar. Only new content,
      // a resize or an explicit request may move the view while the field owns
      // the keyboard.
      const composerField = focusedComposerField(element);
      if (composerField && followedVersion.current === contentVersion) {
        scrollDiagnostic('conversation_follow_deferred', {
          reason: 'composer_focus',
          message_count: messages.length,
        });
      } else {
        followedVersion.current = contentVersion;
        assignScrollTop(element, followPosition(element), 'follow_new_content', {
          message_count: messages.length,
          is_typing: Boolean(isTyping),
        });
      }
    } else if (!following.current && !wasVisible.current) assignScrollTop(element, readingTop.current, 'restore_reading_position', {
      message_count: messages.length,
    });
    wasVisible.current = true;
  }, [visible, messages, isTyping, readingWindow, scrollRequest, resume, followLatest, composerTick,
    isLeavingLatest, contentVersion]);

  useLayoutEffect(() => {
    const element = chatRef.current;
    if (!visible || !followLatest || !element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (isComposerInputProtected(element.closest?.('[data-chat-agent-id]') || element)) return;
      if (!element.clientHeight || !following.current || isLeavingLatest(element)) return;
      // The composer growing, the window shrinking: nothing new was said, so
      // the pane must not move while the field owns the keyboard.
      const composerField = focusedComposerField(element);
      if (composerField && followedVersion.current === contentVersion) return;
      followedVersion.current = contentVersion;
      assignScrollTop(element, followPosition(element), 'resize_follow', {
        message_count: messages.length,
      });
    });
    observer.observe(element);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [visible, messages.length, followLatest, isLeavingLatest, contentVersion]);

  return {
    chatRef, contentRef, visibleMessages, onScroll, jumpToLatest,
    showJump: Boolean(followLatest && readingWindow), hasNewMessages,
    following: followLatest && !readingWindow,
  };
}

/** A reordered conversation list must not steal the user's reading position. */
export function useConversationListAnchor(rows, visible) {
  const listRef = useRef(null);
  const anchor = useRef(null);
  const onListScroll = useCallback(() => {
    if (visible && listRef.current?.clientHeight) {
      anchor.current = captureListAnchor(listRef.current);
      scrollDiagnostic('conversation_list_anchor_captured', {
        row_count: rows.length,
        scroll_top: Math.round(listRef.current.scrollTop),
      });
    }
  }, [visible, rows.length]);
  useLayoutEffect(() => {
    if (!visible || !listRef.current?.clientHeight) return;
    const before = listRef.current.scrollTop;
    restoreListAnchor(listRef.current, anchor.current);
    const after = listRef.current.scrollTop;
    if (Math.abs(after - before) >= 1) scrollDiagnostic('conversation_list_anchor_restored', {
      row_count: rows.length,
      before_scroll_top: Math.round(before),
      after_scroll_top: Math.round(after),
    });
    anchor.current = captureListAnchor(listRef.current);
  }, [rows, visible]);
  return { listRef, onListScroll };
}
