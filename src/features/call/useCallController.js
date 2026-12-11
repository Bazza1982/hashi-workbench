import { useEffect, useRef, useState } from 'react';
import {observeMediaLifecycle,desktopResumeRequired,resumeDesktopMedia} from '../workbench-runtime/mediaLifecycle.js';
import { createBrowserUuid } from '../../browserId.js';
import { callRouteErrorIsUnavailable, callScope, createCallApi } from './callApi.js';
import { createCallController } from './callController.js';
import { createCallMedia } from './callMedia.js';
import { createCallDiagnostics } from './callDiagnostics.js';
import { startVisiblePolling } from '../workbench-runtime/visiblePolling.js';
import { retainEqualJson } from '../workbench-runtime/stableValuePolicy.js';
import { createCallDurationClock } from './callDurationClock.js';
import {
  refreshModeCallAvailabilityInterval,
  refreshModeCallRouteInterval,
} from '../workbench-runtime/refreshModePolicy.js';

/** A confirmed hangup can precede the route owner's busy-state projection. */
export function startCallRouteSettlement({ read, publish,
  schedule = (callback, delay) => globalThis.setTimeout(callback, delay),
  cancel = timer => globalThis.clearTimeout(timer), delays = [700, 1800] } = {}) {
  if(typeof read!=='function' || typeof publish!=='function')return()=>{};
  let stopped=false,timer=null,index=0;
  const refresh=async()=>{
    let value=null;
    try{value=await read();}catch{}
    if(stopped)return;
    publish(value);
    if(value?.busy!==true || index>=delays.length)return;
    const delay=delays[index++];
    timer=schedule(()=>{timer=null;void refresh();},delay);
  };
  void refresh();
  return()=>{stopped=true;if(timer!==null)cancel(timer);timer=null;};
}

/** Discover an idle route after a renderer that loaded in the background becomes visible. */
export function startCallRouteDiscovery(refresh,{environment=globalThis,interval=5_000}={}) {
  if(typeof refresh!=='function')return()=>{};
  return startVisiblePolling(refresh,interval,{environment,immediate:true});
}

const TERMINAL_ROUTE_ERRORS = new Set([
  'call_auth_required', 'call_session_required', 'call_generation_changed',
]);

// A 409 `call_target_unavailable` means HASHI cannot resolve the Agent's
// configured call target right now; fixing that server-side configuration makes
// the same scope callable again, so the scope is re-probed a bounded number of
// times instead of once.  Returning to the tab re-arms this budget.
const RECOVERABLE_ROUTE_RETRY_DELAYS = [5_000, 30_000, 120_000];

/** F27: only an explicit disable hangs up an established call. Unknown availability does not. */
export function availabilityHangup(enabled) {
  return enabled === false ? 'availability_disabled' : null;
}

/**
 * Route reads tied to an invalid Session cannot recover by repeating unchanged
 * input: 401/403, the Session identity errors, and a route conflict that asks
 * for a new scope (`call_configuration_changed`, `call_scope_changed`) are
 * terminal for this dependency scope, and recovery arrives through the effect's
 * own dependencies (Session, configuration revision, Agent or connection),
 * which remount it.
 *
 * `call_target_unavailable` is the exception: HASHI also produces it while the
 * Agent's configured target is missing from this project, and repairing that
 * configuration on the server makes the same scope callable again with no local
 * change.  It is therefore not terminal; the controller re-probes it a bounded
 * number of times and re-arms when the tab regains focus.
 */
export function callRouteErrorIsTerminal(error) {
  if(callRouteErrorIsUnavailable(error))return false;
  return Number(error?.status) === 401 || Number(error?.status) === 403
    || Number(error?.status) === 409
    || TERMINAL_ROUTE_ERRORS.has(String(error?.message || error || ''));
}

export { callRouteErrorIsUnavailable };

const INITIAL_AVAILABILITY_STATE = Object.freeze({ status: 'unknown', verifiedAt: null, error: null });

