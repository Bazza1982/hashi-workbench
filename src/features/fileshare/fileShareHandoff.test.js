import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import express from 'express';
import { FileShareStore } from '../../../server/fileshare_store.js';
import { createFileShareRouter } from '../../../server/fileshare_routes.js';
import { ChatDraftStore, createChatDraftRouter } from '../../../server/chat_draft_store.js';
import { ChatDraftAttachmentStore } from '../../../server/chat_draft_attachment_store.js';
import { copySharedFileToDraft } from './fileShareClient.js';
import * as policy from '../chat-panel/composerDraftPolicy.js';
import * as sync from '../chat-panel/composerDraftSync.js';

async function fixture(t, mode) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wb-handoff-review-'));
  const attachmentStore=new ChatDraftAttachmentStore({stateDir:root});
  const draftStore=new ChatDraftStore({stateDir:root,attachmentStore});
  const fileStore=new FileShareStore({stateDir:root});
  const file=await fileStore.upload(Readable.from([Buffer.from('shared bytes')]),{name:'shared.txt'});
  const connectionId=crypto.randomUUID(),agentId='handoff-agent',connectionScope='https://hashi.example';
  const scope=sync.getComposerDraftScope(connectionId,agentId,connectionScope);
  const key=policy.composerDraftKey(connectionId,agentId,connectionScope);
  const [previous]=attachmentStore.stageMany(scope,[{originalname:'old.txt',buffer:Buffer.from('old')}]);
  draftStore.sync({schema_version:1,scopes:[{scope_token:scope,known_revision:0,mutation:{
    base_revision:0,client_mutation_id:'seed',text:'existing text',attachment_ids:[previous.attachment_id],
  }}]});
  const app=express();
  app.use('/api/fileshare',createFileShareRouter({store:fileStore,env:{}}));
  app.use(express.json());
  app.use('/api/chat/drafts',createChatDraftRouter({store:draftStore,attachmentStore}));
  const service=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>service.once('listening',resolve));
  const base='http://127.0.0.1:'+service.address().port;
  const originalFetch=globalThis.fetch, originalStorage=globalThis.localStorage;
  const storage=new Map();
  globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)};
  sync.resetDraftSyncStateForTesting();
  let staged=false,stageCount=0,failed=false,afterStage=()=>{};
  const readServer=()=>draftStore.sync({schema_version:1,scopes:[{scope_token:scope,known_revision:0}]}).scopes[0];
  globalThis.fetch=async(url,options={})=>{
    if(url==='/api/chat/drafts/attachments') {
      stageCount++;
      const response=await originalFetch(base+url,options);
      staged=true;afterStage();
      return response;
    }
    const body=url==='/api/chat/drafts/sync' ? JSON.parse(options.body) : null;
    if(staged && body?.scopes?.[0]?.mutation && !failed && mode) {
      failed=true;
      if(mode==='409') {
        const current=readServer();
        draftStore.sync({schema_version:1,scopes:[{scope_token:scope,known_revision:current.revision,mutation:{
          base_revision:current.revision,client_mutation_id:'another-device',text:'other device text',
          attachment_ids:current.attachments.map(a=>a.attachment_id),
        }}]});
      } else if(mode.endsWith('after')) {
        await originalFetch(base+url,options);
      }
      if(mode.startsWith('network'))throw new TypeError('injected connection loss');
      if(mode.startsWith('500'))return Response.json({ok:false,error:'injected sync failure'},{status:500});
    }
    return originalFetch(new URL(url,base),options);
  };
  t.after(async()=>{
    globalThis.fetch=originalFetch;globalThis.localStorage=originalStorage;
    sync.resetDraftSyncStateForTesting();policy.clearComposerDraftAttachments(key);
    await new Promise(resolve=>service.close(resolve));
    fs.rmSync(root,{recursive:true,force:true});
  });
  await sync.pullDraftFromServer(scope,key,'',{attachmentIds:[]});
  const send=()=>copySharedFileToDraft(file,{connectionId,connectionScope,agentId});
  return {file,fileStore,options:{connectionId,connectionScope,agentId},key,scope,send,readServer,storage,draftStore,stageCount:()=>stageCount,setAfterStage:fn=>{afterStage=fn;}};
}
for(const mode of ['500-before','network-before','500-after','network-after','409']) {
  test('handoff retries preserve existing draft and reuse staged attachments after '+mode,async t=>{
    const f=await fixture(t,mode);
    f.setAfterStage(()=>{policy.writeComposerDraft(f.key,'edited during staging');sync.recordComposerDraftLocalEdit(f.scope);});
    await assert.rejects(f.send,error=>error.partial===true);
    assert.equal(policy.readComposerDraft(f.key),'edited during staging');
    assert.equal(policy.readComposerDraftAttachments(f.key).length,2);
    assert.equal(f.stageCount(),1);
    if(mode==='409') {
      await assert.rejects(f.send,error=>error.partial===true);
      assert.equal(f.readServer().text,'other device text');
      assert.equal(policy.readComposerDraft(f.key),'edited during staging');
    } else {
      await f.send();
      const saved=f.readServer();
      assert.equal(saved.text,'edited during staging');
      assert.equal(saved.attachments.length,2);
      assert.equal(new Set(saved.attachments.map(a=>a.attachment_id)).size,2);
    }
    assert.equal(f.stageCount(),1,'retry must not stage another blob');
    assert.equal(policy.readComposerDraftAttachments(f.key).length,2);
  });
}
test('mounted editor keeps live text and attachments when edits occur during queued handoff',async t=>{
  const f=await fixture(t);
  let text='live unsaved input', attachments=policy.readComposerDraftAttachments(f.key);
  const unsubscribe=sync.subscribeScopeDraft(f.scope,event=>{
    if(Array.isArray(event.adoptedAttachments))attachments=event.adoptedAttachments;
    if(typeof event.adoptedText==='string')text=event.adoptedText;
  },{key:f.key,getCurrentText:()=>text,getCurrentAttachmentIds:()=>sync.draftAttachmentIds(attachments)});
  t.after(unsubscribe);
  f.setAfterStage(()=>{text='latest typed input';sync.recordComposerDraftLocalEdit(f.scope);});
  await f.send();
  assert.equal(text,'latest typed input');
  assert.equal(f.readServer().text,'latest typed input');
  assert.equal(attachments.length,2);
  assert.equal(f.readServer().attachments.length,2);
});
test('concurrent clicks coalesce one handoff instead of publishing duplicate attachments',async t=>{
  const f=await fixture(t);
  await Promise.all([f.send(),f.send()]);
  assert.equal(f.stageCount(),1);
  assert.equal(f.readServer().attachments.length,2);
});
test('a reload of uncertain handoff restores the acknowledged snapshot without restaging',async t=>{
  const f=await fixture(t,'network-after');
  await assert.rejects(f.send,error=>error.partial===true);
  const current=f.readServer();
  // Simulate server activity on a different device, then clear only volatile draft caches.
  const remoteAttachmentIds=current.attachments.map(a=>a.attachment_id);
  assert.equal(remoteAttachmentIds.length,2);
  sync.resetDraftSyncStateForTesting();
  policy.clearComposerDraftAttachments(f.key);
  await f.send();
  assert.equal(f.stageCount(),1);
  assert.equal(f.readServer().attachments.length,2);
});
test('reload recovery preserves newer local text instead of overwriting it',async t=>{
  const f=await fixture(t,'network-after');
  await assert.rejects(f.send,error=>error.partial===true);
  policy.writeComposerDraft(f.key,'newer offline edit');
  sync.resetDraftSyncStateForTesting();policy.clearComposerDraftAttachments(f.key);
  await assert.rejects(f.send,error=>error.partial===true);
  assert.equal(policy.readComposerDraft(f.key),'newer offline edit');
  assert.equal(f.readServer().text,'existing text');
  assert.equal(f.stageCount(),1);
});
test('handoff to the current Chat draft never changes a Simple-mode Session draft',async t=>{
  const f=await fixture(t);
  const simpleKey=f.key+'.session.session-one';
  policy.writeComposerDraft(simpleKey,'independent session input');
  await f.send();
  assert.equal(policy.readComposerDraft(simpleKey),'independent session input');
  assert.equal(policy.readComposerDraftAttachments(simpleKey).length,0);
});

