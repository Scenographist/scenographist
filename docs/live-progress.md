# Live progress for an account's open pages (#1144)

`GET /api/feed` opens a WebSocket for the signed-in account. It says that a generation
job, a brief breakdown or an export package changed. The page then reads the record as
usual, so an old message can never overwrite a newer state.

| Message | Meaning |
| --- | --- |
| `hello` | Connected; `seq` is the latest number, `ago` how many ms ago it was given (`null`: none yet) |
| `change` | `seq`, `topic` (`job`, `breakdown`, `export`), `id`, `status`, and for a job `progress` and `sceneId` |
| `reset` | Some changes were missed and are no longer kept: read everything again |

- **Only the owner:** one Durable Object (`UserFeed`) per account. Before each change it checks
  that every page's session is still valid, and closes the page if not. Messages hold ids and
  states, never prompts, names or errors.
- **Reconnecting:** a page sends the last number it saw (`?after=12`) and gets what it missed.
  The latest 200 changes are kept, for one to two hours. Numbers are never used twice.
- **Limits:** 20 open pages per account, and 100 connections a minute, counted apart from the
  account's other requests. On connecting, a page reads again only what it read before the last change. A sleeping connection does not keep the object running.
- **Without it, pages poll** as before. While connected, Queue and the export dialog still check
  once a minute. A failed live message never fails the job.

Studio keeps its own scene connection. Dress and the split and photo panels still poll.

## Release

`wrangler.toml` adds the Durable Object migration `v4`. **It goes one way**, like `v3`: once it is
deployed, no earlier version can be deployed again, so fix problems with a new version. To
switch the feature off, remove the three `USER_FEED` bindings in a new version and keep `v4`; the pages poll again.
The deployment preflight then has to be told, because it expects the binding.
Releasing it needs the owner's approval. If `v3` is not live yet, release them together.

No database migration and no setting. Not tested against Cloudflare itself.
