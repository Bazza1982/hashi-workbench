/**
 * F87: background poll batch selection.
 *
 * Backing-off and not-yet-due entries are skipped BEFORE the batch cap, so the
 * bounded slots always go to pollable work. Sorting (when a priority is
 * supplied) then orders the eligible entries before the cap is applied.
 */

export function selectPollBatch(items, { batchSize, isDue, priority = null }) {
  const eligible = items.filter((item) => isDue(item));
  if (priority) {
    eligible.sort((left, right) => priority(right) - priority(left));
  }
  return eligible.slice(0, batchSize);
}
