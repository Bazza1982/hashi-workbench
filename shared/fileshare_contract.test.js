import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileShareContentUrl, fileShareLink, fileSharePreviewKind } from './fileshare_contract.js';
import { attachmentUrl } from '../src/features/chat-panel/imageViewerPolicy.js';
import { attachmentDownloadUrl } from '../src/features/chat-panel/attachmentViewerPolicy.js';
import { readMobileRoute, mobileRouteHash, mobileView } from '../src/features/mobile-workbench/mobileLayoutPolicy.js';
import { fileShareText } from '../src/features/fileshare/fileShareText.js';
import { CanvasStore, normalizeCanvasDocument } from '../server/canvas_store.js';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
const id='11111111-1111-4111-8111-111111111111';
test('shared previews use only canonical local file IDs, preserve download routing, and never accept URLs or paths',()=>{
  assert.equal(attachmentUrl('',{file_share_id:id}),fileShareContentUrl(id));
  assert.equal(attachmentDownloadUrl('',{file_share_id:id}),fileShareContentUrl(id,true));
  for(const bad of ['../secret','https://example.com/file','C:\\secret',id+'?x=1']) assert.equal(fileShareContentUrl(bad),'');
  assert.equal(fileSharePreviewKind({name:'script.html'}),'web');
  assert.equal(fileSharePreviewKind({name:'image.svg'}),'web');
  assert.equal(fileSharePreviewKind({name:'clip.mp4'}),'video');
  assert.equal(fileShareLink(id,'https://workbench.example/?unrelated=1#wb/chats'),
    'https://workbench.example/?sharedFile='+id+'#wb/fileshare');
});
test('File Share mobile links round-trip and all active languages cover the same actions',()=>{
  assert.equal(mobileView(readMobileRoute(mobileRouteHash({tab:'fileshare'}))),'fileshare');
  const keys=Object.keys(fileShareText('en')).sort();
  for(const lang of ['zh-CN','zh-TW','ja','ko']) {
    assert.deepEqual(Object.keys(fileShareText(lang)).sort(),keys);
    for(const value of Object.values(fileShareText(lang))) assert.ok(value.length>0);
  }
});
test('Canvas file cards survive reload, export/import and undo without granting arbitrary paths',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wb-share-canvas-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store=new CanvasStore({stateDir:dir});
  store.create({id:'default',title:'Canvas'});
  const command={type:'create_node',payload:{node:{id:'shared-file-'+id,type:'note',position:{x:0,y:0},data:{title:'file',text:'file',shared_file_id:id}}}};
  store.apply('default',{request_id:'share-card',expected_revision:0,command});
  const reopened=new CanvasStore({stateDir:dir});
  assert.equal(reopened.get('default').document.nodes[0].data.shared_file_id,id);
  assert.equal(normalizeCanvasDocument(JSON.parse(JSON.stringify(reopened.get('default').document))).nodes[0].data.shared_file_id,id);
  const undone=reopened.undo('default',{request_id:'undo-share',expected_revision:1});
  assert.equal(undone.document.nodes.length,0);
  const redone=reopened.redo('default',{request_id:'redo-share',expected_revision:2});
  assert.equal(redone.document.nodes[0].data.shared_file_id,id);
  assert.throws(()=>normalizeCanvasDocument({...redone.document,nodes:[{...redone.document.nodes[0],data:{shared_file_id:'../private'}}]}));
});
