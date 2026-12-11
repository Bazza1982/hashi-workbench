import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {Readable} from 'node:stream';
import {FileShareStore} from './fileshare_store.js';
import {createFileShareRouter} from './fileshare_routes.js';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import {fileSharePreviewFixtures,syntheticPdf} from './fileshare_preview_fixture.js';

const fixtures=await fileSharePreviewFixtures();
async function server(t, options={}) {
  const stateDir=fs.mkdtempSync(path.join(os.tmpdir(),'wb-rich-preview-'));
  const store=new FileShareStore({stateDir});
  const app=express();app.use('/api/fileshare',createFileShareRouter({store,...options}));
  const listener=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(r=>listener.close(r));fs.rmSync(stateDir,{recursive:true,force:true});});
  return {store,base:'http://127.0.0.1:'+listener.address().port,async upload(name,bytes=fixtures[name]) {
    return store.upload(Readable.from([bytes]),{name});
  }};
}
for (const [name,kind,expected] of [
  ['document.docx','html','Synthetic Word document'],
  ['document.rtf','text','Readable RTF preview'],
  ['legacy.doc','text','This is a test of reviewing'],
  ['legacy.ppt','slides','Legacy PowerPoint current slide'],
  ['workbook.xlsx','workbook','Preview value'],
  ['legacy.xls','workbook','Preview value'],
  ['slides.pptx','slides','First visible slide'],
  ['archive.zip','archive','folder/readme.txt'],
  ['archive.7z','archive','readme.txt'],
  ['image.heic','image','data:image/webp;base64,'],
  ['image.tiff','image','data:image/webp;base64,'],
  ['page.html','html','HTML preview heading'],
  ['drawing.svg','html','SVG preview'],
]) test('File Share actually previews '+name,{skip:name==='image.heic'&&!fixtures[name]&&'HEIC sample excluded from public source'},async t=>{
  const s=await server(t),file=await s.upload(name);
  const response=await fetch(s.base+'/api/fileshare/files/'+file.file_id+'/preview');
  assert.equal(response.status,200,await response.clone().text());
  const data=await response.json();assert.equal(data.preview.kind,kind);
  assert.ok(JSON.stringify(data.preview).includes(expected));
  if(name==='slides.pptx')assert.equal(data.preview.slides[0].text.trim(),'First visible slide');
  if(name==='legacy.ppt')assert.ok(!JSON.stringify(data.preview).includes('Obsolete slide'));
});
test('plain-text side previews stay bounded and preserve the complete original download',async t=>{
  const s=await server(t),bytes=Buffer.concat([Buffer.from('Actual retained text\n'),Buffer.alloc(2*1024*1024,97)]),file=await s.upload('long-note.txt',bytes);
  const response=await fetch(s.base+'/api/fileshare/files/'+file.file_id+'/preview');assert.equal(response.status,200);
  const {preview}=await response.json();assert.equal(preview.kind,'text');assert.equal(preview.truncated,true);assert.equal(preview.text.length,2*1024*1024);assert.ok(preview.text.startsWith('Actual retained text\n'));
  const original=await fetch(s.base+'/api/fileshare/files/'+file.file_id+'/content');assert.deepEqual(Buffer.from(await original.arrayBuffer()),bytes);
});
test('derived previews revalidate privately and removal rejects a matching validator',async t=>{
  const s=await server(t),file=await s.upload('workbook.xlsx');
  const url=s.base+'/api/fileshare/files/'+file.file_id+'/preview';
  let response=await fetch(url);assert.equal(response.status,200);await response.json();
  const etag=response.headers.get('etag');assert.ok(etag);assert.match(response.headers.get('cache-control'),/private.*must-revalidate/);
  response=await fetch(url,{headers:{'If-None-Match':etag}});assert.equal(response.status,304);
  s.store.remove(file.file_id,file.revision);
  response=await fetch(url,{headers:{'If-None-Match':etag}});assert.equal(response.status,404);assert.match(response.headers.get('cache-control'),/no-store/);
});
test('bad origin, invalid documents and invalid pages never expose a host path or raw parser error',async t=>{
  const s=await server(t),file=await s.upload('broken.docx',Buffer.from('not a document'));
  const url=s.base+'/api/fileshare/files/'+file.file_id+'/preview';
  let response=await fetch(url,{headers:{Origin:'https://foreign.invalid'}});assert.equal(response.status,403);
  response=await fetch(url);assert.equal(response.status,422);
  const text=await response.text();assert.match(text,/fileshare_preview_invalid/);assert.ok(!text.includes(s.store.root));assert.ok(!text.includes('stack'));
  response=await fetch(url+'?page=-1');assert.equal(response.status,400);
});

