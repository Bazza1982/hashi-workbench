import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { FileShareStore } from './fileshare_store.js';
import { createFileShareRouter } from './fileshare_routes.js';
import { createLocalWorkbenchRequestGuard } from './local_workbench_request.js';
import { fileShareLink } from '../shared/fileshare_contract.js';

const id='11111111-1111-4111-8111-111111111111';
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wb-share-review-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new FileShareStore({root:path.join(root,'share')});
  return {root,store};
}
async function upload(store,name,bytes) { return store.upload(Readable.from([Buffer.from(bytes)]),{name}); }
async function server(t,store,env={}) {
  const app=express();
  // Exercise the real outer guard too; content alone may override its no-store.
  app.use('/api',createLocalWorkbenchRequestGuard());
  app.get('/api/unrelated',(req,res)=>res.json({ok:true}));
  app.use('/api/fileshare',createFileShareRouter({store,env}));
  const service=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>service.once('listening',resolve));
  t.after(()=>new Promise(resolve=>service.close(resolve)));
  return 'http://127.0.0.1:'+service.address().port;
}
test('desktop loopback cannot produce a cross-device link without an explicit public base',()=>{
  for(const host of ['localhost','127.0.0.1','127.9.8.7','[::1]','0.0.0.0','device.localhost']) {
    assert.equal(fileShareLink(id,'http://'+host+':5176/'),'');
  }
  assert.equal(fileShareLink(id,'http://localhost:5176/','https://workbench.example/'),
    'https://workbench.example/?sharedFile='+id+'#wb/fileshare');
  assert.equal(fileShareLink(id,'https://workbench.example/'),'https://workbench.example/?sharedFile='+id+'#wb/fileshare');
  for(const bad of ['javascript:alert(1)','https://u:p@example.com/','http://127.0.0.1/'])
    assert.equal(fileShareLink(id,'http://localhost/',bad),'');
});
test('public base is configured, validated and independent of untrusted forwarded authority',async t=>{
  const {store}=fixture(t);
  const base=await server(t,store,{HASHI_WORKBENCH_PUBLIC_BASE_URL:'https://workbench.example/'});
  const data=await (await fetch(base+'/api/fileshare')).json();
  assert.equal(data.public_base_url,'https://workbench.example/');
  assert.throws(()=>createFileShareRouter({store,env:{HASHI_WORKBENCH_PUBLIC_BASE_URL:'http://localhost:5176/'}}));
});
test('content caching revalidates metadata, HEAD and ranges without caching unrelated APIs or bypassing revocation',async t=>{
  const {store,root}=fixture(t);
  const item=await upload(store,'movie.mp4','0123456789');
  const base=await server(t,store), url=base+'/api/fileshare/files/'+item.file_id+'/content';
  let response=await fetch(url);
  const etag=response.headers.get('etag');
  assert.match(response.headers.get('cache-control'),/private/);
  assert.match(response.headers.get('cache-control'),/must-revalidate/);
  assert.doesNotMatch(response.headers.get('cache-control'),/no-store/);
  assert.equal(response.headers.get('pragma'),null);
  await response.arrayBuffer();
  for(const method of ['GET','HEAD']) {
    response=await fetch(url,{method,headers:{'If-None-Match':'"other", W/'+etag,Range:'bytes=0-1'}});
    assert.equal(response.status,304);
    assert.equal(response.headers.get('content-range'),null);
    assert.equal(await response.text(),'');
  }
  response=await fetch(url,{headers:{Range:'bytes=2-5','If-Range':etag}});
  assert.equal(response.status,206); assert.equal(await response.text(),'2345');
  const updated=store.update(item.file_id,{expected_revision:1,name:'clip.mp4'});
  response=await fetch(url,{headers:{'If-None-Match':etag,'If-Modified-Since':new Date(Date.now()+60000).toUTCString()}});
  assert.equal(response.status,200);
  const nextTag=response.headers.get('etag');assert.notEqual(nextTag,etag);await response.text();
  store.remove(item.file_id,updated.revision);
  response=await fetch(url,{headers:{'If-None-Match':nextTag}});
  assert.equal(response.status,404);assert.match(response.headers.get('cache-control'),/no-store/);
  for(const api of ['/api/unrelated','/api/fileshare']) {
    assert.match((await fetch(base+api)).headers.get('cache-control'),/no-store/);
  }
  const original=path.join(root,'host.mp4');fs.writeFileSync(original,'same');
  const reference=store.reference(original), refUrl=base+'/api/fileshare/files/'+reference.file_id+'/content';
  response=await fetch(refUrl);const refTag=response.headers.get('etag');await response.text();
  fs.writeFileSync(original,'new bytes');
  response=await fetch(refUrl,{headers:{'If-None-Match':refTag}});
  assert.equal(response.status,200);assert.notEqual(response.headers.get('etag'),refTag);await response.text();
  fs.rmSync(original);
  assert.equal((await fetch(refUrl,{headers:{'If-None-Match':'*'}})).status,404);
});
test('thumbnails have stable private validators that change on revision and cannot survive revocation',async t=>{
  const {store}=fixture(t), png=await sharp({create:{width:4,height:4,channels:3,background:'#ff0000'}}).png().toBuffer();
  const item=await upload(store,'image.png',png),base=await server(t,store);
  const url=base+'/api/fileshare/files/'+item.file_id+'/thumbnail';
  let response=await fetch(url);const etag=response.headers.get('etag');
  assert.match(response.headers.get('cache-control'),/private/);assert.ok(etag);
  await response.arrayBuffer();
  response=await fetch(url,{headers:{'If-Modified-Since':new Date(Date.now()+60000).toUTCString()}});
  assert.equal(response.status,200,'date-only freshness cannot distinguish rapid revisions');
  await response.arrayBuffer();
  response=await fetch(url,{headers:{'If-None-Match':etag}});
  assert.equal(response.status,304);assert.equal(await response.text(),'');
  const changed=store.update(item.file_id,{expected_revision:1,name:'renamed.png'});
  response=await fetch(url,{headers:{'If-None-Match':etag}});
  assert.equal(response.status,200);assert.notEqual(response.headers.get('etag'),etag);await response.arrayBuffer();
  store.remove(item.file_id,changed.revision);
  assert.equal((await fetch(url,{headers:{'If-None-Match':'*'}})).status,404);
});
test('Canvas metadata endpoint reads only its own descriptor, never the library listing',async t=>{
  const {store}=fixture(t),item=await upload(store,'one.txt','one');
  const base=await server(t,store);
  store.list=()=>{throw new Error('library enumeration forbidden');};
  const response=await fetch(base+'/api/fileshare/files/'+item.file_id);
  assert.equal(response.status,200);assert.equal((await response.json()).file.file_id,item.file_id);
});
test('restart reclaims only old unindexed managed files and preserves host references, recent data and accounting',async t=>{
  const {store,root}=fixture(t),item=await upload(store,'kept','abc');
  const original=path.join(root,'original.txt');fs.writeFileSync(original,'original');
  store.reference(original);
  const old=new Date(Date.now()-2*60*60*1000);
  const staleStage=path.join(store.stagingRoot,crypto.randomUUID());
  const orphan=path.join(store.blobRoot,crypto.randomUUID());
  const recent=path.join(store.blobRoot,crypto.randomUUID());
  fs.writeFileSync(staleStage,'stage');fs.utimesSync(staleStage,old,old);
  fs.writeFileSync(orphan,'orphan');fs.utimesSync(orphan,old,old);
  fs.writeFileSync(recent,'12345');
  const unknown=path.join(store.blobRoot,'do-not-touch');fs.writeFileSync(unknown,'private');fs.utimesSync(unknown,old,old);
  const reopened=new FileShareStore({root:store.root});
  assert.equal(fs.existsSync(staleStage),false);assert.equal(fs.existsSync(orphan),false);
  assert.equal(fs.readFileSync(original,'utf8'),'original');
  assert.equal(fs.existsSync(recent),true);assert.equal(fs.existsSync(unknown),true);
  assert.ok(reopened.list().some(file=>file.file_id===item.file_id));
  assert.equal(reopened.storageUsage().uploaded_bytes,3);
  assert.equal(reopened.storageUsage().unclaimed_bytes,5);
  assert.equal(reopened.storageUsage().managed_bytes,8);
  const limited=new FileShareStore({root:store.root,maxTotalBytes:9});
  await assert.rejects(()=>upload(limited,'over','12'),{code:'fileshare_quota_exceeded'});
});
test('recovery fails closed on unreadable index and never follows a managed symlink',async t=>{
  const {store,root}=fixture(t);store.initialize();
  const original=path.join(root,'original');fs.writeFileSync(original,'keep');
  const stale=path.join(store.blobRoot,crypto.randomUUID()), old=new Date(Date.now()-7200000);
  fs.writeFileSync(stale,'orphan');fs.utimesSync(stale,old,old);
  fs.writeFileSync(store.indexPath,'{bad');
  const corrupt=new FileShareStore({root:store.root});
  assert.equal(corrupt.recoveryError.code,'fileshare_state_unreadable');
  assert.throws(()=>corrupt.list(),{code:'fileshare_state_unreadable'});
  assert.equal(fs.existsSync(stale),true);
  fs.rmSync(store.indexPath);
  try {fs.symlinkSync(original,path.join(store.blobRoot,crypto.randomUUID()));}
  catch(error) {if(error.code!=='EPERM')throw error;}
  new FileShareStore({root:store.root});
  assert.equal(fs.readFileSync(original,'utf8'),'keep');
});
test('recovery preserves active stale uploads, referenced paths inside managed folders and hard links',async t=>{
  const {store,root}=fixture(t);
  const old=new Date(Date.now()-7200000);
  const original=path.join(store.stagingRoot,crypto.randomUUID());
  fs.writeFileSync(original,'host original');fs.utimesSync(original,old,old);
  store.reference(original);
  const outside=path.join(root,'outside');fs.writeFileSync(outside,'hard linked original');
  const link=path.join(store.blobRoot,crypto.randomUUID());
  fs.linkSync(outside,link);fs.utimesSync(link,old,old);
  let resume, started;
  const ready=new Promise(resolve=>{started=resolve;});
  const pending=store.upload(Readable.from((async function*(){
    yield Buffer.from('active');
    started();
    await new Promise(resolve=>{resume=resolve;});
    yield Buffer.from(' upload');
  })()),{name:'active.txt'});
  await ready;
  const temporary=fs.readdirSync(store.stagingRoot).find(id=>path.join(store.stagingRoot,id)!==original);
  fs.utimesSync(path.join(store.stagingRoot,temporary),old,old);
  new FileShareStore({root:store.root});
  assert.equal(fs.readFileSync(original,'utf8'),'host original');
  assert.equal(fs.existsSync(path.join(store.stagingRoot,temporary)),true);
  assert.equal(fs.readFileSync(outside,'utf8'),'hard linked original');
  assert.equal(fs.existsSync(link),true);
  resume();await pending;
});
test('thumbnail completion rechecks revocation after asynchronous image transformation',async t=>{
  const {store}=fixture(t), png=await sharp({create:{width:4,height:4,channels:3,background:'#ffffff'}}).png().toBuffer();
  const item=await upload(store,'revoked.png',png),base=await server(t,store);
  const open=store.open.bind(store);let calls=0;
  store.open=id=>{if(++calls===2)store.remove(item.file_id,item.revision);return open(id);};
  const response=await fetch(base+'/api/fileshare/files/'+item.file_id+'/thumbnail');
  assert.equal(response.status,404);assert.match(response.headers.get('cache-control'),/no-store/);
});

