'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setImmediate:next}=require('node:timers/promises');
const {installPresenceBridge,loopback,sanitize}=require('./presence_bridge.cjs');

test('Presence transport refuses external URLs, credentials and arbitrary media fields',()=>{
  for(const value of ['https://127.0.0.1:7740','http://example.com','http://user:password@localhost','http://localhost/path'])
    assert.throws(()=>loopback(value));
  assert.throws(()=>sanitize({instances:['TEST'],media:{instance_id:'TEST'}}));
  const media={instance_id:'TEST',agent_id:'a',session_id:'s',context_generation:1,call_id:'c',
    transport:'phone',phase:'active',active:true,muted:false,private_transcript:'secret'};
  assert.equal(Object.hasOwn(sanitize({instances:['TEST'],media}).media,'private_transcript'),false);
});
test('only the actual Workbench renderer receives intents and credentials stay in main',async()=>{
  const handlers=new Map(),sent=[],requests=[],timers=[];
  let shown=0,resolvePoll;
  const web={getURL:()=> 'http://127.0.0.1:5185/',send:(...args)=>sent.push(args)};
  const window={isDestroyed:()=>false,webContents:web};
  const event={sender:web,senderFrame:{url:'http://127.0.0.1:5185/'}};
  const bridge=installPresenceBridge({
    ipcMain:{handle:(name,handler)=>handlers.set(name,handler),removeHandler:name=>handlers.delete(name)},
    env:{HASHI_WORKBENCH_PRESENCE_URL:'http://127.0.0.1:43211'},
    getWindow:()=>window,origin:'http://127.0.0.1:5185',showWindow:()=>shown++,
    readToken:()=> 'local-current-user-test-token',
    schedule:(callback,ms)=>{const timer={callback,ms};timers.push(timer);return timer;},cancel:()=>{},
    fetchImpl:async(url,options)=>{
      requests.push({url,options,body:JSON.parse(options.body)});
      if(url.endsWith('/poll'))return new Promise(resolve=>{resolvePoll=body=>resolve({ok:true,json:async()=>body});});
      return {ok:true,json:async()=>({ok:true})};
    },
  });
  try{
    const publish=handlers.get('workbench:presence-state'),complete=handlers.get('workbench:presence-complete');
    assert.equal((await publish({sender:{},senderFrame:{url:'https://other'}},{instances:['TEST']})).ok,false);
    assert.equal(requests.length,0);
    await publish(event,{instances:['TEST'],media:null});await next();
    const intent={request_id:'one',action:'open_workbench',target:{instance_id:'TEST',agent_id:'a',session_id:'s',
      context_generation:1,route_revision:1},expires_at:new Date(Date.now()+20_000).toISOString(),call_id:''};
    resolvePoll({intent});await next();
    assert.equal(shown,1);assert.deepEqual(sent,[['workbench:presence-intent',intent]]);
    assert.equal(JSON.stringify(sent).includes('local-current-user-test-token'),false);
    assert.equal((await complete(event,{request_id:'foreign',result:'accepted'})).ok,false);
    assert.equal((await complete(event,{request_id:'one',result:'opened'})).ok,true);
    const captionHandler=handlers.get('workbench:presence-caption');
    const caption={target:intent.target,caption_id:'caption1',sequence:1,speaker:'assistant',
      phase:'playing',text:'public words',source:'phone',call_id:'call1',speech_id:''};
    const beforeCaption=requests.length;
    assert.equal((await captionHandler({sender:{},senderFrame:{url:'https://other'}},caption)).ok,false);
    assert.equal(requests.length,beforeCaption);
    assert.equal((await captionHandler(event,{...caption,private_reasoning:'hidden'})).ok,false);
    assert.equal(requests.length,beforeCaption);
    assert.equal((await captionHandler(event,caption)).ok,true);
    const projected=requests.find(r=>r.url.endsWith('/caption'));
    assert.deepEqual(projected.body.caption,caption);
    await captionHandler(event,{...caption,sequence:1,text:'new renderer after reload'});
    const nextCaption=requests.filter(r=>r.url.endsWith('/caption')).at(-1).body.caption;
    assert.equal(nextCaption.sequence,2,'a renderer sequence reset must not become stale at the native producer');
    assert.equal(nextCaption.text,'new renderer after reload');
    assert.equal(typeof projected.body.bridge_id,'string');
    assert.equal(projected.options.headers['X-AP-Token'],'local-current-user-test-token');
    const receipt=requests.find(r=>r.url.endsWith('/receipt')).body;
    assert.equal(receipt.request_id,'one');assert.equal(receipt.result,'opened');
    assert.equal(typeof receipt.bridge_id,'string');
    assert.equal((await complete(event,{request_id:'one',result:'opened'})).ok,false);
  }finally{bridge.dispose();}
  assert.equal(handlers.size,0);
});

