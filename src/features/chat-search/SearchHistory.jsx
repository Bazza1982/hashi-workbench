import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { matchingRanges } from '../../../shared/chat_search.js';
import { HighlightedText, searchTimestamp } from './SearchPanel.jsx';
import { searchErrorText } from './searchText.js';
import { emitDebugUiEvent } from '../../uiObservability.js';
import QuotedReplyCard from '../chat-panel/QuotedReplyCard.jsx';

/** HAST text-node transformation; never interpret a search query as markup. */
export function highlightSearchTree(tree, query) {
  if (!query || !Array.isArray(tree?.children)) return;
  tree.children = tree.children.flatMap(node => {
    if (node.type !== 'text') { highlightSearchTree(node, query); return [node]; }
    const ranges = matchingRanges(node.value, query);
    if (!ranges.length) return [node];
    const children = []; let after = 0;
    for (const [start, end] of ranges) {
      if (start > after) children.push({ type: 'text', value: node.value.slice(after, start) });
      children.push({ type: 'element', tagName: 'mark', properties: {}, children: [{ type: 'text', value: node.value.slice(start, end) }] });
      after = end;
    }
    if (after < node.value.length) children.push({ type: 'text', value: node.value.slice(after) });
    return children;
  });
}

export function HistoryBody({ message, query, text, language }) {
  const plugins = useMemo(() => [() => tree => highlightSearchTree(tree, query)], [query]);
  const components = useMemo(() => ({
    // Historical attachments are not fetched through the *current* Session
    // attachment route. External Markdown images also remain inert.
    img: ({ alt }) => <span>{alt || ''}</span>,
    a: ({ children }) => <span>{children}</span>,
  }), []);
  const body = message.content_format !== 'markdown'
    ? <div className="chat-search-plain"><HighlightedText text={message.text} query={query} /></div>
    : <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={plugins} components={components} skipHtml>{message.text}</ReactMarkdown>;
  return <>
    {message.quoted_reply ? <QuotedReplyCard quote={message.quoted_reply} labels={text} locale={language} compact /> : null}
    {body}
  </>;
}

async function copyMessageText(value) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return true;
  }
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try { copied = document.execCommand?.('copy') === true; } finally { textarea.remove(); }
  return copied;
}

