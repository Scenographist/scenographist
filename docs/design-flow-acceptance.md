# Platform and site-visit design handoff

Refs #149, #158 and tracker #150. This is an acceptance contract, not a claim
that application features or hardware workflows are implemented.

The owner-provided platform and mobile audit briefs dated 9 December 2026 were
read in the private source. The existing private approved canvas and component
sheet are the visual authority. Existing pages must be retained. Native links,
source exports, images and account details belong in the owner's private index,
not this repository or public issue comments.

## Artboard inventory

The public state IDs and check descriptions live in
[requirements.mjs](../scripts/design-acceptance/requirements.mjs). Issue #149
uses D = 1440×900 and P = 390×844 for all five flow sets. The listed states
include the audit's cases and the existing house rules' empty/working/done/failed
coverage. A failure is specific to its workflow, not a generic error card.

| Set | Required states at both sizes | Consumer issues |
| --- | --- | --- |
| First project (FP) | empty, partial, saved, interrupted | #134, #6 |
| Experience Studio (ES) | empty, plan, saving, outside venue, missing lens, keyboard selection | #133, #135, #136 |
| Review and installation (RI) | empty, walkthrough, comment saving, revised stop, installer sheet, expired link, failed download | #138, #140, #161 |
| Super Admin (SA) | empty, overview, loading, incident, access denied, partially unavailable, recovered, stale telemetry, filtered audit, privileged confirmation | #126, #128, #129, #130 |
| Connect (CO) | empty, directory, connecting, read only, revision conflict, expired token, unsupported receiver, revoked | #141–#146 |

Issue #158 is one continuous identity-preserving flow: project → photograph →
markup → task → saved-take review. Its nine states are project/empty assets,
photo/permission denied, photo/saving, photo/offline, photo/retry, markup,
revision conflict, task and saved-take review. Each has a native artboard at
320×568, 390×844, 768×1024, 834×1112 and 844×390. These heights come from the
mobile audit fixtures; the widths are the requested design breakpoints.

The full required inventory is 70 platform artboards and 45 site-visit
artboards. This count describes requirements; it does not certify completion.

## Private links and acceptance checks

Each private inventory row maps a public key such as 149.FP.P.interrupted to
its actual native artboard ID/link, recorded frame dimensions, privacy
observation and required check IDs. A caption saying 1440×900 or a browser
viewport override does not establish the saved native frame size.

Run the local coverage check without copying its input into the repository:

```sh
node scripts/design-acceptance/validate.mjs /absolute/private/inventory.json
node --test scripts/design-acceptance/*.test.mjs
```

Version 1 inventory rows contain key, nativeId (without the artboard-/play- prefix),
privateUrl, width, height, frameObservedVia (editor-properties or native-export),
visibility (only-you), checks (the required public check IDs), and, for mobile
and tablet rows, physicalEvidence (not-run or recorded-separately).

Native Design links may point to the artboard canvas or its full-screen
prototype (#artboard-ID or #play-ID). Both must identify the same recorded
native artboard. A page link alone cannot identify one of several artboards.

The validator emits only fixed public state IDs, diagnostic codes and counts.
It checks coverage, unique IDs, native-frame records and link/check mappings.
It does not fetch private URLs, inspect artwork, establish visual fidelity,
verify prototype interactions or prove physical-device behaviour. Those require
separate observed evidence. CI exercises only authored synthetic inventories;
private files and screenshots must never be uploaded as CI artifacts.

Check IDs are stable. A check's description is shared by every flow that lists
its ID, so it must not name one flow's objects alone. The validator compares
IDs only: rewording a description never changes coverage or a private row.

## Implementation acceptance

- #134: keyboard completion and reopening preserve every optional field and
  both references. A successful first upload survives interruption of the
  second. Retry only the missing reference. All optional fields empty retain
  the existing prose-only path. A local simulation is not a server draft API.
- #136/#135: route/zone/stop IDs and order survive takes and undo. A venue exit
  identifies the affected segment. Missing lens evidence blocks dependent AV
  results; generated or assumed inputs never become measured by default.
- #138/#140: a stop-two comment retains the original take/revision and links
  explicitly to the revised stop and frozen handoff sheet. Units, assumptions,
  proxy/exact counts and destination remain visible. Expired access and failed
  downloads have usable recovery paths.
- #129/#130: synthetic overview and incident figures expose freshness and
  unavailable sections. Privileged-action screens show actor, reason and
  confirmation behind a separate capability gate; the read-only console does
  not execute a remediation operation.
- #141–#146: each connector states direction, supported data, selected-project
  scope, last successful exchange and revoke. Conflicts retain local work;
  expired tokens and unsupported receiving applications are explicit.
- #151–#155: reproduce the exact drawing-buffer, cancelled-pointer, resize,
  upload/retry, sidebar header, selected-filter and coordinate hit-area cases
  from the mobile audit. The drawing stroke that enables Generate Vector must
  also survive rotation and Undo/Redo. Display-unit preferences preserve metres.

## Evidence limits and consumer status

Prototype state changes, permission simulations and sample telemetry do not
establish working storage, pricing, connector imports, provider output or a
live platform incident. Links to production implementation PRs must retain
their exact head and pending-merge qualification.

Physical OS camera/microphone permission UI, software-keyboard occlusion,
one-hand reach, insets, stylus cancellation and spoken VoiceOver/TalkBack remain
device acceptance in #147/#156/#157. Mark these on every relevant artboard.
Never describe a drawn keyboard or emulated touch scan as hardware evidence.

The private saved-artboard review and current completion result are recorded in
the existing #149/#158 issue handoff without publishing private links or images.
