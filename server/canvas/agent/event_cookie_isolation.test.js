import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { WorkbenchEventPublisher } from './event_publisher.js';
import { createWorkbenchEventRouter } from './event_routes.js';
test('two Workbench ports retain independent stream sessions in one browser cookie jar', async t => {
 const jar = new Map(), servers = [], events = [];
 for (const token of ['a'.repeat(64), 'b'.repeat(64)]) {
  const publisher = new WorkbenchEventPublisher(); events.push(publisher);
  const app = express(); app.use('/api/workbench/events', createWorkbenchEventRouter({ events: publisher, sessionToken: token }));
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve)); servers.push(server);
 }
 t.after(async () => { for (const server of servers) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } });
 for (const server of servers) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/workbench/events/session`);
  const [name, value] = response.headers.get('set-cookie').split(';')[0].split('='); jar.set(name, value);
 }
 assert.equal(jar.size, 2, 'bootstrap on another port must not replace the first cookie');
 for (const server of servers) {
  const abort = new AbortController();
  try { const response = await fetch(`http://127.0.0.1:${server.address().port}/api/workbench/events`, { headers: { cookie: [...jar].map(([key,value]) => `${key}=${value}`).join('; ') }, signal: abort.signal }); assert.equal(response.status, 200); }
  finally { abort.abort(); }
 }
});
