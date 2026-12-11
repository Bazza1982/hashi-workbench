import { FILESHARE_ID, fileShareContentUrl } from '../../../shared/fileshare_contract.js';
import { MAX_CHAT_DRAFT_ATTACHMENT_BYTES, MAX_CHAT_DRAFT_ATTACHMENTS, MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES } from '../../../shared/chat_draft_contract.js';
import * as policy from '../chat-panel/composerDraftPolicy.js';
import * as sync from '../chat-panel/composerDraftSync.js';

// Receipts contain scoped descriptors, never file bytes or draft text.
// Retain uncertain attempts instead of destructive rollback or restaging.
const flights = new Map();
function partial(code = 'fileshare_draft_pending') {
  const error = new Error(code); error.code = code; error.partial = true; return error;
}
function saveReceipt(key, receipt) {
  if (!globalThis.localStorage) throw new Error('fileshare_handoff_storage');
  globalThis.localStorage.setItem(key, JSON.stringify(receipt));
}
function readReceipt(key) {
  const raw = globalThis.localStorage?.getItem(key);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (value.version !== 1 || !['preparing','staged','attached'].includes(value.phase)
      || !Array.isArray(value.staged) || (value.phase === 'preparing' ? value.staged.length !== 0 : value.staged.length < 1 || value.staged.length > MAX_CHAT_DRAFT_ATTACHMENTS)
      || value.staged.some(item=>item?.type !== 'draft' || typeof item.attachment?.attachment_id !== 'string')) throw new Error('schema');
    return value;
  } catch { throw partial(); }
}
async function handoff(files, options, receiptKey, key, scope) {
  const {isCurrent = () => true} = options;
  let receipt = readReceipt(receiptKey);
  try {
    if (receipt?.phase === 'preparing') throw partial('fileshare_draft_staging_unknown');
    if (receipt?.phase === 'attached') {
      const recovered = await sync.recoverDraftAttachmentHandoff(scope,key,receipt.staged);
      if (recovered?.ok) {
        globalThis.localStorage.removeItem(receiptKey);
        return {key,scope};
      }
      if (recovered && !recovered.ok) throw partial();
    }
    const pulled = await sync.pullDraftFromServer(scope,key,policy.readComposerDraft(key),{
      attachmentIds:sync.draftAttachmentIds(policy.readComposerDraftAttachments(key)),
    });
    if (pulled.conflict || pulled.error || pulled.offline || pulled.stale || pulled.ok === false) {
      if (receipt) throw partial();
      const code = pulled.offline ? 'fileshare_draft_offline'
        : pulled.stale ? 'fileshare_draft_stale'
        : pulled.error ? 'fileshare_draft_unavailable'
        : 'fileshare_draft_conflict';
      const error = new Error(code);
      error.code = code;
      throw error;
    }
    if (!isCurrent()) throw new Error('fileshare_target_changed');
    if (receipt?.phase === 'attached') {
      const currentIds = sync.draftAttachmentIds(policy.readComposerDraftAttachments(key));
      if (!receipt.staged.every(item => currentIds.includes(item.attachment?.attachment_id))) {
        // A reload/another editor may have removed or sent this draft.
        // Do not resurrect it or discard evidence of the uncertain attempt.
        throw partial();
      }
    }
    if (!receipt) {
      const prepared=[];let totalBytes=0;
      for(const file of files) {
      const response = await fetch(fileShareContentUrl(file.file_id),{cache:'no-store'});
      if (!response.ok) throw new Error('fileshare_unavailable');
      const reader = response.body.getReader(), chunks = [];
      let bytes = 0;
      try {
        for (;;) {
          const {done,value} = await reader.read(); if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_CHAT_DRAFT_ATTACHMENT_BYTES) throw new Error('fileshare_attachment_limit');
          chunks.push(value);
        }
      } finally { await reader.cancel().catch(()=>{}); }
      totalBytes+=bytes;if(totalBytes>MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES)throw new Error('fileshare_attachment_limit');
      prepared.push(new File(chunks,file.name,{type:file.media_type}));
      }
      const current = policy.readComposerDraftAttachments(key);
      const existingBytes = current.reduce((sum,item)=>sum + Number(item.attachment?.size || item.file?.size || 0),0);
      if (current.length+prepared.length > MAX_CHAT_DRAFT_ATTACHMENTS || existingBytes + totalBytes > MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES) throw new Error('fileshare_attachment_limit');
      if (!isCurrent()) throw new Error('fileshare_target_changed');
      // Preflight durable receipt storage before any staging side effect.
      const preparing = {version:1,phase:'preparing',staged:[]};
      saveReceipt(receiptKey,preparing);
      receipt = preparing;
      const staged = await sync.stageDraftAttachments(scope,prepared);
      receipt = {version:1,phase:'staged',staged};
      saveReceipt(receiptKey,receipt);
    }
    if (!isCurrent()) throw partial('fileshare_target_changed');
    const result = await sync.appendDraftAttachmentsAndSync(scope,key,receipt.staged,{isCurrent});
    if (receipt.staged.every(item=>sync.draftAttachmentIds(policy.readComposerDraftAttachments(key)).includes(item.attachment?.attachment_id))) {
      receipt = {...receipt,phase:'attached'};
      saveReceipt(receiptKey,receipt);
    }
    if (!result.ok) throw partial(result.attachmentLimit ? 'fileshare_attachment_limit' : 'fileshare_draft_pending');
    globalThis.localStorage.removeItem(receiptKey);
    return {key,scope};
  } catch(error) {
    if (receipt) {
      if (error.partial) throw error;
      throw partial(receipt.phase === 'preparing' ? 'fileshare_draft_staging_unknown'
        : error.message === 'fileshare_target_changed' ? error.message : 'fileshare_draft_pending');
    }
    throw error;
  }
}
export function copySharedFileToDraft(file, options) {
  const files=Array.isArray(file)?file:[file];
  if(!files.length||files.length>MAX_CHAT_DRAFT_ATTACHMENTS||new Set(files.map(row=>row?.file_id)).size!==files.length||files.some(row=>!FILESHARE_ID.test(row?.file_id)||row.size>MAX_CHAT_DRAFT_ATTACHMENT_BYTES)
    ||files.reduce((sum,row)=>sum+row.size,0)>MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES)return Promise.reject(new Error('fileshare_attachment_limit'));
  const {connectionId,connectionScope,agentId} = options;
  // Explicit destination: current Chat/Telegram draft, never a Simple-mode Session.
  const scope = sync.getComposerDraftScope(connectionId,agentId,connectionScope);
  const key = policy.composerDraftKey(connectionId,agentId,connectionScope);
  if (!scope || !key) return Promise.reject(new Error('fileshare_target_unavailable'));
  const receiptKey = 'workbench.fileshare-handoff.v1.' + JSON.stringify([scope,files.length===1?files[0].file_id:files.map(row=>row.file_id)]);
  if (flights.has(receiptKey)) return flights.get(receiptKey);
  const promise = handoff(files,options,receiptKey,key,scope).finally(()=>flights.delete(receiptKey));
  flights.set(receiptKey,promise);
  return promise;
}
