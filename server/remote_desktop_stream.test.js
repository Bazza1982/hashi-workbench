import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import sharp from 'sharp';
import { WebSocket } from 'ws';
import { attachRemoteDesktopStream, RemoteDesktopAutoProfile } from './remote_desktop_stream.js';

const key = 'a'.repeat(64);

function waitFor(socket, predicate, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')); }, timeout);
    const message = (data, binary) => {
      let value = data;
      if (!binary) { try { value = JSON.parse(data.toString()); } catch {} }
      if (!predicate(value, binary)) return;
      cleanup(); resolve({ value, binary });
    };
    const error = cause => { cleanup(); reject(cause); };
    const cleanup = () => { clearTimeout(timer); socket.off('message', message); socket.off('error', error); };
    socket.on('message', message); socket.on('error', error);
  });
}

test('auto profile needs sustained stalls before degrading and sustained health to upgrade', () => {
  let time = 0;
  const auto = new RemoteDesktopAutoProfile({ now: () => time });
  assert.equal(auto.profile, 'smooth');
  // Five slow frames inside one and a half seconds are jitter, not congestion.
  for (let index = 0; index < 5; index += 1) auto.observe({ latencyMs: 900 });
  assert.equal(auto.profile, 'smooth');
  time = 1600;
  auto.observe({ latencyMs: 900 });
  assert.equal(auto.profile, 'standard');
  time = 6000;
  for (let index = 0; index < 15; index += 1) auto.observe({ latencyMs: 50 });
  assert.equal(auto.profile, 'smooth');
});

test('auto profile can reach economy on sustained congestion', () => {
  let time = 0;
  const auto = new RemoteDesktopAutoProfile({ now: () => time });
  const congest = () => {
    for (let index = 0; index < 6; index += 1) {
      auto.observe({ latencyMs: 900, bufferedBytes: 1024 * 1024 });
      time += 300;
    }
  };
  congest();
  assert.equal(auto.profile, 'standard');
  congest();
  assert.equal(auto.profile, 'economy');
});

test('a single stalled frame never drops the profile', () => {
  let time = 0;
  const auto = new RemoteDesktopAutoProfile({ now: () => time });
  auto.observe({ latencyMs: 3000, bufferedBytes: 3 * 1024 * 1024 });
  time += 5000;
  auto.observe({ latencyMs: 40 });
  assert.equal(auto.profile, 'smooth');
});

test('the turbo tier asks the backend for tiles and never sends an engine on classic', async t => {
  const seen = [];
  const proxy = async (req, res) => {
    if (req.body.operation !== 'frame') return res.json({ ok: true });
    seen.push(req.body.engine_mode);
    res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'frame-a', view_revision: 'view-1', width: 32,
      height: 24, age_ms: 0, next_poll_ms: 50, encoding: 'tiles', payload_length: 5,
      patches: [{ x: 0, y: 0, width: 32, height: 24, offset: 0, length: 5, mime: 'image/jpeg' }] }));
    return res.status(200).send(Buffer.from([9, 8, 7, 6, 5]));
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { stream.close(); server.close(); });
  const { port } = server.address();

  const connect = async extra => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    t.after(() => socket.close());
    const ready = waitFor(socket, value => value?.type === 'ready');
    socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key,
      client_id: 'client-a', session_id: 'session-a', refresh_profile: 'auto', ...extra }));
    return { socket, ready: await ready };
  };

  const turbo = await connect({ engine: 'turbo_tiles' });
  // The server echoes the tier it is running so the viewer never guesses.
  assert.equal(turbo.ready.value.engine, 'turbo_tiles');
  await waitFor(turbo.socket, value => value?.type === 'frame');
  // Every poll while the turbo tier is selected names the engine.
  assert.ok(seen.length >= 1 && seen.every(value => value === 'turbo_tiles'));

  seen.length = 0;
  const classic = await connect();
  assert.equal(classic.ready.value.engine, 'classic');
  await waitFor(classic.socket, value => value?.type === 'frame');
  // Classic leaves the field out entirely: an older backend never sees it.
  assert.ok(seen.length >= 1 && seen.every(value => value === undefined));
});