test('removal and rename during parsing cannot publish an obsolete preview',async t=>{
  for(const action of ['remove','rename']){
    let started,release;const began=new Promise(r=>{started=r;}),gate=new Promise(r=>{release=r;});
    const s=await server(t,{previewFile:async()=>{started();await gate;return {kind:'text',text:'OBSOLETE_CONTENT'};}});
    const file=await s.upload('workbook.xlsx'),url=s.base+'/api/fileshare/files/'+file.file_id+'/preview';
    const pending=fetch(url);await began;
    if(action==='remove')s.store.remove(file.file_id,file.revision);
    else s.store.update(file.file_id,{name:'new.xlsx',expected_revision:file.revision});
    release();const response=await pending;assert.equal(response.status,action==='remove'?404:409);
    assert.ok(!(await response.text()).includes('OBSOLETE_CONTENT'));assert.match(response.headers.get('cache-control'),/no-store/);
  }
});
test('source replacement and oversize host references fail without modifying the original',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'wb-preview-source-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  let started,release;const began=new Promise(r=>{started=r;}),gate=new Promise(r=>{release=r;});
  const s=await server(t,{previewFile:async()=>{started();await gate;return {kind:'text',text:'OLD_BYTES'};}});
  const original=path.join(directory,'host.xlsx');fs.writeFileSync(original,fixtures['workbook.xlsx']);
  const file=s.store.reference(original),pending=fetch(s.base+'/api/fileshare/files/'+file.file_id+'/preview');
  await began;fs.writeFileSync(original,'replacement');release();
  const response=await pending;assert.equal(response.status,409);assert.ok(!(await response.text()).includes('OLD_BYTES'));
  assert.equal(fs.readFileSync(original,'utf8'),'replacement');
  fs.truncateSync(original,33*1024*1024);
  const large=await fetch(s.base+'/api/fileshare/files/'+file.file_id+'/preview');assert.equal(large.status,413);
  assert.equal(fs.statSync(original).size,33*1024*1024);
});
test('worksheet and multi-page TIFF navigation read the requested current page',async t=>{
  const s=await server(t);
  for(const[name,expected]of [['workbook.xlsx','Second worksheet'],['image.tiff','data:image/webp;base64,'],['slides.pptx','Second visible slide']]){
    const file=await s.upload(name),r=await fetch(s.base+'/api/fileshare/files/'+file.file_id+'/preview?page=1');
    assert.equal(r.status,200);const preview=(await r.json()).preview;assert.equal(preview.index,1);
    assert.ok(JSON.stringify(preview).includes(expected));
  }
});
test('bounded worksheet windows are navigable by row and column pages',async t=>{
  const s=await server(t);
  const sheet=XLSX.utils.aoa_to_sheet(Array.from({length:600},(_,r)=>Array.from({length:70},(_,c)=>`r${r}c${c}`)));
  const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,sheet,'Big');
  const file=await s.upload('big.xlsx',XLSX.write(book,{type:'buffer',bookType:'xlsx'}));
  const base=s.base+'/api/fileshare/files/'+file.file_id+'/preview?page=0';
  const first=(await (await fetch(base)).json()).preview;
  assert.equal(first.start_row,0);assert.equal(first.start_column,0);
  assert.equal(first.prev_rows_cell,'');assert.equal(first.next_rows_cell,'A501');
  assert.equal(first.prev_columns_cell,'');assert.equal(first.next_columns_cell,'BM1');
  const nextRows=(await (await fetch(base+'&start='+first.next_rows_cell)).json()).preview;
  assert.equal(nextRows.start_row,500);assert.equal(nextRows.rows.length,100);
  assert.equal(nextRows.prev_rows_cell,'A1');assert.equal(nextRows.next_rows_cell,'');
  const nextColumns=(await (await fetch(base+'&start='+first.next_columns_cell)).json()).preview;
  assert.equal(nextColumns.start_column,64);assert.equal(nextColumns.prev_columns_cell,'A1');
  assert.equal(nextColumns.next_columns_cell,'');
  // An explicit start anchor owns the window even when a search locator is
  // present at the same time (the locator only positions the initial preview).
  const both=(await (await fetch(base+'&cell=B600&start=B2')).json()).preview;
  assert.equal(both.start_row,1);
  assert.equal(both.start_column,1);
});

test('parser deadline terminates its worker and releases capacity for later previews',async()=>{
  const {generateFileSharePreview}=await import('./fileshare_preview.js');
  await assert.rejects(generateFileSharePreview(fixtures['workbook.xlsx'],'workbook.xlsx',0,{timeoutMs:1}),{code:'fileshare_preview_timeout'});
  const preview=await generateFileSharePreview(fixtures['workbook.xlsx'],'workbook.xlsx');
  assert.equal(preview.kind,'workbook');
});

test('files whose extension was lost still identify PDF and Office content without changing bytes',async t=>{
  const s=await server(t);
  for(const [name,bytes,kind]of [['paper',syntheticPdf(),'pdf'],['sheet',fixtures['workbook.xlsx'],'workbook']]){
    const file=await s.upload(name,bytes),r=await fetch(s.base+'/api/fileshare/files/'+file.file_id+'/preview');
    assert.equal(r.status,200);assert.equal((await r.json()).preview.kind,kind);
    const download=await fetch(s.base+'/api/fileshare/files/'+file.file_id+'/content?download=1');
    assert.deepEqual(Buffer.from(await download.arrayBuffer()),bytes);
  }
});
test('unsafe Office XML and encrypted ZIPs fail closed with a safe localized error code',async t=>{
  const s=await server(t);
  const unsafe=await JSZip.loadAsync(fixtures['workbook.xlsx']);
  unsafe.file('xl/unreferenced.xml','<!DOCTYPE x [<!ENTITY injected SYSTEM "file:///not-a-real-host-file">]><x>&injected;</x>');
  const encrypted=Buffer.from(fixtures['archive.zip']);
  encrypted.writeUInt16LE(encrypted.readUInt16LE(6)|1,6);
  const directory=encrypted.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));
  encrypted.writeUInt16LE(encrypted.readUInt16LE(directory+8)|1,directory+8);
  for(const [name,bytes,code]of [
    ['unsafe.xlsx',await unsafe.generateAsync({type:'nodebuffer'}),'fileshare_preview_invalid'],
    ['encrypted.zip',encrypted,'fileshare_preview_encrypted'],
  ]){
    const file=await s.upload(name,bytes),r=await fetch(s.base+'/api/fileshare/files/'+file.file_id+'/preview');
    assert.equal(r.status,422);const error=await r.json();assert.equal(error.error_code,code);
    assert.ok(!JSON.stringify(error).includes('not-a-real-host-file'));
  }
});
