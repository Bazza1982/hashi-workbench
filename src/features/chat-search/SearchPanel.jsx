import { useEffect, useMemo, useRef, useState } from 'react';
import { literalPattern, matchingRanges, SEARCH_QUERY_LIMIT } from '../../../shared/chat_search.js';
import { searchErrorText } from './searchText.js';

export function SearchIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" />
  </svg>;
}
function FilterIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <path d="M4 7h16M7 12h10M10 17h4" />
  </svg>;
}
export function HighlightedText({ text = '', query = '' }) {
  const parts = []; let offset = 0;
  for (const [start, end] of matchingRanges(text, query)) {
    if (start > offset) parts.push(text.slice(offset, start));
    parts.push(<mark key={start}>{text.slice(start, end)}</mark>); offset = end;
  }
  parts.push(text.slice(offset));
  return <>{parts}</>;
}
export function searchTimestamp(value, language) {
  if (!value || !Number.isFinite(Date.parse(value))) return '';
  try { return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)); }
  catch { return value; }
}
export function SearchPanel({ search, agents, backendLabel, language, text, onOpenAgent, groupLabels = null }) {
  const { client, state, inputRef } = search;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const listRef = useRef(null);
  const pattern = useMemo(() => literalPattern(state.query), [state.query]);
  const agentMatches = useMemo(() => state.agent_id || !pattern ? [] : agents.filter(agent =>
    pattern.test(agent.id) || pattern.test(agent.displayName || agent.name || agent.id)), [agents, pattern, state.agent_id]);
  const scopeAgent = agents.find(agent => agent.id === state.agent_id);
  const displayName = agent => agent?.displayName || agent?.name || agent?.id || '';
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = 0; }, [state.search_id]);
  useEffect(() => { if (!state.open) setFiltersOpen(false); }, [state.open]);
  const chooseKey = event => {
    if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault(); listRef.current?.querySelector('button[data-search-result]')?.focus();
    } else if (event.key === 'Enter') {
      event.preventDefault(); if (state.results[0]) search.select(state.results[0]);
    }
  };
  const resultKey = (event, index) => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...listRef.current.querySelectorAll('button[data-search-result]')];
    buttons[Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  };
  const busy = ['waiting', 'searching', 'scanning'].includes(state.status);
  const reasons = state.coverage?.reasons || [];
  const coverageLabel = reasons.includes('search_primary_only') ? text.primary
    : reasons.some(reason => reason.includes('limit')) ? text.limit : text.incomplete;
  const toggleFilters = () => setFiltersOpen(value => !value);
  return <div className="chat-search-panel" hidden={!state.open} data-testid="chat-search-panel">
    <div className="chat-search-input-row">
      <button type="button" className="chat-search-close" data-ui-variant="secondary"
        onClick={search.close} aria-label={text.close} title={text.close}>
        <span className="chat-search-close-glyph" aria-hidden="true">‹</span>
        <span className="chat-search-close-label">{text.cancel}</span>
      </button>
      <div className="chat-search-field">
        <SearchIcon />
        <input ref={inputRef} type="search" aria-label={text.search} aria-controls="chat-search-results"
          placeholder={state.agent_id ? text.inAgent : text.global} value={state.query} maxLength={SEARCH_QUERY_LIMIT}
          autoComplete="off" spellCheck={false} enterKeyHint="search" onChange={event => client.setQuery(event.target.value)}
          onCompositionStart={() => client.setComposing(true)} onCompositionEnd={() => client.setComposing(false)} onKeyDown={chooseKey} />
        {state.query ? <button type="button" className="chat-search-clear" data-ui-variant="quiet" aria-label={text.clear} title={text.clear}
          onClick={() => { client.setQuery(''); inputRef.current?.focus(); }}>×</button> : null}
      </div>
      <button type="button" className="chat-search-filter-trigger chat-search-filter-mobile" data-ui-variant="secondary"
        aria-expanded={filtersOpen} onClick={toggleFilters}><FilterIcon /><span>{text.filters}</span></button>
    </div>
    <div className="chat-search-scope">
      <span><strong>{text.scope}:</strong> {backendLabel} · {state.agent_id ? displayName(scopeAgent) || state.agent_id : text.allAgents}</span>
      {state.agent_id ? <button type="button" className="chat-search-scope-reset" data-ui-variant="quiet"
        onClick={() => client.open(null)}>{text.allAgents}</button> : null}
      <button type="button" className="chat-search-filter-trigger chat-search-filter-desktop" data-ui-variant="quiet"
        aria-expanded={filtersOpen} onClick={toggleFilters}><FilterIcon /><span>{text.filters}</span></button>
    </div>
    {filtersOpen ? <div className="chat-search-filters" aria-label={text.filters}>
      <label>{text.sender}<select value={state.sender} onChange={event => client.setFilters({ sender: event.target.value })}>
        <option value="all">{text.all}</option><option value="user">{text.me}</option><option value="assistant">{text.agent}</option>
      </select></label>
      <label>{text.from}<input type="date" value={state.from} onChange={event => client.setFilters({ from: event.target.value })} /></label>
      <label>{text.to}<input type="date" value={state.to} onChange={event => client.setFilters({ to: event.target.value })} /></label>
      {state.agent_id ? <label className="chat-search-checkbox"><input type="checkbox" checked={state.current_only}
        onChange={event => client.setFilters({ current_only: event.target.checked })} />{text.currentOnly}</label> : null}
    </div> : null}
    <div className="chat-search-summary" role="status" aria-live="polite" aria-atomic="true">
      {state.status === 'idle' ? text.hint : busy ? (state.search_id
        ? text.progress.replace('{count}', state.found_count) : text.searching)
        : state.status === 'error' || state.status === 'unavailable' ? searchErrorText(state.error, text)
          : text.count.replace('{count}', state.found_count)}
    </div>
    {state.coverage && !state.coverage.complete && (state.done || reasons.length > 0) ?
      <details className="chat-search-coverage">
        <summary><span>{text.partialShort}</span><span className="chat-search-coverage-detail">{text.details}</span></summary>
        <p>{text.partial} {coverageLabel}</p>
      </details> : null}
    <div className="chat-search-results" id="chat-search-results" ref={listRef} aria-label={text.messages}>
      {agentMatches.length ? <section aria-label={text.agents}>
        <h3>{text.agents}</h3>
        {agentMatches.map(agent => <button key={agent.id} type="button" className="chat-search-agent" onClick={() => onOpenAgent(agent.id)}>
          <HighlightedText text={displayName(agent)} query={state.query} />
          {groupLabels?.get(agent.id) ? <small dir="auto">{groupLabels.get(agent.id)}</small> : null}
          {agent.isActive === false ? <small>{text.inactive}</small> : null}
        </button>)}
      </section> : null}
      {state.results.length ? <h3>{text.messages}</h3> : null}
      {state.results.map((hit, index) => {
        const agent = agents.find(item => item.id === hit.agent_id);
        return <button type="button" key={hit.result_id} data-search-result={hit.result_id}
          className="chat-search-result" aria-current={state.selected_id === hit.result_id ? 'true' : undefined}
          onClick={() => search.select(hit)} onKeyDown={event => resultKey(event, index)}>
          <span className="chat-search-result-heading">
            <span className="chat-search-result-identity"><strong dir="auto">{displayName(agent) || hit.agent_id}</strong>
              <small className="chat-search-result-role">{hit.role === 'user' ? text.me : text.agent}</small></span>
            <time dateTime={hit.timestamp || undefined}>{searchTimestamp(hit.timestamp, language)}</time>
          </span>
          <span className="chat-search-snippet" dir="auto"><HighlightedText text={hit.snippet} query={state.query} /></span>
        </button>;
      })}
      {state.status === 'ready' && state.coverage?.complete && !state.found_count ? <p>{text.noResults}</p> : null}
      {['error', 'unavailable'].includes(state.status) ? <button type="button" onClick={() => client.retry()}>{text.retry}</button> : null}
      {state.next_offset != null && state.done ? <button type="button" disabled={state.loadingMore}
        onClick={() => void client.loadMore()}>{text.more}</button> : null}
      {state.results.length > 0 ? <p className="chat-search-loaded">{text.loaded.replace('{count}', state.results.length)}</p> : null}
    </div>
    {state.search_id ? <button type="button" className="chat-search-refresh" data-ui-variant="quiet" onClick={() => client.retry()}>{text.refresh}</button> : null}
  </div>;
}