test('a backend that rejects the engine field drops to classic and keeps the stream', async t => {
  const seen = [];
  const proxy = async (req, res) => {
    if (req.body.operation !== 'frame') return res.json({ ok: true });
    seen.push(req.body.engine_mode);
    if (req.body.engine_mode) {
      return res.status(400).json({ error_code: 'desktop_invalid_request', layer: 'hashi' });
    }
    res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'frame-a', view_revision: 'view-1', width: 32,
      height: 24, age_ms: 0, next_poll_ms: 50, encoding: 'tiles', payload_length: 5,
      patches: [{ x: 0, y: 0, width: 32, height: 24, offset: 0, length: 5, mime: 'image/jpeg' }] }));
    return res.status(200).send(Buffer.from([9, 8, 7, 6, 5]));
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { stream.close(); server.close(); });
  const { port } = server.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  t.after(() => socket.close());

  const downgrade = waitFor(socket, value => value?.type === 'engine');
  const frame = waitFor(socket, value => value?.type === 'frame');
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key,
    client_id: 'client-a', session_id: 'session-a', refresh_profile: 'auto', engine: 'turbo_tiles' }));

  const told = await downgrade;
  assert.equal(told.value.engine, 'classic');
  assert.equal(told.value.supported, false);
  // The failed attempt is retried without the field and the desktop draws.
  assert.equal((await frame).value.meta.frame_id, 'frame-a');
  assert.deepEqual(seen.slice(0, 2), ['turbo_tiles', undefined]);
});

test('the real controller refusing the engine field drops to classic and keeps the stream', async t => {
  const seen = [];
  const proxy = async (req, res) => {
    if (req.body.operation !== 'frame') return res.json({ ok: true });
    seen.push(req.body.engine_mode);
    if (req.body.engine_mode) {
      return res.status(400).json({ error_code: 'desktop_invalid_fields', layer: 'hashi' });
    }
    res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'frame-a', view_revision: 'view-1', width: 32,
      height: 24, age_ms: 0, next_poll_ms: 50, encoding: 'tiles', payload_length: 5,
      patches: [{ x: 0, y: 0, width: 32, height: 24, offset: 0, length: 5, mime: 'image/jpeg' }] }));
    return res.status(200).send(Buffer.from([9, 8, 7, 6, 5]));
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { stream.close(); server.close(); });
  const { port } = server.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  t.after(() => socket.close());

  const downgrade = waitFor(socket, value => value?.type === 'engine');
  const frame = waitFor(socket, value => value?.type === 'frame');
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key,
    client_id: 'client-a', session_id: 'session-a', refresh_profile: 'auto', engine: 'turbo_tiles' }));

  const told = await downgrade;
  assert.equal(told.value.engine, 'classic');
  assert.equal(told.value.supported, false);
  // The failed attempt is retried without the field and the desktop draws.
  assert.equal((await frame).value.meta.frame_id, 'frame-a');
  assert.deepEqual(seen.slice(0, 2), ['turbo_tiles', undefined]);
});

test('source-side patches travel untouched and keep the delta cursor', async t => {
  const payload = Buffer.from([9, 8, 7, 6, 5]);
  const patches = [{ x: 0, y: 0, width: 32, height: 24, offset: 0, length: 5, mime: 'image/jpeg' }];
  const afterFrames = [];
  let calls = 0;
  const proxy = async (req, res) => {
    if (req.body.operation !== 'frame') return res.json({ ok: true });
    afterFrames.push(req.body.after_frame);
    calls += 1;
    if (calls > 1) {
      res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'frame-abc', view_revision: 'view-1', width: 32, height: 24, age_ms: 0, next_poll_ms: 50, encoding: 'tiles', patches, payload_length: 5 }));
      return res.status(204).end();
    }
    res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'frame-abc', view_revision: 'view-1', width: 32, height: 24, age_ms: 0, next_poll_ms: 50, encoding: 'tiles', patches, payload_length: 5 }));
    return res.status(200).type('application/octet-stream').send(payload);
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { stream.close(); server.close(); });
  const { port } = server.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  t.after(() => socket.close());
  const headerPromise = waitFor(socket, value => value?.type === 'frame');
  const payloadPromise = waitFor(socket, (_value, binary) => binary);
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key, client_id: 'client-a', session_id: 'session-a', refresh_profile: 'auto' }));
  const header = await headerPromise;
  // The bytes below are not a JPEG: a decode anywhere in the path would throw.
  assert.equal(header.value.encoding, 'tiles');
  assert.deepEqual(header.value.patches, patches);
  assert.equal(header.value.payload_length, 5);
  assert.equal((await payloadPromise).value.toString('hex'), payload.toString('hex'));
  const unchanged = await waitFor(socket, value => value?.type === 'frame');
  assert.equal(unchanged.value.encoding, 'unchanged');
  assert.equal(unchanged.value.payload_length, 0);
  // The capture source keeps its own cursor, so the poll must quote the last
  // frame id instead of being reset to the empty keyframe cursor.
  assert.deepEqual(afterFrames, ['', 'frame-abc']);
});

