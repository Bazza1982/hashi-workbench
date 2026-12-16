import assert from 'node:assert/strict';
import test from 'node:test';
import { createRemoteDesktopApi } from './remoteDesktopApi.js';
import { RemoteDesktopClient } from './remoteDesktopClient.js';
import { RemoteDesktopFrameDecoder, RemoteDesktopStreamTransport, remoteDesktopStreamUrl } from './remoteDesktopStream.js';

const tick = () => new Promise(resolve => setImmediate(resolve));

test('Remote Desktop stream URL follows the current secure origin', () => {
  assert.equal(remoteDesktopStreamUrl({ protocol: 'https:', host: 'workbench.example' }), 'wss://workbench.example/api/remotedesktop/stream');
  assert.equal(remoteDesktopStreamUrl({ protocol: 'http:', host: '127.0.0.1:5173' }), 'ws://127.0.0.1:5173/api/remotedesktop/stream');
});

test('the HTTP frame fallback asks for a whole frame and rejects patch bytes', async () => {
  const bodies = [];
  const meta = { frame_id: 'frame-1', view_revision: 'view-1', width: 10, height: 10, age_ms: 0 };
  let contentType = 'image/jpeg';
  const fetchImpl = async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200, headers: { 'content-type': contentType, 'x-desktop-meta': JSON.stringify(meta) },
    });
  };
  const api = createRemoteDesktopApi({ connectionId: 'local-desktop', fetchImpl, clientId: 'client-a',
    location: { protocol: 'http:', host: '127.0.0.1:5173' } });
  const frame = await api('frame', { session_id: 'session-a', after_frame: 'frame-9' });
  assert.equal(frame.blob.size, 4);
  // HTTP has no patch decoder, but it keeps its cursor: upstream answers a
  // change with a whole keyframe and an idle screen with 204.
  assert.equal(bodies.at(-1).after_frame, 'frame-9');
  contentType = 'application/octet-stream';
  await assert.rejects(api('frame', { session_id: 'session-a', after_frame: 'frame-9' }), { message: 'desktop_invalid_frame' });
});

test('the HTTP frame fallback accepts an unchanged reply and keeps the cursor', async () => {
  const bodies = [];
  const meta = { frame_id: 'frame-1', view_revision: 'view-1', width: 10, height: 10, age_ms: 4, next_poll_ms: 500 };
  const fetchImpl = async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return new Response(null, { status: 204, headers: { 'content-type': 'application/octet-stream', 'x-desktop-meta': JSON.stringify(meta) } });
  };
  const api = createRemoteDesktopApi({ connectionId: 'local-desktop', fetchImpl, clientId: 'client-a',
    location: { protocol: 'http:', host: '127.0.0.1:5173' } });
  const frame = await api('frame', { session_id: 'session-a', after_frame: 'frame-1' });
  assert.equal(frame.blob, null, 'nothing is redrawn while the screen is unchanged');
  assert.equal(frame.meta.frame_id, 'frame-1');
  assert.equal(frame.meta.next_poll_ms, 500);
  assert.equal(bodies.at(-1).after_frame, 'frame-1');
});

test('delta decoder establishes a keyframe, applies a tile and rejects drift', async () => {
  const draws = [];
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: (...args) => draws.push(args) }) };
  let closed = 0;
  const decoder = new RemoteDesktopFrameDecoder({ canvasFactory: () => canvas, bitmapFactory: async blob => ({ blob, close: () => { closed += 1; } }) });
  const base = { type:'frame', protocol_version:1, meta:{ frame_id:'frame-1',view_revision:'view-1',width:100,height:80,age_ms:0 },
    effective_profile:'smooth' };
  const keyframe = await decoder.decode({ ...base, encoding:'keyframe', payload_length:4,
    patches:[{x:0,y:0,width:100,height:80,offset:0,length:4,mime:'image/jpeg'}] }, Uint8Array.from([1,2,3,4]));
  assert.equal(keyframe.frame.canvas, canvas);
  assert.equal(keyframe.transport, 'websocket');
  assert.deepEqual([canvas.width, canvas.height], [100,80]);
  const tile = await decoder.decode({ ...base, meta:{...base.meta,frame_id:'frame-2'}, encoding:'tiles', payload_length:2,
    patches:[{x:10,y:20,width:30,height:25,offset:0,length:2,mime:'image/jpeg'}] }, Uint8Array.from([5,6]));
  assert.equal(tile.frame.revision, 2);
  assert.equal(draws.length, 2);
  assert.equal(closed, 2);
  await assert.rejects(decoder.decode({ ...base, meta:{...base.meta,frame_id:'frame-3',view_revision:'view-2'}, encoding:'unchanged',payload_length:0,patches:[] }, new Uint8Array()), { message:'desktop_stream_keyframe_required' });
});

