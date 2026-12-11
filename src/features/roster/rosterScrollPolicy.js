/** List-only anchors. Never calls transcript scrolling or read acknowledgements. */
export function captureRosterAnchor(element) {
  if (!element?.clientHeight) return null;
  if (element.scrollTop <= 1) return { roster: true, top: true };
  const top = element.getBoundingClientRect().top;
  const item = [...element.querySelectorAll('[data-roster-item-id]')].find(row => row.getBoundingClientRect().bottom > top + 1);
  return { roster: true, id: item?.dataset.rosterItemId, groupId: item?.dataset.rosterGroupId,
    offset: item ? item.getBoundingClientRect().top - top : 0, scrollTop: element.scrollTop };
}
export function restoreRosterAnchor(element, anchor) {
  if (!element?.clientHeight || !anchor) return;
  if (anchor.top) { element.scrollTop = 0; return; }
  const rows = [...element.querySelectorAll('[data-roster-item-id]')];
  const item = rows.find(row => row.dataset.rosterItemId === anchor.id)
    || (anchor.groupId ? rows.find(row => row.dataset.rosterItemId === `group:${anchor.groupId}`) : null);
  if (item) element.scrollTop += item.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.offset;
  else element.scrollTop = anchor.scrollTop || 0;
}
