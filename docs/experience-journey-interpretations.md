# Journey interpretations

Select a visit in the Experience or Exhibition journey rail, then open Creative beat. Enter the intended audience action, point of view and reveal state. A beat may also carry planned duration in score ticks, a link to an existing cue for that visit, another visit on the same route as a player branch, and an authored step-free alternative.

| View | Evidence |
| --- | --- |
| Game route | Optional branch target by stable visit ID. Arrival remains interactive. |
| Film beat | Exact frame and integer tick from a linked timed cue on the saved score. An off-frame, missing or mismatched occurrence has no cut result. |
| Stage cue | The stable ID of a linked manual Go cue. |
| Architectural walkthrough | The authored step-free alternative, when provided. |

Switching views is read-only. The JSON download includes route, revision, ordered visit and zone IDs, source annotations and unsupported behavior. Save uses the same revision guard, undo and redo as other planning edits. Saved takes retain the annotations of their own revision. Legacy scenes have no annotations or default values added by reading the plan. The review link continues to use its pinned take and stable stop references.

## Restore a visit in Studio

Plan opens first. Plan and 3D replace each other in the same workspace. To give a visit a camera, pick an existing scene camera under **Creative beat → Edit selected beat → 3D camera** and save the beat (once released, below). The camera ID travels with that visit through reorder and Undo. In 3D, choosing a visit with a linked camera restores its pose and frame guides. Visits without an available camera show the normal orbit. The beat disclosure identifies an unavailable saved camera so the link can be repaired.

The same disclosure shows the linked cue and its score time. **Open cue in Rehearsal** selects the visit and cue and moves the paused playhead to that time. For zone-entry triggers it uses the earliest eligible tick. Selecting a visit and opening its cue leave the scene and planning Undo history intact. Playback still starts through the Rehearsal controls.

### Releasing camera links

The link is an optional field, `cameraId`, in the authored beat. It needs no database migration. It is not safe to write yet, because beats are strict: with one link saved, an earlier Worker refuses **every** edit of that scene, and an earlier client can't open its plan. Frozen takes keep the link for good, so a clean-up can't undo this. It is released in two steps:

1. **Read.** This version reads, shows, uses and keeps a link, and does not offer the **3D camera** picker (`VISIT_CAMERAS_WRITABLE` is `false`). Nothing Studio saves changes, so it can be rolled back like any other.
2. **Write.** Set `VISIT_CAMERAS_WRITABLE` to `true` in a later release, once step 1 is live, its tabs have had time to reload, and no version before it would be used for a rollback. From then on, roll back to step 1 at the earliest.

If step 2 has to be withdrawn, set the constant back to `false`. Saved links keep working. The scene API accepts the field in both steps, so no tool should write it before step 2.

The fixture covers two visits to Gallery, an optional skip, an exact cut at frame 50 on a 25 fps score, manual stage Go and an authored level entrance. It verifies that changing interpretations leaves scene revision and geometry untouched. The walkthrough and AV browser regressions cover the same persisted planning model, missing lens evidence, take comparison, revocation and expiration.

The downloadable view describes editorial intent. The alternative entrance is an authored note. The Film shot list previews a [camera orbit](lenses.md) with its loop seam, cues and marks. Moving-object paths and the consented interpretation exercise remain tracked in #578.
