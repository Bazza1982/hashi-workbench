import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { requestCommandUI } from '../command-menu/commandMenuClient.js';
import { normalizeCommandMenu } from '../command-menu/commandMenuPolicy.js';
import { CommandMenuRows } from '../command-menu/CommandMenuControls.jsx';
import { translateText } from './translateText.js';
import { TranslationIcon } from './TranslationUI.jsx';
import './translate.css';

/** Direction choices and writes come from the existing /translate command owner. */
export default function TranslationSetup({scope,language='en',canStart=false,onStart,onClose,onOpenSetup=null}) {
  const t=translateText(language),titleId=useId(),descriptionId=useId();
  const dialog=useRef(null),inFlight=useRef(null),lifetime=useRef(null);
  const [menu,setMenu]=useState(null),[pending,setPending]=useState(false),[failed,setFailed]=useState(false);
  const [expired,setExpired]=useState(false),[starting,setStarting]=useState(false),[startFailed,setStartFailed]=useState(false);
  const context={connectionId:scope.connection_id,language,sessionId:scope.session_id,contextGeneration:scope.context_generation};
  const send=useCallback(async operation=>{
    const owner=lifetime.current,signal=owner?.signal;
    if(!signal || signal.aborted || inFlight.current===owner)return;
    inFlight.current=owner;setPending(true);setFailed(false);setStartFailed(false);
    try {
      const result=await requestCommandUI(scope.agent_id,operation,context,{signal});
      if(signal.aborted)return;
      if(!result.ok)throw Error('translation_settings_unavailable');
      const menus=(result.payload.messages || []).map(message=>normalizeCommandMenu(message.command_ui)).filter(Boolean);
      const next=menus.at(-1);
      if(!next || next.closed)throw Error('translation_settings_unavailable');
      setMenu(previous=>previous?.menu_id===next.menu_id && previous.revision>next.revision?previous:next);
    } catch {
      if(!signal.aborted)setFailed(true);
    } finally {
      if(inFlight.current===owner)inFlight.current=null;
      if(!signal.aborted)setPending(false);
    }
  },[scope.connection_id,scope.agent_id,scope.session_id,scope.context_generation,language]);
  useEffect(()=>{
    const abort=new AbortController();lifetime.current=abort;
    dialog.current?.showModal?.();
    void send({op:'open',command:'/translate',ephemeral:true});
    return()=>{abort.abort();dialog.current?.close?.();};
  },[send]);
  useEffect(()=>{
    const remaining=(menu?.expires_at || 0)-Date.now();setExpired(remaining<=0);
    if(remaining<=0)return;
    const timer=setTimeout(()=>setExpired(true),Math.min(remaining,2147483647));
    return()=>clearTimeout(timer);
  },[menu?.expires_at,menu?.revision]);
  const blocked=pending || starting || failed || expired;
  const start=async()=>{
    if(blocked || !menu || !canStart || inFlight.current)return;
    const owner=lifetime.current;
    inFlight.current=owner;setStarting(true);setStartFailed(false);
    try {
      const result=await onStart?.();
      if(lifetime.current?.signal.aborted)return;
      if(result?.ok)onClose?.();else setStartFailed(true);
    } catch {if(!lifetime.current?.signal.aborted)setStartFailed(true);}
    finally {if(inFlight.current===owner)inFlight.current=null;if(!owner?.signal.aborted)setStarting(false);}
  };
  return <dialog ref={dialog} className="translation-setup" aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={event=>{event.preventDefault();onClose?.();}}>
    <header><TranslationIcon/><h2 id={titleId}>{t.title}</h2></header>
    <p id={descriptionId}>{t.privacy}</p>
    <section aria-label={t.direction} aria-busy={pending}>
      <h3>{t.direction}</h3>
      <p className="translation-direction-hint">{t.directionHint}</p>
      {pending?<p role="status">{t.loading}</p>:null}
      {menu?<CommandMenuRows rows={menu.rows} blocked={blocked} disabledLabel={t.unavailable} onAction={button=>send({
        op:'act',menu_id:menu.menu_id,revision:menu.revision,connection_key:menu.connection_key,button_id:button.button_id,ephemeral:true,
      })}/>:null}
      {failed || expired && menu?<p role="alert">{t.settingsUnavailable}</p>:null}
    </section>
    {starting?<p role="status">{t.loading}</p>:!canStart?<p role="status">{t.busy}</p>:null}
    {startFailed?<p role="alert">{t.startFailed}</p>:null}
    <footer>
      {(failed || startFailed || (expired && menu)) && typeof onOpenSetup==='function'?<button type="button" data-ui-variant="secondary"
        data-testid="translation-open-setup"
        onClick={()=>{onClose?.();onOpenSetup('translate');}}>{t.openSetup}</button>:null}
      <button type="button" data-ui-variant="quiet" disabled={pending || starting} onClick={()=>void send({op:'open',command:'/translate',ephemeral:true})}>{t.refresh}</button>
      <button type="button" data-ui-variant="quiet" onClick={onClose}>{t.close}</button>
      <button type="button" data-ui-variant="primary" disabled={blocked || !menu || !canStart} onClick={()=>void start()}>{t.start}</button>
    </footer>
  </dialog>;
}