test('an idle screen is polled at the interval the capture source suggests', async t => {
  // The source answers every poll with unchanged + next_poll_ms 500. The
  // stream must honour that instead of hammering it every 50 ms: a static
  // screen is the normal case, and re-polling it 20 times a second is pure
  // load for no new pixels.
  const times = [];
  const proxy = async (req, res) => {
    if (req.body.operation !== 'frame') return res.json({ ok: true });
    times.push(Date.now());
    res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'frame-idle', view_revision: 'view-1', width: 32, height: 24,
      age_ms: 0, next_poll_ms: 500, encoding: 'unchanged', changed: false, patches: [], payload_length: 0 }));
    return res.status(204).end();
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { stream.close(); server.close(); });
  const { port } = server.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  t.after(() => socket.close());
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key, client_id: 'client-a',
    session_id: 'session-a', refresh_profile: 'auto' }));
  await new Promise(resolve => setTimeout(resolve, 900));
  assert.ok(times.length <= 3, `an idle screen must not be polled ${times.length} times in 900 ms`);
  assert.ok(times.length >= 1, 'the stream must still poll at least once');
});

test('a source-side keyframe carries the meta the browser decoder needs to draw it', async t => {
  const bytes = Buffer.from([9, 8, 7, 6]);
  const meta = { frame_id: 'frame-first', view_revision: 'view-1', width: 32, height: 24, age_ms: 1,
    encoding: 'keyframe', patches: [{ x: 0, y: 0, width: 32, height: 24, offset: 0, length: 4, mime: 'image/jpeg' }],
    payload_length: 4 };
  const proxy = async (req, res) => {
    if (req.body.operation !== 'frame') return res.json({ ok: true });
    res.set('X-Desktop-Meta', JSON.stringify(meta));
    return res.status(200).type('application/octet-stream').send(bytes);
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { stream.close(); server.close(); });
  const { port } = server.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  t.after(() => socket.close());
  const headerPromise = waitFor(socket, value => value?.type === 'frame');
  const payloadPromise = waitFor(socket, (_value, binary) => binary);
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key, client_id: 'client-a', session_id: 'session-a', refresh_profile: 'auto' }));
  const header = await headerPromise;
  const payload = await payloadPromise;

  // Decode exactly what the browser receives: the real decoder rejects a frame
  // whose header has no meta, which is what the first frame used to look like.
  const { RemoteDesktopFrameDecoder } = await import('../src/features/remote-desktop/remoteDesktopStream.js');
  const draws = [];
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: (...args) => draws.push(args) }) };
  const decoder = new RemoteDesktopFrameDecoder({ canvasFactory: () => canvas, bitmapFactory: async blob => ({ blob, close: () => {} }) });
  const decoded = await decoder.decode(header.value, new Uint8Array(payload.value));
  assert.equal(decoded.frame.revision, 1);
  assert.equal(header.value.meta.frame_id, 'frame-first');
  assert.deepEqual([canvas.width, canvas.height], [32, 24]);
  assert.equal(draws.length, 1);
});

