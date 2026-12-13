import test from 'node:test';
import assert from 'node:assert/strict';
import { hubPortalUrl, isHubManaged, sanitizeHubPortalUrl } from './hub_managed.js';

test('isHubManaged is false by default and only true for explicit truthy values', () => {
  assert.equal(isHubManaged({}), false);
  assert.equal(isHubManaged({ HASHI_HUB_MANAGED: '' }), false);
  assert.equal(isHubManaged({ HASHI_HUB_MANAGED: '0' }), false);
  assert.equal(isHubManaged({ HASHI_HUB_MANAGED: 'false' }), false);
  assert.equal(isHubManaged({ HASHI_HUB_MANAGED: 'no' }), false);

  assert.equal(isHubManaged({ HASHI_HUB_MANAGED: '1' }), true);
  assert.equal(isHubManaged({ HASHI_HUB_MANAGED: 'true' }), true);
  assert.equal(isHubManaged({ HASHI_HUB_MANAGED: 'TRUE' }), true);
  assert.equal(isHubManaged({ HASHI_HUB_MANAGED: 'yes' }), true);
  assert.equal(isHubManaged({ HASHI_HUB_MANAGED: '  Yes  ' }), true);
});

test('sanitizeHubPortalUrl accepts http/https URLs and rejects unsafe or invalid values', () => {
  assert.equal(sanitizeHubPortalUrl('https://hub.example.com/portal'), 'https://hub.example.com/portal');
  assert.equal(sanitizeHubPortalUrl('  http://127.0.0.1:4410/  '), 'http://127.0.0.1:4410/');
  assert.equal(sanitizeHubPortalUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeHubPortalUrl('data:text/html,<h1>x</h1>'), null);
  assert.equal(sanitizeHubPortalUrl('file:///etc/passwd'), null);
  assert.equal(sanitizeHubPortalUrl('/relative/path'), null);
  assert.equal(sanitizeHubPortalUrl(''), null);
  assert.equal(sanitizeHubPortalUrl('   '), null);
  assert.equal(sanitizeHubPortalUrl(null), null);
});

test('hubPortalUrl returns null unless hub_managed is true and URL is valid', () => {
  assert.equal(hubPortalUrl({ HASHI_HUB_PORTAL_URL: 'https://hub.example.com/' }), null);
  assert.equal(hubPortalUrl({ HASHI_HUB_MANAGED: 'false', HASHI_HUB_PORTAL_URL: 'https://hub.example.com/' }), null);
  assert.equal(hubPortalUrl({ HASHI_HUB_MANAGED: 'true', HASHI_HUB_PORTAL_URL: 'javascript:alert(1)' }), null);
  assert.equal(hubPortalUrl({ HASHI_HUB_MANAGED: 'true', HASHI_HUB_PORTAL_URL: '' }), null);
  assert.equal(
    hubPortalUrl({ HASHI_HUB_MANAGED: 'true', HASHI_HUB_PORTAL_URL: 'https://hub.example.com/dashboard' }),
    'https://hub.example.com/dashboard',
  );
});
