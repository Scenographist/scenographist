# Journey interpretations

Select a visit in the Experience or Exhibition journey rail, then open Creative beat. Enter the intended audience action, point of view and reveal state. A beat may also carry planned duration in score ticks, a link to an existing cue for that visit, another visit on the same route as a player branch, and an authored step-free alternative.

| View | Evidence |
| --- | --- |
| Game route | Optional branch target by stable visit ID. Arrival remains interactive. |
| Film beat | Exact frame and integer tick from a linked timed cue on the saved score. An off-frame, missing or mismatched occurrence has no cut result. |
| Stage cue | The stable ID of a linked manual Go cue. |
| Architectural walkthrough | The authored step-free alternative, when provided. |

Switching views is read-only. The JSON download includes route, revision, ordered visit and zone IDs, source annotations and unsupported behavior. Save uses the same revision guard, undo and redo as other planning edits. Saved takes retain the annotations of their own revision. Legacy scenes have no annotations or default values added by reading the plan. The review link continues to use its pinned take and stable stop references.

The fixture covers two visits to Gallery, an optional skip, an exact cut at frame 50 on a 25 fps score, manual stage Go and an authored level entrance. It verifies that changing interpretations leaves scene revision and geometry untouched. The walkthrough and AV browser regressions cover the same persisted planning model, missing lens evidence, take comparison, revocation and expiration.

The downloadable view describes editorial intent. The alternative entrance is an authored note. The Film shot list previews a [camera orbit](lenses.md) with its loop seam, cues and marks. Moving-object paths and the consented interpretation exercise remain tracked in #578.
