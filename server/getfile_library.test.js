import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {FileLibraryStore} from './fileshare_library_store.js';
import {retainGetfile,retryLibraryCopy,pendingGetfileCopy} from './getfile_library.js';

function setup(t,{bytes=Buffer.from('actual\x00bytes'),respond}={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wb-getfile-')),store=new FileLibraryStore({root});
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let connection={id:'test',enabled:true,remote_url:'http://synthetic.invalid'};
  const registry={get:()=>connection,active:()=>connection,sharedToken:()=> 'synthetic-test-key'};
  const receipt={version:1,agent_id:'alice',session_id:'session-a',context_generation:1,message_id:'message-a',attachment_id:'attachment-a',
    sha256:createHash('sha256').update(bytes).digest('hex'),size_bytes:bytes.length,
    instance_id:'TEST',agent_identity:'agent-identity-a',filename:'Report.docx',created_at:'2026-11-12T10:00:00Z'};
  const message={agent_id:'alice',agent_identity:'agent-identity-a',session_id:receipt.session_id,role:'assistant',
    message_id:receipt.message_id,context_generation:1,created_at:'2026-11-12T10:00:00Z',attachments:[
      {attachment_id:receipt.attachment_id,filename:'Report.docx',size_bytes:bytes.length}]};
  let reads=0;
  const gateway={verifiedInstanceId:async()=> 'TEST',request:async route=>{
    if(route.includes('attachment-catalogue'))return Response.json({ok:true,instance_id:'TEST',
      session_id:receipt.session_id,target_message_id:receipt.message_id,messages:[message]});
    reads++;
    return respond?respond({bytes,change:()=>connection={...connection,remote_url:'http://replacement.invalid'}}):new Response(bytes);
  }};
  return {store,registry,gateway,receipt,message,bytes,reads:()=>reads,options:()=>({
    result:{result:{getfile:receipt}},agentId:'alice',sessionId:'session-a',generation:1,connection,registry,gateway,store})};
}
test('explicit getfile retains verified bytes and is idempotent across restart',async t=>{
  const f=setup(t);assert.equal('capture_paused' in f.store.settings(),false);
  const first=await retainGetfile(f.options()),second=await retainGetfile(f.options());
  assert.equal(first.file.file_id,second.file.file_id);assert.equal(f.reads(),1);
  const reopened=new FileLibraryStore({root:f.store.root}),opened=reopened.open(first.file.file_id);
  try {assert.deepEqual(fs.readFileSync(opened.fd),f.bytes);} finally {fs.closeSync(opened.fd);}
  assert.equal(first.file.preview_kind,'document');assert.equal('capture_connections' in f.store.settings(),false);
});
test('cross-Agent or Session receipts cannot retain a file',async t=>{
  const f=setup(t);
  await assert.rejects(retainGetfile({...f.options(),agentId:'bob'}),/fileshare_source_changed/);
  await assert.rejects(retainGetfile({...f.options(),sessionId:'different'}),/fileshare_source_changed/);
  assert.equal(f.reads(),0);assert.equal(f.store.query().files.length,0);
});
test('connection change while receiving never publishes partial bytes',async t=>{
  const f=setup(t,{respond:({bytes,change})=>{change();return new Response(bytes);}});
  await assert.rejects(retainGetfile(f.options()),/fileshare_source_changed/);
  assert.equal(f.store.query().files.filter(file=>file.available).length,0);
});
test('hash mismatch remains unavailable and a subsequent exact retry can recover',async t=>{
  let corrupt=true;
  const f=setup(t,{respond:({bytes})=>new Response(corrupt?Buffer.from('bad bytes'):bytes)});
  await assert.rejects(retainGetfile(f.options()),/fileshare_copy_mismatch/);
  assert.equal(f.store.query().files.filter(file=>file.available).length,0);
  const pending=pendingGetfileCopy(f.store,f.receipt);assert.equal(pending.available,false);
  corrupt=false;f.registry.active=()=>({id:'another-connection',enabled:true,remote_url:'http://other.invalid'});
  const recovered=await retryLibraryCopy({fileId:pending.file_id,...f.options()});
  assert.equal(recovered.file.available,true);
  const duplicate=await retryLibraryCopy({fileId:pending.file_id,...f.options()});
  assert.equal(duplicate.file.file_id,recovered.file.file_id);assert.equal(f.reads(),2);
});
