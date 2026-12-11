/** Bind an incoming retrieval result to its original conversation, never a draft. */
import {FILESHARE_ID} from '../../../shared/fileshare_contract.js';
export function getfilePresentation(payload,{connectionId,agentId,view={}}={}) {
  const result=payload?.file_library,receipt=result?.receipt;
  if(!result || !receipt || receipt.version!==1 || receipt.agent_id!==agentId
    || !connectionId || !receipt.session_id || !Number.isSafeInteger(receipt.context_generation)
    || view.sessionId && view.sessionId!==receipt.session_id
    || view.contextGeneration!==undefined && view.contextGeneration!==receipt.context_generation
    || result.file && !FILESHARE_ID.test(result.file.file_id))return null;
  return {...result,agentId,connectionId,sessionId:receipt.session_id,contextGeneration:receipt.context_generation};
}
export function getfileRefreshScope(result) {
  return {connection_id:result.connectionId,agent_id:result.agentId,
    session_id:result.sessionId,context_generation:result.contextGeneration};
}
/** Reopen only the original conversation's menu; never retry a send or invent a source. */
export function getfileRecoveryOperation(result,{connectionId,view={}}={}) {
  if(!result?.agentId || !connectionId || result.connectionId!==connectionId
    || !view.sessionId || result.sessionId!==view.sessionId
    || !Number.isSafeInteger(view.contextGeneration)
    || result.contextGeneration!==view.contextGeneration)return null;
  return {op:'open',command:'/getfile'};
}
