import test from 'node:test';
import assert from 'node:assert/strict';
import { responseJson } from './responseJson.js';

test('non-JSON upstream error retains HTTP status without parsing the error page', async () => {
  const response = new Response('<html>gateway error</html>', {
    status: 502, headers: { 'content-type': 'text/html' },
  });
  response.json = () => { throw new Error('must not parse an HTML error'); };
  await assert.rejects(responseJson(response), { message: 'HTTP_502' });
});
