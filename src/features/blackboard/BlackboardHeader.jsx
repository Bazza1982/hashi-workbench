import { useRef, useState } from 'react';

const paths = {
  back: 'M15 5l-7 7 7 7',
  reload: 'M20 5v6h-6M20 11a8 8 0 1 0-2 6',
  info: 'M12 11v5m0-9v.3M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
  copy: 'M9 9h11v12H9zM5 15H3V3h11v2',
  expand: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  restore: 'M4 9h5V4m6 0v5h5m0 6h-5v5m-6 0v-5H4',
  delete: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  close: 'M6 6l12 12M6 18L18 6',
};

function Icon({ name }) {
  return (
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {name === 'more'
        ? [5, 12, 19].map(cx => <circle key={cx} cx={cx} cy="12" r="1" fill="currentColor" />)
        : <path d={paths[name]} />}
    </svg>
  );
}

export default function BlackboardHeader({
  doc, instance, blackboardId, language, text, status, onExit, fullscreen, setFullscreen, reload, erase,
}) {
  const dialog = useRef(null);
  const [details, setDetails] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const title = doc?.title || text.title;
  const updated = Date.parse(doc?.updatedAt);
  const time = Number.isFinite(updated) ? new Date(updated).toLocaleString(language, {
    dateStyle: 'medium', timeStyle: 'short',
  }) : '';
  const link = doc && blackboardId
    ? new URL('/blackboard/' + encodeURIComponent(instance) + '/' + encodeURIComponent(blackboardId), location.origin).href
    : '';

  function open(showDetails) {
    setDetails(showDetails);
    setCopyStatus('');
    const panel = dialog.current;
    const rect = panel.parentElement.getBoundingClientRect();
    panel.style.top = rect.bottom + 'px';
    panel.style.right = Math.max(6, window.innerWidth - rect.right + 6) + 'px';
    panel.showModal();
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('manual');
    }
  }

  if (fullscreen) {
    return (
      <button type="button" className="blackboard-restore" aria-label={text.exitFullscreen}
        title={text.exitFullscreen} onClick={() => setFullscreen(false)}>
        <Icon name="restore" />
      </button>
    );
  }

  return (
    <header className="blackboard-bar">
      {onExit && (
        <button type="button" className="blackboard-back" aria-label={text.back} title={text.back} onClick={onExit}>
          <Icon name="back" /><span>{text.back}</span>
        </button>
      )}
      <h1>
        {doc ? (
          <button type="button" className="blackboard-title" title={title} aria-haspopup="dialog" onClick={() => open(true)}>
            {title}
          </button>
        ) : title}
      </h1>
      {status === 'error' && instance && <span data-blackboard-instance="true">{text.instanceLabel}: {instance}</span>}
      {doc && <>
        <span className="blackboard-byline">{[doc.agent, time].filter(Boolean).join(' · ')}</span>
        <button type="button" className="blackboard-reload" aria-label={text.reload} title={text.reload} onClick={reload}>
          <Icon name="reload" />
        </button>
        <button type="button" className="blackboard-more" aria-haspopup="dialog" aria-label={text.more}
          title={text.more} onClick={() => open(false)}>
          <Icon name="more" />
        </button>
        <dialog ref={dialog} className="blackboard-popup" aria-label={details ? text.details : text.more}
          onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
          <div>
            {details ? (
              <div className="blackboard-details">
                <button type="button" aria-label={text.closePanel} onClick={() => dialog.current.close()}><Icon name="close" /></button>
                <strong>{title}</strong>
                {doc.agent && <p>{text.agentLabel}: {doc.agent}</p>}
                {time && <p>{text.updatedLabel}: {time}</p>}
              </div>
            ) : <>
              <button type="button" onClick={() => setDetails(true)}><Icon name="info" />{text.details}</button>
              {link && <button type="button" data-blackboard-action="copy" onClick={copyLink}>
                <Icon name="copy" /><span role="status">{copyStatus === 'copied' ? text.copied : text.copyLink}</span>
              </button>}
              {copyStatus === 'manual' && <label>{text.manualCopy}
                <input readOnly value={link} onFocus={event => event.target.select()} />
              </label>}
              <button type="button" data-blackboard-action="fullscreen" onClick={() => {
                dialog.current.close();
                setFullscreen(true);
              }}><Icon name="expand" />{text.fullscreen}</button>
              {status === 'ready' && doc.html && blackboardId && (
                <button type="button" className="blackboard-delete" data-blackboard-action="erase"
                  onClick={() => { dialog.current.close(); void erase(); }}>
                  <Icon name="delete" />{text.deleteAction}
                </button>
              )}
            </>}
          </div>
        </dialog>
      </>}
    </header>
  );
}
