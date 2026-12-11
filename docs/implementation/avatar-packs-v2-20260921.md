# Workbench Avatar Packs v2

**Status:** Avatar Packs v2 was merged and adopted on 2026-09-21. Catalogue-evolution recovery was implemented on 2026-09-22; live adoption is recorded separately from this decision.

**Approval:** The user approved continuation with four supplied local portrait sheets on 2026-09-21. No generated assets are used.

**Functional owner:** Frontend Connector.

**Engineering layer:** Workbench presentation and its loopback service only.

**Runtime boundary:** No HASHI Core, runtime, Agent definition, session, or instance configuration is changed.

## Decision

Workbench avatars are a local presentation preference. A versioned built-in catalogue owns every bundled pack and asset URL. A connection can enable one or more packs; automatic assignment balances across those packs without changing an existing agent's established automatic avatar. An individual agent can instead be assigned a specific bundled avatar from any installed pack.

The default remains the existing `robots` pack. Existing v1 preferences migrate to v2 with the same visible robot and with `robots` as their only enabled pack. A user must explicitly reshuffle automatic avatars before established automatic assignments can change.

## Bundled packs

- `robots` — existing 20 avatars;
- `future-women` — 25 supplied portraits;
- `future-men` — 20 supplied portraits;
- `everyday-women` — 20 supplied portraits;
- `classical-beauty` — 20 supplied portraits;
- `featured-women` — 125 supplied portraits; and
- `anime-women` — 50 supplied portraits.

The two larger supplied packs were recovered from the preserved pre-merge Workbench work on 2026-09-22. They are additive: the previously published `everyday-women` and `classical-beauty` identifiers remain installed so an update never converts a catalogue expansion into destructive preference loss.

The catalogue is the only source of system-avatar identity. New packs must add a catalogue entry and legally cleared local assets; brand or character packs are not bundled without documented rights.

The server reads the catalogue from the installed Workbench UI assets when a UI directory is configured, including the packaged app. An explicit catalogue override remains authoritative; source development without a configured UI directory uses the source catalogue.

## User experience

The identity control now offers:

1. change photo;
2. choose avatar;
3. use automatic avatar;
4. use initials; and
5. no avatar.

The chooser lets the user enable a mixed automatic pool, reshuffle automatic assignments, browse each installed pack, and choose one specific avatar. English, Japanese, Simplified Chinese, and Traditional Chinese interface text are included.

## Persistence and safety

Preferences remain private to the current Workbench connection scope and retain the existing atomic-write/custom-image protections. Automatic selections, manual system selections, custom images, initials, and no-avatar choices remain distinct. A manual system selection is never changed by a reshuffle.

As of the standalone Workbench correction, avatar catalogue, rendering and preference changes do not require a live HASHI or Agent Presence. A configured source retains its last authenticated identity locally, separated by endpoint and credential fingerprint. Before a source has ever been verified, choices are stored in a provisional local scope; after successful verification only explicit offline choices override older preferences, while automatic placeholders cannot replace them. Custom images remain in their original file during migration and are referenced atomically. If the authenticated identity later changes, old preferences are not copied to the new instance. A custom image's same-origin request carries only its source identifier and endpoint fingerprint, so switching the selected source cannot display another source's image.

### Catalogue evolution correction (2026-09-22)

**Approval:** The user asked for the desktop avatar regression to be investigated and fixed together with the stale completion-feedback issue. The approved scope is Workbench only.

A persisted preference may outlive a bundled pack. Loading one stale scope must not make avatars unavailable for every connection. On load, Workbench now reconciles preferences against the installed catalogue:

- retain every still-valid enabled pack and system-avatar choice;
- discard retired pack and avatar identifiers;
- use the catalogue default pool only when a scope has no valid pack left;
- deterministically replace a retired automatic or manual system avatar while preserving the selected mode;
- reset only ephemeral assignment-cycle data when its catalogue references are stale; and
- atomically persist the reconciled state.

Malformed JSON and structurally invalid preference data still fail closed as corruption. While avatar state is unavailable, renderers may show initials as a temporary fallback; an explicit `none` preference still hides the avatar after authoritative state loads.

## Validation

- Focused red/green evidence covered absent pack APIs before implementation, then the completed catalogue, migration, balanced mixing, manual choice, reshuffle, scoped routing, bundled asset dimensions, and actual chooser interaction.
- `npm run test:avatars` passed: 33 tests.
- `npm run test:server` passed.
- `npm run test:ui-policy` passed: 544 tests.
- `npm run build` passed.

The 2026-09-22 correction added focused red/green coverage for retired packs, partially valid pools, cross-scope isolation, and renderer fallback. It then passed the avatar suite, complete server suite, complete UI-policy suite, and production build.

## Adoption FYI

Source implementation, built artifacts, and the running Windows Workbench are separate facts. A release handoff must confirm the running source revision and exercise the scoped avatar endpoints; passing offline tests alone is not live adoption.

### Required-load priority correction (2026-10-27)

**Approval:** The user reported configured portraits remaining as initials on
the production Workbench and authorized the existing independent Workbench fix
branch and a preview reload. The change remains Workbench-only.

**Implementation:** Agent avatar resolution no longer uses the interruptible
background-transfer queue. The existing avatar coordinator still coalesces
duplicate work and limits concurrency, so this corrects starvation without
restoring an unbounded startup fan-out. The deployment verifier now waits for
each rendered Agent's avatar record, scrolls the roster, and requires every
image-backed avatar to finish decoding.

**Verification:** The focused regression failed on the defective implementation
because a visible avatar did not start while a conversation read was active,
then passed after the correction. The 41-test avatar suite, UI policy suite and
production build passed. The repaired branch was loaded by the Windows
Workbench serving HASHI4; isolated normal-browser and LAN-compatibility
journeys each decoded 24 of 24 expected avatar images. User visual acceptance
and PR promotion remain separate and pending.

**Follow-up (2026-12-02):** packs now have two sources. This document describes
the bundled (`system`) catalogue only. User-added packs live in the state
directory and are never versioned or packaged; see
[the avatar pack sources guide](avatar-pack-sources-20261202.md).
