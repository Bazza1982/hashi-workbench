import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createHubPreferencesReporter, hubPreferencePatchFrom } from './hubPreferences.js';

/**
 * A stand-in for the Hub gateway that keeps the contract the real route keeps:
 * the body is merged into the account row, `theme` must be one of the twelve
 * palette ids and `lang` must be `zh` or `en`; anything else is a 400 for the
 * whole request. That is what makes a stray `lang` poison a theme write.
 */
function hubGateway({ initial }) {
  const row = { ...initial };
  const bodies = [];
  const server = createServer((request, response) => {
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => {
      if (request.method !== 'POST' || request.url !== '/__hub/preferences') {
        response.writeHead(404).end('{}');
        return;
      }
      if (!String(request.headers.cookie || '').includes('hub_workspace=')) {
        response.writeHead(401).end('{}');
        return;
      }
      let patch;
      try {
        patch = JSON.parse(raw || '{}');
      } catch {
        response.writeHead(400).end('{}');
        return;
      }
      bodies.push(patch);
      const known = Object.keys(patch).every(key => key === 'theme' || key === 'lang');
      const themeOk = patch.theme === undefined || /^[a-z0-9]+$/.test(String(patch.theme));
      const langOk = patch.lang === undefined || patch.lang === 'zh' || patch.lang === 'en';
      if (!known || !themeOk || !langOk) {
        response.writeHead(400).end('{}');
        return;
      }
      Object.assign(row, patch);
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ preferences: row }));
    });
  });
  return { row, bodies, server };
}

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

function reporterFor(base) {
  const seen = [];
  const reporter = createHubPreferencesReporter({
    fetchImpl: async (path, init) => {
      seen.push(JSON.parse(init.body));
      return fetch(`${base}${path}`, {
        method: init.method,
        headers: { 'content-type': 'application/json', cookie: 'hub_workspace=claim-token' },
        body: init.body,
      });
    },
  });
  return { reporter, seen };
}

test('a theme switch in an English tab never rewrites the portal language', async t => {
  const gateway = hubGateway({ initial: { theme: 'teams', lang: 'zh' } });
  t.after(() => gateway.server.close());
  const base = await listen(gateway.server);
  const { reporter } = reporterFor(base);

  const patch = hubPreferencePatchFrom(
    { theme: 'teams', language: 'en' },
    { theme: 'win32', language: 'en' },
  );
  const result = await reporter.report(patch);

  assert.equal(result.sent, true);
  assert.equal(result.status, 200);
  assert.deepEqual(gateway.bodies, [{ theme: 'win32' }]);
  assert.deepEqual(gateway.row, { theme: 'win32', lang: 'zh' }, 'the Chinese the portal chose survives');
});

test('a chinese workbench sends the hub domain and the theme in one accepted request', async t => {
  const gateway = hubGateway({ initial: { theme: 'teams', lang: 'en' } });
  t.after(() => gateway.server.close());
  const base = await listen(gateway.server);
  const { reporter } = reporterFor(base);

  const patch = hubPreferencePatchFrom(
    { theme: 'teams', language: 'en' },
    { theme: 'nintendo', language: 'zh-CN' },
  );
  const result = await reporter.report(patch);

  assert.equal(result.status, 200, 'a zh-CN workbench no longer earns a 400');
  assert.deepEqual(gateway.bodies, [{ theme: 'nintendo', lang: 'zh' }]);
  assert.deepEqual(gateway.row, { theme: 'nintendo', lang: 'zh' });
});

test('a japanese workbench still lands its theme without an invalid language', async t => {
  const gateway = hubGateway({ initial: { theme: 'teams', lang: 'zh' } });
  t.after(() => gateway.server.close());
  const base = await listen(gateway.server);
  const { reporter } = reporterFor(base);

  const patch = hubPreferencePatchFrom(
    { theme: 'teams', language: 'en' },
    { theme: 'apple2', language: 'ja' },
  );
  const result = await reporter.report(patch);

  assert.equal(result.status, 200);
  assert.deepEqual(gateway.bodies, [{ theme: 'apple2' }], 'ja is dropped rather than rejected');
  assert.deepEqual(gateway.row, { theme: 'apple2', lang: 'zh' }, 'the language the operator set elsewhere survives');
});
