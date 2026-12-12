import assert from 'node:assert/strict';
import test from 'node:test';
import { backendConnectionDisplayName } from './hashiConnectionPresentation.js';

test('a saved friendly name is what the Instance selector shows', () => {
  assert.equal(
    backendConnectionDisplayName({ id: 'HUB_FF26835B66954A38AC251A0E', display_name: 'Barry Li的虚拟机' }),
    'Barry Li的虚拟机',
  );
  assert.equal(
    backendConnectionDisplayName({ id: 'HUB_FF26835B66954A38AC251A0E', display_name: "Barry Li's Virtual Machine" }),
    "Barry Li's Virtual Machine",
  );
});

test('an instance without a name still reads as its internal id', () => {
  assert.equal(
    backendConnectionDisplayName({ id: 'HUB_FF26835B66954A38AC251A0E' }),
    'HUB_FF26835B66954A38AC251A0E',
  );
  assert.equal(backendConnectionDisplayName({ id: 'hub_local' }), 'HUB_LOCAL');
});

test('a blank name never becomes the label', () => {
  assert.equal(
    backendConnectionDisplayName({ id: 'HUB_FF26835B66954A38AC251A0E', display_name: '   ' }),
    'HUB_FF26835B66954A38AC251A0E',
  );
  assert.equal(backendConnectionDisplayName({}), '');
  assert.equal(backendConnectionDisplayName(undefined), '');
});
