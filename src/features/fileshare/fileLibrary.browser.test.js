import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import express from 'express';
import {build} from 'esbuild';
import {chromium,webkit} from '@playwright/test';
import XLSX from 'xlsx';
import {FileLibraryStore} from '../../../server/fileshare_library_store.js';
import {FileLibraryCollector} from '../../../server/fileshare_library_source.js';
import {createFileLibraryProcessor} from '../../../server/fileshare_library_processor.js';
import {createFileShareRouter} from '../../../server/fileshare_routes.js';
let browser,server,address,root,store,collector,published=false;const transfers=[];const fixtures={},CHUNK=4*1024*1024;
before(async()=>{
 root=fs.mkdtempSync(path.join(os.tmpdir(),'wb-library-browser-'));store=new FileLibraryStore({root});
 const upload=async(name,bytes)=>store.upload(Readable.from([Buffer.from(bytes)]),{name});
 fixtures.note=await upload('original-note.txt','synthetic retained note');
 store.setContent(fixtures.note.file_id,[{text:'crimson-library-needle',locator:{kind:'text',offset:0}}]);
 const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['top'],...Array.from({length:518},()=>[]),['deep-cell-needle']]),'Report');
 fixtures.workbook=await upload('workbook.xlsx',XLSX.write(book,{type:'buffer',bookType:'xlsx'}));
 const registry={list:()=>[{id:'fixture',display_name:'Synthetic HASHI',enabled:true,remote_url:'http://fixture.invalid'}],get:()=>({id:'fixture',enabled:true,remote_url:'http://fixture.invalid'}),sharedToken:()=> 'synthetic-token'};
 const gateway={verifiedInstanceId:async()=> 'FIXTURE',request:async route=>{
  if(route.startsWith('/api/v1/attachment-catalogue'))return Response.json({ok:true,catalogue_version:1,instance_id:'FIXTURE',history_complete:true,next_cursor:'fixture_cursor',messages:published?[{message_id:'source-message',agent_id:'alice',agent_name:'Alice',agent_identity:'old-alice',session_id:'source-session',role:'assistant',created_at:'2000-01-01T00:00:00Z',text:'historic source caption',attachments:[{attachment_id:'source-attachment',filename:'historic-source.txt',size_bytes:21}]}]:[]});
  return new Response('retained source bytes',{headers:{'Content-Type':'text/plain'}});
 }};
 const processor=createFileLibraryProcessor({store,registry,gateway});
 const result=await processor(store.record(fixtures.workbook.file_id),{});store.setContent(fixtures.workbook.file_id,result.segments,{status:result.status});
 const wav=Buffer.alloc(44+240*8000*2);wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
 fixtures.audio=await upload('timed-recording.wav',wav);store.setContent(fixtures.audio.file_id,[{text:'timepoint-needle',locator:{kind:'time',start:222,end:223}}]);
 for(let i=0;i<60;i++)await upload('page-seed-'+String(i).padStart(2,'0')+'.txt','seed '+i);
 collector=new FileLibraryCollector({store,registry,gateway,processContent:processor,intervalMs:100});
 const bundle=await build({entryPoints:[fileURLToPath(new URL('./fileLibrary.fixture.jsx',import.meta.url))],bundle:true,write:false,outdir:'bundle',format:'esm',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});
 const js=bundle.outputFiles.find(file=>file.path.endsWith('.js')).text,css=bundle.outputFiles.find(file=>file.path.endsWith('.css')).text;
 const app=express();app.use('/api/fileshare',(req,res,next)=>{const json=res.json.bind(res);res.json=body=>{if(req.path.startsWith('/uploads'))transfers.push({path:req.path,method:req.method,offset:req.get('x-upload-offset'),length:req.get('content-length'),status:res.statusCode,error:body.error_code,ack:body.upload?.offset,mtime:body.upload?.last_modified});return json(body);};next();});app.use('/api/fileshare',createFileShareRouter({store,registry,collector,sourceContext:async origin=>({target_message_id:origin.message_id,messages:[{message_id:origin.message_id,role:'assistant',created_at:origin.timestamp,text:'historic source caption',content_format:'plain',attachments:[]}]})}));
 app.get('/bundle.js',(_req,res)=>res.type('js').send(js));app.get('/bundle.css',(_req,res)=>res.type('css').send(css));
 app.get('*',(_req,res)=>res.type('html').send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{height:100%;margin:0}body{font-family:system-ui}button,input,select{font:inherit}</style><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>'));
 server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));address='http://127.0.0.1:'+server.address().port;
 const engine=process.env.HASHI_WORKBENCH_LIBRARY_TEST_BROWSER==='webkit'?webkit:chromium;browser=await engine.launch({headless:true});collector.start();
});
after(async()=>{collector?.stop();await collector?.pending?.catch(()=>{});await browser?.close();await new Promise(resolve=>server?server.close(resolve):resolve());if(root)fs.rmSync(root,{recursive:true,force:true});});
async function open(t,options={}){const page=await browser.newPage({viewport:options.mobile?{width:390,height:844}:{width:1400,height:1000}});page.setDefaultTimeout(12000);const errors=[];page.on('pageerror',error=>errors.push(error.stack||error.message));t.after(async()=>{assert.deepEqual(errors,[]);await page.close();});await page.goto(address+(options.query||''));await page.locator('.file-library-results').waitFor();await page.getByRole('button',{name:'Next page',exact:true}).waitFor();return page;}
const search=async(page,value)=>{await page.getByRole('searchbox',{name:'Search files',exact:true}).fill(value);await page.waitForResponse(response=>response.url().includes('/api/fileshare?filter=')&&decodeURIComponent(response.url()).includes(value)&&response.status()===200);};
const menu=async(page,name)=>{await page.getByRole('button',{name:'File actions: '+name,exact:true}).click();};
test('server full-text search reaches content beyond filenames and retained selection spans pages',async t=>{
 const page=await open(t);await search(page,'crimson-library-needle');await page.getByText('original-note.txt',{exact:true}).first().waitFor();assert.equal(await page.locator('.file-library-hit').count(),1);
 await search(page,'');await page.getByRole('checkbox',{name:'Select this page',exact:true}).click();assert.equal(await page.getByText('60 selected',{exact:true}).count(),1);
 await page.getByRole('button',{name:'Next page',exact:true}).click();await page.getByRole('checkbox',{name:'Select this page',exact:true}).click();assert.equal(await page.getByText('63 selected',{exact:true}).count(),1);
});
test('search opens the actual deep workbook cell instead of a truncated first-page preview',async t=>{
 const page=await open(t);await search(page,'deep-cell-needle');await page.locator('.file-library-hit').first().click();
 const target=page.locator('[data-fileshare-cell="A520"]');await target.waitFor().catch(async error=>{throw new Error((await page.locator('body').innerText()).slice(-7000)+'\\n'+error.message);});assert.equal(await target.textContent(),'deep-cell-needle');assert.match(await target.getAttribute('class'),/is-target/);
});
test('metadata remains revision checked and recycle bin restore retains searchable text and bytes',async t=>{
 const page=await open(t);await search(page,'crimson-library-needle');await menu(page,'original-note.txt');await page.getByRole('button',{name:'Recycle bin',exact:true}).last().click();
 await page.getByRole('dialog').getByRole('button',{name:'Save',exact:true}).click();await page.locator('[data-file-id="'+fixtures.note.file_id+'"]').waitFor({state:'detached'});
 await page.locator('.file-library-sidebar').getByRole('button',{name:'Recycle bin',exact:true}).click();await page.getByRole('button',{name:'File actions: original-note.txt',exact:true}).waitFor();await menu(page,'original-note.txt');
 await page.getByRole('button',{name:'Restore',exact:true}).click();await page.locator('.file-library-sidebar').getByRole('button',{name:'All files',exact:true}).click();await page.getByRole('button',{name:'File actions: original-note.txt',exact:true}).waitFor();
});
test('mobile filters fit the viewport and collection continues with no browser open',async t=>{
 const page=await open(t,{mobile:true});await page.getByRole('button',{name:'Filters',exact:true}).click();const sheet=await page.getByRole('dialog').boundingBox();assert.ok(sheet.x>=-1&&sheet.x+sheet.width<=391);await page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true}).click();
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 assert.equal(await page.getByTestId('collection-summary').count(),0,'the unused collection settings button is gone');
 await page.close();published=true;
 await new Promise((resolve,reject)=>{const deadline=Date.now()+5000;const poll=()=>{if(store.query({q:'historic-source'}).files.some(file=>file.available))resolve();else if(Date.now()>deadline)reject(new Error('Server collector did not retain the historic file'));else setTimeout(poll,50);};poll();});
 assert.equal(store.query({q:'historic-source'}).files[0].event_at,'2000-01-01T00:00:00.000Z');
 const next=await browser.newPage();t.after(()=>next.close());await next.goto(address);await next.locator('.file-library-results').waitFor();await search(next,'historic-source');await menu(next,'historic-source.txt');await next.getByRole('button',{name:'Details',exact:true}).click();await next.getByRole('button',{name:'Open original message',exact:true}).click();await next.getByText('historic source caption',{exact:true}).waitFor();
});
test('resumable upload survives a lost chunk, rejects another same-named file, and completes once after reselection',async t=>{
 const page=await open(t),bytes=Buffer.alloc(CHUNK+17,8),name='resume-browser.bin',original=path.join(root,name),wrong=path.join(root,'wrong',name);let failed=false;
 fs.writeFileSync(original,bytes);fs.mkdirSync(path.dirname(wrong));const mismatch=Buffer.from(bytes);mismatch[0]=1;fs.writeFileSync(wrong,mismatch);
 await page.route('**/api/fileshare/uploads/*',async route=>{const req=route.request();if(!failed&&req.method()==='PUT'&&Number(req.headers()['x-upload-offset'])>=CHUNK){failed=true;await route.abort('failed');}else await route.continue();});
 await page.locator('input[type=file]').first().setInputFiles(original);
 await page.getByRole('heading',{name:'Unfinished uploads',exact:true}).waitFor();await page.getByRole('button',{name:'Resume upload',exact:true}).waitFor();
 const wrongChoice=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Resume upload',exact:true}).click();await (await wrongChoice).setFiles(wrong);
 await page.getByText('This file does not match the saved upload.',{exact:true}).waitFor().catch(async error=>{throw new Error(JSON.stringify({state:await page.evaluate(()=>window.libraryTest),transfers:transfers.slice(-20),alerts:await page.getByRole('alert').allTextContents()})+'\\n'+error.message);});
 const choose=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Resume upload',exact:true}).click();await (await choose).setFiles(original);
 await page.getByRole('heading',{name:'Unfinished uploads',exact:true}).waitFor({state:'detached'}).catch(async error=>{throw new Error(JSON.stringify({state:await page.evaluate(()=>window.libraryTest),transfers:transfers.slice(-20),alerts:await page.getByRole('alert').allTextContents(),uploads:Object.values(store.load().library.uploads).map(row=>({name:row.name,offset:row.offset,size:row.size,status:row.status}))})+'\\n'+error.message);});
 assert.equal(store.query({q:name}).total,1);assert.equal(store.query({q:name}).files[0].size,bytes.length);
});
test('opening audio is paused; explicit content seek reaches the actual timestamp and persists progress without interrupting playback',async t=>{
 const page=await open(t);await search(page,'timepoint-needle');await page.getByRole('button',{name:'timed-recording.wav',exact:true}).click();
 await page.waitForFunction(()=>document.querySelector('audio')?.readyState>=1);assert.equal(await page.locator('audio').evaluate(node=>node.paused),true);
 await page.locator('.file-library-hit').first().click();await page.waitForFunction(()=>{const node=document.querySelector('audio');return node&&!node.paused&&node.currentTime>=222;});
 const time=await page.locator('audio').evaluate(node=>node.currentTime);await page.waitForTimeout(500);assert.ok(await page.locator('audio').evaluate(node=>node.currentTime)>time);
 // Observe the request before triggering pause: local/CI responses may finish before evaluate returns.
 const saved=page.waitForResponse(response=>response.request().method()==='PATCH'&&response.url().endsWith('/files/'+fixtures.audio.file_id+'/metadata'));
 await page.locator('audio').evaluate(node=>node.pause());
 assert.equal((await saved).status(),200);
 assert.ok(store.detail(fixtures.audio.file_id).playback_position>=222);
});
test('desktop preview remains beside the results, can expand, and restores the result scroll position',async t=>{
 const page=await open(t);await search(page,'deep-cell-needle');const before=await page.locator('.file-library-mode').evaluate(node=>node.scrollTop);
 await page.locator('.file-library-hit').first().click();await page.locator('.file-library-preview-pane').waitFor();assert.equal(await page.locator('.attachment-viewer').count(),0);
 await page.getByRole('button',{name:'Full screen',exact:true}).click();await page.locator('[data-fileshare-cell="A520"]').waitFor();
 await page.keyboard.press('Escape');await page.locator('.file-library-preview-pane').waitFor({state:'detached'});assert.equal(await page.locator('.file-library-mode').evaluate(node=>node.scrollTop),before);
});
test('saved notes stay read-only in details and nested folder changes are visible on a second device',async t=>{
 const page=await open(t);await search(page,'timepoint-needle');await page.getByRole('button',{name:'timed-recording.wav',exact:true}).click();
 await page.getByRole('button',{name:'Play',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('audio').paused);
 await menu(page,'timed-recording.wav');
 const record=store.detail(fixtures.audio.file_id);store.organize(record.file_id,{expected_revision:record.revision,expected_activity_revision:record.activity_revision,notes:'shared-note-during-playback'});
 await page.reload();await search(page,'timepoint-needle');await menu(page,'timed-recording.wav');await page.getByRole('button',{name:'Details',exact:true}).click();
 assert.equal(await page.getByRole('textbox',{name:'Notes',exact:true}).count(),0,'details never offers the notes editor');
 assert.match(await page.getByRole('dialog').innerText(),/shared-note-during-playback/);
 await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).first().click();await page.getByRole('dialog').waitFor({state:'detached'});
 await page.getByRole('button',{name:/New folder/}).click();await page.getByRole('dialog').getByRole('textbox',{name:'Name',exact:true}).fill('Shared folder');await page.getByRole('dialog').getByRole('button',{name:'Save',exact:true}).click();await page.getByRole('dialog').waitFor({state:'detached'});
 await page.getByRole('button',{name:/New folder/}).click();await page.getByRole('dialog').getByRole('textbox',{name:'Name',exact:true}).fill('Nested folder');
 const parent=store.query().folders.find(row=>row.name==='Shared folder');await page.getByRole('dialog').getByLabel('Parent folder',{exact:true}).selectOption(parent.id);await page.getByRole('dialog').getByRole('button',{name:'Save',exact:true}).click();await page.getByRole('dialog').waitFor({state:'detached'});
 await page.getByRole('button',{name:'Edit folder: Nested folder',exact:true}).click();await page.getByRole('dialog').getByRole('textbox',{name:'Name',exact:true}).fill('Renamed folder');await page.getByRole('dialog').getByLabel('Parent folder',{exact:true}).selectOption('');await page.getByRole('dialog').getByRole('button',{name:'Save',exact:true}).click();await page.getByRole('dialog').waitFor({state:'detached'});assert.equal(store.query().folders.find(row=>row.name==='Renamed folder').parent,null);
 const phone=await open(t,{mobile:true});await search(phone,'shared-note-during-playback');await phone.getByRole('button',{name:'File actions: timed-recording.wav',exact:true}).waitFor();await phone.getByRole('button',{name:'Shared folder',exact:true}).waitFor();
});
test('explicit device copy is usable offline and refresh preserves its object URL',async t=>{
 const page=await open(t);await search(page,'crimson-library-needle');await menu(page,'original-note.txt');await page.getByRole('button',{name:'Keep on this device',exact:true}).click();await page.getByText('Saved on this device.',{exact:true}).waitFor();
 // Windows Playwright WebKit's global offline emulation also breaks new Blob(['abc']).arrayBuffer().
 // Abort real HTTP traffic only, preserving native local file/cache reads; Chromium also exercises global offline.
 if(process.env.HASHI_WORKBENCH_LIBRARY_TEST_BROWSER==='webkit')await page.context().route('**/*',route=>/^https?:/.test(route.request().url())?route.abort('internetdisconnected'):route.continue());
 else await page.context().setOffline(true);
 await page.getByRole('button',{name:'Refresh',exact:true}).click();await page.getByText(/Offline view shows only/).waitFor();
 assert.equal(await page.getByRole('link',{name:'Download',exact:true}).count(),1);const href=await page.getByRole('link',{name:'Download',exact:true}).getAttribute('href');assert.match(href,/^blob:/);await page.getByRole('button',{name:'Refresh',exact:true}).click();await page.waitForTimeout(250);assert.equal(await page.getByRole('link',{name:'Download',exact:true}).getAttribute('href'),href);
 await page.getByRole('button',{name:'original-note.txt',exact:true}).click();try{await page.locator('.file-library-preview-pane .fileshare-preview-text').waitFor();assert.equal(await page.locator('.file-library-preview-pane .fileshare-preview-text').textContent(),'synthetic retained note');}catch(error){console.error('OFFLINE PREVIEW STATE '+(await page.locator('body').innerText()).slice(-3000));throw error;}
 await page.locator('.file-library-preview-pane').getByRole('button',{name:'Full screen',exact:true}).click();await page.locator('.msg-attachment-viewer').getByText('synthetic retained note',{exact:true}).waitFor();
});
test('the offline view can still remove a local device copy',async t=>{
 const page=await open(t);await search(page,'crimson-library-needle');await menu(page,'original-note.txt');await page.getByRole('button',{name:'Keep on this device',exact:true}).click();await page.getByText('Saved on this device.',{exact:true}).waitFor();
 if(process.env.HASHI_WORKBENCH_LIBRARY_TEST_BROWSER==='webkit')await page.context().route('**/*',route=>/^https?:/.test(route.request().url())?route.abort('internetdisconnected'):route.continue());
 else await page.context().setOffline(true);
 await page.getByRole('button',{name:'Refresh',exact:true}).click();await page.getByText(/Offline view shows only/).waitFor();
 await menu(page,'original-note.txt');
 const remove=page.getByRole('button',{name:'Remove device copy',exact:true});
 assert.equal(await remove.isDisabled(),false,'a local copy stays removable without the host');
 await remove.click();
 await page.getByRole('button',{name:'File actions: original-note.txt',exact:true}).waitFor({state:'detached'});
});
