# What the product stores, and who could get at it (#1371)

`policy/data-map.json` lists everything the product stores: database tables, file folders, Durable Objects, queues
and logs. For each it says what it holds, who can read it, and what removes it. It also lists the trust boundaries.
Columns with personal data are in [personal-data-inventory.md](personal-data-inventory.md).

**A new table, folder, Durable Object class or queue fails CI until it has an entry**
(`scripts/ci/data-map.test.mjs`). A removed one fails until its entry goes.

## Fields

| Field | Meaning | Checked against |
| --- | --- | --- |
| `goesWith` | Deleting a row of one of these tables deletes these rows too | The migrations |
| `deletedIn`, `removedIn` | Worker files that delete it | The Worker's source |
| `limit` | How long it is kept, as a constant in the code | That constant |
| `readers` | Who can read it through the product | Nothing. Written by hand; the access matrix tests the routes |
| `note` | An exception, or that nothing removes it | Nothing |

Whoever has access to the Cloudflare account can read all of it. That is the `operator` boundary.

## What it shows today

These are facts, not approvals. How long each kind of data may be kept is the owner's decision (#1408).

1. **Generated files outlive their scene and project.** When either goes for good, its rows go. Its models, worlds,
   layouts, publications and packages stay in storage, without a row that points to them. Only their owner could
   read them, by exact address. (#1373) Images made in a chat do go, with the chat or the project, unless something
   else uses them. Images a person added to a message stay.
2. **A prompt outlives its scene.** A render request stays, with its prompt, until its project is deleted.
3. **Failed queue messages carry the prompt.** Cloudflare deletes them after 4 days. Deleting the scene or project
   does not remove them earlier.
4. **An account goes only when its owner asked and the waiting period is over** (#1117), with its files. Its credit
   ledger, reservations, usage readings and the admin record stay, under an opaque id without a name:
   [account-deletion.md](account-deletion.md). Deletion is not offered until the owner sets that period.
5. **Ended sign-ins, tokens and codes keep their rows**, as hashes, until the account goes.
6. **Hosted model prompts may be logged and cached by a gateway** if one is set. Hosted models are off today.

## Trust boundaries

Each has the code that enforces it, tests that prove it, and what remains at risk. The tests must exist and run.

| Who | What could go wrong |
| --- | --- |
| Another signed-in user | Reading or changing someone else's record, file or job |
| A reviewer on a link | Seeing more than the shared take |
| A connected assistant | Going beyond its project or its limits |
| A hostile recipe or model file | Escaping its format, or using up memory or time |
| A compromised machine in the farm | Reading another job, or handing in a false result |
| A third-party model provider | Receiving another person's work |
| An operator | Reading private work |

Every `residualRisk` is marked `awaiting owner approval`. Only the owner changes that, to
`approved by the owner, ` and a link to where they said so.

## What this does not prove

- The checks read source text. A table name or folder that is put together in an unusual way can be missed,
  such as a file added to a variable that holds the whole project folder.
- Nothing here was compared with the live Cloudflare account. Retention there can be set differently.
- Data in backups, and data held by outside services, is not listed.
- Planned stores, such as sessions (#1368) and the model farm (#452), get entries when they exist.