test('browser stream acknowledges decoded frames and returns typed input results', async () => {
  let socket;
  class FakeWebSocket {
    constructor(url) { this.url=url; this.readyState=0; this.sent=[]; socket=this; queueMicrotask(()=>{this.readyState=1;this.onopen?.();}); }
    send(raw) {
      const message = typeof raw === 'string' ? JSON.parse(raw) : raw;
      this.sent.push(message);
      if (message.type === 'start') queueMicrotask(()=>this.onmessage?.({data:JSON.stringify({type:'ready',protocol_version:1})}));
      if (message.type === 'operation') queueMicrotask(()=>this.onmessage?.({data:JSON.stringify({type:'operation_result',request_id:message.request_id,ok:true,seq:7,injected:true})}));
    }
    close() { this.readyState=3; this.onclose?.(); }
  }
  const decoded = [];
  const decoder = { decode: async header => ({meta:header.meta,frame:{revision:1},transport:'websocket'}), reset(){} };
  const transport = new RemoteDesktopStreamTransport({ WebSocketImpl:FakeWebSocket,url:'ws://test/stream',decoder });
  await transport.start({connectionId:'host-a',connectionKey:'a'.repeat(64),clientId:'client-a',sessionId:'session-a',refreshProfile:'auto',onFrame:value=>decoded.push(value)});
  socket.onmessage({data:JSON.stringify({type:'frame',protocol_version:1,encoding:'unchanged',sequence:3,payload_length:0,patches:[],meta:{frame_id:'frame-1',view_revision:'view-1',width:10,height:10,age_ms:0}})});
  await tick();
  assert.equal(decoded.length,1);
  assert.ok(socket.sent.some(message=>message.type==='ack' && message.sequence===3));
  const result = await transport.operation('input',{event:{kind:'move'}});
  assert.equal(result.seq,7);
  transport.close();
});

test('a temporarily busy capture keeps the stream alive for the next frame', async () => {
  let socket;
  class FakeWebSocket {
    constructor() { this.readyState=0; socket=this; queueMicrotask(()=>{this.readyState=1;this.onopen?.();}); }
    send(raw) {
      if (JSON.parse(raw).type === 'start') queueMicrotask(()=>this.onmessage?.({data:JSON.stringify({type:'ready'})}));
    }
    close() { this.readyState=3; this.onclose?.(); }
  }
  const frames=[], errors=[];
  const transport=new RemoteDesktopStreamTransport({
    WebSocketImpl:FakeWebSocket,url:'ws://test/stream',
    decoder:{decode:async header=>({meta:header.meta,frame:{revision:1}}),reset(){}},
  });
  await transport.start({connectionId:'host-a',connectionKey:'a'.repeat(64),clientId:'client-a',sessionId:'session-a',
    onFrame:frame=>frames.push(frame),onError:error=>errors.push(error.message)});
  socket.onmessage({data:JSON.stringify({type:'error',status:429,error_code:'desktop_capture_busy',retryable:true})});
  socket.onmessage({data:JSON.stringify({type:'frame',sequence:1,payload_length:0,meta:{frame_id:'next'}})});
  await tick();
  assert.equal(errors.length,0);
  assert.equal(frames.length,1);
  socket.onmessage({data:JSON.stringify({type:'error',status:503,error_code:'desktop_worker_unavailable',retryable:false})});
  assert.deepEqual(errors,['desktop_worker_unavailable']);
  transport.close();
});

