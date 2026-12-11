import { WORKBENCH_TICKER_TEXTS } from './workbenchText.js';

function TickerGroup({ messages, duplicate = false }) {
  return (
    <span className="ticker-group" aria-hidden={duplicate || undefined}>
      {messages.map((text, index) => (
        <span key={`${index}:${text}`} className="ticker-item" dir="auto">
          {text}
          <span className="ticker-sep">✦</span>
        </span>
      ))}
    </span>
  );
}

/** In-flow motion never obscures Workbench content and respects reduced motion. */
export default function OperationalFooter({ messages = WORKBENCH_TICKER_TEXTS }) {
  if (!messages.length) return null;
  return (
    <div className="ticker-footer" dir="ltr">
      <div className="ticker-track">
        <TickerGroup messages={messages} />
        <TickerGroup messages={messages} duplicate />
      </div>
    </div>
  );
}