test('sandboxed preload exposes a fixed intent subscription without raw IPC events',async()=>{
  const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
  const exposed={},invoked=[],listeners=new Map(),removed=[];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'preload.cjs'),'utf8'),{
    process:{argv:['electron']},require:name=>{
      assert.equal(name,'electron');
      return {contextBridge:{exposeInMainWorld:(name,value)=>{exposed[name]=value;}},
        ipcRenderer:{invoke:async(...args)=>{invoked.push(args);return {ok:true};},
          on:(name,callback)=>listeners.set(name,callback),removeListener:(...args)=>removed.push(args)},webUtils:{}};
    },
  });
  const api=exposed.hashiPresence;
  assert.deepEqual(Object.keys(api).sort(),['caption','complete','onIntent','publish']);
  let callbackArgs;
  const off=api.onIntent((...args)=>{callbackArgs=args;});
  const payload={request_id:'one',action:'open_workbench'};
  listeners.get('workbench:presence-intent')({privateElectronEvent:true},payload);
  assert.deepEqual(callbackArgs,[payload]);
  await api.publish({instances:['TEST']});await api.complete({request_id:'one',result:'opened'});
  await api.caption({caption_id:'one'});
  assert.deepEqual(invoked.map(x=>x[0]),['workbench:presence-state','workbench:presence-complete','workbench:presence-caption']);
  assert.throws(()=>api.onIntent('arbitrary-channel'),/callback required/);
  off();assert.equal(removed[0][0],'workbench:presence-intent');
});

test('invalid optional Presence configuration cannot stop the Workbench shell',()=>{
  let registered=0;
  const bridge=installPresenceBridge({env:{HASHI_WORKBENCH_PRESENCE_URL:'https://untrusted.invalid'},
    ipcMain:{handle:()=>registered++},getWindow:()=>null,origin:'http://127.0.0.1:5185',showWindow:()=>{}});
  assert.equal(bridge.enabled,false);assert.equal(registered,0);bridge.dispose();
});

test('Presence API port is derived from its own settings instead of another default',t=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const {configuredOrigin}=require('./presence_bridge.cjs');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'presence-port-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const settings=path.join(directory,'settings.json');
  fs.writeFileSync(settings,JSON.stringify({ApiPort:43212}));
  assert.equal(configuredOrigin(settings),'http://127.0.0.1:43212');
  fs.writeFileSync(settings,JSON.stringify({ApiPort:'https://elsewhere'}));
  assert.throws(()=>configuredOrigin(settings));
});

test('dispatch expiry leaves time for the exact renderer to report a known failure',async t=>{
  const epoch=Date.now();t.mock.timers.enable({apis:['Date'],now:epoch});
  const handlers=new Map(),requests=[],timers=[];let replyPoll;
  const web={getURL:()=> 'http://127.0.0.1:5185/',send:()=>{}};
  const event={sender:web,senderFrame:{url:web.getURL()}};
  const bridge=installPresenceBridge({
    ipcMain:{handle:(name,handler)=>handlers.set(name,handler),removeHandler:()=>{}},
    env:{HASHI_WORKBENCH_PRESENCE_URL:'http://127.0.0.1:43211'},
    getWindow:()=>({isDestroyed:()=>false,webContents:web}),origin:'http://127.0.0.1:5185',showWindow:()=>{},
    readToken:()=> 'local-current-user-test-token',
    schedule:(callback,ms)=>{const timer={callback,due:Date.now()+ms,cancelled:false};timers.push(timer);return timer;},
    cancel:timer=>{if(timer)timer.cancelled=true;},
    fetchImpl:async(url,options)=>{
      requests.push({url,body:JSON.parse(options.body)});
      if(url.endsWith('/poll'))return new Promise(resolve=>{replyPoll=value=>resolve({ok:true,json:async()=>value});});
      return {ok:true,json:async()=>({ok:true})};
    },
  });
  try {
    await handlers.get('workbench:presence-state')(event,{instances:['TEST'],media:null});await next();
    replyPoll({intent:{request_id:'known-expired',expires_at:new Date(epoch+20_000).toISOString()}});await next();
    t.mock.timers.setTime(epoch+20_000);
    for(const timer of [...timers])if(!timer.cancelled && timer.due<=Date.now())timer.callback();
    await next();
    const result=await handlers.get('workbench:presence-complete')(event,{
      request_id:'known-expired',result:'failed',error_code:'desktop_intent_expired'});
    assert.equal(result.ok,true);
    assert.deepEqual(requests.filter(r=>r.url.endsWith('/receipt')).map(r=>r.body.error_code),['desktop_intent_expired']);
  } finally {bridge.dispose();}
});
