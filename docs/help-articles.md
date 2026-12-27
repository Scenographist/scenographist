# Help articles

Help shows Markdown files from `content/help` in two places: `/help`, for signed-in
people, and `/knowledge`, for anyone. The file name is the address:
`change-one-size.md` opens at `/help/change-one-size` and at
`/knowledge/examples/change-one-size` (its section, then its name). Signed out,
`/help` addresses lead to `/knowledge`. So do the old `/guides` addresses, by
`client/public/_redirects` and, for a step inside the app, `client/src/App.tsx`.

The public pages are called "Help" everywhere. "Knowledge" is the name of the
private project library, which has other addresses; no code reads both.

Each file starts with fields between `---` lines.

| Field | Meaning |
| --- | --- |
| `title` | The article's name |
| `section` | `examples` (the cards), `exhibition` (the three-room guide) or `limits` ("What does not work yet") |
| `order` | Its place in the section |
| `audience` | Who it is for |
| `useCase` | What a person gets from it, in one line |
| `version` | The Scenographist version it was checked with |
| `updated` | The day it was last changed or checked, `YYYY-MM-DD` |
| `video` | Optional: a video id. Nothing shows it yet |
| `capability` | Optional: the id, from `docs/capabilities.md`, of what the article is about. While it is off, the article is not public |
| `workflow` | Optional: a card from `shared/creative-workflows.ts` |

The text can use `## ` headings, `- ` and `1. ` lists, paragraphs, `` `code` ``
for words to type, `[links](/help)` to pages of the app, and `**bold**` for the
exact name of a control. Say only what the app does today.

`client/src/lib/help-articles.test.ts` runs in `npm run test:client`. It fails
on a missing or unknown field, a link to a page that does not exist, a bold name
that is not in the client's code, and a key in Help's table that differs from the
shortcut the app registers. It cannot tell whether the steps are right:
`tests/e2e/help-links.spec.ts` follows "Build a small gallery" to its room.

## What is public

Every file is public, except one whose `capability` is not in `LIVE_CAPABILITIES`
(`shared/help-article.ts`). The build cannot ask production what is on, so add an
id there only once the owner has switched it on in production.

`vite build` writes a page for each public article with its own title and
description (`scripts/deployment/help-pages.ts`). A production `npm run deploy`
also writes `sitemap.xml` and names it in `robots.txt`; other builds do not know
their address, so they have no sitemap.

## Search

Search is in `/help` only and runs in the page. What is typed is not sent or stored. It comes back
with the browser's Back button until the person leaves Help or reloads.
The free sample and the three-room recipe are results too.
