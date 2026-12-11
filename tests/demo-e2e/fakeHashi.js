// TEST FIXTURE ONLY. No HASHI runtime, model, Worker, durable ownership or capacity proof.
import http from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DemoError, errorDTO, matchRoute, validateBody } from '../../shared/demo_protocol.js';
export const fixtureConfig = {
  ok: true, protocol: 'hashi.shared-demo', version: 2, mode: 'demo', ready: true,
  capabilities: { new_session: true, cancel: true, text_deltas: false, uploads: true, voice: false, tools: false, agent_switch: false, events_transport: 'long-poll-json-v1' },
  limits: { absolute_ttl_seconds: 86400, idle_ttl_seconds: 1800, max_sessions: 3, max_input_chars: 4000, max_request_bytes: 32768,
    max_attachments_per_message: 4, max_attachment_bytes: 10 * 1024 * 1024, max_total_attachment_bytes_per_message: 20 * 1024 * 1024 },
};
export async function startFakeHashi({ token = randomBytes(32).toString('hex'), delay = 80 } = {}) {
  const leases = new Map(), calls = [], timers = new Set();
  const knobs = { config: structuredClone(fixtureConfig), inject: null, dropNextRun: false, expiryMs: null };
  function json(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); }
  function addSession(lease, title = 'New conversation') {
    const s = { id: 's_' + randomUUID(), title, messages: [], events: [], activity: null, intents: new Map(), attachments: new Map() };
    lease.sessions.push(s); return s;
  }
  function dto(lease) { return { ok: true, lease_epoch: lease.epoch, expires_at: lease.expires,
    idle_expires_at: lease.idle, csrf_token: lease.csrf, agent: lease.agent,
    sessions: lease.sessions.map(({ id, title }) => ({ id, title })) }; }
  function event(lease, s, data) { s.events.push({ event_id: 'e_' + randomUUID(), sequence: s.events.length + 1, session_id: s.id, lease_epoch: lease.epoch, ...data }); }
  const server = http.createServer(async (req, res) => {
    try {
      calls.push({ method: req.method, path: req.url, headers: { ...req.headers } });
      if (knobs.inject && await knobs.inject(req, res)) return;
      if (req.headers['x-hashi-demo-service-token'] !== token) throw new DemoError('demo_unavailable');
      const route = matchRoute(req.method, req.url);
      let body, rawBody;
      if (route.write) {
        const chunks = []; for await (const c of req) chunks.push(c);
        if (route.binary) rawBody = Buffer.concat(chunks);
        else body = validateBody(route.name, JSON.parse(Buffer.concat(chunks).toString() || '{}'));
      }
      if (route.name === 'config') { json(res, 200, knobs.config); return; }
      let key = req.headers['x-hashi-demo-visitor'], lease = leases.get(key);
      if (lease && Date.parse(lease.expires) <= Date.now()) throw new DemoError('demo_expired');
      if (route.write && lease && req.headers['x-hashi-demo-csrf'] !== lease.csrf) throw new DemoError('demo_csrf_denied');
      if (route.name === 'bootstrap') {
        const created = !lease;
        if (created) {
          key = randomBytes(32).toString('base64url');
          lease = { epoch: 'l_' + randomUUID(), csrf: randomBytes(32).toString('base64url'),
            expires: new Date(Date.now() + (knobs.expiryMs ?? 86400000)).toISOString(), idle: new Date(Date.now() + 1800000).toISOString(),
            agent: { id: 'a_' + randomUUID(), display_name: 'HASHI Guide (test fixture)' }, sessions: [], sessionIntents: new Map() };
          addSession(lease); leases.set(key, lease);
        }
        json(res, created ? 201 : 200, { ...dto(lease), ...(created ? { visitor_token: key } : {}) }); return;
      }
      if (!lease) throw new DemoError('demo_identity_required');
      if (route.name === 'me') { json(res, 200, dto(lease)); return; }
      if (route.name === 'end') { leases.delete(key); json(res, 202, { ok: true }); return; }
      if (route.name === 'sessions') { json(res, 200, { ok: true, lease_epoch: lease.epoch, sessions: dto(lease).sessions }); return; }
      if (route.name === 'createSession') {
        const old = lease.sessionIntents.get(body.idempotency_key);
        if (old) { json(res, 200, { ...old, replayed: true }); return; }
        if (lease.sessions.length >= 3) throw new DemoError('demo_busy');
        const s = addSession(lease, body.title);
        const out = { ok: true, lease_epoch: lease.epoch, session: { id: s.id, title: s.title }, replayed: false };
        lease.sessionIntents.set(body.idempotency_key, out); json(res, 201, out); return;
      }
      const s = lease.sessions.find(s => s.id === route.sessionId);
      if (!s) throw new DemoError('demo_object_not_found');
      const envelope = { ok: true, lease_epoch: lease.epoch, session_id: s.id, cursor: `${s.id}_${s.events.length}` };
      if (route.name === 'snapshot') { json(res, 200, { ...envelope, messages: s.messages.slice(-100), activity: s.activity, has_more: false }); return; }
      if (route.name === 'events') {
        const c = new URL(req.url, 'http://localhost').searchParams.get('cursor') || `${s.id}_0`;
        if (!c.startsWith(s.id + '_')) throw new DemoError('demo_invalid_request');
        const count = Number(c.slice(s.id.length + 1));
        if (!Number.isSafeInteger(count) || count < 0) throw new DemoError('demo_invalid_request');
        if (s.events.length === count) await new Promise(resolve => setTimeout(resolve, Math.min(delay * 2, 500)));
        const events = s.events.slice(count, count + 100);
        json(res, 200, { ...envelope, cursor: `${s.id}_${count + events.length}`, events }); return;
      }
      if (route.name === 'stageAttachment') {
        if (body.size_bytes > fixtureConfig.limits.max_attachment_bytes) throw new DemoError('demo_message_too_large');
        const attachment = { attachment_id: 'att_' + randomUUID(), filename: body.filename,
          media_type: body.media_type, size_bytes: body.size_bytes, sha256: body.sha256,
          state: 'staged', uploaded: false };
        s.attachments.set(attachment.attachment_id, attachment);
        const { sha256, ...safe } = attachment; void sha256;
        json(res, 201, { ok: true, session_id: s.id, attachment: safe }); return;
      }
      if (route.name === 'uploadAttachment') {
        const attachment = s.attachments.get(route.attachmentId);
        if (!attachment) throw new DemoError('demo_object_not_found');
        if (rawBody.length !== attachment.size_bytes || createHash('sha256').update(rawBody).digest('hex') !== attachment.sha256)
          throw new DemoError('demo_invalid_request');
        attachment.uploaded = true;
        const { sha256, ...safe } = attachment; void sha256;
        json(res, 200, { ok: true, session_id: s.id, attachment: safe }); return;
      }
      if (route.name === 'commitAttachment') {
        const attachment = s.attachments.get(route.attachmentId);
        if (!attachment || !attachment.uploaded) throw new DemoError('demo_object_not_found');
        attachment.state = 'committed';
        const { sha256, ...safe } = attachment; void sha256;
        json(res, 200, { ok: true, session_id: s.id, attachment: safe }); return;
      }
      if (route.name === 'cancel') {
        if (s.activity?.run_id !== route.runId) throw new DemoError('demo_object_not_found');
        s.activity.state = 'stopped'; event(lease, s, { kind: 'run.status', ...s.activity });
        json(res, 200, { ok: true, session_id: s.id, ...s.activity }); return;
      }
      if (route.name === 'run') {
        const old = s.intents.get(body.idempotency_key);
        const intent = JSON.stringify({ text: body.text, attachments: body.attachments });
        if (old) { if (old.intent !== intent) throw new DemoError('demo_idempotency_conflict'); json(res, 202, { ...old.out, replayed: true }); return; }
        if (lease.sessions.some(s => s.activity && !['completed', 'failed', 'stopped'].includes(s.activity.state))) throw new DemoError('demo_run_active');
        const attachments = body.attachments.map(({ attachment_id }) => {
          const item = s.attachments.get(attachment_id);
          if (!item || item.state !== 'committed') throw new DemoError('demo_object_not_found');
          return { attachment_id, filename: item.filename, media_type: item.media_type,
            modality: item.media_type.split('/')[0] === 'image' ? 'image' : 'document', size_bytes: item.size_bytes };
        });
        const runId = 'r_' + randomUUID(), msg = { message_id: 'm_' + randomUUID(), role: 'user', text: body.text, attachments, run_id: runId };
        s.messages.push(msg); event(lease, s, { kind: 'message.accepted', message: msg });
        s.activity = { run_id: runId, state: 'generating' }; event(lease, s, { kind: 'run.status', ...s.activity });
        const out = { ok: true, session_id: s.id, run_id: runId, message_id: msg.message_id, state: 'generating', replayed: false };
        s.intents.set(body.idempotency_key, { out, intent });
        const timer = setTimeout(() => {
          timers.delete(timer); if (!leases.has(key) || s.activity.state === 'stopped') return;
          const message = { message_id: 'm_' + randomUUID(), role: 'assistant', run_id: runId,
            text: body.text.startsWith('security-test') ? '[bad](javascript:alert(1)) ![image](https://example.invalid/tracker) <script>window.HACKED=1</script>\n\n```js\nalert("inert")\n```' : `**Test fixture reply**\n\n${body.text || 'Attachment received.'}` };
          s.messages.push(message); event(lease, s, { kind: 'message.final', message });
          s.activity = { run_id: runId, state: 'completed' }; event(lease, s, { kind: 'run.status', ...s.activity });
        }, delay); timers.add(timer);
        if (knobs.dropNextRun) { knobs.dropNextRun = false; res.destroy(); return; }
        json(res, 202, out); return;
      }
      throw new DemoError('demo_object_not_found');
    } catch (error) { if (!res.destroyed) json(res, error.status || 503, errorDTO(error)); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: `http://127.0.0.1:${server.address().port}`, token, leases, calls, knobs,
    close: async () => { for (const t of timers) clearTimeout(t); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}