test('WebSocket stream sends a keyframe and confirms input on the same channel', async t => {
  const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: 'navy' } }).jpeg().toBuffer();
  let frame = 0;
  let inputBody;
  const proxy = async (req, res) => {
    if (req.body.operation === 'frame') {
      frame += 1;
      res.set('X-Desktop-Meta', JSON.stringify({ frame_id: `frame-${frame}`, view_revision: 'view-1', width: 64, height: 48, age_ms: 0, next_poll_ms: 1000 }));
      return res.status(200).type('image/jpeg').send(jpeg);
    }
    inputBody = req.body;
    return res.json({ ok: true, seq: req.body.event.seq, injected: true, connection_id: 'host-a', connection_key: key });
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { stream.close(); server.close(); });
  const { port } = server.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const readyPromise = waitFor(socket, value => value?.type === 'ready');
  const headerPromise = waitFor(socket, value => value?.type === 'frame');
  const payloadPromise = waitFor(socket, (_value, binary) => binary);
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key, client_id: 'client-a', session_id: 'session-a', refresh_profile: 'auto' }));
  const ready = await readyPromise;
  assert.equal(ready.value.transport, 'websocket');
  const header = await headerPromise;
  assert.equal(header.value.encoding, 'keyframe');
  assert.equal(header.value.effective_profile, 'smooth');
  const payload = await payloadPromise;
  assert.ok(payload.value.length > 0);
  const resultPromise = waitFor(socket, value => value?.type === 'operation_result');
  socket.send(JSON.stringify({ type: 'operation', request_id: 'request-1', operation: 'input', value: {
    operation: 'close', connection_id: 'host-evil', connection_key: 'b'.repeat(64), client_id: 'client-evil', session_id: 'session-evil',
    lease_id: 'lease-a', event: { kind: 'move', seq: 1 },
  } }));
  const result = await resultPromise;
  assert.equal(result.value.ok, true);
  assert.equal(result.value.seq, 1);
  assert.equal(inputBody.operation, 'input');
  assert.equal(inputBody.connection_id, 'host-a');
  assert.equal(inputBody.connection_key, key);
  assert.equal(inputBody.client_id, 'client-a');
  assert.equal(inputBody.session_id, 'session-a');
  socket.close();
});

test('concurrent desktop streams eventually receive frames when capture is busy', async t => {
  const jpeg=await sharp({create:{width:32,height:24,channels:3,background:'navy'}}).jpeg().toBuffer();
  let busy=false,frame=0,sequence=0;
  const proxy=async (req,res)=>{
    if(busy)return res.status(429).json({error_code:'desktop_capture_busy',retryable:true});
    busy=true;
    await new Promise(resolve=>setTimeout(resolve,80));
    busy=false;
    frame++;
    res.set('X-Desktop-Meta',JSON.stringify({frame_id:'frame-'+frame,view_revision:'view-1',width:32,height:24,age_ms:0,next_poll_ms:5000}));
    return res.status(200).type('image/jpeg').send(jpeg);
  };
  const server=http.createServer((_req,res)=>res.end());
  const stream=attachRemoteDesktopStream({server,proxy,random:()=>((sequence++*7)%17)/17});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const {port}=server.address(), sockets=[];
  t.after(()=>{for(const socket of sockets)socket.close();stream.close();server.close();});
  const frames=Array.from({length:8},async (_value,index)=>{
    const socket=new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`,{origin:`http://127.0.0.1:${port}`});
    sockets.push(socket);
    await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
    const result=waitFor(socket,value=>value?.type==='frame',2500);
    socket.send(JSON.stringify({type:'start',connection_id:'host-a',connection_key:key,client_id:'client-'+index,session_id:'session-'+index,refresh_profile:'standard'}));
    return result;
  });
  assert.equal((await Promise.all(frames)).length,8);
});

