import {useCallback,useEffect,useId,useRef,useState} from 'react';
import {requestCommandUI} from '../command-menu/commandMenuClient.js';
import {normalizeCommandMenu} from '../command-menu/commandMenuPolicy.js';
import {CommandMenuRows} from '../command-menu/CommandMenuControls.jsx';
import CommandMenuInputs from '../command-menu/CommandMenuInputs.jsx';
import {parseTelegramHtml} from '../chat-panel/telegramHtmlPolicy.js';
import {serviceSetupText,serviceSetupError,extractReadOnlySetupErrorCode} from './serviceSetupText.js';
import {liveCallAvailabilityText} from '../live-call/liveCallText.js';
import './serviceSetup.css';

function settingsText(value){
  const plain=nodes=>nodes.map(n=>typeof n==='string'?n:(n.children?plain(n.children):n.type==='break'?'\n':n.value || '')).join('');
  return plain(parseTelegramHtml(value || ''));
}
export async function requestServiceSetup(scope,entrypoint,operation,{signal,fetchImpl=fetch}={}){
  const uncertain=operation.operation.startsWith('save_');
  let response,payload;
  try{
    response=await fetchImpl('/api/media-services/operation',{method:'POST',credentials:'same-origin',
      redirect:'error',cache:'no-store',signal,headers:{'Content-Type':'application/json',Accept:'application/json'},
      body:JSON.stringify({connection_id:scope.connection_id,agent_id:scope.agent_id,session_id:scope.session_id,
        context_generation:scope.context_generation,entrypoint,...operation})});
    if(!(response.headers.get('content-type') || '').includes('application/json'))throw Error();
    payload=await response.json();
  }catch(error){
    if(signal?.aborted)throw error;
    const code=uncertain?'setup_outcome_unknown':'setup_read_failed';
    throw Object.assign(Error(code),{code});
  }
  if(!response.ok || payload?.ok!==true)throw Object.assign(Error(payload?.error_code || 'setup_read_failed'),{code:payload?.error_code || 'setup_read_failed'});
  return payload;
}
/**
 * F51: only a write whose outcome is unknown may lock the form. A definite
 * rejection is an ordinary error message and the form stays usable.
 */
