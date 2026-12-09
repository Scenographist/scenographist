# Physical-device acceptance (#147, #157)

This is the checklist for recording #147 and #157 on real devices. **No device
has been recorded yet.** Emulated and desktop-GPU runs do not count towards
either issue, and a row without a named model, OS and browser version is not
a record.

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

## Record

Add a dated file under `docs/devices/YYYY-MM-DD-<device>.md` that contains:
- the device table row;
- the build SHA;
- the checklist results;
- the measurement table.

Defects become their own issues and are linked from the record.
