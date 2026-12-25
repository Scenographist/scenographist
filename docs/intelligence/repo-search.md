# Ranked repository search (SCENO-INT-31, #611)

`scripts/intelligence/repo-search.mjs` finds the files of one exact commit that best match a question in plain words. In an [agent session](agent-session.md) it is `search_repo` with `{"question": "..."}`. It runs no model, uses no network and stores nothing.

- **What is searched:** source, test, documentation and configuration files up to 512 KB in the pinned commit. Never the workspace, so an agent can't plant its own evidence. Secrets, CI files, package manifests, links and binaries are left out, by the same list the tool broker uses.
- **How:** BM25 over words, identifier parts (`sceneRevision` also counts as `scene` and `revision`) and path words.
- **What it returns:** path, blob, best line, matched words, and the question's words that no file contains. When no file shares a word with the question, the result is empty.
- **No confidence is given.** A score only orders one result list, so it isn't returned.
- **In a session**, the hashes and the words of the question are left out of the result. Otherwise an agent could "support" any number in a claim by asking about it.

## Measured on real changes

`repo-search-eval.mjs` uses this repository's own history. Each task is a past commit: its subject line is the question, the tree before it is searched, and the files it changed are the right answers. A commit counts if it changed 1 to 5 existing files, and a repeated subject counts once.

The parameters were settled on the older 100 commits. The code was committed (`d4a0830b`) before the newer 100 were scored, once. One task in each half had no searchable file and was skipped.

| Held-out tasks, from `main` at `0c376906` | Ranked search | Counting matching words |
| --- | ---: | ---: |
| A changed file is the first result | 34 of 99 | 12 of 99 |
| A changed file is in the first 10 | **70 of 99 (71%)** | 46 of 99 (46%) |
| A changed file is in the first 50 | 84 of 99 | 70 of 99 |
| In the first 10, when the subject doesn't name the file | 46 of 67 | 34 of 67 |

The 95% lower bound for the first-10 rate is 61%. Of the tasks only one method solved, ranked search had 26 and word counting 2. On the older half the ranked result was 70 of 99.

"Counting matching words" orders files by how many of the question's words they contain. It stands for what an agent could do with exact-text search alone.

Every row is in [repo-search.held-out.json](repo-search.held-out.json). To repeat it:

```bash
node scripts/intelligence/repo-search-eval.mjs --head 0c3769060f444938eb1e9a7a3e7d8a85b444665f --split held-out
```

## What this does not show

- **It isn't evidence for a level.** L1 needs independently checked retrieval over a corpus with verified rights. This is repository code only, and the session that wrote the search also measured it.
- **A commit subject is written after the change**, by someone who knows the files. A bug report would be harder to match.
- **Only finding a changed file is scored**, not finding all of them, and not whether an agent then does the work.
- **The tasks span three days** (21 to 23 December 2026) and are not independent: many touch the same areas.
- **The held-out half has now been seen.** Changing the parameters needs newer commits for a fair score.
- Words must match. A question in other words, or another language, can miss the right file.

## Checks and removal

```bash
node --test scripts/intelligence/repo-search.test.mjs scripts/intelligence/agent-session.test.mjs
```

To remove it, revert the commit. Only `agent-session.mjs` uses it.
