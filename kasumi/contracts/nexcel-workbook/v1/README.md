# Kasumi Nexcel Workbook Contract v1

This directory is the normative owner of the Nexcel workbook model carried by
an `application/vnd.hashi.kasumi.nexcel+json` artefact with
`envelope_version: 2`.

The contract deliberately stores a safe workbook projection, not an Office
package. VBA, ActiveX, OLE objects, external links, connections and other active
features are inventory-only diagnostics. Formula text is inert document data;
Kasumi never evaluates it and identifies any cached value as source-cached,
stale, missing or invalidated.

Every normal worksheet is represented, including hidden and very-hidden tabs.
`visibility` retains the source state while `review_exposure` is always `shown`
so review and authoring cannot silently omit hidden content. Drawings use
bounded inventory records and non-executing anchor placeholders.

Stable workbook, worksheet, table, field and row identities survive rename,
reorder, save/reopen, branch and ETE transport. The legacy envelope-v1 table is
migrated only in memory on open; the first real edit or explicit upgrade writes
v2. Unknown major versions remain byte-preserved and read-only.

`field.width` is the canonical Excel/SheetJS character width (`wch`), not a CSS
pixel measurement. `row.height` is measured in points. The editor converts both
to unscaled CSS pixels and applies zoom only at render time. A producer may put
an inert `maximum_digit_width_px` integer from 1 through 15 under
`workbook.extensions["org.hashi.kasumi.nexcel.layout"]`; consumers otherwise
use conservative width-sample inference and then the 7px compatibility default.
This optional hint carries no font, executable, path, network or credential
authority.

The JSON Schema describes structure. The shared runtime validator in
`workbench/shared/nexcel_workbook_contract.js` enforces cross-reference,
identity, merge, union, size and active-authority invariants at both Kasumi and
Workbench persistence boundaries.