test('a single 503 capture failure is never reported as a stream error', async t => {
  const jpeg = await sharp({ create: { width: 32, height: 24, channels: 3, background: 'navy' } }).jpeg().toBuffer();
  let calls = 0;
  const proxy = async (req, res) => {
    calls += 1;
    if (calls === 1) return res.status(503).json({ error_code: 'desktop_worker_failed', layer: 'worker' });
    res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'frame-1', view_revision: 'view-1', width: 32, height: 24, age_ms: 0, next_poll_ms: 1000 }));
    return res.status(200).type('image/jpeg').send(jpeg);
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
  t.after(() => { socket.close(); stream.close(); server.close(); });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const errors = [];
  socket.on('message', data => {
    if (typeof data !== 'string') return;
    try { const value = JSON.parse(data); if (value?.type === 'error') errors.push(value); } catch {}
  });
  const frame = waitFor(socket, value => value?.type === 'frame', 4000);
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key, client_id: 'client-a', session_id: 'session-a', refresh_profile: 'standard' }));
  const received = await frame;
  assert.equal(received.value.encoding, 'keyframe');
  assert.deepEqual(errors, [], 'a transient capture failure never surfaces as an error');
  assert.equal(socket.readyState, WebSocket.OPEN, 'the stream connection stays up');
  assert.equal(calls, 2, 'the same stream simply asks again');
});

test('a capture that raced a view switch is retried, never reported as a stream error', async t => {
  const jpeg = await sharp({ create: { width: 32, height: 24, channels: 3, background: 'navy' } }).jpeg().toBuffer();
  let calls = 0;
  const proxy = async (req, res) => {
    calls += 1;
    if (calls === 1) return res.status(409).json({ error_code: 'desktop_view_changed', layer: 'windows' });
    res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'frame-1', view_revision: 'view-1', width: 32, height: 24, age_ms: 0, next_poll_ms: 1000 }));
    return res.status(200).type('image/jpeg').send(jpeg);
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
  t.after(() => { socket.close(); stream.close(); server.close(); });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const errors = [];
  socket.on('message', data => {
    if (typeof data !== 'string') return;
    try { const value = JSON.parse(data); if (value?.type === 'error') errors.push(value); } catch {}
  });
  const frame = waitFor(socket, value => value?.type === 'frame', 4000);
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key, client_id: 'client-a', session_id: 'session-a', refresh_profile: 'standard' }));
  const received = await frame;
  assert.equal(received.value.encoding, 'keyframe');
  assert.deepEqual(errors, [], 'a capture that raced the switch never surfaces as an error');
  assert.equal(socket.readyState, WebSocket.OPEN, 'the stream connection stays up for the new view');
  assert.equal(calls, 2, 'the same stream simply captures the new view again');
});

test('disabling desktop closes active streams without removing the upgrade route', async t => {
  const server = http.createServer((_req,res) => res.end());
  const stream = attachRemoteDesktopStream({ server,proxy:async () => {} });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => { stream.close(); server.close(); });
  const { port }=server.address();
  const first=new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`,{ origin:`http://127.0.0.1:${port}` });
  await new Promise((resolve,reject) => { first.once('open',resolve); first.once('error',reject); });
  const closed=new Promise(resolve => first.once('close',(code,reason) => resolve([code,reason.toString()])));
  stream.disconnectAll();
  const [code,reason]=await closed;
  assert.equal(code,1001);
  assert.equal(reason,'desktop_disabled');

  const second=new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`,{ origin:`http://127.0.0.1:${port}` });
  await new Promise((resolve,reject) => { second.once('open',resolve); second.once('error',reject); });
  second.close();
});

