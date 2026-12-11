import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatSearchClient } from './chatSearchClient.js';
import { searchText } from './searchText.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const hit = (id = '1', agent = 'a') => ({ result_id: id, agent_id: agent, session_id: `old-${agent}`, context_generation: 1, snippet: `needle ${id}` });
const page = (overrides = {}) => ({ ok: true, connection_id: 'connection-a', search_id: 'search-1',
  results: [hit()], done: true, next_offset: null, found_count: 1, coverage: { complete: true, reasons: [] }, ...overrides });
const context = row => ({ ok: true, connection_id: 'connection-a', result_id: row.result_id, agent_id: row.agent_id,
  session_id: row.session_id, context_generation: 1, target_ref: `message:${row.result_id}`, read_only: true,
  messages: [{ message_ref: `message:${row.result_id}`, role: 'assistant', text: row.snippet, content_format: 'plain-text' }] });
function setup(t, handler) {
  const calls = [], logs = [];
  const client = new ChatSearchClient({ connectionId: 'connection-a', debounceMs: 10,
    report: (...args) => logs.push(args), fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body); calls.push({ url, body, options });
      assert.equal(options.method, 'POST'); assert.equal(options.headers['X-Hashi-Chat-Search'], '1');
      const payload = url.endsWith('/cancel') ? { ok: true } : await handler(url.split('/').at(-1), body, options);
      if (payload instanceof Response) return payload;
      return Response.json(payload);
    } });
  t.after(() => client.destroy());
  return { client, calls, logs };
}
async function waitFor(check) {
  for (let i = 0; i < 150 && !check(); i++) await delay(10);
  assert.ok(check(), 'client reaches expected state');
}

test('query debounce coalesces edits, IME waits for composition end, and closing cancels the pending query', async t => {
  const { client, calls } = setup(t, () => page()); client.open();
  client.setQuery('n'); client.setQuery('ne'); client.setQuery('needle');
  await waitFor(() => client.state.status === 'ready');
  assert.equal(calls.filter(c => c.url.endsWith('/query')).length, 1);
  client.setComposing(true); client.setQuery('搜索'); await delay(40);
  assert.equal(calls.filter(c => c.url.endsWith('/query')).length, 1);
  client.setComposing(false); await waitFor(() => client.state.status === 'ready');
  assert.equal(calls.filter(c => c.url.endsWith('/query')).length, 2);
  client.setQuery('never dispatch'); client.close(); await delay(40);
  assert.equal(calls.filter(c => c.url.endsWith('/query')).length, 2);
});

test('a late old query cannot replace the new result and its server snapshot is cancelled', async t => {
  const first = deferred();
  const { client, calls } = setup(t, (_path, body) => body.query === 'old' ? first.promise : page({ search_id: 'new-search' }));
  client.open(); client.setQuery('old'); await waitFor(() => calls.length === 1);
  client.setQuery('new'); await waitFor(() => client.state.search_id === 'new-search');
  first.resolve(page({ search_id: 'old-search' })); await delay(20);
  assert.equal(client.state.search_id, 'new-search');
  assert.ok(calls.some(c => c.url.endsWith('/cancel') && c.body.search_id === 'old-search'));
});

test('selection epochs and connection/Session checks prevent stale or forged contexts', async t => {
  const first = deferred(), rows = [hit('1'), hit('2', 'b')];
  const { client } = setup(t, (path, body) => path === 'query' ? page({ results: rows })
    : body.result_id === '1' ? first.promise : context(rows[1]));
  client.open(); client.setQuery('needle'); await waitFor(() => client.state.status === 'ready');
  const one = client.select(rows[0]); await client.select(rows[1]);
  first.resolve(context(rows[0])); await one;
  assert.equal(client.state.history.hit.agent_id, 'b'); assert.equal(client.state.history.status, 'ready');
  client.fetchImpl = async () => Response.json({ ...context(rows[1]), session_id: 'foreign-session' });
  await client.select(rows[1]); assert.equal(client.state.history.status, 'error');
  assert.equal(client.state.history.data, null);
});

test('opening a result pauses scan requests, preserves result order, and back resumes the bounded scan', async t => {
  let continues = 0;
  const { client } = setup(t, path => path === 'query' ? page({ done: false, coverage: { complete: false } })
    : path === 'context' ? context(hit()) : (continues++, page({ results: [hit('new'), hit()], found_count: 2 })));
  client.open(); client.setQuery('needle'); await waitFor(() => client.state.search_id);
  await client.select(hit()); await delay(260);
  assert.equal(continues, 0); assert.equal(client.state.results[0].result_id, '1');
  client.backToResults(); await waitFor(() => client.state.done);
  assert.equal(continues, 1); assert.equal(client.state.results[0].result_id, 'new');
});

test('completed pagination and read-only history survive back/close without mutating the live conversation', async t => {
  const { client } = setup(t, path => path === 'query' ? page({ next_offset: 1, found_count: 2 })
    : path === 'page' ? page({ results: [hit('2')], found_count: 2 }) : context(hit('2')));
  client.open('a'); client.setQuery('needle'); await waitFor(() => client.state.status === 'ready');
  await client.loadMore(); assert.equal(client.state.results.length, 2);
  await client.select(hit('2')); client.backToResults(); assert.equal(client.state.results.length, 2);
  client.close(); assert.equal(client.state.history.status, 'ready');
  assert.equal(client.returnCurrent(), 'a'); assert.equal(client.state.history, null);
});

test('validation/connection failures are explicit and metadata logging does not contain the query', async t => {
  const { client, calls, logs } = setup(t, () => page({ connection_id: 'another-backend' }));
  client.open(); client.setQuery('PRIVATE_NEEDLE'); await waitFor(() => client.state.status === 'error');
  assert.equal(client.state.error, 'search_response_invalid');
  assert.equal(JSON.stringify(logs).includes('PRIVATE_NEEDLE'), false);
  const before = calls.length;
  client.setFilters({ from: '2026-09-17', to: '2026-09-15' });
  await waitFor(() => client.state.status === 'error');
  assert.equal(client.state.error, 'search_date_invalid');
  assert.equal(calls.length, before);
});

test('destroy fences pending requests and all active locales provide the complete search contract', async t => {
  const pending = deferred(); const { client, calls } = setup(t, () => pending.promise);
  client.open(); client.setQuery('needle'); await waitFor(() => calls.length === 1);
  client.destroy(); pending.resolve(page()); await delay(20);
  assert.equal(client.state.search_id, null);
  const keys = Object.keys(searchText('en')).sort();
  for (const language of ['zh-CN', 'zh-TW', 'ja']) assert.deepEqual(Object.keys(searchText(language)).sort(), keys);
  assert.deepEqual(searchText('fr'), searchText('en'));
});

test('suspend aborts an active search and clears the read-only search surface', async t => {
  const pending = deferred(); const { client, calls } = setup(t, () => pending.promise);
  client.open(); client.setQuery('needle'); await waitFor(() => calls.length === 1);
  client.suspend(); pending.resolve(page()); await delay(20);
  assert.equal(client.state.open, false);
  assert.equal(client.state.search_id, null);
  assert.deepEqual(client.state.results, []);
  assert.equal(client.state.status, 'idle');
});
