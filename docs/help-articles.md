# Help articles

Help (`/help`, signed in) and the public guides (`/guides`) show Markdown files
from `content/help`. The file name is the address: `change-one-size.md` opens at
`/help/change-one-size`. Files in the `exhibition` section also open at
`/guides/<name>`, without an account, and `/help/<name>` leads there when nobody
is signed in.

Each file starts with fields between `---` lines.

| Field | Meaning |
| --- | --- |
| `title` | The article's name |
| `section` | `examples` (the cards), `exhibition` (the public chapters) or `limits` ("What does not work yet") |
| `order` | Its place in the section |
| `audience` | Who it is for |
| `useCase` | What a person gets from it, in one line |
| `version` | The Scenographist version it was checked with |
| `updated` | The day it was last changed or checked, `YYYY-MM-DD` |
| `video`, `capability` | Optional: a video id, and an id from `docs/capabilities.md`. Nothing shows them yet |
| `workflow` | Optional: a card from `shared/creative-workflows.ts` |

The text can use `## ` headings, `- ` and `1. ` lists, paragraphs, `` `code` ``
for words to type, `[links](/help)` to pages of the app, and `**bold**` for the
exact name of a control. Say only what the app does today.

`client/src/lib/help-articles.test.ts` runs in `npm run test:client`. It fails
on a missing or unknown field, a link to a page that does not exist, a bold name
that is not in the client's code, and a key in Help's table that differs from the
shortcut the app registers. It cannot tell whether the steps are right:
`tests/e2e/help-links.spec.ts` follows "Build a small gallery" to its room.

Search runs in the page. What is typed is not sent or stored. It comes back
with the browser's Back button until the person leaves Help or reloads.
The free sample and the three-room recipe are results too.
