import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {FileLibraryStore} from './fileshare_library_store.js';
import {FileLibraryCollector, fileLibraryConnectionBinding} from './fileshare_library_source.js';
import {fileShareValidator} from './fileshare_cache.js';
function setup(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'wb-library-integrity-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return new FileLibraryStore({root});}
const stream=value=>Readable.from([Buffer.from(value)]);
const origin=key=>({instance_id:'TEST',connection_id:'fixture',agent_id:'alice',agent_name:'Alice',agent_identity:'old-session',session_id:'session',message_id:'message-'+key,attachment_id:'attachment-'+key,direction:'received',timestamp:'2000-01-01T00:00:00Z',filename:'original.txt'});
test('pending source IDs survive retention and duplicate aliases resolve to one retained record after reopening',async t=>{
 const store=setup(t),one=origin('one'),two=origin('two'),first=store.discover(one),second=store.discover(two);
 const retained=await store.retain(one,stream('same bytes'));assert.equal(retained.file_id,first.file_id);assert.ok(retained.revision>first.revision);
 const duplicate=await store.retain(two,stream('same bytes'));assert.equal(duplicate.file_id,first.file_id);
 const reopened=new FileLibraryStore({root:store.root});assert.equal(reopened.detail(second.file_id).file_id,first.file_id);
 const opened=reopened.open(second.file_id);try{assert.equal(fs.readFileSync(opened.fd,'utf8'),'same bytes');}finally{fs.closeSync(opened.fd);}
 const trash=reopened.trash(second.file_id,reopened.detail(second.file_id).revision);reopened.purge(second.file_id,trash.revision);
 assert.equal(reopened.query().total,0);assert.equal(fs.readdirSync(reopened.blobRoot).length,0);
});
test('a crash after a verified rename preserves the prepared bytes and resumes without downloading again',async t=>{
 let store=setup(t);const source=origin('crash'),pending=store.discover(source),target=path.join(store.blobRoot,pending.file_id);
 const rename=fs.renameSync;let crashed=false;
 fs.renameSync=(from,to)=>{rename(from,to);if(to===target&&!crashed){crashed=true;throw new Error('simulated crash after rename');}};
 try{await assert.rejects(()=>store.retain(source,stream('complete bytes')),/simulated crash/);}finally{fs.renameSync=rename;}
 assert.equal(fs.readFileSync(target,'utf8'),'complete bytes');fs.utimesSync(target,new Date(0),new Date(0));
 store=new FileLibraryStore({root:store.root});assert.ok(fs.existsSync(target));let consumed=false;
 const unused=Readable.from((async function*(){consumed=true;yield Buffer.from('must not download');})());
 const result=await store.retain(source,unused);assert.equal(result.file_id,pending.file_id);assert.equal(consumed,false);
 assert.equal(store.query().files[0].origins.length,1);
});
test('a lost metadata acknowledgement never deletes a committed upload and source retry reuses it',async t=>{
 const store=setup(t),source=origin('lost'),save=store.save.bind(store);let lost=false;
 store.save=index=>{save(index);if(!lost&&Object.values(index.files).some(row=>row.origins?.some(item=>item.message_id===source.message_id))){lost=true;throw new Error('lost acknowledgement');}};
 await assert.rejects(()=>store.retain(source,stream('durable')),/lost acknowledgement/);store.save=save;
 const result=await store.retain(source,stream('unused'));assert.equal(store.query().total,1);
 const opened=store.open(result.file_id);try{assert.equal(fs.readFileSync(opened.fd,'utf8'),'durable');}finally{fs.closeSync(opened.fd);}
});
test('upstream size and checksum failures never publish an unverified copy',async t=>{
 const store=setup(t);
 await assert.rejects(()=>store.retain({...origin('size'),size_bytes:100},stream('short')),{code:'fileshare_copy_mismatch'});
 await assert.rejects(()=>store.retain({...origin('hash'),sha256:'0'.repeat(64)},stream('wrong')),{code:'fileshare_copy_mismatch'});
 assert.equal(store.query().files.filter(file=>file.available).length,0);assert.equal(fs.readdirSync(store.blobRoot).length,0);
 const payload='verified';const result=await store.retain({...origin('correct'),size_bytes:payload.length,sha256:crypto.createHash('sha256').update(payload).digest('hex')},stream(payload));assert.equal(result.available,true);
});
test('progress, favorites and provenance leave content validators stable while rename invalidates them',async t=>{
 const store=setup(t),file=await store.upload(stream('content'),{name:'first.txt'}),record=store.record(file.file_id),stat=fs.statSync(record.path),etag=fileShareValidator(record,stat);
 const changed=store.organize(file.file_id,{expected_revision:file.revision,favorite:true,playback_position:222,last_viewed_at:new Date().toISOString()});
 assert.equal(fileShareValidator(store.record(file.file_id),stat),etag);
 store.update(file.file_id,{expected_revision:changed.revision,name:'changed.txt'});assert.notEqual(fileShareValidator(store.record(file.file_id),stat),etag);
});
test('permanent removal protects another registered original and still charges those retained managed bytes',async t=>{
 const store=setup(t),file=await store.upload(stream('protected original'),{name:'first.txt'}),pathname=store.record(file.file_id).path,reference=store.reference(pathname);
 const trashed=store.trash(file.file_id,file.revision);store.purge(file.file_id,trashed.revision);
 assert.equal(fs.readFileSync(pathname,'utf8'),'protected original');assert.equal(store.detail(reference.file_id).available,true);
 assert.equal(store.storageUsage().reference_bytes,18);
});
test('playback activity does not invalidate a pending note edit, while competing activity still uses its own revision',async t=>{
 const store=setup(t),file=await store.upload(stream('audio'),{name:'recording.wav'});
 const playing=store.organize(file.file_id,{expected_revision:file.revision,expected_activity_revision:0,playback_position:222,last_viewed_at:new Date().toISOString()});
 assert.equal(playing.revision,file.revision);assert.equal(playing.activity_revision,1);
 const edited=store.organize(file.file_id,{expected_revision:file.revision,notes:'editing during playback'});assert.equal(edited.notes,'editing during playback');assert.equal(edited.playback_position,222);
 assert.throws(()=>store.organize(file.file_id,{expected_revision:edited.revision,expected_activity_revision:0,playback_position:1}),{code:'fileshare_conflict'});
});
test('adding and removing one folder preserves other classifications, tags and bytes',async t=>{
 const store=setup(t),file=await store.upload(stream('body'),{name:'note.txt'}),one=store.folder({name:'One',expected_revision:0}),two=store.folder({name:'Two',expected_revision:0});
 let current=store.organize(file.file_id,{expected_revision:file.revision,folders:[one.id],tags:['first']});
 let rows=store.batch({action:'organize',items:[{id:file.file_id,expected_revision:current.revision}],change:{add_folders:[two.id],add_tags:['second']}});
 assert.deepEqual(new Set(rows[0].file.folders),new Set([one.id,two.id]));assert.deepEqual(rows[0].file.tags,['first','second']);
 current=store.organize(file.file_id,{expected_revision:rows[0].file.revision,remove_folders:[one.id]});assert.deepEqual(current.folders,[two.id]);assert.equal(current.available,true);
});
test('content locator reads land on the actual result page and indexing stops at the shared storage quota',async t=>{
 const store=setup(t),file=await store.upload(stream('body'),{name:'note.txt'});
 store.setContent(file.file_id,Array.from({length:240},(_,index)=>({text:'page '+index,locator:{kind:'page',page:index+1}})));
 const rows=store.content(file.file_id,{limit:100,locator:{kind:'page',page:220}});assert.equal(rows.offset,200);assert.equal(rows[19].text,'page 219');
 const limited=new FileLibraryStore({root:path.join(store.root,'limited'),maxTotalBytes:100*1024});
 const small=await limited.upload(stream('retained'),{name:'keep.txt'});
 assert.throws(()=>limited.setContent(small.file_id,[{text:'large index',locator:{kind:'text'}}]),{code:'fileshare_quota_exceeded'});
 assert.equal(limited.detail(small.file_id).available,true);assert.equal(limited.query().total,1);
});

test('collection backs off each failing connection and clears the delay on recovery', async t => {
  const store = setup(t);
  const connections = [
    { id: 'slow', enabled: true, remote_url: 'https://slow.invalid' },
    { id: 'healthy', enabled: true, remote_url: 'https://healthy.invalid' },
  ];
  const registry = {
    list: () => connections,
    get: id => connections.find(connection => connection.id === id),
    sharedToken: () => 'fixture',
  };
  const binding = fileLibraryConnectionBinding(registry, connections[0]);
  const key = 'catalogue:' + crypto.createHash('sha256').update(JSON.stringify([binding, 'slow'])).digest('hex');
  store.syncState(key, { cursor: 'previous', checked_through: '2026-12-05T00:00:00.000Z' });
  const calls = { slow: 0, healthy: 0 };
  let now = Date.parse('2026-12-13T00:00:00Z');
  let failure = new DOMException('fixture timed out', 'TimeoutError');
  const gateway = {
    verifiedInstanceId: async id => id,
    request: async (_route, _options, id) => {
      calls[id]++;
      if (id === 'slow' && failure) throw failure;
      return Response.json({
        ok: true, catalogue_version: 1, instance_id: id, messages: [],
        next_cursor: 'cursor-' + calls[id], history_complete: id === 'slow',
      });
    },
  };
  const collector = new FileLibraryCollector({ store, registry, gateway, now: () => now });
  t.after(() => collector.stop());

  assert.deepEqual(await collector.tick(), { more: true });
  now += 500;
  assert.deepEqual(await collector.tick(), { more: true });
  assert.deepEqual(calls, { slow: 1, healthy: 2 });
  assert.equal(store.syncState(key).error_code, 'fileshare_source_timeout');
  assert.equal(store.syncState(key).cursor, 'previous');
  for (const [index, delay] of [30_000, 60_000, 120_000, 300_000, 900_000, 900_000].entries()) {
    now += delay - (index === 0 ? 500 : 0) - 1;
    await collector.tick();
    assert.equal(calls.slow, index + 1);
    now++;
    if (index === 5) failure = null;
    await collector.tick();
    assert.equal(calls.slow, index + 2);
  }
  assert.equal(store.syncState(key).status, 'current');
  assert.equal(store.syncState(key).error_code, null);

  failure = Object.assign(new Error('legacy timeout'), { code: 23 });
  await collector.tick();
  assert.equal(store.syncState(key).error_code, 'fileshare_source_timeout');
  failure = Object.assign(new Error('named timeout'), { name: 'TimeoutError' });
  now += 29_999;
  await collector.tick();
  assert.equal(calls.slow, 8);
  now++;
  await collector.tick();
  assert.equal(calls.slow, 9);
  assert.equal(store.syncState(key).error_code, 'fileshare_source_timeout');
});