test('retry after a library revision change still reuses the pending staged snapshot',async t=>{
  const f=await fixture(t,'500-before');
  await assert.rejects(f.send,error=>error.partial===true);
  f.file.revision++;f.file.modified_at=new Date().toISOString();
  await f.send();
  assert.equal(f.stageCount(),1);assert.equal(f.readServer().attachments.length,2);
});
test('an uncertain handoff cannot resurrect an attachment removed on another device',async t=>{
  const f=await fixture(t,'network-after');
  await assert.rejects(f.send,error=>error.partial===true);
  const current=f.readServer();
  f.draftStore.sync({schema_version:1,scopes:[{scope_token:f.scope,known_revision:current.revision,mutation:{
    base_revision:current.revision,client_mutation_id:'remove-elsewhere',text:current.text,
    attachment_ids:[current.attachments[0].attachment_id],
  }}]});
  sync.resetDraftSyncStateForTesting();policy.clearComposerDraftAttachments(f.key);
  await assert.rejects(f.send,error=>error.partial===true);
  assert.equal(f.stageCount(),1);assert.equal(f.readServer().attachments.length,1);
});
test('ordered multi-file handoff preserves existing text and attachment, and an uncertain retry stages only once',async t=>{
  const f=await fixture(t,'network-after');
  const second=await f.fileStore.upload(Readable.from([Buffer.from('second')]),{name:'second.txt'});
  const send=()=>copySharedFileToDraft([second,f.file],f.options);
  await assert.rejects(send,error=>error.partial===true);await send();
  const saved=f.readServer();assert.equal(saved.text,'existing text');
  assert.deepEqual(saved.attachments.map(row=>row.name),['old.txt','second.txt','shared.txt']);
  assert.equal(f.stageCount(),1);
});
