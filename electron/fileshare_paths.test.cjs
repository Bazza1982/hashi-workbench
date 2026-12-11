const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {trustedFileShareSender,prepareSharedPaths}=require('./fileshare_paths.cjs');
test('native File Share accepts only the trusted local Workbench window',()=>{
  const sender={},window={webContents:sender,isDestroyed:()=>false};
  assert.equal(trustedFileShareSender({sender,senderFrame:{url:'http://127.0.0.1:9999/'}},window),true);
  assert.equal(trustedFileShareSender({sender:{},senderFrame:{url:'http://127.0.0.1/'}},window),false);
  assert.equal(trustedFileShareSender({sender,senderFrame:{url:'https://external.example/'}},window),false);
});
test('large native references retain the original path without the chat attachment size cap',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'share-native-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'large-video.mp4');fs.writeFileSync(file,'');fs.truncateSync(file,70*1024*1024);
  const selected=await prepareSharedPaths([file,file]);
  assert.deepEqual(selected.paths,[fs.realpathSync(file)]);
  assert.deepEqual(selected.rejected,[]);
  assert.equal(fs.statSync(file).size,70*1024*1024);
  await assert.rejects(()=>prepareSharedPaths([root]));
  await assert.rejects(()=>prepareSharedPaths(['relative.txt']));
  const mixed=await prepareSharedPaths([file,root,'relative.txt']);
  assert.deepEqual(mixed.paths,[fs.realpathSync(file)]);
  assert.equal(mixed.rejected.length,2);
});
