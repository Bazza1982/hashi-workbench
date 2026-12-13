import test from 'node:test';
import assert from 'node:assert/strict';

import { hubManagedDeployment } from './hub_managed.js';

// Only the appliance sets the flag; every other deployment (including a host
// that never sets it) keeps the private/local entries.
test('only HASHI_HUB_MANAGED=1 declares a Hub-managed deployment', () => {
  assert.equal(hubManagedDeployment({ HASHI_HUB_MANAGED: '1' }), true);
  assert.equal(hubManagedDeployment({ HASHI_HUB_MANAGED: ' 1 ' }), true);
  for (const value of ['0', '', 'true', 'yes', '1x', undefined]) {
    assert.equal(hubManagedDeployment({ HASHI_HUB_MANAGED: value }), false, `HASHI_HUB_MANAGED=${value}`);
  }
  assert.equal(hubManagedDeployment({}), false);
  assert.equal(hubManagedDeployment(undefined), false);
});