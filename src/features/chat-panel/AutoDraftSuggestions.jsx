import './auto-draft-reply.css';

/**
 * The compact row of draft replies above the composer. A click only writes the
 * draft into the field — nothing here can send a message.
 */
export function AutoDraftSuggestions({
  capsules = [],
  ghost = '',
  label = '',
  hint = '',
  onAccept,
}) {
  if (!capsules.length) return null;
  return (
    <div className="auto-draft-pills" role="group" aria-label={label} data-testid="auto-draft-pills">
      {capsules.map((item) => (
        <button
          key={item}
          type="button"
          className="auto-draft-pill"
          data-ui-variant="quiet"
          data-testid="auto-draft-pill"
          onClick={() => onAccept?.(item)}
        >
          {item}
        </button>
      ))}
      {ghost && hint ? <span className="auto-draft-hint">{hint}</span> : null}
    </div>
  );
}

export default AutoDraftSuggestions;
