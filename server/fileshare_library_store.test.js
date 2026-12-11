import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { FileLibraryStore } from './fileshare_library_store.js';
import { FileLibraryUploads } from './fileshare_resumable.js';
function setup(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wb-file-library-'));
  const store=new FileLibraryStore({root});
  t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true});});
  return store;
}
const origin=(message,agent='old-agent',date='2025-01-01T00:00:00Z')=>({
  instance_id:'HASHI-TEST',connection_id:'test',agent_id:'alice',agent_identity:agent,
  agent_name:'Alice',session_id:'session-'+agent,message_id:message,attachment_id:'attachment-'+message,
  direction:'received',timestamp:date,filename:'paper.txt',text:'Source message '+message,
});
const stream=text=>Readable.from([Buffer.from(text)]);
test('retained bytes deduplicate while immutable source identities and original dates survive restart',async t=>{
  const store=setup(t),a=origin('a'),b=origin('b','new-agent','2026-02-01T00:00:00Z');
  const first=await store.retain(a,stream('same bytes'));
  const second=await store.retain(b,stream('same bytes'));
  assert.equal(first.file_id,second.file_id);
  assert.equal(store.query().files.length,1);
  assert.equal(store.query().files[0].origins.length,2);
  assert.equal(store.query({agent_identity:'old-agent'}).files[0].event_at,'2025-01-01T00:00:00.000Z');
  store.close();
  const reopened=new FileLibraryStore({root:store.root});t.after(()=>reopened.close());
  assert.equal(reopened.query().files[0].origins.length,2);
  const file=reopened.open(first.file_id);try{assert.equal(fs.readFileSync(file.fd,'utf8'),'same bytes');}finally{fs.closeSync(file.fd);}
});
test('source filters apply to the same occurrence and never combine another agent with another date',async t=>{
  const store=setup(t);
  await store.retain(origin('a','old-agent','2025-01-01T00:00:00Z'),stream('bytes'));
  await store.retain(origin('b','new-agent','2026-02-01T00:00:00Z'),stream('bytes'));
  assert.equal(store.query({agent_identity:'old-agent',from:'2026-01-01T00:00:00Z'}).total,0);
  assert.equal(store.query({agent_identity:'new-agent',from:'2026-01-01T00:00:00Z'}).total,1);
});
test('trash is library-only, blocks bytes, survives old replay and restores metadata and searchable locators',async t=>{
  const store=setup(t),source=origin('a');
  let file=await store.retain(source,stream('paper body'));
  store.setContent(file.file_id,[{text:'needle in page twelve',locator:{kind:'page',page:12}}]);
  file=store.organize(file.file_id,{expected_revision:file.revision,favorite:true,tags:['research'],notes:'keep'});
  store.trash(file.file_id,file.revision);
  assert.equal(store.query().total,0);
  assert.throws(()=>store.open(file.file_id),{code:'fileshare_trashed'});
  assert.equal(await store.retain(source,stream('paper body')),null,'old history must not resurrect');
  let trashed=store.query({view:'trash'}).files[0];
  store.restore(trashed.file_id,trashed.revision);
  const result=store.query({q:'needle'});
  assert.equal(result.total,1);assert.equal(result.files[0].favorite,true);
  assert.deepEqual(result.files[0].tags,['research']);assert.equal(result.files[0].matches[0].locator.page,12);
});
test('purging a library copy never deletes a host original and removes derived search content',async t=>{
  const store=setup(t),source=path.join(path.dirname(store.root),'host-'+path.basename(store.root)+'.txt');
  fs.writeFileSync(source,'private');t.after(()=>fs.rmSync(source,{force:true}));
  const file=store.reference(source);
  store.setContent(file.file_id,[{text:'private secret',locator:{kind:'text'}}]);
  const trashed=store.trash(file.file_id,file.revision);
  store.purge(file.file_id,trashed.revision);
  assert.equal(fs.readFileSync(source,'utf8'),'private');
  assert.equal(store.query({q:'secret',view:'trash'}).total,0);
  assert.equal(store.content(file.file_id).length,0);
});
test('permanent deletion keeps the retirement marker so the same id cannot be uploaded again',async t=>{
  const store=setup(t),file=await store.upload(stream('retire me'),{name:'retire.txt'});
  const trashed=store.trash(file.file_id,file.revision);
  store.purge(file.file_id,trashed.revision);
  assert.ok(store.load().library.retired_ids[file.file_id],'the retirement marker survives the purge');
  const uploads=new FileLibraryUploads(store);
  assert.throws(()=>uploads.begin({id:file.file_id,name:'retire.txt',size:9,last_modified:0}),{code:'fileshare_busy'});
});
test('folder deletion removes classification only; stale metadata writes cannot overwrite another device',async t=>{
  const store=setup(t),file=await store.upload(stream('one'),{name:'one.txt'});
  const folder=store.folder({name:'Papers',expected_revision:0});
  const changed=store.organize(file.file_id,{expected_revision:file.revision,folders:[folder.id],favorite:true});
  assert.throws(()=>store.organize(file.file_id,{expected_revision:file.revision,favorite:false}),{code:'fileshare_conflict'});
  store.folder({id:folder.id,remove:true,expected_revision:folder.revision});
  const current=store.query().files[0];assert.equal(current.favorite,true);assert.deepEqual(current.folders,[]);
  assert.ok(current.revision>changed.revision);assert.equal(current.available,true);
});
test('a cancelled pending source cannot publish late bytes; failed retention remains a truthful directory entry',async t=>{
  const store=setup(t),source=origin('late');
  store.discover(source);
  const pending=store.query().files[0];assert.equal(pending.available,false);assert.equal(pending.retention,'waiting');
  let release;const wait=new Promise(resolve=>release=resolve);
  const write=store.retain(source,Readable.from((async function*(){yield Buffer.from('first');await wait;yield Buffer.from('last');})()));
  await new Promise(resolve=>setTimeout(resolve,20));store.trash(pending.file_id,pending.revision);release();
  assert.equal(await write,null);assert.equal(store.query().total,0);
  assert.equal(fs.readdirSync(store.blobRoot).length,0);
});
test('failed or unconfigured content is counted separately and short Chinese search matches safely',async t=>{
  const store=setup(t),file=await store.upload(stream('text'),{name:'note.txt'});
  assert.equal(store.query({q:'不存在'}).unindexed,1);
  store.setContent(file.file_id,[{text:'研究论文与短词内容',locator:{kind:'text'}}]);
  assert.equal(store.query({q:'论文'}).total,1);
  assert.equal(store.query({q:'%_'}).total,0);
  store.setContent(file.file_id,[],{status:'failed',error_code:'parser_unavailable'});
  assert.equal(store.query().files[0].content_status,'failed');
});
test('name changes retain original name and bytes; saved views and resume cursors are revision guarded and durable',async t=>{
  const store=setup(t),file=await store.upload(stream('body'),{name:'original.txt'});
  const renamed=store.update(file.file_id,{expected_revision:file.revision,name:'display.txt'});
  assert.equal(store.query({q:'original'}).files[0].name,'display.txt');
  assert.equal(store.query().files[0].original_name,'original.txt');
  store.savedView({name:'Audio',filters:{kind:'audio'},expected_revision:0});
  store.syncState('bound-agent',{cursor:'opaque',complete:false,checked:100});
  store.close();const reopened=new FileLibraryStore({root:store.root});t.after(()=>reopened.close());
  assert.equal(reopened.syncState('bound-agent').cursor,'opaque');assert.equal(reopened.savedViews()[0].name,'Audio');
  assert.equal(reopened.query().files[0].revision,renamed.revision);
});