test('API negotiates WebSocket capability without exposing its connection key', async () => {
  const key='b'.repeat(64), starts=[];
  const fetchImpl=async(url,init={})=>{
    if(url.endsWith('/capabilities'))return new Response(JSON.stringify({ok:true,transports:['websocket','http']}),{headers:{'content-type':'application/json'}});
    const body=JSON.parse(init.body);
    return new Response(JSON.stringify({ok:true,connection_id:'host-a',connection_key:key,targets:body.operation==='targets'?[]:undefined}),{headers:{'content-type':'application/json'}});
  };
  const api=createRemoteDesktopApi({connectionId:'host-a',clientId:'client-a',fetchImpl,WebSocketImpl:class{},location:{protocol:'https:',host:'workbench.example'},
    decoderFactory:()=>({}),streamFactory:options=>({start:async config=>{starts.push({options,config});return true;}})});
  await api('targets');
  await api.openStream({sessionId:'session-a'});
  assert.equal(starts[0].config.connectionKey,key);
  assert.equal(starts[0].options.url,'wss://workbench.example/api/remotedesktop/stream');
});

test('client switches to a stream and falls back to HTTP without closing its session', async () => {
  let callbacks, polls=0;
  const stream={configure(){},operation:async()=>({ok:true}),close(){}};
  const api=async()=>({ok:true});
  api.openStream=async options=>{callbacks=options;return stream;};
  const client=new RemoteDesktopClient(api,()=>{});
  client.state={...client.state,session:{session_id:'session-a'},selectedDisplayIds:[]};
  client.poll=async()=>{polls+=1;};
  assert.equal(await client.startStream(client.epoch),true);
  assert.equal(client.state.transport,'websocket');
  callbacks.onFrame({transport:'websocket',meta:{frame_id:'frame-1',view_revision:'view-1',width:10,height:10,age_ms:0,next_poll_ms:50},frame:{revision:1}});
  await tick();
  assert.equal(client.state.frame.revision,1);
  callbacks.onError(new Error('desktop_stream_unavailable'));
  await tick();
  assert.equal(client.state.transport,'http');
  assert.equal(client.state.session.session_id,'session-a');
  assert.equal(polls,1);
  client.dispose();
});

test('WebSocket close 1001 followed by HTTP desktop_disabled stops polling and reconnecting', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let socket,opens=0,frames=0,heartbeats=0;
  class ClosingWebSocket {
    constructor() {
      this.readyState=0;this.sent=[];opens++;socket=this;
      queueMicrotask(() => { this.readyState=1;this.onopen?.(); });
    }
    send(raw) {
      const message=JSON.parse(raw);
      this.sent.push(message);
      if (message.type === 'start') queueMicrotask(() => this.onmessage?.({
        data:JSON.stringify({ type:'ready',protocol_version:1 }),
      }));
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState=3;
      this.onclose?.({ code:1000,reason:'' });
    }
    serverClose(code,reason) {
      this.readyState=3;
      this.onclose?.({ code,reason });
    }
  }
  const api=async(op,args)=>{
    if(op==='frame') {
      frames++;
      throw Object.assign(new Error('desktop_disabled'),{ retryable:false,status:404 });
    }
    if(op==='control' && args?.mode==='heartbeat') heartbeats++;
    return {ok:true};
  };
  api.openStream=async options=>{
    const transport=new RemoteDesktopStreamTransport({
      WebSocketImpl:ClosingWebSocket,
      url:'ws://test/stream',
      decoder:{ decode:async()=>({}),reset(){} },
    });
    return transport.start({
      connectionId:'host-a',connectionKey:'a'.repeat(64),clientId:'client-a',
      sessionId:options.sessionId,refreshProfile:options.refreshProfile,
      onFrame:options.onFrame,onError:options.onError,onStatus:options.onStatus,
    });
  };
  const client=new RemoteDesktopClient(api,()=>{});
  client.state={...client.state,session:{session_id:'session-disabled'},controlling:true};
  client.lease='lease-disabled';
  assert.equal(await client.startStream(client.epoch),true);
  client.heartbeat(client.epoch,'session-disabled','lease-disabled',50);
  socket.serverClose(1001,'desktop_disabled');
  assert.equal(socket.readyState,3);
  await tick();
  await tick();
  assert.equal(client.state.error,'desktop_disabled');
  assert.equal(client.state.session,null);
  assert.equal(client.state.controlling,false);
  assert.equal(client.stream,null);
  assert.equal(client.streamRetryTimer,null);
  assert.equal(client.heartbeatTimer,null);
  assert.equal(frames,1);
  t.mock.timers.tick(60000);
  await tick();
  assert.equal(opens,1);
  assert.equal(frames,1);
  assert.equal(heartbeats,0);
  client.dispose();
});

