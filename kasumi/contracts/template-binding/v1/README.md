# Kasumi Template Binding Contract v1

This directory is the canonical contract source for reusable template variables in
Kasumi Wordo and Nexcel artefacts. Kasumi core owns the semantics. HASHI
Workbench and HASHI ETE are consumers and must pin byte-identical schema copies
verified by parity tests.

## Envelope placement

`template_bindings` is an optional top-level sibling of `document` (Wordo) or
`table` (Nexcel):

```json
{
  "envelope_version": 1,
  "kasumi_type": "wordo",
  "kasumi_version": "1.4.0-alpha.1",
  "document": {},
  "template_bindings": {}
}
```

The Kasumi MIME types and `envelope_version: 1` remain unchanged because this is
an optional additive field with its own semantic version. Artefacts without the
field are legacy-compatible and must not acquire an empty registry merely by
being opened and saved.

## Compatibility

- `1.0.0` is the writable version implemented by this release.
- A reader may preserve a higher `1.x` registry byte-for-byte, but must expose an
  unsupported-minor warning and keep binding mutations read-only.
- An unknown major is a blocking binding error. The complete field must still be
  preserved; it must never be interpreted as “no bindings”.
- Unknown core properties are invalid. Vendor data belongs under namespaced,
  bounded `extensions` and is inert JSON.
- Fill and clear are non-destructive projections. Canonical values live in the
  binding definition's `value_state`; template nodes/cells keep stable identity.

## Stable identity

IDs use a lowercase UUID v4 with a semantic prefix:

- `tbr_…` registry
- `bnd_…` binding definition
- `tgt_…` target placement
- `wbn_…` Wordo node/anchor
- `tbl_…`, `row_…`, `fld_…` Nexcel table/row/field

Definitions and targets are separate so one variable can have multiple
placements without sharing target identity. Duplicate IDs or keys, dangling
references, surface mismatches and orphaned locators produce diagnostics; they
are never silently removed.

## Limits

| Resource             |                        Limit |
| -------------------- | ---------------------------: |
| Encoded registry     |                        8 MiB |
| Bindings             |                        2,000 |
| Targets              |                       10,000 |
| Targets per binding  |                        1,000 |
| Key                  |  128 characters / 8 segments |
| Label                |               200 characters |
| Description          |             2,000 characters |
| Scalar text          |                      256 KiB |
| List items           |                       10,000 |
| Table/repeating rows |                       10,000 |
| Structured cells     |                      100,000 |
| Extension nesting    |                     8 levels |
| Returned diagnostics | 200 (then `truncated: true`) |

## Security boundary

The contract contains declarative JSON data only. It does not permit formulas,
regular expressions, expressions, scripts, macros, callbacks, credentials,
network fetch instructions, HTML or CSS. `source_ref` is opaque metadata and no
Kasumi renderer or validator may dereference it. Labels, fallback values and
filled values are rendered as text, never HTML.

The JSON Schema enforces the portable structure. Kasumi, Workbench and ETE
reference validators additionally enforce cross-field value/cardinality rules,
bounded JSON depth, locator resolution and inert extension keys; consumers must
run both layers before accepting a writable `1.0.0` registry.

Wordo/DOCX and Nexcel/XLSX export flatten the visible value. Office files are
not canonical storage and do not retain binding identity. Import does not infer
bindings. Nexcel v1 is a single-table surface; multi-worksheet/workbook fidelity
is explicitly outside this contract version.

## Diagnostics

Diagnostics are derived and are not persisted in the envelope. Implementations
must use stable codes, including:

- `binding.contract_version_unsupported`
- `binding.schema_invalid`
- `binding.limit_exceeded`
- `binding.id_duplicate`
- `binding.key_duplicate`
- `binding.value_type_unsupported`
- `binding.value_invalid`
- `binding.target_missing_binding`
- `binding.target_duplicate`
- `binding.target_surface_mismatch`
- `binding.target_cardinality_mismatch`
- `binding.target_orphaned`
- `binding.target_ambiguous`
- `binding.required_empty`
- `binding.source_ref_invalid`
- `binding.extension_authority_forbidden`

Human-facing translations are supplied by each host UI; diagnostic messages are
not stored in customer artefacts.
