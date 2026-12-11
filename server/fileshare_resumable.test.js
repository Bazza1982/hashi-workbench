import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { FileLibraryStore } from './fileshare_library_store.js';
import { FileLibraryUploads, FILE_LIBRARY_CHUNK_BYTES as CHUNK } from './fileshare_resumable.js';
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const source=bytes=>Readable.from([bytes]);
function setup(t,options={}) {const root=fs.mkdtempSync(path.join(os.tmpdir(),'wb-resume-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const store=new FileLibraryStore({root,...options});return {store,uploads:new FileLibraryUploads(store)};}
const begin=(uploads,bytes,name='test.bin')=>uploads.begin({id:crypto.randomUUID(),name,size:bytes.length,last_modified:123});
test('restart preserves verified prefixes and exact duplicate chunks without duplicating retained files',async t=>{
  let {store,uploads}=setup(t);const bytes=Buffer.alloc(CHUNK+11,7),first=bytes.subarray(0,CHUNK),last=bytes.subarray(CHUNK);
  const row=begin(uploads,bytes);
  await uploads.chunk(row.id,0,hash(first),source(first));
  const stage=uploads.pathname(uploads.row(row.id));fs.utimesSync(stage,new Date(0),new Date(0));
  store=new FileLibraryStore({root:store.root});uploads=new FileLibraryUploads(store);
  assert.equal(uploads.get(row.id).offset,CHUNK);assert.ok(fs.existsSync(stage));
  await uploads.chunk(row.id,0,hash(first),source(first));
  await assert.rejects(()=>uploads.chunk(row.id,0,hash(Buffer.alloc(CHUNK,8)),source(Buffer.alloc(CHUNK,8))),{code:'fileshare_upload_mismatch'});
  await uploads.chunk(row.id,CHUNK,hash(last),source(last));
  const done=await uploads.complete(row.id),again=await uploads.complete(row.id);
  assert.equal(done.file.file_id,again.file.file_id);assert.equal(store.query().total,1);
  const opened=store.open(done.file.file_id);try{assert.deepEqual(fs.readFileSync(opened.fd),bytes);}finally{fs.closeSync(opened.fd);}
  const same=begin(uploads,bytes,'other-name.bin');
  await uploads.chunk(same.id,0,hash(first),source(first));await uploads.chunk(same.id,CHUNK,hash(last),source(last));
  assert.equal((await uploads.complete(same.id)).file.file_id,done.file.file_id);
  assert.equal(store.query().files[0].origins.length,2);
});
test('partial chunk after a crash is discarded only beyond the last durable verified offset',async t=>{
  const {store,uploads}=setup(t),bytes=Buffer.from('exact contents'),row=begin(uploads,bytes),target=uploads.pathname(uploads.row(row.id));
  fs.appendFileSync(target,'unacknowledged partial');
  await uploads.chunk(row.id,0,hash(bytes),source(bytes));
  assert.equal(fs.readFileSync(target,'utf8'),'exact contents');
  const save=store.save.bind(store);let lost=true;store.save=index=>{save(index);if(lost){lost=false;throw new Error('acknowledgement lost');}};
  await assert.rejects(()=>uploads.complete(row.id),/acknowledgement lost/);
  store.save=save;
  const done=await uploads.complete(row.id);assert.equal(done.file.size,bytes.length);
});
test('cancel during a chunk prevents publication and cancel never removes completed library bytes',async t=>{
  const {store,uploads}=setup(t),bytes=Buffer.from('private'),row=begin(uploads,bytes);
  let release,started;const ready=new Promise(resolve=>started=resolve),gate=new Promise(resolve=>release=resolve);
  const stream=Readable.from((async function*(){started();await gate;yield bytes;})());
  const work=uploads.chunk(row.id,0,hash(bytes),stream);await ready;uploads.cancel(row.id);release();
  await assert.rejects(()=>work,{code:'fileshare_upload_offset'});
  assert.equal(store.query().total,0);assert.equal(fs.existsSync(uploads.pathname(uploads.row(row.id))),false);
  const next=begin(uploads,bytes);await uploads.chunk(next.id,0,hash(bytes),source(bytes));const done=await uploads.complete(next.id);
  assert.throws(()=>uploads.cancel(next.id),{code:'fileshare_upload_already_complete'});assert.equal(store.query().files[0].file_id,done.file.file_id);
});
test('resumable staging consumes the same storage quota as ordinary uploads and releases it on cancellation',async t=>{
  const {store,uploads}=setup(t,{maxTotalBytes:12*1024}),bytes=Buffer.alloc(8*1024,1),row=begin(uploads,bytes);
  await uploads.chunk(row.id,0,hash(bytes),source(bytes));
  await assert.rejects(()=>store.upload(source(Buffer.alloc(5*1024,2)),{name:'too.txt'}),{code:'fileshare_quota_exceeded'});
  uploads.cancel(row.id);
  const file=await store.upload(source(Buffer.alloc(5*1024,2)),{name:'ok.txt'});assert.equal(file.size,5*1024);
});
test('finalizing after rename is recoverable, and upload nonce collisions cannot overwrite an existing file',async t=>{
  const {store,uploads}=setup(t),bytes=Buffer.from('finish'),row=begin(uploads,bytes);
  await uploads.chunk(row.id,0,hash(bytes),source(bytes));
  const index=store.load();index.library.uploads[row.id].status='finalizing';index.library.uploads[row.id].sha256=hash(bytes);store.save(index);
  fs.renameSync(uploads.pathname(uploads.row(row.id)),uploads.pathname(uploads.row(row.id),true));
  const reopened=new FileLibraryUploads(new FileLibraryStore({root:store.root}));const done=await reopened.complete(row.id);
  assert.equal(done.file.size,6);
  assert.throws(()=>reopened.begin({id:row.id,name:'overwrite.bin',size:0}),{code:'fileshare_upload_mismatch'});
});

test('stale upload reservations are reclaimed before enforcing the 32-upload cap',async t=>{
  const {store,uploads}=setup(t);store.initialize();const index=store.load();
  uploads.rows(index);
  for(let i=0;i<32;i++){
    const id=crypto.randomUUID();
    index.library.uploads[id]={id,name:'old-'+i,size:1,last_modified:0,offset:0,chunks:[],status:'uploading',updated_at:new Date(Date.now()-25*60*60*1000).toISOString()};
  }
  store.save(index);
  const row=begin(uploads,Buffer.from('new'));
  assert.equal(row.status,'uploading');
  assert.equal(Object.values(store.load().library.uploads).filter(row=>['uploading','finalizing'].includes(row.status)).length,1);
});
test('stale reclamation never discards an upload a live writer is still feeding',async t=>{
  const {store,uploads}=setup(t);store.initialize();const index=store.load();uploads.rows(index);
  const live=crypto.randomUUID(),dead=crypto.randomUUID();
  for(const id of [live,dead])index.library.uploads[id]={id,name:id+'.bin',size:1,last_modified:0,offset:0,chunks:[],status:'uploading',updated_at:new Date(Date.now()-25*60*60*1000).toISOString()};
  store.save(index);
  uploads.writers.add(live);
  t.after(()=>uploads.writers.delete(live));
  begin(uploads,Buffer.from('new'));
  const rows=store.load().library.uploads;
  assert.ok(rows[live],'an in-flight upload keeps its reservation');
  assert.equal(rows[dead],undefined);
});
