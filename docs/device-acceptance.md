# Physical-device acceptance (#147, #157)

This is the checklist for recording #147 and #157 on real devices. **No device
has been recorded yet.** Emulated and desktop-GPU runs do not count towards
either issue, and a row without a named model, OS and browser version is not
a record.

**Operator packet:** [`devices/operator-packet.md`](devices/operator-packet.md) is the repeatable procedure for running this checklist. It covers the pinned fixture, the setup commands, the in-browser collector, the cold/warm repeat counts, backgrounding, spoken-AT checks, per-browser limits and a validated JSON/CSV evidence template.

## Devices

The status of each device as of 9 December 2026, when this page was written:

| Slot | Required by | Device, OS, browser | Status |
| --- | --- | --- | --- |
| Desktop | #147 | — | Not available to the overnight sessions (cloud containers have no GPU and no display) |
| iPhone, Safari | #147, #157 | — | Not available; the owner provides it |
| Mid-range Android, Chrome | #147, #157 | — | Not available; the owner provides it |
| Tablet with pen | #147 | — | Not available; the owner provides it |

## Before a run

- Note the build: the deployed commit SHA (from the deployment record; the app does not display it) and the date.
- Use the accessibility-audit scene, plus one heavy model as #147 requires.
  For #157, use a realistic venue and a deliberately large asset.
- Make sure #137 has merged; #147 depends on its brief-to-review task. If it
  has not merged, record the run as blocked.

## #147: brief-to-review task, per device

Run these in order. For each step, record **done / blocked (why) / defect
(issue link)**, together with the frame rate and the input delay.

1. Open the project and the scene from the Dashboard.
2. Walk a visitor route.
3. Photograph an obstruction (this needs camera permission).
4. Sketch a revision in Draw. Then check pen, touch and mouse strokes, and
   stylus cancellation (#151).
5. Attach it to a saved take (#152 Files).
6. Get a review decision.

Repeat with each of these:
- rotation;
- the software keyboard;
- intermittent connectivity;
- large text;
- reduced motion;
- the platform screen reader.

Also check:
- notch and home-indicator insets;
- camera and microphone permission prompts and their denial;
- GPU context recovery after backgrounding.

## #157: measurements, per device and route

Use these routes: `/dashboard`, `/projects/:id`, `/studio/:id` (venue),
`/studio/:id` (large asset) and `/draw`.

| Field | How |
| --- | --- |
| Cold transferred bytes | Clear the site data, then use the remote inspector's network total over the wire, not decoded size |
| Warm transferred bytes | Reload once after the cold load |
| First editable frame | From navigation start until the viewport accepts a selection |
| Frame time while orbiting | Median and 95th percentile over 10 s |
| Peak memory | From the remote inspector's memory timeline |
| Recovery after backgrounding | Background for 60 s, then return. Record whether the scene and the WebGL context come back without a reload |
| Network | Name the profile, e.g. "constrained: 1.6 Mbps / 150 ms RTT" |

Propose budgets only from these rows. A code-splitting change needs before
and after rows on the same device.

## Per-feature device checks

These come from open PRs, as of 9 December. Each PR has an emulated test for
the same behaviour, so a device result can be compared with it. Run a check
only once its PR has merged, and record it as **not merged** otherwise.

| Feature (PR) | Emulated test | On the device |
| --- | --- | --- |
| Files (#173) | `tests/e2e/files-upload.spec.ts` | Take a photo with the rear camera. Upload a HEIC photo from the library: the picker converts it to JPEG, or it is refused with "can't be uploaded". Interrupt an upload with airplane mode, then Retry: exactly one file results |
| Tasks (#178) | `tests/e2e/tasks-tablet.spec.ts` | Create a task with the software keyboard open, in portrait and landscape, at 768 and 844 px |
| Apps and Settings (#180) | `tests/e2e/phone-strips.spec.ts` | VoiceOver and TalkBack reach every Apps category and Settings section |
| Speak in New scene (#182) | `tests/e2e/touch-targets.spec.ts`, `tests/e2e/brief-speak-sketch.spec.ts`, `client/src/hooks/use-dictation.test.tsx` | Deny the microphone in the real prompt: the message under the brief says so, the brief keeps what was typed and takes typing. Speak stays refused on every origin until the `Permissions-Policy` header allows the microphone (owner decision) |
| Studio (#188) | `tests/e2e/studio-a11y.spec.ts` | Background Studio for over 5 minutes, then return. A live view, or the "The 3D view stopped after a graphics reset." notice with Restart 3D view, passes. A blank canvas fails |
| Draw (#164) | — | Flick quickly, then tap Undo at once. Chromium emulation drops that tap as fling cancellation; record whether a real device does too |

## Record

Add a dated file under `docs/devices/YYYY-MM-DD-<device>.md`, with its validated `.json` evidence record (see the [operator packet](devices/operator-packet.md#11-record-and-validate)), that contains:
- the device table row;
- the build SHA;
- the checklist results;
- the measurement table.

Defects become their own issues and are linked from the record.


## Release evidence preflight (#478)

Software checks now have their own command and CI budget, described in
[CI device lane](ci.md#device-packet-software-lane-478). They never produce a
physical record. The original80 device/design obligations remain pending
until a named operator records them on actual equipment.

No workflow or deployment script runs `check:device:release`: the owner runs it
on each claim before a release says anything about a physical device, and makes
no such claim if it exits with anything but 0.

The private input to `check:device:release` uses
`schema:"scenographist.device-release-claim/v1"`. For `kind:"device"`, supply
full tested `commit`, `releasedAt`, `deviceClass` and the complete existing
`scenographist.device-evidence/1` in `record`. For `kind:"av"`, supply the
existing Q1 `expectation` (release/revision/time/take/sound identities), actual
sound receiver `record` with its physical device, and the existing separate
`listener-observation` in `listening`. Preserve the original take/digest and
pinned receiver evidence link. Known losses and mismatches retain Q1's policy;
a human observation is never converted into a listening pass.

The command accepts one local JSON file up to1MiB. There is no permissive/draft
flag or missing-record fallback, and no external lookup/upload. A successful
structural preflight means eligible for owner review, not released or certified.
No genuine device/listening record was supplied or fabricated here; the tests
prove missing/automated/relabeled/stale records refuse. A record also refuses when
its model, browser or any row names an emulator, simulator or software renderer,
when a row has no graphics renderer and vendor, or when a row predates the
release or is dated in the future. A phone that names a device farm it was
streamed from is refused too: nobody touched or listened to it. These catch records that say what they are. They cannot detect a false
statement, so the owner still checks who ran it and on which device. Retain physical records
privately and publish only the agreed sanitized result. Phone/tablet/headset,
OS permission UI, spoken AT and listening remain unobserved in this session.
