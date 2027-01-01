import { useCallback, useEffect, useRef, useState } from 'react';
import { requestAutoDraftSuggestions } from '../workbench-shell/autoDraftReplySettings.js';
import {
  ghostSuggestion,
  normalizeSuggestions,
  suggestionCapsules,
  turnJustSettled,
} from '../workbench-shell/autoDraftReplyPolicy.js';

/**
 * Drafts reply suggestions once an agent turn has settled.
 *
 * The rules this hook exists to keep:
 * - it fires only on the true -> false edge of "generating", never on mount;
 * - it asks only while the composer is empty, and the ghost/pills it returns
 *   are dropped the moment the person types anything;
 * - a failed or slow request is dropped silently — no error, no interruption.
 */
export function useAutoDraftReply({
  agentId = '',
  messages = null,
  generating = false,
  input = '',
  disabled = false,
}) {
  const [suggestions, setSuggestions] = useState([]);
  const wasGeneratingRef = useRef(generating === true);
  // Read at the moment the turn settles: what the person is typing must not
  // re-run this effect, only decide whether the draft is offered at all.
  const inputRef = useRef(input);
  inputRef.current = input;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  // A draft written for one conversation never appears in another.
  useEffect(() => { setSuggestions([]); }, [agentId]);

  useEffect(() => {
    const settled = turnJustSettled(wasGeneratingRef.current, generating);
    wasGeneratingRef.current = generating === true;
    if (generating === true) {
      setSuggestions([]);
      return undefined;
    }
    if (!settled || disabled) return undefined;
    if (String(inputRef.current || '').length) return undefined;
    const controller = new AbortController();
    void requestAutoDraftSuggestions({
      agentId,
      messages: messagesRef.current,
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      setSuggestions(result?.ok && result.enabled ? normalizeSuggestions(result.suggestions) : []);
    });
    return () => controller.abort();
  }, [agentId, generating, disabled]);

  const dismiss = useCallback(() => setSuggestions([]), []);
  return {
    ghost: ghostSuggestion(suggestions, input),
    capsules: suggestionCapsules(suggestions, input),
    dismiss,
  };
}
