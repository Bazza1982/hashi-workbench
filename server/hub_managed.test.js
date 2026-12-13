import test from 'node:test';
import assert from 'node:assert/strict';
import { isHubManaged } from './hub_managed.js';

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