test('a view switch keeps the old baseline until the server confirms the new view', async () => {
  let socket;
  class FakeWebSocket {
    constructor() { this.readyState = 0; this.sent = []; socket = this; queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
    send(raw) {
      const message = typeof raw === 'string' ? JSON.parse(raw) : raw;
      this.sent.push(message);
      // The server acknowledges the re-base from a later turn, after every frame
      // that was already on the wire has gone out.
      if (message?.type === 'start') setImmediate(() => this.onmessage?.({ data: JSON.stringify({ type: 'ready', protocol_version: 1 }) }));
    }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  let resets = 0;
  const decoder = {
    // Mirrors the real decoder: after a reset only the new view's keyframe fits.
    decode: async header => {
      if (header.meta.view_revision !== `rev-${resets}`) throw Object.assign(new Error('desktop_stream_keyframe_required'), { retryable: true });
      return { meta: header.meta, frame: { revision: 1 } };
    },
    reset() { resets += 1; },
  };
  const frames = [], errors = [];
  const transport = new RemoteDesktopStreamTransport({ WebSocketImpl: FakeWebSocket, url: 'ws://test/stream', decoder });
  await transport.start({ connectionId: 'host-a', connectionKey: 'a'.repeat(64), clientId: 'client-a', sessionId: 'session-a',
    onFrame: frame => frames.push(frame), onError: error => errors.push(error.message) });
  const header = (sequence, view, payloadLength = 0) => ({ data: JSON.stringify({ type: 'frame', protocol_version: 1, encoding: 'keyframe', sequence,
    payload_length: payloadLength, patches: [], meta: { frame_id: `f${sequence}`, view_revision: view, width: 10, height: 10, age_ms: 0 } }) });

  socket.onmessage(header(1, 'rev-0', 4));
  socket.onmessage({ data: new ArrayBuffer(4) });
  socket.onmessage(header(2, 'rev-0', 4));   // the last header of the view that goes away
  assert.equal(transport.restart(), true);
  socket.onmessage({ data: new ArrayBuffer(4) }); // its payload is still on the wire
  socket.onmessage(header(3, 'rev-0'));          // an unchanged frame of the old view
  await tick();
  socket.onmessage(header(4, 'rev-1'));          // the new view's keyframe, same socket
  await tick(); await tick();

  assert.deepEqual(errors, [], 'a frame in flight across a switch is never a stream failure');
  assert.equal(socket.readyState, 1, 'the connection stays open until the new view arrives');
  assert.deepEqual(frames.map(frame => frame.meta.frame_id), ['f1', 'f2', 'f3', 'f4'],
    'the old view decodes on the old baseline and the new keyframe on the re-based one');
  transport.close();
});

test('the decoder reports the header bytes and marks a static receipt as invisible', async () => {
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage() {} }) };
  const decoder = new RemoteDesktopFrameDecoder({ canvasFactory: () => canvas, bitmapFactory: async () => ({ close() {} }) });
  const meta = { frame_id: 'f1', view_revision: 'v1', width: 2, height: 2, age_ms: 0 };
  const picture = await decoder.decode({
    type: 'frame', protocol_version: 1, encoding: 'keyframe', sequence: 1, payload_length: 8,
    patches: [{ x: 0, y: 0, width: 2, height: 2, offset: 0, length: 8, mime: 'image/jpeg' }], meta,
  }, new Uint8Array(8));
  // The HUD reads these two off the decoder: they live on the frame header, not in meta.
  assert.equal(picture.meta.payload_length, 8, 'a received JPEG must never be measured as zero bytes');
  assert.equal(picture.meta.encoding, 'keyframe');
  assert.equal(picture.visible, true);

  const still = await decoder.decode({
    type: 'frame', protocol_version: 1, encoding: 'unchanged', sequence: 2, payload_length: 0, patches: [], meta,
  }, new Uint8Array(0));
  assert.equal(still.visible, false, 'a static receipt is not a visible frame');
  assert.equal(still.frame.revision, picture.frame.revision, 'a static receipt redraws nothing');
});