test('content search spans many pages without losing later terms or returning stale host text',async t=>{
  const store=setup(t),file=await store.upload(stream('document'),{name:'document.txt'});
  store.setContent(file.file_id,[...Array.from({length:15},(_,i)=>({text:'firstword text',locator:{kind:'page',page:i+1}})),{text:'lastword',locator:{kind:'page',page:16}}]);
  assert.equal(store.query({q:'firstword lastword'}).total,1);
  const source=path.join(path.dirname(store.root),'changing-'+path.basename(store.root)+'.txt');
  fs.writeFileSync(source,'original');t.after(()=>fs.rmSync(source,{force:true}));
  const reference=store.reference(source);store.setContent(reference.file_id,[{text:'oldword',locator:{kind:'text'}}]);
  fs.writeFileSync(source,'replacement longer');
  assert.equal(store.query({q:'oldword'}).total,0);
  assert.equal(store.query({q:'oldword'}).unindexed,1);
});
test('collection identifiers and query flags reject prototype names and malformed values',async t=>{
  const store=setup(t);
  assert.throws(()=>store.folder({id:'__proto__',name:'bad',expected_revision:0}),{code:'fileshare_request_invalid'});
  assert.throws(()=>store.query({favorite:'false'}),{code:'fileshare_request_invalid'});
  assert.throws(()=>store.query({q:['secret']}),{code:'fileshare_request_invalid'});
});

test('reusing an Agent name cannot reassign a previously retained source to a new incarnation',async t=>{
  const store=setup(t),source=origin('same-message','first-incarnation');
  await store.retain(source,stream('bytes'));
  await store.retain({...source,agent_identity:'replacement-incarnation'},stream('bytes'));
  assert.equal(store.query().files[0].origins.length,1);
  assert.equal(store.query({agent_identity:'replacement-incarnation'}).total,0);
});

test('a locked full-text index does not take down metadata search',async t=>{
  const store=setup(t);await store.retain(origin('search-lock'),stream('body'));
  const search=store.contentIndex.search.bind(store.contentIndex);
  store.contentIndex.search=()=>{throw new Error('index locked');};
  const result=store.query({q:'paper'});
  assert.equal(result.files.length,1);
  assert.equal(result.search_complete,false);
  store.contentIndex.search=search;
});
test('trash sweep continues after one locked record',async t=>{
  const store=setup(t);
  const first=await store.retain(origin('sweep-a'),stream('first bytes'));
  const second=await store.retain(origin('sweep-b'),stream('second bytes'));
  for(const file of [first,second]){const current=store.detail(file.file_id);store.trash(current.file_id,current.revision);}
  const index=store.load();for(const record of Object.values(index.files))record.purge_at=new Date(0).toISOString();store.save(index);
  const purge=store.purge.bind(store);let calls=0;
  store.purge=(id,revision)=>{calls++;if(calls===1)throw new Error('locked');return purge(id,revision);};
  store.sweepTrash(Date.now());
  assert.equal(calls,2);
  assert.equal(store.query({view:'trash'}).total,1);
});