test('slow WebSocket input does not block control heartbeat while preserving input order', async t => {
  const order = [];
  let releaseSlowInput, markInput1Started;
  const slowInputGate = new Promise(resolve => { releaseSlowInput = resolve; });
  const input1Started = new Promise(resolve => { markInput1Started = resolve; });
  const proxy = async (req, res) => {
    const op = req.body?.operation;
    if (op === 'frame') {
      res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'f1', view_revision: 'v1', width: 32, height: 24, age_ms: 0, next_poll_ms: 5000 }));
      return res.status(204).end();
    }
    if (op === 'input') {
      const seq = req.body?.event?.seq;
      order.push(`input-start-${seq}`);
      if (seq === 1) { markInput1Started(); await slowInputGate; }
      order.push(`input-end-${seq}`);
      return res.status(200).json({ ok: true, seq, injected: true });
    }
    if (op === 'control') {
      order.push(`control-${req.body?.mode}`);
      return res.status(200).json({ ok: true, controlling: true, lease_id: 'l1' });
    }
    return res.status(400).json({ error_code: 'desktop_invalid_request' });
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
  t.after(() => { socket.close(); stream.close(); server.close(); });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const ready = waitFor(socket, v => v?.type === 'ready');
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key, client_id: 'c1', session_id: 's1', refresh_profile: 'standard' }));
  await ready;

  const ctrlPromise = waitFor(socket, v => v?.type === 'operation_result' && v.request_id === 'req-ctrl', 1500);
  const in1Promise = waitFor(socket, v => v?.type === 'operation_result' && v.request_id === 'req-in-1', 1500);
  const in2Promise = waitFor(socket, v => v?.type === 'operation_result' && v.request_id === 'req-in-2', 1500);

  socket.send(JSON.stringify({ type: 'operation', request_id: 'req-in-1', operation: 'input', value: { lease_id: 'l1', event: { kind: 'text', text: 'a', seq: 1 } } }));
  socket.send(JSON.stringify({ type: 'operation', request_id: 'req-in-2', operation: 'input', value: { lease_id: 'l1', event: { kind: 'text', text: 'b', seq: 2 } } }));
  await input1Started;
  socket.send(JSON.stringify({ type: 'operation', request_id: 'req-ctrl', operation: 'control', value: { lease_id: 'l1', mode: 'heartbeat' } }));

  const ctrlResult = (await ctrlPromise).value;
  assert.equal(ctrlResult.ok, true);
  assert.equal(ctrlResult.controlling, true);
  assert.equal(order.includes('control-heartbeat'), true);
  assert.equal(order.includes('input-start-2'), false); // input 2 still ordered behind input 1

  releaseSlowInput();
  assert.equal((await in1Promise).value.ok, true);
  assert.equal((await in2Promise).value.ok, true);
  assert.deepEqual(order, ['input-start-1', 'control-heartbeat', 'input-end-1', 'input-start-2', 'input-end-2']);
});

test('slow client does not accumulate unacked frames and resumes once ack arrives', async t => {
  const payload = Buffer.from([1, 2, 3, 4, 5]);
  const patches = [{ x: 0, y: 0, width: 32, height: 24, offset: 0, length: 5, mime: 'image/jpeg' }];
  let frame = 0;
  const proxy = async (req, res) => {
    if (req.body.operation !== 'frame') return res.json({ ok: true });
    frame += 1;
    res.set('X-Desktop-Meta', JSON.stringify({
      frame_id: `frame-${frame}`, view_revision: 'view-1', width: 32, height: 24,
      age_ms: 0, next_poll_ms: 20, encoding: 'keyframe', patches, payload_length: 5,
    }));
    return res.status(200).type('application/octet-stream').send(payload);
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { stream.close(); server.close(); });
  const { port } = server.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
  t.after(() => socket.close());
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });

  const received = [];
  socket.on('message', (data, binary) => {
    if (binary) return;
    const msg = JSON.parse(data.toString());
    if (msg.type === 'frame') received.push(msg.sequence);
  });
  socket.send(JSON.stringify({
    type: 'start', connection_id: 'host-a', connection_key: key, client_id: 'slow-c', session_id: 'slow-s', refresh_profile: 'smooth',
  }));

  // Wait long enough that without real ACK backpressure many frames would have been pushed.
  await new Promise(resolve => setTimeout(resolve, 650));
  assert.equal(received.length, 2, `expected at most 2 unacked payload frames, got ${received.length}`);

  // Send ACK for the first frame; transmission must immediately resume.
  const nextFrame = waitFor(socket, v => v?.type === 'frame' && v.sequence === 3, 1000);
  socket.send(JSON.stringify({ type: 'ack', sequence: received[0] }));
  assert.equal((await nextFrame).value.sequence, 3);
});

