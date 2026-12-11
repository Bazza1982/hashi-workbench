import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { SpeechJobs, handleSpeechJob } from './speech_jobs.js';
import { handleSpeechProxy } from './speech_proxy.js';
import { requestWorkbenchSpeech } from '../src/features/chat-panel/speechPresentation.js';

const connection = { id: 'instance', remote_url: 'https://hashi.test', enabled: true };
const headers = { 'Content-Type': 'application/json', 'X-HASHI-Speech': '1' };
const fingerprint = bytes => createHash('sha256').update(bytes).digest('hex');
const speechBody = { text: '这是语音验证。', reason: 'say' };

function audioPayload(id, audio = Buffer.from('OggS-test')) {
  return { ok: true, content_b64: audio.toString('base64'), size_bytes: audio.length,
    sha256: fingerprint(audio), media_type: 'audio/ogg', request_id: id };
}

function dependencies({ delay = 0, complete = Buffer.from('OggS-complete') } = {}) {
  const calls = [];
  let active = connection;
  return {
    calls, setActive: value => { active = value; },
    registry: { active: () => active },
    gateway: { timeoutMs: 30000, request: async (route, init, id) => {
      const body = JSON.parse(init.body);
      if (route === '/api/tui/voice') return Response.json({ok:true,performance:false});
      calls.push({ route, body, id });
      await pause(delay, undefined, { signal: init.signal });
      return new Response(JSON.stringify(audioPayload(body.request_id)));
    } },
    joinAudio: async (segments, { signal }) => {
      for await (const _ of segments) signal.throwIfAborted();
      return { audio: complete };
    },
  };
}

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
}

async function fixture(t, deps, proxyOptions = {}) {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'speech-jobs-test-'));
  const jobs = new SpeechJobs(deps, { temporaryRoot, timer: false });
  const backend = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const match = /^\/api\/agents\/([^/]+)\/speech(?:\/jobs\/([^/]+)(\/audio)?)?$/u.exec(url.pathname);
    if (!match) { res.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    req.body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    req.params = { agentId: decodeURIComponent(match[1]), jobId: match[2] };
    req.query = Object.fromEntries(url.searchParams);
    res.status = code => { res.statusCode = code; return res; };
    res.set = (key, value) => { res.setHeader(key, value); return res; };
    res.json = payload => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(payload)); return res;
    };
    res.send = content => { res.end(content); return res; };
    if (req.method === 'POST' && !match[2] && req.body.delivery !== 'job') {
      await handleSpeechProxy(req, res, deps);
    } else {
      const action = req.method === 'POST' ? 'create'
        : req.method === 'DELETE' ? 'delete' : match[3] ? 'audio' : 'status';
      await handleSpeechJob(req, res, jobs, action);
    }
  });
  const backendUrl = await listen(backend);
  const observed = [];
  const proxy = http.createServer((req, res) => {
    const upstream = http.request(backendUrl + req.url, { method: req.method, headers: req.headers }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', value => {
        size += value.length;
        if (size > (proxyOptions.maximum ?? 300 * 1024)) {
          upstream.destroy();
          if (!res.writableEnded) res.writeHead(502, { 'Content-Type': 'text/html' }).end('proxy size limit');
          return;
        }
        chunks.push(value);
      });
      response.on('end', () => {
        clearTimeout(deadline);
        if (res.writableEnded) return;
        observed.push({ status: response.statusCode, size, path: req.url });
        res.writeHead(response.statusCode, response.headers).end(Buffer.concat(chunks));
      });
    });
    const deadline = setTimeout(() => {
      upstream.destroy();
      if (!res.writableEnded) res.writeHead(502, { 'Content-Type': 'text/html' }).end('proxy deadline');
    }, proxyOptions.deadline ?? 5000);
    upstream.on('error', () => {
      clearTimeout(deadline);
      if (!res.writableEnded) res.writeHead(502).end();
    });
    req.pipe(upstream);
  });
  const url = await listen(proxy);
  t.after(async () => {
    await jobs.close();
    proxy.closeAllConnections();
    backend.closeAllConnections();
    await Promise.all([new Promise(resolve => proxy.close(resolve)), new Promise(resolve => backend.close(resolve))]);
    await rm(temporaryRoot, { recursive: true, force: true });
  });
  return { url, jobs, observed, temporaryRoot,
    requester: (route, init) => fetch(url + route, init) };
}

for (const han of [2000, 5000]) {
  test(han + ' Han finish across an HTTP proxy deadline and response cap', async t => {
    const complete = Buffer.alloc(9 * 1024 * 1024 + 37, 0x32);
    complete.write('OggS');
    const deps = dependencies({ delay: 40, complete });
    const f = await fixture(t, deps, { deadline: 500, maximum: 300 * 1024 });
    const text = '中'.repeat(han);
    const old = await fetch(f.url + '/api/agents/agent1/speech', {
      method: 'POST', headers, body: JSON.stringify({ text, reason: 'say' }),
    });
    assert.equal(old.status, 502, 'the synchronous path must reproduce the proxy failure');
    await old.text();
    deps.calls.length = 0;
    const asset = await requestWorkbenchSpeech('agent1', text, 'say', 'zh-CN', f.requester, { pollIntervalMs: 30 });
    const decoded = Buffer.from(asset.dataUrl.split(',')[1], 'base64');
    assert.equal(fingerprint(decoded), fingerprint(complete));
    assert.equal(deps.calls.map(call => call.body.text).join(''), text);
    assert.ok(deps.calls.every(call => call.id === 'instance' && call.body.text.length <= 128));
    assert.ok(f.observed.some(item => item.status === 202));
    assert.ok(f.observed.filter(item => item.path.includes('/audio?')).length > 30);
    assert.ok(f.observed.every(item => item.size <= 300 * 1024));
    for (let i = 0; i < 100 && f.jobs.jobs.size; i += 1) await pause(10);
    assert.equal(f.jobs.jobs.size, 0);
    await f.jobs.close();
    for (let i = 0; i < 100 && (await readdir(f.temporaryRoot)).length; i += 1) await pause(10);
    assert.deepEqual(await readdir(f.temporaryRoot), []);
  });
}

