# One entry for written requests (#1213)

`POST /api/requests` reads what a person wrote and says what it asks for. It uses fixed
rules, so it works with no model. It starts, prices and stores nothing.

```json
{ "text": "Create a stage 12 x 8 m and an image", "sceneId": "…", "selection": [], "references": 0, "seed": 41 }
```

Only `text` is required. The answer (`scenographist.request/v1`) has one `kind`:

| Kind | Meaning |
| --- | --- |
| `answer` | A count or size read from the scene, or what can be made here |
| `clarification` | Something is unclear or missing: `questions` with fixed codes and choices |
| `edit` | One change to an object, as the command rail reads it. Not applied |
| `layout-plan` | Only a layout is asked for |
| `generation-plan` | Several steps, or something other than a layout |
| `unavailable` | None of it can be made here, with the reason from `/api/capabilities` |

A work session uses the same facts and reasons, as sentences ([sessions.md](sessions.md#questions-the-scene-answers)).

## It asks instead of guessing

- A word with two meanings is a question: "render" may be an image or a video.
- "A stage with music" asks whether to make the music too. "No music" leaves it out.
- Conditions ("not", "unless", "instead of") are not read. It asks for only what to make.
- A size needs a unit, a 3D model a subject, a video or a sound a length.
- No request text is kept in a question. The plan holds a digest of the request; a subject
  such as "a brass lamp" is a value of its step.

## The plan (`scenographist.generation-plan/v1`)

`shared/generation-plan.ts` holds the rules:

- **Order:** layout, scene, 3D, environment, lighting, image, video, sound, delivery. A step
  depends only on earlier ones.
- **Shared by every step:** the scene and its revision, the style words and one master seed.
  Each step's seed is derived from it, so the same plan gives the same seeds.
- **Values** say where they came from: `supplied`, `suggested`, `assumed` or `unresolved`. A
  step with an unresolved value, or made from one, cannot be priced.
- **Inputs:** each step can list the digests of the files it was given. The orchestrator will
  fill them in (#1179).

`steps` beside the plan says, for each step, whether it can run here and why not.

## Not done yet

- **Running a stored plan** (#1179) and pricing it as a whole (#1215). [generation-plans.md](generation-plans.md)
  says how a plan is stored and how a step is started and ended.
- **The three prompt boxes** still use their own routes, unchanged.
- **English only,** and one style vocabulary of fixed words.
- Photos and sketches are only counted. A transcript is sent as text.