test('restart quota uses actual managed bytes even if an immutable blob was changed outside Workbench',async t=>{
  const {store}=fixture(t),item=await upload(store,'managed','abc');
  fs.writeFileSync(path.join(store.blobRoot,item.file_id),'12345678');
  const reopened=new FileShareStore({root:store.root,maxTotalBytes:9});
  assert.equal(reopened.storageUsage().uploaded_bytes,8);
  await assert.rejects(()=>upload(reopened,'over quota','12'),{code:'fileshare_quota_exceeded'});
});

test('fresh process after actual upload crashes reclaims only stale leftovers and rebuilds quota accounting',async t=>{
  const {store,root}=fixture(t);
  const kept=await upload(store,'kept.txt','abc');
  const original=path.join(root,'host-original');fs.writeFileSync(original,'never change');
  store.reference(original);
  const moduleUrl=new URL('./fileshare_store.js',import.meta.url).href;
  for(const point of ['staging','published']){
    const source=[
      'import {Readable} from "node:stream";',
      'import {FileShareStore} from '+JSON.stringify(moduleUrl)+';',
      'const store=new FileShareStore({root:'+JSON.stringify(store.root)+'});',
      point==='published' ? 'store.addRecord=()=>process.exit(24);' : '',
      point==='staging'
        ? 'await store.upload(Readable.from((async function*(){yield Buffer.from("stale staging");process.exit(23);})()),{name:"crashed-stage.txt"});'
        : 'await store.upload(Readable.from([Buffer.from("orphan blob")]),{name:"crashed-publish.txt"});',
    ].join('\n');
    const crash=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8',timeout:15000});
    assert.equal(crash.status,point==='staging'?23:24,crash.stderr);
  }
  const staleTime=new Date(Date.now()-7200000);
  for(const directory of [store.stagingRoot,store.blobRoot]){
    for(const name of fs.readdirSync(directory)){
      if(name!==kept.file_id)fs.utimesSync(path.join(directory,name),staleTime,staleTime);
    }
  }
  assert.equal(fs.readdirSync(store.stagingRoot).length,1);
  assert.equal(fs.readdirSync(store.blobRoot).length,2);
  const source=[
    'import {Readable} from "node:stream";',
    'import {FileShareStore} from '+JSON.stringify(moduleUrl)+';',
    'const store=new FileShareStore({root:'+JSON.stringify(store.root)+',maxTotalBytes:4});',
    'let quota;try{await store.upload(Readable.from([Buffer.from("12")]),{name:"over"});}catch(e){quota=e.code;}',
    'console.log(JSON.stringify({usage:store.storageUsage(),files:store.list(),quota}));',
  ].join('\n');
  const restarted=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8',timeout:15000});
  assert.equal(restarted.status,0,restarted.stderr);
  const result=JSON.parse(restarted.stdout);
  assert.equal(result.usage.managed_bytes,3);
  assert.equal(result.quota,'fileshare_quota_exceeded');
  assert.equal(result.files.length,2);
  assert.deepEqual(fs.readdirSync(store.stagingRoot),[]);
  assert.deepEqual(fs.readdirSync(store.blobRoot),[kept.file_id]);
  assert.equal(fs.readFileSync(original,'utf8'),'never change');
});
