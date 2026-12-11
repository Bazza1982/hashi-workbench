import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { handleSpeechProxy, prepareSpeechRequest } from './speech_proxy.js';
import { speechTextParts } from './speech_audio.js';
import { decodeSpeechPayload } from '../src/features/chat-panel/speechPresentation.js';

const connection = { id: 'lab', remote_url: 'http://lab.test', enabled: true };
function sink() {
  return { statusCode: 200, status(code) { this.statusCode=code; return this; },
    set() { return this; }, json(value) { this.payload=value; return this; } };
}
function request(text) {
  return { body: { text, reason: 'message_read_aloud', source_language: 'zh-CN' },
    params: { agentId: 'agent1' }, headers: {
      'content-type': 'application/json', 'x-hashi-speech': '1', 'sec-fetch-site': 'same-origin',
    } };
}
function audioPayload(id, audio=Buffer.from('OggS-small')) {
  return { ok:true, media_type:'audio/ogg', content_b64:audio.toString('base64'),
    size_bytes:audio.length, sha256:createHash('sha256').update(audio).digest('hex'),
    request_id:id, provider:'compute-kokoro', voice_name:'zf_xiaoxiao' };
}

test('internal splitting preserves every UTF-16 character and surrogate pair', () => {
  const text = ('这是一段完整的文字。😀abc \n' + '汉'.repeat(130)).repeat(200);
  const parts = [...speechTextParts(text)];
  assert.equal(parts.join(''), text);
  assert.ok(parts.every(p=>p.length<=128 && !/[\ud800-\udbff]$/u.test(p) && !/^[\udc00-\udfff]/u.test(p)));
});

test('speech input has no separate twenty-thousand character cutoff', () => {
  const text='汉'.repeat(25000);
  assert.equal(prepareSpeechRequest('agent1', {text}, connection).speechBody.text, text);
});

for (const count of [2000,5000]) {
  test('original read-aloud proxy preserves all '+count+' Han characters and returns complete large audio', async () => {
    const text='汉'.repeat(count-4)+'最后一句';
    const observed=[];
    const final=Buffer.alloc(4*1024*1024); final.write('OggS');
    const res=sink();
    await handleSpeechProxy(request(text),res,{
      registry:{active:()=>connection},
      gateway:{request:async(path, init, id)=>{
        if(path==='/api/tui/voice')return Response.json({ok:true,performance:false});
        assert.equal(path,'/api/tui/speech'); assert.equal(id,'lab');
        const body=JSON.parse(init.body); observed.push(body);
        return new Response(JSON.stringify(audioPayload(body.request_id)));
      }},
      joinAudio:async segments=>{
        let n=0; for await(const audio of segments){assert.ok(audio.subarray(0,4).equals(Buffer.from('OggS')));n++;}
        return {audio:final,segments:n};
      },
    });
    assert.equal(res.statusCode,200);
    assert.equal(observed.map(x=>x.text).join(''),text);
    assert.ok(observed.length>1);
    assert.ok(observed.every(x=>x.text.length<=128 && x.source_language==='zh-CN'));
    assert.equal(new Set(observed.map(x=>x.request_id)).size,observed.length);
    assert.equal(res.payload.size_bytes,final.length);
    assert.equal(decodeSpeechPayload(res.payload).sizeBytes,final.length);
  });
}

test('a later segment failure never returns partial audio or submits the remaining text', async () => {
  let calls=0; const res=sink();
  await handleSpeechProxy(request('汉'.repeat(5000)),res,{
    registry:{active:()=>connection},
    gateway:{request:async(path,init)=>{
      if(path==='/api/tui/voice')return Response.json({ok:true,performance:false});
      calls++;
      if(calls===2)return new Response(JSON.stringify({ok:false,code:'tts_provider_unavailable',error:'unavailable'}),{status:503});
      return new Response(JSON.stringify(audioPayload(JSON.parse(init.body).request_id)));
    }},
    joinAudio:async segments=>{for await(const audio of segments){};throw Error('must not reach normal EOF');},
  });
  assert.equal(calls,2);
  assert.equal(res.statusCode,503);
  assert.equal(res.payload.ok,false);
  assert.equal(res.payload.content_b64,undefined);
});


test('closing the original client cancels the in-flight request and stops later synthesis', async () => {
  let calls=0; const res=Object.assign(new EventEmitter(),sink());
  const req=Object.assign(new EventEmitter(),request('汉'.repeat(5000)));
  await handleSpeechProxy(req,res,{
    registry:{active:()=>connection},
    gateway:{request:async(path,init)=>{
      if(path==='/api/tui/voice')return Response.json({ok:true,performance:false});
      calls++; res.destroyed=true; res.emit('close');
      init.signal.throwIfAborted();
      throw Error('cancel must throw before further work');
    }},
    joinAudio:async segments=>{for await(const audio of segments){};throw Error('must not publish');},
  });
  assert.equal(calls,1); assert.equal(res.payload,undefined);
  assert.equal(res.listenerCount('close'),0); assert.equal(req.listenerCount('aborted'),0);
});

test('changing the active instance mid-read stops before submitting another segment', async () => {
  let calls=0; let active=connection; const res=sink();
  await handleSpeechProxy(request('汉'.repeat(5000)),res,{
    registry:{active:()=>active},
    gateway:{request:async(path,init)=>{
      if(path==='/api/tui/voice')return Response.json({ok:true,performance:false});
      calls++; active={...connection,id:'other-instance'};
      return new Response(JSON.stringify(audioPayload(JSON.parse(init.body).request_id)));
    }},
    joinAudio:async segments=>{for await(const audio of segments){};throw Error('must not publish');},
  });
  assert.equal(calls,1); assert.equal(res.statusCode,409);
  assert.equal(res.payload.content_b64,undefined);
});