test('an input already running still answers when the same socket switches view', async t => {
  let releaseInput, markStarted;
  const gate = new Promise(resolve => { releaseInput = resolve; });
  const started = new Promise(resolve => { markStarted = resolve; });
  const proxy = async (req, res) => {
    const op = req.body?.operation;
    if (op === 'frame') {
      res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'f1', view_revision: 'v1', width: 32, height: 24, age_ms: 0, next_poll_ms: 5000 }));
      return res.status(204).end();
    }
    if (op === 'input') { markStarted(); await gate; return res.status(200).json({ ok: true, seq: req.body.event.seq, injected: true }); }
    if (op === 'control') return res.status(200).json({ ok: true, controlling: true, lease_id: 'l1' });
    return res.status(400).json({ error_code: 'desktop_invalid_request' });
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
  t.after(() => { socket.close(); stream.close(); server.close(); });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const ready = waitFor(socket, v => v?.type === 'ready');
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key, client_id: 'c1', session_id: 's1', refresh_profile: 'standard' }));
  await ready;

  const inputResult = waitFor(socket, v => v?.type === 'operation_result' && v.request_id === 'req-input', 1500);
  socket.send(JSON.stringify({ type: 'operation', request_id: 'req-input', operation: 'input', value: { lease_id: 'l1', event: { kind: 'text', text: 'hi', seq: 1 } } }));
  await started;

  // The user switches displays while that input is still executing upstream.
  const readyAgain = waitFor(socket, v => v?.type === 'ready');
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key, client_id: 'c1', session_id: 's1', refresh_profile: 'standard' }));
  await readyAgain;
  releaseInput();

  const result = (await inputResult).value;
  assert.equal(result.ok, true, 'the receipt survives a view switch on the same connection');
  assert.equal(result.seq, 1);
});

test('a granted GPU frame travels as video instead of being re-encoded into a 502', async t => {
  const h264 = Buffer.from([0, 0, 0, 1, 0x67]);
  const proxy = async (req, res) => {
    if (req.body.operation !== 'frame') return res.json({ ok: true });
    if (req.body.engine_mode !== 'gpu_video') {
      res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'frame-a', view_revision: 'view-1', width: 32,
        height: 24, age_ms: 0, next_poll_ms: 50, encoding: 'keyframe',
        patches: [{ x: 0, y: 0, width: 32, height: 24, offset: 0, length: 5, mime: 'image/jpeg' }], payload_length: 5 }));
      return res.status(200).send(Buffer.from([9, 8, 7, 6, 5]));
    }
    res.set('Content-Type', 'video/h264');
    res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'frame-v', view_revision: 'view-1', width: 1280,
      height: 720, age_ms: 0, next_poll_ms: 50, engine: 'gpu_video', codec: 'h264', keyframe: true }));
    return res.status(200).send(h264);
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { stream.close(); server.close(); });
  const { port } = server.address();
  const socket = new WebSocket('ws://127.0.0.1:' + port + '/api/remotedesktop/stream', { origin: 'http://127.0.0.1:' + port });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  t.after(() => socket.close());

  const errors = [];
  socket.on('message', data => {
    try { const value = JSON.parse(data.toString()); if (value?.type === 'error') errors.push(value.error_code); } catch {}
  });
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key,
    client_id: 'client-a', session_id: 'session-a', refresh_profile: 'auto',
    engine: 'gpu_video', decoders: ['avc1.42E01E'] }));

  const header = await waitFor(socket, value => value?.type === 'frame' && value.encoding === 'video');
  const payload = await waitFor(socket, (_value, binary) => binary);
  assert.equal(header.value.encoding, 'video');
  assert.equal(header.value.meta.content_type, 'video/h264');
  assert.equal(header.value.meta.engine, 'gpu_video');
  assert.equal(header.value.payload_length, h264.length);
  assert.deepEqual([...payload.value], [...h264]);
  assert.deepEqual(errors, []);
});

