import { useLayoutEffect, useRef, useState } from 'react';
import { watchHubPresence } from '../workbench-runtime/hubPresence.js';
import { hubPresenceText } from './hubPresenceText.js';
import './hubPresence.css';

const returnPath = '/__hub/return';

export default function HubPresence({ language }) {
  const [state, setState] = useState(null);
  const dialog = useRef(null);
  useLayoutEffect(() => watchHubPresence({
    onState: setState,
    home: () => window.location.replace(returnPath),
  }), []);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    return () => node.close();
  }, [Boolean(state)]);
  if (!state) return null;
  const text = hubPresenceText(language);
  return <dialog ref={dialog} className="hub-presence" aria-labelledby="hub-presence-status"
    dir={language === 'ar' ? 'rtl' : 'ltr'} onCancel={event => event.preventDefault()}>
    <p role="status" id="hub-presence-status">{text[state]}</p>
    {state !== 'checking' && <a href={returnPath}>{text.back}</a>}
  </dialog>;
}
