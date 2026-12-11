const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {grantLocalServiceReadAccess}=require('./chat_attachments.cjs');
const {prepareSharedPaths,installFileShareHandlers}=require('./fileshare_paths.cjs');
test('Windows ACL errors, timeouts and synchronous launch failures are explicit resolved results',async()=>{
  for(const execute of [
    (_file,_args,_options,done)=>done(new Error('Access denied')),
    (_file,_args,_options,done)=>done(Object.assign(new Error('timeout'),{killed:true})),
    ()=>{throw new Error('cannot launch');},
  ])assert.deepEqual(await grantLocalServiceReadAccess('fixture',false,{platform:'win32',execFile:execute}),{ok:false,error_code:'fileshare_permission_failed'});
  let args;
  const result=await grantLocalServiceReadAccess('fixture',false,{platform:'win32',execFile:(_file,argv,_options,done)=>{args=argv;done(null);}});
  assert.equal(result.persistent,true);assert.ok(args.includes('*S-1-5-19:(R)'));
});
test('native selection keeps readable files and reports a failed ACL grant',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'share-permission-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const files=['one','two'].map(name=>path.join(root,name));files.forEach(file=>fs.writeFileSync(file,'test'));
  let calls=0;
  const partial=await prepareSharedPaths(files,{grant:async()=>++calls===1 ? {ok:true} : {ok:false}});
  assert.deepEqual(partial.paths,[fs.realpathSync(files[0])]);
  assert.equal(partial.rejected.length,1);
  assert.equal(calls,2);files.forEach(file=>assert.equal(fs.readFileSync(file,'utf8'),'test'));
  const sender={},window={webContents:sender,isDestroyed:()=>false},handlers=new Map();
  installFileShareHandlers({ipcMain:{handle:(key,fn)=>handlers.set(key,fn)},dialog:{
    showOpenDialog:async()=>{const error=new Error('permission');error.code='fileshare_permission_failed';throw error;},
  },getWindow:()=>window});
  const result=await handlers.get('workbench:fileshare-select')({sender,senderFrame:{url:'http://127.0.0.1:5176/'}},{});
  assert.equal(result.error_code,'fileshare_permission_failed');
});
