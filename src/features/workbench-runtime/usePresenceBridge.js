import {useEffect,useRef} from 'react';
import {createPresenceIntentController,presenceMediaSnapshot} from './presenceIntentController.js';
import {desktopContextProjection} from './useDesktopProjection.js';
import {simpleRequest} from '../simple-mode/simpleUpgradeApi.js';
import {usePresenceCaptions} from './usePresenceCaptions.js';

export async function readPresenceContext(controller,connectionId,instanceId,options={}) {
  const scope=desktopContextProjection(controller);
  if(scope.connection_id!==connectionId)throw new Error('desktop_connection_changed');
  return simpleRequest({id:scope.connection_id,...scope},'/presence/context?instance_id='+encodeURIComponent(instanceId),{cache:'no-store',signal:options.signal});
}

export function usePresenceBridge({controller,call,phone,launcher,activeAgentId,openAgent,offline,bridgeOnline,connectionScope}) {
  const latest=useRef();latest.current={hashi:controller.hashi,states:controller.stateMap,selecting:controller.hashiSelecting,
    controller,call,phone,launcher,activeAgentId,offline,bridgeOnline,connectionScope,selectConnection:controller.selectHashiConnection,selectSession:controller.selectConversationSession,openAgent};
  const machine=useRef(null),lastMedia=useRef(null);
  usePresenceCaptions(latest,(connection,instance)=>readPresenceContext(latest.current.controller,connection,instance));
  useEffect(()=>{
    const bridge=globalThis.hashiPresence;
    if(!bridge)return;
    const value=createPresenceIntentController({
      getSnapshot:()=>latest.current,
      selectConnection:id=>latest.current.selectConnection(id),selectSession:(agent,id)=>latest.current.selectSession(agent,id),
      openAgent:id=>latest.current.openAgent(id),
      readContext:(connectionId,instanceId,options)=>readPresenceContext(latest.current.controller,connectionId,instanceId,options),
    });
    machine.current=value;
    const off=bridge.onIntent(intent=>{void value.handle(intent).then(receipt=>bridge.complete(receipt)).catch(()=>{});});
    return()=>{off();value.dispose();machine.current=null;};
  },[]);
  useEffect(()=>{machine.current?.update();});
  const ids=(controller.hashi.connections || []).filter(c=>c.enabled!==false)
      .map(c=>c.authenticated_instance_id).filter(Boolean);
    const active=controller.hashi.authenticated_instance_id;
    if(active && !ids.includes(active))ids.push(active);
  const media=presenceMediaSnapshot(latest.current);
  if(media)lastMedia.current=media;
  // F29: Presence routes an intent by the instance ids a desktop profile claims.
  // Publishing [] while HASHI was unreachable hid a running Workbench from
  // Presence, so "Open Workbench" had no route to it at all. These ids are only
  // the locally known (last authenticated) identities; publishing one does not
  // claim HASHI is reachable, and the intent handler still checks that.
  const publication=JSON.stringify({instances:[...new Set(ids)].slice(0,16),media:lastMedia.current});
  useEffect(()=>{void globalThis.hashiPresence?.publish(JSON.parse(publication)).catch(()=>{});},[publication]);
}