test('short status requests retain the upstream error and HTTP status', async t => {
  const deps = dependencies();
  deps.gateway.request = async () => new Response(JSON.stringify({
    ok: false, code: 'speech_asset_too_large', error: 'generated speech is too large',
  }), { status: 502 });
  const f = await fixture(t, deps);
  await assert.rejects(
    requestWorkbenchSpeech('agent1', 'Read this', 'say', '', f.requester, { pollIntervalMs: 0 }),
    error => error.code === 'speech_asset_too_large' && /too large/u.test(error.message) && error.status === 502,
  );
});

test('legacy HASHI code/error envelopes are preserved instead of showing HTTP_502', async () => {
  await assert.rejects(requestWorkbenchSpeech('agent1', 'Read', 'say', async () => new Response(JSON.stringify({
    ok: false, code: 'speech_asset_too_large', error: 'generated speech is too large',
  }), { status: 502 })), error => error.code === 'speech_asset_too_large' && /too large/u.test(error.message));
});

test('job polling, cancellation and audio stay bound to the selected Agent and connection', async t => {
  const deps = dependencies();
  const f = await fixture(t, deps);
  const created = await (await fetch(f.url + '/api/agents/agent1/speech', {
    method: 'POST', headers, body: JSON.stringify({ ...speechBody, delivery: 'job' }),
  })).json();
  const route = '/api/agents/agent1/speech/jobs/' + created.job_id;
  await f.jobs.jobs.get(created.job_id).task;
  const otherAgent = await fetch(f.url + route.replace('/agent1/', '/agent2/'), { headers });
  assert.equal(otherAgent.status, 404);
  const invalidRange = await fetch(f.url + route + '/audio?offset=-1', { headers });
  assert.equal(invalidRange.status, 416);
  const crossSite = await fetch(f.url + route, { headers: { ...headers, 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(crossSite.status, 403);
  deps.setActive({ ...connection, id: 'other' });
  const changed = await fetch(f.url + route, { headers });
  assert.equal(changed.status, 409);
  await f.jobs.close();
  assert.equal(f.jobs.jobs.size, 0);
});

test('closing a page cancels synthesis and cannot submit the remaining text', async t => {
  const deps = dependencies({ delay: 60000 });
  const f = await fixture(t, deps);
  const controller = new AbortController();
  const request = requestWorkbenchSpeech('agent1', '中'.repeat(5000), 'say', '', f.requester, {
    signal: controller.signal, pollIntervalMs: 1,
  });
  for (let i = 0; i < 100 && !deps.calls.length; i += 1) await pause(5);
  assert.equal(deps.calls.length, 1);
  controller.abort();
  await assert.rejects(request, error => error.name === 'AbortError');
  for (let i = 0; i < 100 && f.jobs.jobs.size; i += 1) await pause(10);
  assert.equal(f.jobs.jobs.size, 0);
  assert.equal(deps.calls.length, 1);
});

test('abandoned jobs expire, remove processing assets and cannot consume unlimited slots', async () => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'speech-lease-test-'));
  const deps = dependencies({ delay: 60000 });
  let now = 0;
  const jobs = new SpeechJobs(deps, { temporaryRoot, timer: false, maximum: 2, leaseMs: 100, now: () => now });
  try {
    const first = await jobs.create('agent1', speechBody);
    await jobs.create('agent1', speechBody);
    await assert.rejects(jobs.create('agent1', speechBody), error => error.status === 429);
    const pending = [...jobs.jobs.values()];
    now = 101;
    jobs.prune();
    assert.throws(() => jobs.lookup('agent1', first.job_id), error => error.status === 404);
    await Promise.all(pending.map(job => job.cleanup));
    assert.equal(jobs.jobs.size, 0);
    assert.deepEqual(await readdir(temporaryRoot), []);
    assert.throws(() => jobs.lookup('agent1', first.job_id), error => error.status === 404);
  } finally {
    await jobs.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test('an empty SpeechJobs owner has no pruning timer', async () => {
  const jobs = new SpeechJobs(dependencies(), { timer: true });
  try {
    assert.equal(jobs.timer, null);
  } finally {
    await jobs.close();
  }
});

test('SpeechJobs pruning starts with work and stops after the final cleanup', async () => {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'speech-prune-timer-test-'));
  const jobs = new SpeechJobs(dependencies({ delay: 60_000 }), { temporaryRoot, timer: true });
  try {
    const created = await jobs.create('agent1', speechBody);
    assert.ok(jobs.timer);
    const job = jobs.jobs.get(created.job_id);
    jobs.discard(job);
    await job.cleanup;
    assert.equal(jobs.jobs.size, 0);
    assert.equal(jobs.timer, null);
  } finally {
    await jobs.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
