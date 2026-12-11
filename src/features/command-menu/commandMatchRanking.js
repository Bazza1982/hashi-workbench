/**
 * One ranking rule for every command preview.
 *
 * Typing a fragment into a command preview must prefer the commands whose NAME
 * matches over the commands that only mention the fragment further down their
 * description: `/remote` ("控制 HASHI 远程连接") must not outrank
 * `/hashideploy`. The rule is language-agnostic — it compares lower-cased text,
 * so a Chinese label or description is ranked exactly like an English one.
 *
 * Three tiers, in this order:
 *   1. the name starts with the fragment,
 *   2. the name contains it later (the earlier the position, the higher),
 *   3. the fragment only appears in a descriptive field.
 *
 * Inside tier 1 and tier 3 the catalog order is kept, so the same fragment
 * always produces the same list. Description hits are never dropped: they are
 * ranked last, not removed.
 */

const SLASHES = /^\/+/u;

/**
 * Normalize a typed fragment once per query.
 *
 * `bare` strips the leading slashes a user may type, so `/has` matches the name
 * `hashideploy` exactly like `has` does; the un-stripped form is still matched
 * against the full command line (`/reboot min`).
 */
export function normalizeCommandTerm(query) {
  const term = typeof query === 'string' ? query.trim().toLocaleLowerCase() : '';
  return { term, bare: term.replace(SLASHES, '') };
}

function needles({ term, bare }) {
  const list = [];
  if (term) list.push(term);
  if (bare && bare !== term) list.push(bare);
  return list;
}

function lower(value) {
  return String(value || '').toLocaleLowerCase();
}

function bestNameHit(nameFields, terms) {
  let best = null;
  for (const field of nameFields) {
    if (!field) continue;
    for (const needle of terms) {
      const index = field.indexOf(needle);
      if (index < 0) continue;
      const tier = index === 0 ? 1 : 2;
      if (!best) { best = { tier, offset: index }; continue; }
      if (tier < best.tier) { best = { tier, offset: index }; continue; }
      if (tier === best.tier && tier === 2 && index < best.offset) best = { tier, offset: index };
    }
  }
  return best;
}

function anyHit(detailFields, terms) {
  for (const field of detailFields) {
    if (!field) continue;
    for (const needle of terms) if (field.indexOf(needle) >= 0) return true;
  }
  return false;
}

/**
 * Rank one candidate against an already-normalized fragment.
 *
 * `nameFields` are the fields that name the command (its name, the composed
 * command line, its localized label); `detailFields` are the ones that only
 * describe it. Returns `null` when nothing matches, otherwise
 * `{ tier: 1 | 2 | 3, offset }` where `offset` is the match position inside the
 * best name field.
 */
export function rankCommandMatch({ nameFields = [], detailFields = [] } = {}, normalized) {
  const { term } = normalized || {};
  if (!term) return null;
  const terms = needles(normalized);
  if (!terms.length) return null;
  const name = bestNameHit(nameFields.map(lower), terms);
  if (name) return name;
  return anyHit(detailFields.map(lower), terms) ? { tier: 3, offset: 0 } : null;
}

/** Order two ranked candidates: tier, then name offset, then catalog order. */
export function compareRankedCommands(left, right) {
  if (left.rank.tier !== right.rank.tier) return left.rank.tier - right.rank.tier;
  if (left.rank.tier === 2 && left.rank.offset !== right.rank.offset) {
    return left.rank.offset - right.rank.offset;
  }
  return left.order - right.order;
}

/**
 * Rank every entry, drop the ones that do not match, and sort what is left.
 * The sort is explicit on `order`, so the result never depends on the engine's
 * stability and repeated calls with the same fragment do not reshuffle.
 */
export function rankAndSort(entries, rankOf) {
  const ranked = [];
  entries.forEach((entry, order) => {
    const rank = rankOf(entry);
    if (rank) ranked.push({ entry, rank, order });
  });
  ranked.sort(compareRankedCommands);
  return ranked.map((item) => item.entry);
}