test('the HUD measures what the real decoder hands it instead of zero', async () => {
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage() {} }) };
  const decoder = new RemoteDesktopFrameDecoder({ canvasFactory: () => canvas, bitmapFactory: async () => ({ close() {} }) });
  const frame = async (sequence, frameId) => decoder.decode({
    type: 'frame', protocol_version: 1, encoding: 'keyframe', sequence, payload_length: 10240,
    patches: [{ x: 0, y: 0, width: 8, height: 8, offset: 0, length: 10240, mime: 'image/jpeg' }],
    meta: { frame_id: frameId, view_revision: 'v1', width: 8, height: 8, age_ms: 5 },
  }, new Uint8Array(10240));
  const client = new RemoteDesktopClient(async () => ({}), () => {});
  await client.acceptFrame(await frame(1, 'f1'), client.epoch);
  await new Promise(resolve => setTimeout(resolve, 5));
  await client.acceptFrame(await frame(2, 'f2'), client.epoch);
  assert.ok(client.state.hud.kbps > 0, `expected a measured rate, got ${JSON.stringify(client.state.hud)}`);
  assert.equal(client.state.hud.encoding, 'keyframe');
});

test('a relay-encoded tiles frame never unlocks the Turbo tier', async () => {
  // The Workbench relay re-encodes plain JPEGs into keyframe then tiles
  // patches, so 	iles on the wire says nothing about the bound endpoint.
  const client = new RemoteDesktopClient(async () => ({}), () => {});
  const base = { view_revision: 'v1', width: 8, height: 8, age_ms: 4 };
  await client.acceptFrame({ meta: { ...base, frame_id: 'f1', encoding: 'keyframe', payload_length: 10240 }, frame: { revision: 1 }, visible: true }, client.epoch);
  assert.equal(client.state.engineSupport.turboTiles, false, 'a keyframe is not proof either');
  await client.acceptFrame({ meta: { ...base, frame_id: 'f2', encoding: 'tiles', payload_length: 512 }, frame: { revision: 2 }, visible: true }, client.epoch);
  assert.equal(client.state.engineSupport.turboTiles, false, 'transport chunking must not prove the tier');
  assert.equal(client.state.engine, 'classic', 'the tier in force stays Classic until an answer says otherwise');
});

test('an HTTP 204 receipt is not a display frame', async () => {
  const meta = { frame_id: 'f1', view_revision: 'v1', width: 8, height: 8, age_ms: 4, encoding: 'unchanged', payload_length: 0 };
  const fetchImpl = async () => new Response(null, { status: 204, headers: { 'x-desktop-meta': JSON.stringify(meta) } });
  const api = createRemoteDesktopApi({ connectionId: 'local', fetchImpl });
  const still = await api('frame', { session_id: 'session-1' });
  assert.equal(still.visible, false, 'a 204 answer is a receipt, not a picture');
  const client = new RemoteDesktopClient(async () => ({}), () => {});
  await client.acceptFrame({ ...still, transport: 'http' }, client.epoch);
  assert.equal(client.state.hud.fps, 0, 'a receipt must not raise the frame rate');
  assert.equal(client.state.hud.kbps, 0, 'a receipt carries no payload to measure');
});

