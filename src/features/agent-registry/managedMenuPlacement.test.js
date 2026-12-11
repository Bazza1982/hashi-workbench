import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANAGED_MENU_HEIGHT_WITH_GAP,
  findScrollContainer,
  isScrollContainerStyle,
  resolveManagedMenuFit,
  resolveManagedMenuPlacement,
  scrollContainerRect,
} from './managedMenuPlacement.js';

// Reported symptom: inside the "Manage agents" drawer the last registry row
// opened its dropdown downward. `window.innerHeight` said there were 260px of
// space below, but the drawer body's scroll area ended 4px under the row, so
// the menu was clipped and unusable.
const drawerBody = { top: 96, bottom: 736 }; // 640px tall scroll area
const cardOnLastRow = { top: 690, bottom: 734 };

test('last row in a short scroll container flips the menu above the trigger', () => {
  const placement = resolveManagedMenuPlacement({
    cardRect: cardOnLastRow,
    scrollerRect: drawerBody,
    viewportHeight: 1000,
  });
  assert.equal(placement, 'above');
});

test('the old viewport-only measurement is what produced the bug', () => {
  const viewportOnlySpaceBelow = 1000 - cardOnLastRow.bottom;
  assert.ok(
    viewportOnlySpaceBelow >= MANAGED_MENU_HEIGHT_WITH_GAP,
    'viewport alone still claims enough room below, which is why the drawer clipped the menu',
  );
});

test('a row with room inside the scroll container still opens below', () => {
  const placement = resolveManagedMenuPlacement({
    cardRect: { top: 300, bottom: 356 },
    scrollerRect: drawerBody,
    viewportHeight: 1000,
  });
  assert.equal(placement, 'below');
});

test('without a scroll container the viewport keeps the original behaviour', () => {
  assert.equal(
    resolveManagedMenuPlacement({ cardRect: { top: 300, bottom: 356 }, viewportHeight: 1000 }),
    'below',
  );
  assert.equal(
    resolveManagedMenuPlacement({ cardRect: { top: 800, bottom: 856 }, viewportHeight: 1000 }),
    'above',
  );
});

test('the scroll container never escapes the viewport band', () => {
  // Container taller than the window: the window is still the real bottom.
  const placement = resolveManagedMenuPlacement({
    cardRect: { top: 600, bottom: 656 },
    scrollerRect: { top: 0, bottom: 2000 },
    viewportHeight: 800,
  });
  // 800 - 656 = 144px below, 656px above -> above
  assert.equal(placement, 'above');
});

test('a measured menu height replaces the default allowance', () => {
  const cardRect = { top: 500, bottom: 556 };
  // 180px below the row inside the scroll band, 404px above it.
  assert.equal(
    resolveManagedMenuPlacement({ cardRect, scrollerRect: drawerBody, viewportHeight: 1000, menuHeight: 400 }),
    'above',
  );
  assert.equal(
    resolveManagedMenuPlacement({ cardRect, scrollerRect: drawerBody, viewportHeight: 1000, menuHeight: 120 }),
    'below',
  );
});

// Review finding: on a short window (1280x480) two agent cards plus the full
// menu leave less room on BOTH sides than the menu needs, so picking a side
// still cut the top rows. The menu has to be capped to the roomier side.
const shortBand = { top: 148, bottom: 480 }; // 332px of drawer body
const centredCard = { top: 340, bottom: 392 }; // 192px above, 88px below

test('when neither side has room the menu is capped to the roomier side', () => {
  const fit = resolveManagedMenuFit({
    cardRect: centredCard,
    scrollerRect: shortBand,
    viewportHeight: 480,
    menuHeight: 230,
  });
  assert.equal(fit.placement, 'above');
  assert.equal(fit.maxHeight, 340 - 148 - 2, 'cap leaves the menu inside the band, minus the 2px gap');
  assert.ok(fit.maxHeight < 230, 'the cap is smaller than the menu, so it scrolls internally');
});

test('a side with room keeps the menu uncapped', () => {
  assert.deepEqual(
    resolveManagedMenuFit({ cardRect: { top: 200, bottom: 252 }, scrollerRect: { top: 148, bottom: 480 }, viewportHeight: 480, menuHeight: 180 }),
    { placement: 'below', maxHeight: null },
  );
  assert.deepEqual(
    resolveManagedMenuFit({ cardRect: { top: 400, bottom: 452 }, scrollerRect: { top: 148, bottom: 480 }, viewportHeight: 480, menuHeight: 180 }),
    { placement: 'above', maxHeight: null },
  );
});

test('the legacy placement helper still reports the chosen side', () => {
  const args = { cardRect: centredCard, scrollerRect: shortBand, viewportHeight: 480, menuHeight: 230 };
  assert.equal(resolveManagedMenuPlacement(args), resolveManagedMenuFit(args).placement);
});

test('a missing rect degrades to below instead of throwing', () => {
  assert.equal(resolveManagedMenuPlacement({}), 'below');
  assert.equal(resolveManagedMenuPlacement({ cardRect: {}, viewportHeight: 800 }), 'below');
});

test('scroll containers are detected from computed overflow', () => {
  assert.equal(isScrollContainerStyle({ overflowY: 'auto' }), true);
  assert.equal(isScrollContainerStyle({ overflowY: 'AUTO' }), true);
  assert.equal(isScrollContainerStyle({ overflowY: 'scroll' }), true);
  assert.equal(isScrollContainerStyle({ overflow: ' overlay ' }), true);
  assert.equal(isScrollContainerStyle({ overflowY: 'visible', overflow: 'visible' }), false);
  assert.equal(isScrollContainerStyle({ overflowY: 'hidden' }), false);
  assert.equal(isScrollContainerStyle(null), false);
});

test('the nearest scrolling ancestor is preferred over the outer drawer shell', () => {
  const outer = { id: 'drawer-shell', parentElement: null };
  const body = { id: 'drawer-body', parentElement: outer };
  const card = { id: 'card', parentElement: body };
  const styles = new Map([
    [body, { overflowY: 'auto' }],
    [outer, { overflowY: 'hidden' }],
  ]);
  const getStyle = (element) => styles.get(element) || null;
  assert.equal(findScrollContainer(card, getStyle), body);
  assert.equal(findScrollContainer(outer, getStyle), null);
  assert.equal(findScrollContainer(null, getStyle), null);
});

test('the scroll container rect is what the policy measures against', () => {
  const container = {
    parentElement: null,
    getBoundingClientRect: () => ({ top: 96, bottom: 736 }),
  };
  const card = { parentElement: container };
  const getStyle = () => ({ overflowY: 'auto' });
  assert.deepEqual(scrollContainerRect(card, getStyle), { top: 96, bottom: 736 });
  assert.equal(scrollContainerRect({ parentElement: null }, getStyle), null);
});