export function SearchHistory({ search, agents, language, text, onQuoteReply }) {
  const { state, client } = search;
  const { history } = state;
  const viewport = useRef(null), userMoved = useRef(false);
  const [notice, setNotice] = useState('');
  const [selectedMessageRef, setSelectedMessageRef] = useState(history.data?.target_ref || '');
  const selectedIndex = state.results.findIndex(row => row.result_id === state.selected_id);
  const name = agents.find(agent => agent.id === history.hit.agent_id);
  const displayName = name?.displayName || name?.name || history.hit.agent_id;
  const messages = history.data?.messages || [];
  const selectedMessage = messages.find(message => message.message_ref === selectedMessageRef)
    || messages.find(message => message.message_ref === history.data?.target_ref)
    || null;
  const totalMatches = Math.max(state.found_count || 0, state.results.length);
  const position = text.resultPosition
    .replace('{current}', String(selectedIndex >= 0 ? selectedIndex + 1 : 0))
    .replace('{total}', String(totalMatches));

  useEffect(() => {
    userMoved.current = false;
    setNotice('');
    setSelectedMessageRef('');
  }, [history.hit.result_id]);

  useEffect(() => {
    if (history.status !== 'ready' || !history.data?.target_ref) return;
    setSelectedMessageRef(current => current || history.data.target_ref);
  }, [history.status, history.data?.target_ref]);

  const locate = (messageRef = history.data?.target_ref) => {
    const root = viewport.current;
    if (!root || history.status !== 'ready' || !messageRef) return;
    const target = [...root.querySelectorAll('[data-search-message]')]
      .find(node => node.dataset.searchMessage === messageRef);
    if (!target) return;
    const before = root.scrollTop;
    root.scrollTop += target.getBoundingClientRect().top - root.getBoundingClientRect().top
      - Math.max(0, (root.clientHeight - target.clientHeight) / 2);
    target.focus({ preventScroll: true });
    setSelectedMessageRef(messageRef);
    setNotice(text.located);
    try {
      emitDebugUiEvent('search.message_located', {
        result_id: history.hit.result_id,
        message_ref_scoped: true,
        before_scroll_top: Math.round(before), after_scroll_top: Math.round(root.scrollTop),
      });
    } catch {}
  };

  useEffect(() => {
    if (history.status !== 'ready') return undefined;
    const frame = requestAnimationFrame(() => {
      if (userMoved.current) setNotice(text.cancelledLocate); else locate();
    });
    return () => cancelAnimationFrame(frame);
  }, [history.hit.result_id, history.status]);

  const markUserIntent = event => {
    if (event.type === 'keydown' && !['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' '].includes(event.key)) return;
    userMoved.current = true;
  };

  const copySelected = async () => {
    if (!selectedMessage) return;
    const quoted = selectedMessage.quoted_reply;
    const payload = quoted?.text
      ? `${[quoted.author, quoted.timestamp].filter(Boolean).join(' · ')}\n> ${quoted.text.replace(/\n/gu, '\n> ')}\n\n${selectedMessage.text}`
      : selectedMessage.text;
    try {
      const copied = await copyMessageText(payload);
      setNotice(copied ? text.copied : text.copyFailed);
      emitDebugUiEvent('search.message_copied', { result_id: history.hit.result_id, copied });
    } catch {
      setNotice(text.copyFailed);
    }
  };

  const quoteSelected = () => {
    if (!selectedMessage || !onQuoteReply) return;
    onQuoteReply({
      agentId: history.hit.agent_id,
      sessionId: history.data?.session_id || history.hit.session_id,
      contextGeneration: history.data?.context_generation ?? history.hit.context_generation,
      messageRef: selectedMessage.message_ref,
      author: selectedMessage.role === 'user' ? text.me : displayName,
      role: selectedMessage.role,
      timestamp: selectedMessage.timestamp || '',
      text: selectedMessage.text,
    });
    try { emitDebugUiEvent('search.quote_reply_started', { result_id: history.hit.result_id, agent_id: history.hit.agent_id }); } catch {}
  };

  const previousMatch = () => {
    if (selectedIndex <= 0) return;
    search.select(state.results[selectedIndex - 1]);
  };
  const nextMatch = () => {
    if (selectedIndex < 0 || selectedIndex >= state.results.length - 1) return;
    search.select(state.results[selectedIndex + 1]);
  };

  return <section className="chat-search-history" data-testid="chat-search-history" aria-label={text.readOnly}>
    <header className="chat-search-history-heading">
      <button type="button" className="chat-search-history-back" data-ui-variant="secondary" onClick={search.back}>{text.back}</button>
      <div className="chat-search-history-title">
        <strong dir="auto">{displayName}</strong>
        <span>{text.readOnly}</span>
      </div>
      <div className="chat-search-history-match-nav">
        <span className="chat-search-history-position" aria-live="polite">{position}</span>
        <button type="button" data-ui-variant="secondary" disabled={selectedIndex <= 0}
          onClick={previousMatch} aria-label={text.previous} title={text.previous}>↑</button>
        <button type="button" data-ui-variant="secondary" disabled={selectedIndex < 0 || selectedIndex >= state.results.length - 1}
          onClick={nextMatch} aria-label={text.next} title={text.next}>↓</button>
      </div>
    </header>
    <div className="chat-search-history-subbar">
      <span>{text.contextNote}</span>
      <button type="button" className="chat-search-history-current" data-ui-variant="quiet" onClick={search.returnCurrent}>{text.current}</button>
    </div>
    <div ref={viewport} className="chat-search-history-messages" tabIndex={0} onWheel={markUserIntent}
      onTouchMove={markUserIntent} onPointerDown={markUserIntent} onKeyDown={markUserIntent}>
      {history.status === 'loading' ? <p role="status">{text.loadingContext}</p> : history.status === 'error' ?
        <div role="alert"><p>{searchErrorText(history.error, text)}</p><button type="button" onClick={() => void client.select(history.hit)}>{text.retry}</button></div>
        : messages.map(message => {
          const isTarget = message.message_ref === history.data.target_ref;
          const isSelected = message.message_ref === selectedMessageRef;
          return <article key={message.message_ref} tabIndex={-1}
            data-search-message={message.message_ref}
            onClick={() => setSelectedMessageRef(message.message_ref)}
            className={`msg ${message.role} chat-search-context-message${isTarget ? ' is-search-target' : ''}${isSelected ? ' is-search-selected' : ''}`}>
            <div className="msg-header"><b>{message.role === 'user' ? text.me : displayName}</b>
              <time dateTime={message.timestamp || undefined}>{searchTimestamp(message.timestamp, language)}</time></div>
            <div className="msg-content"><HistoryBody message={message} query={state.query} text={text} language={language} /></div>
            {isSelected ? <nav className="chat-search-message-actions" aria-label={text.actions} onClick={event => event.stopPropagation()}>
              <button type="button" data-ui-variant="quiet" onClick={() => void copySelected()}>{text.copy}</button>
              <button type="button" data-ui-variant="quiet" onClick={() => locate(message.message_ref)}>{text.locate}</button>
              {onQuoteReply ? (
                <button type="button" data-ui-variant="quiet" onClick={quoteSelected}>{text.quoteReply}</button>
              ) : null}
            </nav> : null}
          </article>;
        })}
    </div>
    <div className="chat-search-reader-footer">
      <span className="chat-search-reader-notice" role="status" aria-live="polite">{notice}</span>
    </div>
  </section>;
}
