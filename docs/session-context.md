# What a turn gives a model

**No model answers in a session today** (#1410). This is the one way a conversation could reach one, built and tested with a
model that only records what it is given. `shared/session-context.ts` builds it, `worker/services/sessionContext.ts` reads for it.
`scripts/ci/model-call-sites.test.mjs` fails when a new file calls a model.

## The parts, always in this order

| Part | What | Who said it (`trust`) | If there is no room |
| --- | --- | --- | --- |
| `rules` | Fixed text of the app | `rules` | Refused |
| `memory` | What a person accepted for the project, and which entries contradict each other | `person` | Refused |
| `pins` | What the person pinned in this session | `person` | Refused |
| `ledger` | Prices, approvals, locks and rights that hold now, as the exact saved text | `record` | Refused |
| `summary` | A summary of earlier messages. Nothing writes one yet (#1382) | `model` | Left out, and named |
| `turns` | Messages since the last Clear, and the question last | `person`, `record`, `model` | The oldest are left out, and named. The question never is |
| `references` | Scenes, objects, takes, files and outputs, as they are now | `computed` | Left out, and named |
| `evidence` | Texts from Knowledge | `source` | Left out, and named. At most a quarter of the room that is left |
| `budget` | Tokens in and out, tool calls, what the session used | `computed` | Refused |

**Refused** means 422 `input_too_large`, with the size of each part, before anything is sent. Nothing protected is ever cut.

## The form (`scenographist.session-context/v1`)

Each part is one text with one JSON value a line, so a line break in what somebody typed cannot start a line. The rules are plain
text. They go in `context` of `scenographist.model-service/v1` without a change to that contract: `rules` as `instruction`,
`turns` as `transcript`, the others as `catalogue`. [The example](contracts/session-context.v1.fixture.json) is made up, and a test
compares it with what the code gives.

**The manifest** has the id, digest, size and trust of every line, what was left out and why, the budget and how tokens were
counted. It holds no text. It is saved with the turn before anything is sent; the turn holds its digest.

| Route | Answers |
| --- | --- |
| `GET /api/sessions/:id/context` | The manifest of what would be given now. Nothing is sent |
| `GET /api/sessions/:id/turns/:operationId/context` | The manifest of what was given. Null for a question that no model was asked, as all are today |

## References

They are looked up as the signed-in person, each turn again. `current`, `changed` (the scene moved on since the reference was made),
`superseded` (another take is current, or the output was replaced), `deleted`, or `not-found`. Someone else's record and one that
never existed are both `not-found`. A turn reads at most 50 references in 8 scenes; the others are named.

## Limits

- **Tokens are estimated** at three bytes each. The manifest says `exact: false`. #1379 brings a real count, and #1411 the budgets.
- **Memory** has no storage until its scope is decided (#1412), and the app has no reader for **Knowledge**. Both parts are tested on
  fixtures and stay empty in the app.
- A picture or file is named with its type and size. Its content is not given.
- An old project chat still sends one message at a time by its own way (`worker/services/generation.ts`).
