import test from 'node:test';
import assert from 'node:assert/strict';

import { isHubManagedDeployment } from './hubManaged.js';

// `/api/system` answers `hub.managed` only on the appliance; an older server
// sends no `hub` block at all and must be treated as private/local.
test('a Hub-managed deployment is recognised from the system snapshot', () => {
  assert.equal(isHubManagedDeployment({ hub: { managed: true } }), true);
  assert.equal(isHubManagedDeployment({ hub: { managed: 'true' } }), true);
  assert.equal(isHubManagedDeployment({ hub: { managed: 1 } }), true);
});

test('every other snapshot keeps the local desktop and self-update entries', () => {
  assert.equal(isHubManagedDeployment({ hub: { managed: false } }), false);
  assert.equal(isHubManagedDeployment({ hub: { managed: 'false' } }), false);
  assert.equal(isHubManagedDeployment({ hub: {} }), false);
  assert.equal(isHubManagedDeployment({}), false, 'a server without the block is private/local');
  assert.equal(isHubManagedDeployment(null), false);
  assert.equal(isHubManagedDeployment(undefined), false);
});