test('a probe that lands after a session change does not label the new session', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const api = async (operation) => {
    if (operation === 'frame') return gate.then(() => ({ meta: { encoding: 'tiles' } }));
    return { session_id: 's-old' };
  };
  const client = new RemoteDesktopClient(api, () => {});
  client.state.session = { session_id: 's-old' };
  const pending = client.refreshEngineSupport();
  client.state.session = { session_id: 's-new' };
  release();
  await pending;
  assert.equal(client.engineSupport?.turboTiles === true, false, 'an answer for the old session labels nothing');
});

test('continuous capture contention stops after three probes and keeps the known tier', async () => {
  const attempts = [];
  const api = async (operation, body) => {
    attempts.push({ operation, session: body.session_id });
    throw Object.assign(new Error('desktop_capture_busy'), { status: 429, retryable: true });
  };
  const client = new RemoteDesktopClient(api, () => {});
  client.state.session = { session_id: 's1' };
  client.engineSupport = { turboTiles: true };
  client.stream = { configureEngine() {} };
  client.setEngine('turbo_tiles');

  assert.equal(await client.refreshEngineSupport(), null);
  assert.deepEqual(attempts, Array.from({ length: 3 }, () => ({ operation: 'frame', session: 's1' })));
  assert.equal(client.engineSupport.turboTiles, true);
  assert.equal(client.state.engine, 'turbo_tiles');
});

test('a connection binding conflict is not retried as a view change', async () => {
  const attempts = [];
  const api = async (_operation, body) => {
    attempts.push(body.session_id);
    throw Object.assign(new Error('desktop_connection_changed'), { status: 409, retryable: false });
  };
  const client = new RemoteDesktopClient(api, () => {});
  client.state.session = { session_id: 's1' };

  assert.equal(await client.refreshEngineSupport(), false);
  assert.deepEqual(attempts, ['s1']);
  assert.equal(client.engineSupport.turboTiles, false);
});

test('a capture retry stops when the desktop session changes', async () => {
  const attempts = [];
  let reply;
  const busyFrame = new Promise((_resolve, reject) => { reply = reject; });
  const api = async (_operation, body) => {
    attempts.push(body.session_id);
    return busyFrame;
  };
  const client = new RemoteDesktopClient(api, () => {});
  client.state.session = { session_id: 's-old' };

  const pending = client.refreshEngineSupport();
  reply(Object.assign(new Error('desktop_capture_busy'), { status: 429 }));
  client.state.session = { session_id: 's-new' };

  assert.equal(await pending, null);
  assert.deepEqual(attempts, ['s-old']);
  assert.equal(client.engineSupport.turboTiles, false);
});

test('the HTTP fallback asks for the tier and declares the patch decoder it now has', () => {
  const client = new RemoteDesktopClient(async () => ({}), () => {});
  client.state.session = { session_id: 'session-1' };
  client.state.meta = { frame_id: 'f7' };
  client.engineSupport = { turboTiles: true };
  // The polling path composes patch bundles on its own canvas, so the tier is no
  // longer capped by the absence of a live stream.
  assert.equal(client.setEngine('turbo_tiles'), 'turbo_tiles');
  assert.deepEqual(client.pollArgs('standard'), {
    session_id: 'session-1', after_frame: '', patch_capable: true, engine_mode: 'turbo_tiles',
  }, 'the request must carry the tier and the patch capability together');
});

test('the first answer of a Turbo binding is a binary keyframe, not a JPEG', async () => {
  const api = (operation) => Promise.resolve(operation === 'frame'
    ? { meta: { encoding: 'keyframe' }, package: true }
    : { session_id: 's1' });
  const client = new RemoteDesktopClient(api, () => {});
  client.state.session = { session_id: 's1' };
  assert.equal(await client.probeTurboTier(), true, 'a binary whole-frame package proves the tier');

  const jpegApi = (operation) => Promise.resolve(operation === 'frame'
    ? { meta: { encoding: 'keyframe' }, package: false }
    : { session_id: 's2' });
  const jpeg = new RemoteDesktopClient(jpegApi, () => {});
  jpeg.state.session = { session_id: 's2' };
  assert.equal(await jpeg.probeTurboTier(), false, 'a Classic keyframe is a JPEG and proves nothing');
});

