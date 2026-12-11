import { searchTimestamp } from '../chat-search/SearchPanel.jsx';
import { quotedReplyPreview } from '../../../shared/quoted_reply.js';

export default function QuotedReplyCard({ quote, labels = {}, locale = 'en', onClear = null, compact = false, className = '' }) {
  if (!quote?.text) return null;
  const timestamp = searchTimestamp(quote.timestamp, locale);
  const preview = quotedReplyPreview(quote.text);
  // Older persisted messages were truncated before storage and carry the flag
  // with no full text; keep that notice while bounding any freshly loaded long
  // quote at display time (data and copy paths still keep the full text).
  const truncated = Boolean(quote.truncated) || preview.truncated;
  return (
    <aside className={`chat-quoted-reply-card${compact ? ' compact' : ''}${className ? ` ${className}` : ''}`}>
      <div className="chat-quoted-reply-copy">
        <strong>{labels.quotedReply || 'Quoted message'}</strong>
        <small>{[quote.author, timestamp].filter(Boolean).join(' · ')}</small>
        <span dir="auto">{truncated ? `${preview.text}…` : preview.text}</span>
        {truncated ? (
          <small className="chat-quoted-reply-truncated">{labels.quotedReplyTruncated || 'Truncated to 4,000 characters'}</small>
        ) : null}
      </div>
      {onClear ? (
        <button type="button" className="chat-quoted-reply-clear" data-ui-variant="quiet"
          onClick={onClear} aria-label={labels.removeQuote || 'Remove quote'} title={labels.removeQuote || 'Remove quote'}>×</button>
      ) : null}
    </aside>
  );
}