export function useCallController({ connectionId, connectionScope, activeAgentId, states, agents, readOnly, pauseIdleProbes = false, phoneActive, language, onTranscript, onOpenAgent, onConfigure, configurationRevision = 0, refreshMode = 'normal' }) {
  const latest=useRef(); latest.current={connectionId,connectionScope,activeAgentId,states,agents,readOnly,phoneActive,language,onTranscript,onOpenAgent,onConfigure};
  const machine=useRef(null), pinnedConnectionScope=useRef(null), routeClient=useRef(createBrowserUuid());
  const durationClock=useRef(null);
  durationClock.current ||= createCallDurationClock();
  const previousRouteOccupancy=useRef(false);
  const [view,setView]=useState({visible:false,active:false,stage:'idle',rows:[]});
  const [enabled,setEnabled]=useState(null),[route,setRoute]=useState(null);
  const [availabilityState,setAvailabilityState]=useState(INITIAL_AVAILABILITY_STATE);
  const availabilityRef=useRef(null);
  const availabilityStateRef=useRef(INITIAL_AVAILABILITY_STATE);
  const updateAvailabilityState=(nextStatus,error=null,verifiedAt=availabilityStateRef.current.verifiedAt)=>{
    const cur=availabilityStateRef.current;
    if(cur.status===nextStatus && cur.error===error){
      // Refresh the observation without rerendering the Call UI on every poll.
      if(cur.verifiedAt!==verifiedAt)availabilityStateRef.current={...cur,verifiedAt};
      return;
    }
    const next={status:nextStatus,verifiedAt,error};
    availabilityStateRef.current=next;
    setAvailabilityState(next);
  };
  const [camera,setCamera]=useState(null);
  const diagnosticsRef=useRef(null),api=useRef(null);
  diagnosticsRef.current ||= createCallDiagnostics();
  api.current ||= createCallApi(globalThis.fetch,{diagnostics:diagnosticsRef.current});
  useEffect(()=>{
    availabilityRef.current=null;
    setEnabled(null);
    if(availabilityStateRef.current!==INITIAL_AVAILABILITY_STATE){
      availabilityStateRef.current=INITIAL_AVAILABILITY_STATE;
      setAvailabilityState(INITIAL_AVAILABILITY_STATE);
    }
  },[connectionId,connectionScope]);
  useEffect(()=>{
    if(readOnly || !connectionId)return undefined;
    let mounted=true,inFlight=false;
    const refresh=async()=>{
      if(inFlight || !mounted)return;
      inFlight=true;
      try {
        const response=await fetch(`/api/call/availability?connection_id=${encodeURIComponent(connectionId)}`,{cache:'no-store'});
        if(!response.ok) {
          throw new Error(`call_availability_http_${response.status}`);
        }
        const value=await response.json();
        if(!mounted)return;
        if(typeof value?.enabled==='boolean') {
          const nextStatus=value.enabled?'verified':'disabled';
          if(value.enabled!==availabilityRef.current) {
            availabilityRef.current=value.enabled;
            setEnabled(value.enabled);
          }
          updateAvailabilityState(nextStatus,null,Date.now());
        } else {
          const nextStatus=availabilityRef.current===null?'unknown':'stale';
          updateAvailabilityState(nextStatus,'call_availability_invalid');
        }
      } catch (error) {
        if(!mounted)return;
        const message=String(error?.message || 'call_availability_failed');
        const nextStatus=availabilityRef.current===null?'unknown':'stale';
        updateAvailabilityState(nextStatus,message);
      } finally {inFlight=false;}
    };
    const stop=startVisiblePolling(refresh,refreshModeCallAvailabilityInterval(refreshMode),{immediate:true});
    return()=>{mounted=false;stop();};
  },[connectionId,connectionScope,readOnly,refreshMode]);
  const readRoute=async(agentId=latest.current.activeAgentId)=>{
    if(enabled===null)throw new Error('call_connection_lost');
    if(!enabled)return {route:'phone',camera_available:false};
    const p=latest.current,scope=callScope(p.connectionId,agentId,p.states[agentId]);
    if(!scope || p.readOnly)throw new Error('call_session_required');
    const value=await api.current({...scope,client_id:routeClient.current,operation:'route'});
    if(latest.current.connectionId!==p.connectionId || latest.current.connectionScope!==p.connectionScope)throw new Error('call_connection_changed');
    return {...value,configuration_scope:{...scope,connection_scope:p.connectionScope}};
  };
  const routeReader=useRef();routeReader.current=readRoute;
  useEffect(()=>{
    // Both direct /call and away /phone occupy the same HASHI Call route.
    // A confirmed phone hangup can therefore leave the last projected route
    // briefly busy just like a direct hangup.  Settle either transition so the
    // launch buttons recover without requiring a page reload.
    const routeOccupied=Boolean(view.active || phoneActive);
    const justEnded=previousRouteOccupancy.current && !routeOccupied;
    previousRouteOccupancy.current=routeOccupied;
    if(!justEnded || !enabled || readOnly)return undefined;
    return startCallRouteSettlement({
      read:()=>routeReader.current(),
      publish:value=>setRoute(previous=>retainEqualJson(previous,value)),
    });
  },[view.active,phoneActive,enabled,readOnly,connectionId,connectionScope]);
  const selectedScope=callScope(connectionId,activeAgentId,states[activeAgentId]);
  useEffect(()=>{
    if(pauseIdleProbes && !view.active)return undefined;
    if(!enabled || readOnly) {
      setRoute(previous=>retainEqualJson(previous,enabled===false?{route:'phone',camera_available:false}:null));
      return undefined;
    }
    let active=true,inFlight=false,retries=0,retryTimer=null,quiet=false,recoverable=false,retryPending=false;
    let stopPolling=()=>{};
    setRoute(null);
    const documentHidden=()=>(globalThis.document?.visibilityState??'visible')==='hidden';
    const refresh=async()=>{
      // An overlapping call is not a successful read: saying so would reset
      // the bounded re-probe budget and turn it into an endless loop.
      if(!active || inFlight)return false;
      inFlight=true;
      try {
        const value=await routeReader.current();
        if(active)setRoute(previous=>retainEqualJson(previous,value));
      } catch(error) {
        if(active)setRoute(null);
        throw error;
      }
      finally {inFlight=false;}
      return true;
    };
    const probe=async()=>{
      try {if(await refresh())retries=0;}
      catch(error) {
        // A missing target is recoverable, not transient: it gets its own
        // bounded budget instead of the ordinary poll cadence.
        const unavailable=callRouteErrorIsUnavailable(error);
        if(!unavailable && !callRouteErrorIsTerminal(error))throw error;
        // A target HASHI has not been configured for yet can appear at any
        // time, so re-probe it a few times instead of only once; the budget
        // then expires and the scope falls silent (never a timed probe loop).
        if(unavailable && retries<RECOVERABLE_ROUTE_RETRY_DELAYS.length) {
          const delay=RECOVERABLE_ROUTE_RETRY_DELAYS[retries++];
          // Display work: a hidden tab owes the step instead of spending it in
          // the background, and spends it as soon as it is visible again.
          if(documentHidden()){retryPending=true;return;}
          retryTimer=globalThis.setTimeout(onRetryDue,delay);
          return;
        }
        // Authentication, Session identity and scope conflicts are terminal
        // for this exact dependency scope. A connection/Session/configuration
        // change remounts this effect and performs a fresh discovery with new
        // authority, so one rejected scope never probes forever.
        quiet=true;
        // Only an unreachable target clears on the server alone, so only it is
        // re-probed when the tab regains focus; a terminal scope keeps its one probe.
        recoverable=unavailable;
        stopPolling();
      }
    };
    const onRetryDue=()=>{
      retryTimer=null;
      if(!active)return;
      if(documentHidden()){retryPending=true;return;}
      // A transient failure here is an ordinary read failure: the cadence
      // poller owns transient retries, so it must not escape as an
      // unhandled rejection from a timer-started promise.
      probe().catch(()=>{});
    };
    // The pending re-probe timer *is* the gate: while it is armed the cadence
    // poller stays silent, so the bounded budget stays exactly bounded instead
    // of being topped up by an ordinary poll on the same tick.
    const onPoll=()=>retryTimer!==null?undefined:probe();
    const startPolling=()=>{
      stopPolling();
      // Keep the idle route reconciled too. A HASHI hot reload can make one
      // route read fail without changing the selected connection or Session;
      // polling lets the entry recover and also reflects calls started by a
      // different client without requiring a page reload.
      stopPolling=(!view.visible && !view.active)
        ? startCallRouteDiscovery(onPoll,{interval:refreshModeCallRouteInterval(refreshMode)})
        : startVisiblePolling(onPoll,refreshModeCallRouteInterval(refreshMode),{immediate:true});
    };
    // Regaining the tab is the recovery signal a server-side repair cannot
    // send: re-arm the exhausted budget and discover the route once more.
    const rearm=()=>{
      if(!active || !quiet || !recoverable)return;
      quiet=false;
      recoverable=false;
      retries=0;
      startPolling();
    };
    // Becoming visible again spends the owed re-probe step, so the budget is
    // never consumed while the page is hidden (the repository's zero
    // background-request rule for display work).
    const onVisibilityChange=()=>{
      if(!active)return;
      if(documentHidden()){
        if(retryTimer===null)return;
        globalThis.clearTimeout(retryTimer);
        retryTimer=null;
        retryPending=true;
        return;
      }
      if(retryPending){
        // The cadence poller may already hold the read on this same resume;
        // the step stays owed for the next return instead of being lost.
        if(inFlight)return;
        retryPending=false;
        probe().catch(()=>{});
        return;
      }
      rearm();
    };
    const browserWindow=globalThis.window;
    browserWindow?.document?.addEventListener?.('visibilitychange',onVisibilityChange);
    browserWindow?.addEventListener?.('focus',rearm);
    startPolling();
    return()=>{
      active=false;
      stopPolling();
      if(retryTimer!==null)globalThis.clearTimeout(retryTimer);
      retryTimer=null;
      retryPending=false;
      browserWindow?.document?.removeEventListener?.('visibilitychange',onVisibilityChange);
      browserWindow?.removeEventListener?.('focus',rearm);
    };
  },[enabled,readOnly,connectionId,connectionScope,activeAgentId,selectedScope?.session_id,selectedScope?.context_generation,view.visible,view.active,pauseIdleProbes,refreshMode,configurationRevision]);
  useEffect(()=>{
    const diagnostics=diagnosticsRef.current;
    const media=createCallMedia({diagnostics,onCamera:setCamera});
    const controller=createCallController({api:api.current,media,diagnostics,language:()=>latest.current.language,
      onChange:setView,
      onDuration:(seconds,options)=>durationClock.current?.update(seconds,options),
      onTranscript:(id,scope,reason)=>latest.current.onTranscript?.(id,scope,reason)});
    machine.current=controller;
    const offLifecycle=observeMediaLifecycle({
      onBackground:reason=>controller.pauseForBackground(reason),
      onSuspend:reason=>controller.pauseForBackground(reason),
      onForeground:reason=>controller.resumeFromBackground(reason),
      onQuit:()=>controller.end('explicit_quit'),
    });
    const pagehide=()=>{void controller.end('pagehide');};
    window.addEventListener('pagehide',pagehide);
    return()=>{offLifecycle();window.removeEventListener('pagehide',pagehide);controller.dispose();durationClock.current?.close();machine.current=null;};
  },[]);
  useEffect(()=>{
    const pinned=machine.current?.scope;if(!pinned || !view.active)return undefined;
    const now=callScope(connectionId,pinned.agent_id,states[pinned.agent_id]);
    // Scope identity changes are terminal for the pinned call.
    const identity=phoneActive?'phone_became_active':pinned.connection_id!==connectionId?'connection_changed':
      pinnedConnectionScope.current!==connectionScope?'connection_scope_changed':
      now?.session_id===pinned.session_id && now.context_generation!==pinned.context_generation?'context_generation_changed':null;
    // The selected conversation is a reading view, not the foreground binding.
    // Polls and media operations still validate the pinned Session on HASHI.
    if(identity){void machine.current.end(identity);return undefined;}
    // F27: a transient read-only projection (history navigation, a failed write
    // probe, a refresh) must not hang up an established call on its first sample.
    // Read-only is an authority loss, not a transient view state: a call cannot
    // operate without write authority, so an established call still ends at once.
    if(readOnly)void machine.current.end('read_only');
  },[connectionId,connectionScope,states,readOnly,phoneActive,view.active]);
  useEffect(()=>{const reason=availabilityHangup(enabled);if(reason && view.active)void machine.current?.end(reason);},[enabled,view.active]);
  const invoke=(method,...args)=>machine.current?.[method](...args);
  return {...view,cameraStream:camera,durationClock:durationClock.current,scope:machine.current?.scope,enabled,availabilityState,route,readRoute,
    prepareMedia:async options=>{if(desktopResumeRequired()&&!await resumeDesktopMedia())return false;return invoke('prepare',options);},
    launchFailed:(error,agentId)=>invoke('launchFailed',error,latest.current.agents.find(a=>a.id===agentId)),
    cameraAvailable:Boolean(route?.camera_available),
    async startDirect(agentId=latest.current.activeAgentId,withCamera=false,options={}) {
      const p=latest.current,controller=machine.current;
      if(desktopResumeRequired()&&!await resumeDesktopMedia())return false;
      if(!enabled || p.readOnly || p.phoneActive || !controller)return;
      if(controller.state.active){await controller.open();return;}
      if(controller.state.stage==='connecting')return;
      const nextScope=callScope(p.connectionId,agentId,p.states[agentId]);
      if(!nextScope){await controller.open(null,p.agents.find(a=>a.id===agentId));return false;}
      pinnedConnectionScope.current=p.connectionScope;
      if(await controller.open(nextScope,p.agents.find(a=>a.id===agentId),true))return controller.start(withCamera,options);
    },
    returnToCall:()=>invoke('open'),
    configure:()=>latest.current.onConfigure?.(machine.current?.scope?.agent_id || latest.current.activeAgentId),
    end:()=>invoke('end'),
    listen:async()=>{if(desktopResumeRequired()&&!await resumeDesktopMedia())return false;return invoke('listen');},
    mute:async()=>{if(desktopResumeRequired()&&!await resumeDesktopMedia())return false;return invoke('mute');},
    videoToggle:async()=>{if(desktopResumeRequired()&&!await resumeDesktopMedia())return false;return invoke('video');},
    switchCamera:()=>invoke('switchCamera'),
    minimize:()=>invoke('minimize'),hide:()=>invoke('hide'),
    stop:()=>invoke('stopSpeech'),retrySpeech:()=>invoke('retrySpeech'),
  };
}
