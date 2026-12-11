import {fingerprintText} from '../../../shared/chat_draft_contract.js';
import {projectTranscriptRows,TERMINAL_PHASES} from '../live-call/liveCallPolicy.js';
import {telegramHtmlText} from '../chat-panel/telegramHtmlPolicy.js';
import {presenceMediaSnapshot} from './presenceIntentController.js';

const same=(scope,target)=>scope && target &&
  String(scope.instance_id||'').toLowerCase()===String(target.instance_id||'').toLowerCase() &&
  ['agent_id','session_id','context_generation'].every(key=>scope[key]===target[key]);
const id=(kind,value)=>kind+':'+fingerprintText(String(value));
/** Public, current content only. It never starts playback or acquires an input device. */
export function presenceCaptionCandidate({call,phone,states,hashi},target,{phonePlaying=false}={}) {
  if(!target)return null;
  const media=presenceMediaSnapshot({call,phone,hashi});
  if(call?.active && media?.transport==='call' && same(media,target)) {
    if(call.spokenText && ['speaking','preparing'].includes(call.stage))return {
      caption_id:id('call',[call.callId,call.turn?.turn_id,call.spokenKind].join(':')),
      speaker:'assistant',phase:call.stage==='speaking'?'playing':'preparing',
      text:call.spokenText,source:'call',call_id:call.callId,speech_id:call.turn?.turn_id||'',
    };
    const row=(call.rows||[]).filter(r=>r.speaker==='user'&&typeof r.text==='string').at(-1);
    return row?{caption_id:id('call-user',[call.callId,row.turn_id,row.event_id].join(':')),
      speaker:'user',phase:'final',text:row.text,source:'call',call_id:call.callId,speech_id:''}:null;
  }
  const projection=phone?.projection;
  if((phone?.activeCall || phone?.ending) && media?.transport==='phone' && same(media,target)) {
    if(TERMINAL_PHASES.has(projection.phase))return null;
    const row=projectTranscriptRows(projection).filter(r=>!r.unconfirmed&&r.text).at(-1);
    if(!row)return null;
    return {caption_id:id('phone',[projection.scope.call_id,row.speaker,row.sourceIds?.[0]||row.provider_event_id].join(':')),
      speaker:row.speaker,phase:row.speaker==='user'?(row.durable?'final':'draft'):
        phone?.outputStopped?'final':phonePlaying?'playing':'preparing',
      text:row.text,source:'phone',call_id:projection.scope.call_id,speech_id:''};
  }
  const state=states?.[target.agent_id];
  if(state?.sessionId!==target.session_id || state?.contextGeneration!==target.context_generation)return null;
  const rows=(state.messages||[]).filter(m=>['user','assistant'].includes(m.role) &&
    !m.optimistic && !m.presentationOnly && m.deliveryClass!=='internal' && !m.commandUI &&
    m.presentationEnabled!==false && !['thinking','commentary','status','command','tool','call'].includes(m.channel) &&
    (!m.sessionId || m.sessionId===target.session_id) &&
    (m.contextGeneration===null || m.contextGeneration===undefined || m.contextGeneration===target.context_generation) &&
    typeof m.content==='string' && m.content &&
    (m.messageRef || m.logicalId || m.requestId));
  const message=rows.at(-1);
  if(!message)return null;
  return {caption_id:message.role+':'+(message.requestId||message.messageRef||message.logicalId),
    speaker:message.role,phase:'final',
    text:message.plainContent??(message.contentFormat==='telegram-html'?telegramHtmlText(message.content):message.content),
    source:'text',call_id:'',speech_id:'',message_id:message.messageRef||message.logicalId||message.requestId};
}

export function wireCaption(candidate,target,sequence) {
  if(!candidate)return null;
  const {message_id,...publicCaption}=candidate;
  const canonicalTarget=Object.fromEntries(['instance_id','agent_id','session_id','context_generation','route_revision'].map(key=>[key,target[key]]));
  return {target:canonicalTarget,...publicCaption,sequence};
}
