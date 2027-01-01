# Headset and AR operator packet (#384, #385)

**No headset or AR device has been recorded.** The headset run can start from a frozen review link: open **Headset review**, then **Enter VR** (tested only with an emulated headset). The AR run starts from the same link: open **AR on site** (also tested only with an emulated device).

The phone and desktop run is in the [device packet](operator-packet.md). Listening is in the [listening sheet](../sound/listening-sheet.md), and the doorway comparison is in [two-room review](../sound/two-room-review.md).

## Before either run
1. Record the 40-character commit and when that build was deployed.
2. Freeze a take. Record its ID and digest.
3. Write down the limits and the time you set them. The checker refuses limits set after the run. The owner chooses the values; this packet proposes none.
4. Use synthetic scenes only. Record a role, not a person's name. Keep people and private rooms out of any capture.

## Headset run (#384)
You need a named headset, a chair and clear floor. The person wearing it may stop at any time.

The take needs landmarks at (0,0,0), (0,0,−2) and (3,0,−2) m, so the two distances are 2 m and 3 m.

1. Note the headset, runtime build, browser and refresh rate.
2. Enter **seated**. Visit all three landmarks and read both distances. Snap-turn 90° and check that the distances have not changed.
3. Leave, then check that the page returns to the same take and stop. Re-enter and note where you arrive.
4. Repeat step 2 **standing**.
5. Cover the tracking cameras briefly, uncover them, and count the tracking losses.
6. Record the median and p95 frame times, dropped frames, workload and asset budget. WebXR has no dropped-frame counter, so state how you counted.
7. Record the take digest again.

## AR run (#385)
You need a named AR phone or tablet, two surveyed floor references, and a third surveyed checkpoint that is **not** used for alignment. Have someone watch for trip hazards.

1. Open **AR on site** and type the survey: three marks, each with its position in the take and on site, the unit, the method and the accuracy. Add how closely you can hold the ring on a mark. Check the numbers, then tick the box. A survey that doesn't fit the take is refused when you calibrate, with both numbers. That means a typing error, or marks that aren't where the take puts them.
   In an emulator the AR controls lay over the survey form. Nobody knows whether they do on a device: note it, with a photo of the screen if you can. If you can't reach a field, record that and stop.
   The site sends `Permissions-Policy: camera=()`. AR is a different permission, so it should still open, but only a device can show that. If **Open AR** always falls back to the plan after you allow the camera, record that and stop: it is a finding, not a failed run.
2. Declare the use and checkpoint tolerance in the panel, and the drift and heading limits in the run file.
3. Refuse the camera once. The 2D plan should still work. Then allow it.
4. Pick the two references, point at the floor, press **Calibrate**, then **Use this alignment**. Hold the ring on each of the two marks and mark it. The take appears only then. Check the third mark. Changing the intended use clears the placement and its checks.
5. Walk the route, return, and check the third mark again. Then press **Check heading** and mark both references again.
6. Enter the device model and your role, and press **Download record**. Losing tracking clears these checks, so do this first.
7. Cover the camera to lose tracking. The take should disappear and the old alignment should show as stale. Realign, mark both references, check the third mark, and download a second record.
8. Record the take digest again.

## Check the record
```bash
node --import tsx scripts/device/xr-receipt.ts run.json
```

The file has this shape. `record` is `HeadsetRecord` in `shared/xr/vr-session.ts`, and `receipt` is `ArReceipt` in `shared/xr/ar-flow.ts`.

| Field | Headset | AR |
| --- | --- | --- |
| `schema`, `kind` | `scenographist.xr-run/1`, `headset` | `scenographist.xr-run/1`, `ar` |
| `commit`, `deployedAt` | Build under test | Same |
| `take` | `id`, `digestBefore`, `digestAfter` | Same |
| `declared` | `at`, `p95FrameMs`, `droppedFrames`, `distanceErrorM` | `at`, `driftM`, `orientationDeg` |
| Result | `record`, and `distances_m` with `seated` and `standing` pairs | `receipt` |

- `complete: false` lists what is missing. Emulators, blank fields and late limits land here.
- `withinLimits: false` with `complete: true` is a real result outside its limits. Keep it.
- `accepted` is always `false`. The owner decides.

The checker can't tell whether an honest-looking file is true. The capture reference and the operator are what the owner checks. Keep raw captures private and publish only the checked summary.
