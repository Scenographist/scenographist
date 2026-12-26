# Spatial meaning (#554)

`shared/spatial-meaning.ts` records what a spatial instruction meant: the original words and their language, the parsed length in metres, the direction and whose direction it is, the uncertainty, and whether the designer confirmed it. The Studio edit proposal uses its length reader and its directions. Nothing here is saved with the scene except as that proposal's log entry.

## Whose left

| Words | World direction |
| --- | --- |
| Audience left / right | -X / +X |
| Performer (stage) left / right | +X / -X |
| Upstage / downstage | -Z / +Z |
| An object's own front | Its local +Z side, turned with the object |
| An object's own left / right | Its local +X / -X side |

## When it asks

The result is `clarify`, with every open question at once, when:

- the unit is missing, or the notation is not supported;
- a number has two readings, such as `1,20 m` in English or `1.200 mm` in Turkish;
- left or right has no observer;
- "in front" or "behind" is used from the audience or performer view, where it can mean either side;
- the words do not say whether a distance is between centres or clear space;
- a distance is negative, or an object it depends on is missing or tilted.

An estimated length returns `confirm`. The designer agrees to an exact position, and that agreement lapses if the result changes. A `ready` result is a `move` operation that has passed the same schema, locks and scene checks as a manual edit. Otherwise it is `blocked`, with reasons.

## Changing language

`describeMeaning` writes the saved metres in English, French, Turkish or Arabic. It never reads the original words again. They are returned unchanged with their own language and direction. The observer is always written out, and numbers are isolated so that a minus sign stays with its number in right-to-left text.

## Limits

- Lengths are rounded to the nanometre, so 4 ft and 48 in store the same number.
- The answer key in `evals/spatial/meaning-key.ts` was written in the same session as the code. A native reader of French, Turkish or Arabic and a stage practitioner have **not** reviewed it or the wording.
- The record is not saved with the scene. An older build refuses a scene that holds a setting it does not know, so where to store it is an open decision.
- `readLength` is the only length reader. The Studio edit proposal calls it through `shared/spatial-intent.ts`, and its observer choices use the same audience and performer sides.

## Evidence

`worker/test/spatial-meaning.test.ts` checks the key and saves the same move from four languages through the real scene route. The saved objects and the DXF, USD, GLB and IFC exports are identical.

Not run: speech input, keyboard and screen-reader use, mirrored layouts in a browser, participant sessions, and the design screens from the issue.

## Rollback

Remove the module, its key and its test. Nothing is stored, so saved scenes are unaffected.
