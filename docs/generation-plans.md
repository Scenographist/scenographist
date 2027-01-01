# Stored generation plans

`POST /api/requests` answers with a plan and forgets it. `POST /api/plans` takes the same
request with a `requestId`, stores the plan and says where each step stands (#1214). It
prices, sends and makes nothing. That is for #1215 and #1179.

| Route | What it does |
| --- | --- |
| `POST /api/plans` | Works out the plan here and stores it. The same `requestId` again gives the same plan. With something else in it: 409 |
| `GET /api/plans/:id` | The plan, its steps, its jobs. Needs no live connection |
| `GET /api/scenes/:id/plans` | The latest 20 plans of a scene |
| `PATCH /api/plans/:id/steps/:step` | Gives missing values, or other ones |
| `POST /api/plans/:id/scene` | Takes the plan on to the scene as it is now |

Only the owner can use them. A plan sent by a caller is never stored. `version` counts every
change; a write that names an older one is refused.

## Where a step stands

| Status | Meaning |
| --- | --- |
| `needs-values` | Something it needs has not been said. It cannot be priced or started |
| `waiting` | An earlier step is not done |
| `ready` | It can start |
| `running`, `done`, `failed`, `cancelled` | How its last run went |

`outdated` marks a step with an earlier run that no longer counts.

**What counts** is decided by a fingerprint of all that a result depends on: the step's
values and seed, the shared style, the digests of the files it is made from, and the scene's
revision for lighting, images, video and delivery. When one of these changes, the runs made
from it stop counting. Other steps keep their results. If a repeated step ends in the
same files as before, everything made from them counts again.

## Starting and ending a step

`worker/services/plans.ts`, for the orchestrator:

- **`claimStep`** lets exactly one caller start a step, and returns its operation id. The id
  follows from the plan, the fingerprint and the attempt. A second caller gets the same id and
  `started: false`. After a failure a step starts again only with `again`, as a new operation.
- **`finishStep`** takes one ending for each operation. A repeat changes nothing. A result of an
  earlier attempt, or one made from something that has changed since, is not taken.
- **`insertJob({ plan })`** ties a job to its plan and operation. Jobs without a plan are as before.

If a worker stops in the middle, the step stays `running`. Whoever runs plans has to send the
same operation again or end it as failed. Nothing does that yet.