test('a binding that answers no drops the selected tier back to Classic', async () => {
  const api = (operation) => Promise.resolve(operation === 'frame'
    ? { meta: { encoding: 'keyframe' }, package: false }
    : { session_id: 's1' });
  const client = new RemoteDesktopClient(api, () => {});
  client.state.session = { session_id: 's1' };
  client.engineSupport = { turboTiles: true };
  const configured = [];
  client.stream = { configureEngine(engine) { configured.push(engine); } };
  assert.equal(client.setEngine('turbo_tiles'), 'turbo_tiles');
  await client.refreshEngineSupport();
  assert.equal(client.state.engine, 'classic', 'the tier in force follows the answer');
  assert.equal(client.state.engineNotice, true);
  assert.equal(configured.at(-1), 'classic', 'the live stream is told too');
});

test('a broken stream keeps Turbo on the HTTP transport when capture supports it', () => {
  const client = new RemoteDesktopClient(async () => ({}), () => {});
  client.state.session = { session_id: 's1' };
  client.engineSupport = { turboTiles: true };
  client.stream = { configureEngine() {}, close() {} };
  assert.equal(client.setEngine('turbo_tiles'), 'turbo_tiles');

  client.handleStreamFailure(new Error('desktop_stream_unavailable'), client.epoch);

  assert.equal(client.state.transport, 'http');
  assert.equal(client.engine, 'turbo_tiles');
  assert.equal(client.state.engine, 'turbo_tiles');
  assert.equal(client.state.engineNotice, false);
  assert.equal(client.pollArgs('standard').engine_mode, 'turbo_tiles');
});

test('dropping the session drops its tier too', async () => {
  const client = new RemoteDesktopClient(async () => ({}), () => {});
  client.state.session = { session_id: 's1' };
  client.engineSupport = { turboTiles: true };
  client.stream = { configureEngine() {}, close() {} };
  assert.equal(client.setEngine('turbo_tiles'), 'turbo_tiles');
  await client.disconnect();
  assert.equal(client.engine, 'classic');
  assert.equal(client.state.engine, 'classic');
});

test('a GPU access unit is decoded and drawn on the same canvas as tiles', async () => {
  const drawn = [];
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: (...args) => drawn.push(args) }) };
  const frameDecoder = new RemoteDesktopFrameDecoder({
    canvasFactory: () => canvas,
    bitmapFactory: async () => ({ close() {} }),
    videoDecoder: { async decode() { return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }); } },
  });
  const frame = await frameDecoder.decode({
    type: 'frame', protocol_version: 1, encoding: 'video',
    meta: { width: 1280, height: 720, content_type: 'video/h264', codec: 'h264', keyframe: true },
    payload_length: 3,
  }, new Uint8Array([1, 2, 3]));
  assert.equal(frame.visible, true);
  assert.equal(frame.meta.encoding, 'video');
  assert.equal(frame.meta.payload_length, 3);
  assert.equal(drawn.length, 1);
  assert.deepEqual(drawn[0].slice(1), [0, 0, 1280, 720]);
  assert.equal(frameDecoder.revision, 1);
});

test('a GPU frame without a browser decoder keeps the last picture and reports the fallback', async () => {
  const engines = [];
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage() { throw new Error('must not draw'); } }) };
  const frameDecoder = new RemoteDesktopFrameDecoder({ canvasFactory: () => canvas, bitmapFactory: async () => ({ close() {} }) });
  frameDecoder.onEngine = event => engines.push(event);
  const frame = await frameDecoder.decode({
    type: 'frame', protocol_version: 1, encoding: 'video',
    meta: { width: 8, height: 8, content_type: 'video/h264' }, payload_length: 3,
  }, new Uint8Array([1, 2, 3]));
  assert.equal(frame, null);
  assert.equal(engines.length, 1);
  assert.equal(engines[0].engine, 'turbo_tiles');
  assert.equal(engines[0].fallback_reason, 'client_cannot_decode');
  assert.equal(frameDecoder.revision, 0);
});