export function serviceSetupLockedAfterFailure(error){
  return error?.code === 'setup_outcome_unknown';
}
/** Canonical settings remain backend-owned; this view never persists credentials. */
export default function ServiceSetup({scope,entrypoint,language='en',busy=false,canStart=false,onStart,onClose,onChanged,readOnly=false,capability=null,availabilityState=null}){
  const t=serviceSetupText(language),title=useId(),dialog=useRef(null),lifetime=useRef(null),inFlight=useRef(false);
  // F50: pending/in-flight belongs to one request. A delayed initial menu load must
  // not release the state of a save the user has already started.
  const pendingTicket=useRef(0);
  const [status,setStatus]=useState(null),[menu,setMenu]=useState(null),[copy,setCopy]=useState('');
  const [pending,setPending]=useState(false),[notice,setNotice]=useState(''),[failed,setFailed]=useState(false);
  const [inputs,setInputs]=useState({});
  const [locked,setLocked]=useState(false),[key,setKey]=useState(''),[selected,setSelected]=useState('');
  const [result,setResult]=useState(null),[binding,setBinding]=useState(null),[expired,setExpired]=useState(false);
  const context={connectionId:scope.connection_id,language,sessionId:scope.session_id,contextGeneration:scope.context_generation};
  const callAvailabilityKey=({verified:'callAvailabilityVerified',stale:'callAvailabilityStale',
    disabled:'callAvailabilityDisabled',unknown:'callAvailabilityUnknown'})[availabilityState?.status] || 'callAvailabilityUnknown';
  const command=async(operation,signal)=>{
    const response=await requestCommandUI(scope.agent_id,operation,context,{signal});
    if(!response.ok)throw Error('setup_command_failed');
    const messages=response.payload.messages || [];
    const next=messages.map(m=>normalizeCommandMenu(m.command_ui)).filter(Boolean).at(-1);
    return {menu:next,copy:messages.map(m=>settingsText(m.text)).filter(Boolean).join('\n\n')};
  };
  const load=useCallback(async(options)=>{
    if(readOnly){setPending(false);setFailed(false);setKey('');setInputs({});setLocked(true);setNotice(t.offline);setStatus(null);setMenu(null);setCopy('');return;}
    if(inFlight.current)return;
    const owner=lifetime.current;if(!owner || owner.signal.aborted)return;
    const ticket=++pendingTicket.current;
    const keepNotice=options?.keepNotice || '';
    inFlight.current=true;setPending(true);setNotice('');setFailed(false);setKey('');setInputs({});setResult(null);
    // F50: apply each source as soon as it settles. A slow Agent command must not
    // blank the canonical service status or hold the dialog in "loading", and an
    // aborted load must still release its pending flag.
    const settled=(promise,apply)=>promise.then(value=>{if(!owner.signal.aborted)apply(value,null);return value;},
      error=>{if(!owner.signal.aborted)apply(null,error);});
    let statusErrorCode='';
    let commandErrorCode='';
    const isGenericReadError=code=>!code || code==='setup_read_failed' || code==='setup_upstream_failed';
    try{
      await Promise.all([
        settled(requestServiceSetup(scope,entrypoint,{operation:'status'},{signal:owner.signal}),(value,error)=>{
          // The canonical status is what the form needs; release the dialog as soon
          // as it arrives instead of waiting for a slow Agent command. Only the
          // request that still owns the pending state may release it.
          if(pendingTicket.current===ticket){inFlight.current=false;setPending(false);}
          if(!value){
            statusErrorCode=error?.code || '';
            const effectiveCode=isGenericReadError(statusErrorCode) && commandErrorCode?commandErrorCode:statusErrorCode;
            setStatus(null);setLocked(true);setNotice(serviceSetupError(effectiveCode,language));setFailed(true);return;
          }
          setStatus(value);setBinding(value.binding || null);
          setSelected(value.services?.find(s=>s.credential_editable)?.id || '');
          setLocked(false);
          // F51: a definite rejection stays visible after the canonical re-read.
          if(keepNotice){setNotice(keepNotice);setFailed(true);}
        }),
        settled(command({op:'open',command:'/'+entrypoint},owner.signal),(value,error)=>{
          if(!value){setMenu(null);setCopy(t.commandFailed);return;}
          const readOnlyError=extractReadOnlySetupErrorCode(value.copy);
          if(readOnlyError){
            commandErrorCode=readOnlyError;
            setMenu(null);setCopy('');
            if(isGenericReadError(statusErrorCode) || statusErrorCode===readOnlyError){
              setNotice(serviceSetupError(readOnlyError,language));setFailed(true);
            }
            return;
          }
          setMenu(value.menu);setCopy(value.copy);
        }),
      ]);
    }finally{
      if(pendingTicket.current===ticket && !owner.signal.aborted){inFlight.current=false;setPending(false);}
    }
  },[scope.connection_id,scope.agent_id,scope.session_id,scope.context_generation,entrypoint,language,readOnly]);
  useEffect(()=>{
    const owner=new AbortController();lifetime.current=owner;inFlight.current=false;
    dialog.current?.showModal?.();void load();
    return()=>{owner.abort();dialog.current?.close?.();};
  },[load]);
  useEffect(()=>{
    const remaining=(menu?.expires_at || 0)-Date.now();setExpired(remaining<=0);
    if(remaining<=0)return;
    const timer=setTimeout(()=>setExpired(true),Math.min(remaining,2147483647));
    return()=>clearTimeout(timer);
  },[menu?.expires_at,menu?.revision]);
  const run=async operation=>{
    if(readOnly || inFlight.current || locked || !status)return;
    const owner=lifetime.current,ticket=++pendingTicket.current;
    inFlight.current=true;setPending(true);setNotice('');setFailed(false);setResult(null);
    const mutating=operation.operation!=='test';
    if(mutating)setKey('');
    let refreshAfterFailure=false,rejection='';
    try{
      const value=await requestServiceSetup(scope,entrypoint,{...operation,expected_revision:status.revision,connection_key:status.connection_key},{signal:owner.signal});
      if(owner.signal.aborted)return;
      if(operation.operation==='test'){setResult(value);if(value.results?.some(item=>item.ok))onChanged?.();}
      else{setStatus(value);setBinding(value.binding || null);
        setSelected(previous=>value.services?.find(s=>s.id===previous && s.credential_editable)?.id
          || value.services?.find(s=>s.credential_editable)?.id || '');
        setNotice(t.saved);onChanged?.();}
    }catch(error){
      if(!owner.signal.aborted){
        rejection=serviceSetupError(error.code || '',language);
        setFailed(true);setNotice(rejection);
        // F51: only an unknown write outcome locks the form. A definite rejection
        // keeps it usable after the canonical status is re-read.
        if(mutating && serviceSetupLockedAfterFailure(error))setLocked(true);
        else if(mutating)refreshAfterFailure=true;
      }
    }finally{if(pendingTicket.current===ticket && !owner.signal.aborted){inFlight.current=false;setPending(false);}}
    if(refreshAfterFailure && !owner.signal.aborted)await load({keepNotice:rejection});
  };
  const act=async button=>{
    if(readOnly || inFlight.current || expired || locked)return;
    const field=button.text_input,inputText=field?(inputs[button.button_id] ?? field.value):undefined;
    if(field && !inputText.trim()){setNotice(field.label);return;}
    const owner=lifetime.current,ticket=++pendingTicket.current;
    inFlight.current=true;setPending(true);setNotice('');setFailed(false);setKey('');setResult(null);
    try{
      const value=await command({op:'act',menu_id:menu.menu_id,revision:menu.revision,
        connection_key:menu.connection_key,button_id:button.button_id,...(field?{input_text:inputText}:{})},owner.signal);
      if(owner.signal.aborted)return;
      setMenu(value.menu);setCopy(value.copy);onChanged?.();
    }catch{if(!owner.signal.aborted){setNotice(t.unknown);setFailed(true);}}
    // F51: the refresh below re-reads the canonical menu and status; that read,
    // not the failed action by itself, decides whether the dialog stays locked.
    finally{if(pendingTicket.current===ticket && !owner.signal.aborted){inFlight.current=false;setPending(false);}}
    if(!owner.signal.aborted)await load();
  };
  const credential=status?.services?.find(s=>s.id===selected && s.credential_editable);
  const start=async()=>{
    if(readOnly || inFlight.current || pending || busy || !canStart || locked)return;
    const owner=lifetime.current,ticket=++pendingTicket.current;
    inFlight.current=true;setPending(true);
    try{const value=await onStart?.();if(owner.signal.aborted)return;
      const started=value===true || value?.ok===true;
      const nextStep=entrypoint==='translate' && value?.next==='translation_setup';
      if(started || nextStep)onClose?.();else{setNotice(t.notConnected);setFailed(true);}}
    catch(error){if(!owner.signal.aborted){setNotice(serviceSetupError(error?.code || '',language));setFailed(true);}}
    finally{if(pendingTicket.current===ticket && lifetime.current===owner){inFlight.current=false;if(!owner.signal.aborted)setPending(false);}}
  };
  return <dialog ref={dialog} className="service-setup" aria-labelledby={title}
    onCancel={event=>{event.preventDefault();onClose?.();}}>
    <header><h2 id={title}>{t[entrypoint]}</h2><p>{t.title}</p></header>
    {pending?<p role="status">{t.loading}</p>:null}
    <p role="status">{busy?t.busy:entrypoint==='call' && availabilityState?t[callAvailabilityKey]
      :canStart || status?.configured?t.configured:t.notConnected}</p>
    {entrypoint==='call' && status?.configured && !canStart && !busy && !pending && !locked && (!availabilityState || availabilityState.status==='verified')
      ?<p role="status">{t.callRouteNotReady}</p>:null}
    {capability?.unavailable_reason || capability?.availability?.reason
      ?<p role="status">{liveCallAvailabilityText(capability,language)}</p>:null}
    {status?.services?.map(service=><p key={service.id}><strong>{service.label || service.id}</strong>
      {service.model?' · '+service.model:''}{service.endpoint?<small>{service.endpoint}</small>:null}</p>)}
    {notice?<p role={failed?'alert':'status'}>{notice}</p>:null}
    <section aria-label={t.settings}><h3>{t.settings}</h3>
      {copy?<p className="service-setup-copy">{copy}</p>:null}
      {menu?<><CommandMenuInputs rows={menu.rows} values={inputs} blocked={pending || expired || locked}
        onChange={(id,value)=>setInputs(old=>({...old,[id]:value}))}/>
        <CommandMenuRows rows={menu.rows} blocked={pending || expired || locked} disabledLabel={t.menuExpired} onAction={act}/></>:null}
      {expired && menu?<p role="status">{t.menuExpired}</p>:null}
      {status?.services?.some(s=>s.credential_editable)?<form onSubmit={event=>{event.preventDefault();
        void run({operation:'save_key',service_id:selected,api_key:key});}}>
        {status.services.filter(s=>s.credential_editable).length>1?<select aria-label={t.service} value={selected}
          disabled={pending || locked} onChange={event=>{setSelected(event.target.value);setKey('');}}>
          {status.services.filter(s=>s.credential_editable).map(s=><option key={s.id} value={s.id}>{s.label || s.id}</option>)}</select>:null}
        <label>{t.key}<input type="password" autoComplete="new-password" value={key} maxLength={4096}
          disabled={pending || locked} onChange={event=>setKey(event.target.value)}/></label>
        <p>{t.shared}</p><button type="submit" disabled={pending || locked || !key.trim() || !credential}>{t.save}</button>
      </form>:null}
      {binding?<form onSubmit={event=>{event.preventDefault();void run({operation:'save_binding',binding});}}>
        {['node_id','base_url','service_id'].map((field,index)=><label key={field}>{[t.node,t.endpoint,t.service][index]}
          <input value={binding[field] || ''} maxLength={field==='base_url'?2048:120} disabled={pending || locked}
            onChange={event=>setBinding(old=>({...old,[field]:event.target.value}))}/></label>)}
        <label>{t.location}<select value={binding.location || 'lan'} disabled={pending || locked}
          onChange={event=>setBinding(old=>({...old,location:event.target.value}))}>
          <option value="local">{t.local}</option><option value="lan">{t.lan}</option></select></label>
        <label><input type="checkbox" checked={binding.authenticated===true} disabled={pending || locked}
          onChange={event=>setBinding(old=>({...old,authenticated:event.target.checked}))}/>{t.authentication}</label>
        <details><summary>{t.advanced}</summary><label>{t.discovery}
          <input value={binding.manifest_path || ''} maxLength={1024} disabled={pending || locked}
            onChange={event=>setBinding(old=>({...old,manifest_path:event.target.value}))}/></label></details>
        <button type="submit" disabled={pending || locked || !binding.node_id || !binding.base_url || !binding.service_id}>{t.saveService}</button>
      </form>:null}
    </section>
    <section>
      <button type="button" disabled={pending || locked || !status} onClick={()=>void run({operation:'test'})}>{t.test}</button>
      {result?.results?.map(item=><p key={item.id} role={item.ok?'status':'alert'}>{item.label || item.id}: {item.ok?t.passed:serviceSetupError(item.error_code || '',language)}</p>)}
    </section>
    <footer><button type="button" disabled={pending} onClick={()=>{onChanged?.();void load();}}>{t.refresh}</button>
      <button type="button" onClick={onClose}>{t.close}</button>
      <button type="button" disabled={pending || busy || locked || !canStart} onClick={()=>void start()}>{t.start}</button></footer>
  </dialog>;
}
