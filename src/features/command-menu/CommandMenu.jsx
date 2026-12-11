import { memo, useEffect, useRef, useState } from 'react';
import { normalizeCommandMenu } from './commandMenuPolicy.js';
import { useCommandMenuContext } from './CommandMenuContext.jsx';
import { CommandMenuRows, CommandMenuFooter } from './CommandMenuControls.jsx';
import CommandMenuInputs from './CommandMenuInputs.jsx';

export default memo(function CommandMenu({ agentId, menu: raw, ui }) {
  const context = useCommandMenuContext();
  const menu = normalizeCommandMenu(raw);
  const [pending, setPending] = useState(false);
  const [inputs,setInputs] = useState({});
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState(false);
  const [hidden, setHidden] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const remaining = (menu?.expires_at || 0) - Date.now();
    setExpired(remaining <= 0);
    setFailed(false);
    setNotice('');
    setHidden(false);
    const timer = setTimeout(() => setExpired(true), Math.max(0, Math.min(remaining, 2147483647)));
    return () => clearTimeout(timer);
  }, [menu?.menu_id, menu?.revision, menu?.expires_at]);
  if (hidden || !menu || ((!menu.rows.length || menu.closed) && !notice)) return null;
  const blocked = !context?.onAction || pending || expired || failed;
  async function act(buttonId, close = false) {
    if (inFlight.current || blocked) return;
    const field=menu.rows.flat().find(button=>button.button_id===buttonId)?.text_input;
    const inputText=field ? (inputs[buttonId] ?? field.value) : undefined;
    if(field && !inputText.trim()){setNotice(field.label);return;}
    inFlight.current = true; setPending(true); setNotice('');
    try {
      const result = await context.onAction(agentId, {
        op: close ? 'close' : 'act', menu_id: menu.menu_id, revision: menu.revision,
        connection_key: menu.connection_key, ...(close ? {} : { button_id: buttonId }),
        ...(field?{input_text:inputText}:{}),
      });
      if (mounted.current) setNotice((result.notifications || []).map((item) => String(item.text || '')).join('\n'));
    } catch (error) {
      if (mounted.current) {
        setFailed(true);
        const code = String(error?.code || error?.message || '');
        setNotice(/expired|stale|closed|connection_changed|handler_changed/.test(code)
          ? ui.commandMenuExpired : ui.commandMenuFailed);
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(false);
    }
  }
  return <div className="command-menu" aria-busy={pending}>
    <CommandMenuInputs rows={menu.rows} values={inputs} blocked={blocked}
      onChange={(id,value)=>setInputs(old=>({...old,[id]:value}))}/>
    <CommandMenuRows rows={menu.rows} blocked={blocked} disabledLabel={ui.commandMenuDisabled}
      onAction={button => act(button.button_id)} />
    <CommandMenuFooter ui={ui} pending={pending} onClose={() => {
        if (menu.closed || expired || failed || !context?.onAction) setHidden(true);
        else void act(null, true);
      }} />
    {expired ? <p role="status">{ui.commandMenuExpired}</p> : null}
    {notice ? <p role={failed ? 'alert' : 'status'}>{notice}</p> : null}
  </div>;
});