test('engine preference is restored after reopening and stale engine replies do not replace it', async t => {
  const values = new Map();
  const engineStorage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  let controls;
  const makeClient = () => {
    const api = async operation => operation === 'open'
      ? { session_id: 'session-1', displays: [{ id: 'display-a', x: 0, y: 0, width: 64, height: 64 }],
          engine_modes: ['classic', 'turbo_tiles'] } : {};
    api.openStream = async config => { controls = config; return { configureEngine() {}, close() {} }; };
    const client = new RemoteDesktopClient(api, () => {}, { engineStorage });
    client.view = async () => {};
    t.after(() => client.dispose());
    return client;
  };
  const first = makeClient();
  await first.open({});
  await first.refreshEngineSupport();
  await first.startStream();
  const oldId = controls.engineRequestId;
  first.setEngine('turbo_tiles');
  assert.deepEqual([...values.values()], ['turbo_tiles']);
  controls.onEngine({ engine: 'classic', supported: false, engine_request_id: oldId });
  assert.equal(first.state.engine, 'turbo_tiles');
  assert.equal(first.state.engineNotice, false);
  const stale = await first.acceptFrame({ meta: { frame_id: 'old' }, engine: 'classic', engineRequestId: oldId }, first.epoch);
  assert.equal(stale, false);

  const reopened = makeClient();
  await reopened.open({});
  await reopened.refreshEngineSupport();
  assert.equal(reopened.state.engine, 'turbo_tiles');
  await reopened.startStream();
  assert.equal(controls.engine, 'turbo_tiles');
  controls.onEngine({ engine: 'classic', supported: false, engine_request_id: controls.engineRequestId });
  assert.equal(reopened.state.engine, 'classic');
  assert.equal(reopened.state.engineNotice, true);
  assert.deepEqual([...values.values()], ['turbo_tiles']);
});

test('late cleanup from the old session cannot replace the newly discovered connection key', async () => {
  let key = 'a'.repeat(64), finishClose, openedWith;
  const fetchImpl = async (_, { body }) => {
    const request = JSON.parse(body);
    if (request.operation === 'close') await new Promise(resolve => { finishClose = resolve; });
    if (request.operation === 'open') openedWith = request.connection_key;
    return Response.json({ok:true, connection_key:request.operation === 'targets' ? key : request.connection_key});
  };
  const api = createRemoteDesktopApi({ connectionId:'local-desktop', clientId:'a', fetchImpl });
  await api('targets');
  const close = api('close', { session_id:'old' });
  key = 'b'.repeat(64);
  await api('targets', { revalidate:true });
  finishClose();
  await close;
  await api('open', { target:{} });
  assert.equal(openedWith, key);
});

test('lost control during a switch drops queued input and ignores late frames from the old stream', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const sent = [];
  let lose, callbacks;
  const api = async () => ({});
  api.openStream = async config => {
    callbacks = config;
    return {
      close() {},
      operation: async (op, args) => {
        if (op === 'control') return { controlling:true, lease_id:'old-lease' };
        sent.push(args.event.kind);
        return new Promise((_, reject) => { lose = reject; });
      },
    };
  };
  const client = new RemoteDesktopClient(api, () => {});
  try {
    client.state.session = {session_id:'old'};
    await client.startStream();
    const old = {meta:{frame_id:'old-picture', view_revision:'a', age_ms:0}, frame:{revision:1}};
    callbacks.onFrame(old);
    await client.acquire();
    client.input({kind:'down', button:'left'});
    client.input({kind:'key_down', key:'Enter'});
    lose(Object.assign(new Error('desktop_target_changed'), {status:409}));
    await new Promise(resolve => setImmediate(resolve));
    callbacks.onFrame(old);
    assert.deepEqual(sent, ['down']);
    assert.equal(client.state.controlling, false);
    assert.equal(client.state.session, null);
    assert.equal(client.state.frame, null);
    assert.ok(client.discoveryTimer);
  } finally { client.dispose(); }
});
