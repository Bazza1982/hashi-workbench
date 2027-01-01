import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ChatDraftStore} from '../../../server/chat_draft_store.js';
import {ChatDraftAttachmentStore} from '../../../server/chat_draft_attachment_store.js';
import * as draft from './composerDraftSync.js';
import * as policy from './composerDraftPolicy.js';
import {readDraftJournal} from './composerDraftDevice.js';
import {resetWorkbenchEventHubForTests} from '../workbench-runtime/workbenchEvents.js';

const turn=()=>new Promise(setImmediate);
async function settle(){for(let i=0;i<12;i++)await turn();}
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'draft-event-recovery-'));
  const previous={fetch:globalThis.fetch,storage:globalThis.localStorage,EventSource:globalThis.EventSource};
  const values=new Map(),requests=[],sources=[],notices=[];
  globalThis.localStorage={get length(){return values.size;},key:i=>[...values.keys()][i]??null,
    getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)};
  const attachmentStore=new ChatDraftAttachmentStore({stateDir:dir});
  const store=new ChatDraftStore({stateDir:dir,attachmentStore});
  let heldRead=null;
  globalThis.fetch=async(url,options)=>{
    if(url==='/api/workbench/events/session')return {ok:true,status:200};
    assert.equal(url,'/api/chat/drafts/sync');
    const body=JSON.parse(options.body);requests.push(body);
    const result=store.sync(body);
    if(heldRead&&!body.scopes.some(s=>s.mutation)){const gate=heldRead;heldRead=null;gate.arrived();await gate.pending;}
    return {ok:result.ok,status:result.ok?200:409,json:async()=>result};
  };
  globalThis.EventSource=class extends EventTarget {
    constructor(){super();this.readyState=0;sources.push(this);}
    emit(name,data){this.dispatchEvent(data===undefined?new Event(name):new MessageEvent(name,{data:JSON.stringify(data)}));}
    open(){this.readyState=1;this.emit('open');}
    fail(state=2){this.readyState=state;this.emit('error');}
    close(){this.readyState=2;this.closed=true;}
  };
  draft.resetDraftSyncStateForTesting();resetWorkbenchEventHubForTests();
  const connection={connectionId:'recovery',endpoint:'https://recovery.invalid',agents:['agent']};
  const scope=draft.getComposerDraftScope(connection.connectionId,'agent',connection.endpoint);
  const key=policy.composerDraftKey(connection.connectionId,'agent',connection.endpoint);
  let text='',attachments=[];
  const unsubscribe=draft.subscribeScopeDraft(scope,next=>{
    notices.push(next);
    if(typeof next.adoptedText==='string')text=next.adoptedText;
    if(next.adoptedAttachments)attachments=next.adoptedAttachments;
  },{key,getCurrentText:()=>text,getCurrentAttachmentIds:()=>draft.draftAttachmentIds(attachments)});
  let currentConnection=connection;
  const stop=draft.initGlobalDraftSync(null,{getRecoveryConnection:()=>currentConnection});
  const edit=(next,list=[])=>{text=next;attachments=list;
    draft.recordComposerDraftLocalEdit(scope,key,text,draft.draftAttachmentIds(list),list);
    policy.writeComposerDraft(key,text);policy.writeComposerDraftAttachments(key,list);};
  const read=()=>store.sync({schema_version:1,scopes:[{scope_token:scope}]}).scopes[0];
  const remote=(next,list=[])=>store.sync({schema_version:1,scopes:[{scope_token:scope,mutation:{
    base_revision:read().revision,client_mutation_id:'remote-'+Math.random(),device_id:'another-device',
    edit_order:Math.floor(Date.now()*1000),edit_id:'remote-'+Math.random(),text:next,attachment_ids:list.map(a=>a.attachment.attachment_id),
  }}]});
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});
  t.after(()=>{stop();unsubscribe();draft.resetDraftSyncStateForTesting();resetWorkbenchEventHubForTests();
    globalThis.fetch=previous.fetch;globalThis.localStorage=previous.storage;globalThis.EventSource=previous.EventSource;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  return {scope,key,connection,sources,requests,notices,edit,remote,read,attachmentStore,
    text:()=>text,attachments:()=>attachments,connectionTo:value=>{currentConnection=value;},
    async initialize(){edit('A');await draft.syncDraftToServer(scope,key,'A',{immediate:true});await settle();sources[0].open();await settle();requests.length=0;notices.length=0;},
    holdRead(){let release,arrived;const pending=new Promise(r=>{release=r;}),seen=new Promise(r=>{arrived=r;});heldRead={pending,arrived};return {release,seen};}
  };
}
for(const kind of ['recreated','native','reset'])for(const pending of [false,true]){
  test(kind+': outage A -> remote B -> recovery adopts once, pending local='+pending,async t=>{
    const f=fixture(t);await f.initialize();const old=f.sources[0];
    if(kind!=='reset')old.fail(kind==='native'?0:2);
    const [descriptor]=f.attachmentStore.stageMany(f.scope,[{originalname:'B.txt',mimetype:'text/plain',size:1,buffer:Buffer.from('B')}]);
    const list=[{type:'draft',id:'draft-'+descriptor.attachment_id,attachment:descriptor,previewUrl:null}];
    f.remote('B',list);
    let localDescriptor;
    if(pending){
      [localDescriptor]=f.attachmentStore.stageMany(f.scope,[{originalname:'local.txt',mimetype:'text/plain',size:1,buffer:Buffer.from('L')}]);
      f.edit('newer local',[{type:'draft',id:'local-file',attachment:localDescriptor,previewUrl:null}]);
    }
    const journal=pending?JSON.stringify(readDraftJournal(f.key)):null;
    if(kind==='recreated'){t.mock.timers.tick(1000);await settle();f.sources.at(-1).open();}
    else if(kind==='native')old.open();
    else old.emit('canvas.events.reset',{type:'canvas.events.reset',event_id:'gap-reset'});
    await settle();
    t.diagnostic(JSON.stringify({kind,pending,reads:f.requests.length,adoptions:f.notices.filter(n=>n.adoptedText==='B').length}));
    assert.equal(f.requests.length,1);
    assert.equal(f.requests[0].scopes[0].mutation,undefined);
    if(pending){
      assert.equal(f.text(),'newer local');assert.equal(f.attachments()[0].attachment.attachment_id,localDescriptor.attachment_id);
      assert.equal(JSON.stringify(readDraftJournal(f.key)),journal);
      assert.equal(f.notices.at(-1).syncStatus,'conflict');
    }else{
      assert.equal(f.text(),'B');assert.equal(f.attachments()[0].attachment.attachment_id,descriptor.attachment_id);
      assert.equal(f.notices.filter(n=>n.adoptedText==='B').length,1);
    }
    t.mock.timers.tick(30000);await settle();assert.equal(f.requests.length,1,'no permanent catch-up polling');
  });
}
test('open plus replay-gap storm coalesces; only current connection and live session scopes recover',async t=>{
  const f=fixture(t);await f.initialize();
  const oldScope=draft.getComposerDraftScope('old-connection','agent','https://old.invalid');
  await draft.pullDraftFromServer(oldScope,policy.composerDraftKey('old-connection','agent','https://old.invalid'),'');
  const session=draft.getComposerDraftScope(f.connection.connectionId,'agent',f.connection.endpoint,'','active-session');
  const sessionKey=policy.composerDraftKey(f.connection.connectionId,'agent',f.connection.endpoint,'active-session');
  const sessionStop=draft.subscribeScopeDraft(session,()=>{},{key:sessionKey,getCurrentText:()=>'',getCurrentAttachmentIds:()=>[]});t.after(sessionStop);
  const oldSession=draft.getComposerDraftScope(f.connection.connectionId,'agent',f.connection.endpoint,'','unmounted-session');
  await draft.pullDraftFromServer(oldSession,policy.composerDraftKey(f.connection.connectionId,'agent',f.connection.endpoint,'unmounted-session'),'');
  f.requests.length=0;f.remote('B');const held=f.holdRead();
  f.sources[0].fail(0);f.sources[0].open();
  // Bound a missing recovery path without hanging the red run.
  await settle();assert.ok(f.requests.length>0);await held.seen;
  for(let i=0;i<50;i++)f.sources[0].emit('canvas.events.reset',{type:'canvas.events.reset',event_id:'gap-'+i});
  await settle();held.release();await settle();
  const tokens=f.requests.flatMap(r=>r.scopes.map(s=>s.scope_token));
  assert.ok(!tokens.includes(oldScope));assert.ok(!tokens.includes(oldSession));assert.ok(tokens.includes(session));
  t.diagnostic(JSON.stringify({replayGapEvents:50,baseReads:tokens.filter(token=>token===f.scope).length,liveSessionReads:tokens.filter(token=>token===session).length}));
  assert.ok(tokens.filter(token=>token===f.scope).length<=2);
  assert.equal(f.text(),'B');assert.equal(f.notices.filter(n=>n.adoptedText==='B').length,1);
});
test('queued recovery follows a connection switch and read-only opt-out; malformed reset is ignored',async t=>{
  const f=fixture(t);await f.initialize();f.remote('B');
  f.sources[0].emit('canvas.events.reset',{type:'not-a-reset'});
  await settle();assert.equal(f.requests.length,0);
  f.sources[0].fail(0);f.sources[0].open();f.connectionTo(null);
  await settle();assert.equal(f.requests.length,0);assert.equal(f.text(),'A');
});

test('a reconnect reads every live composer in one batched request',async t=>{
  const f=fixture(t);await f.initialize();
  const ids=['agent','second','third','fourth'];
  f.connectionTo({...f.connection,agents:ids});
  for(const id of ids.slice(1)){
    const scope=draft.getComposerDraftScope(f.connection.connectionId,id,f.connection.endpoint);
    const key=policy.composerDraftKey(f.connection.connectionId,id,f.connection.endpoint);
    const stop=draft.subscribeScopeDraft(scope,()=>{},{key,getCurrentText:()=>'',getCurrentAttachmentIds:()=>[]});
    t.after(stop);
  }
  f.requests.length=0;
  f.sources[0].fail(0);f.sources[0].open();
  await settle();
  t.diagnostic(JSON.stringify({reconnectRequests:f.requests.length,scopes:f.requests.map(r=>r.scopes.length)}));
  assert.equal(f.requests.length,1,'one reconnect is one request, not one per conversation');
  assert.equal(f.requests[0].scopes.length,4,'every live composer rides in the same batch');
  assert.equal(f.requests[0].scopes.some(scope=>scope.mutation),false,'recovery only reads');
});

test('a late recovery snapshot cannot answer a live read already queued for the network',async t=>{
  const f=fixture(t);await f.initialize();
  f.remote('B');f.requests.length=0;
  // A live read owns the wire: its request carries no batch snapshot.
  const held=f.holdRead();
  void draft.pullDraftFromServer(f.scope,f.key,'');
  await held.seen;
  // The reconnect lands while that read is still out, so its batch snapshot
  // reaches the scope as a queued merge.
  f.sources[0].fail(0);f.sources[0].open();
  await settle();
  assert.equal(f.requests.length,2,'the reconnect batch joins the read already out');
  held.release();await settle();
  t.diagnostic(JSON.stringify({requests:f.requests.length,reads:f.requests.filter(r=>!r.scopes.some(s=>s.mutation)).length}));
  assert.equal(f.requests.length,3,'the queued live read still goes to the network, not to the late snapshot');
  assert.equal(f.text(),'B');
});