test('a first GPU frame is a keyframe when 2a marks it only in the response header', async t => {
  const h264 = Buffer.from([0, 0, 0, 1, 0x67]);
  const proxy = async (req, res) => {
    if (req.body.operation !== 'frame') return res.json({ ok: true });
    res.set('Content-Type', 'video/h264');
    // 2a marks the first decodable access unit with X-Desktop-Keyframe. The
    // forwarded meta need not repeat it, and a decoder that never sees a
    // keyframe never draws, so the header alone has to make the frame a
    // keyframe on the WebSocket transport too.
    res.set('X-Desktop-Keyframe', '1');
    res.set('X-Desktop-Meta', JSON.stringify({ frame_id: 'frame-k', view_revision: 'view-1', width: 1280,
      height: 720, age_ms: 0, next_poll_ms: 50, engine: 'gpu_video', codec: 'h264' }));
    return res.status(200).send(h264);
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { stream.close(); server.close(); });
  const { port } = server.address();
  const socket = new WebSocket('ws://127.0.0.1:' + port + '/api/remotedesktop/stream', { origin: 'http://127.0.0.1:' + port });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  t.after(() => socket.close());

  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key,
    client_id: 'client-a', session_id: 'session-a', refresh_profile: 'auto',
    engine: 'gpu_video', decoders: ['avc1.42E01E'] }));

  const header = await waitFor(socket, value => value?.type === 'frame' && value.encoding === 'video');
  assert.equal(header.value.meta.keyframe, true);
  assert.equal(header.value.meta.content_type, 'video/h264');
});

test('a capture started before an engine switch cannot publish a frame or refusal for the new request', async t => {
  let beginCapture, finishCapture;
  const started = new Promise(resolve => { beginCapture = resolve; });
  const release = new Promise(resolve => { finishCapture = resolve; });
  const proxy = async (req, res) => {
    if (req.body.operation !== 'frame') return res.json({ ok: true });
    if (!req.body.engine_mode) {
      beginCapture();
      await release;
    }
    const payload = Buffer.from([1, 2, 3]);
    res.set('X-Desktop-Meta', JSON.stringify({
      frame_id: req.body.engine_mode ? 'turbo' : 'stale-classic',
      view_revision: 'view-1', width: 32, height: 24, age_ms: 0, next_poll_ms: 100,
      encoding: 'keyframe', payload_length: payload.length,
      patches: [{ x: 0, y: 0, width: 32, height: 24, offset: 0, length: payload.length, mime: 'image/jpeg' }],
    }));
    return res.status(200).send(payload);
  };
  const server = http.createServer((_req, res) => res.end());
  const stream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { finishCapture(); stream.close(); server.close(); });
  const { port } = server.address();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/remotedesktop/stream`, { origin: `http://127.0.0.1:${port}` });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  t.after(() => socket.close());
  socket.send(JSON.stringify({ type: 'start', connection_id: 'host-a', connection_key: key,
    client_id: 'client-a', session_id: 'session-a', engine_request_id: 1 }));
  await started;
  socket.send(JSON.stringify({ type: 'configure', engine: 'turbo_tiles', engine_request_id: 2 }));
  const configured = waitFor(socket, value => value?.type === 'operation_result');
  socket.send(JSON.stringify({ type: 'operation', request_id: 'configure-fence', operation: 'control', value: { mode: 'heartbeat' } }));
  await configured;
  const next = waitFor(socket, value => value?.type === 'frame' || value?.type === 'engine');
  finishCapture();
  const { value } = await next;
  assert.equal(value.type, 'frame');
  assert.equal(value.engine, 'turbo_tiles');
  assert.equal(value.engine_request_id, 2);
  assert.equal(value.meta.frame_id, 'turbo');
});

for (const [code, status, attempts] of [
  ['desktop_session_expired', 410, 1], ['desktop_target_changed', 409, 1],
  ['desktop_secure_host_unavailable', 503, 3],
]) {
  test('stream reports ' + code + ' without retrying indefinitely', async t => {
    let calls = 0;
    const proxy = async (req, res) => {
      calls++;
      return res.status(status).json({ error_code: code, retryable: true, layer: 'windows' });
    };
    const server = http.createServer((_req, res) => res.end());
    const stream = attachRemoteDesktopStream({ server, proxy });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const socket = new WebSocket('ws://127.0.0.1:' + server.address().port + '/api/remotedesktop/stream');
    t.after(() => { socket.close(); stream.close(); server.close(); });
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    const error = waitFor(socket, value => value?.type === 'error', 2000);
    socket.send(JSON.stringify({ type: 'start', connection_id: 'local-desktop', connection_key: key,
      client_id: 'client-a', session_id: 'old-session' }));
    assert.equal((await error).value.error_code, code);
    assert.equal(calls, attempts);
  });
}
