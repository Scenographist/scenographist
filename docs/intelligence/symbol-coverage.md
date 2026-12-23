# Symbol coverage and stale lookups (SCENO-INT-23, #603)

`scripts/intelligence/symbol-coverage.ts` answers two questions about the
[repository graph](repo-graph.md): how many of the declarations at a commit does
it list, and is a stored graph the right one to answer from?

```bash
node --import tsx scripts/intelligence/symbol-coverage.ts measure --commit "$(git rev-parse HEAD)" --out symbol-coverage.json
node --import tsx scripts/intelligence/symbol-coverage.ts find --graph graph.json --commit "$(git rev-parse HEAD)" --name stepCapsule
```

`graph.json` comes from `repo-graph.ts index`. Everything is read from Git
objects, offline. No gate uses the result.

| Exit | `measure` | `find` |
|---|---|---|
| 0 | at least 90% overall and in each language | answered (`matches` may be empty) |
| 1 | `below` or `incomplete`; the report is written | |
| 2 | refused | refused: stale, altered or unpinned |

## How it is counted

The declarations are counted again with parsers the graph does not use.

| Language | Graph | Reference |
|---|---|---|
| TypeScript, JavaScript | TypeScript compiler | `@babel/parser` |
| Python | `ast` | names stored by the module's bytecode |
| SQL | patterns | SQLite, applying the files |

- **Denominator:** every named module-level declaration in the nine engineering
  roots. A match needs the same file, name and, for TypeScript, kind and line.
- **`missing`** lists each declaration the graph lacks. **`unconfirmed`** lists
  graph symbols the reference did not see.
- **`unread`** lists files the reference could not parse. One is enough for
  `incomplete`, whatever the share.
- **`outside`** counts what the graph does not claim to list: class members,
  nested functions and `.d.ts` files.
- Python imports are import edges in the graph, not declarations.
- Names the Python compiler adds itself, such as `__annotate__` from 3.14, are not counted unless the source mentions them. Tested on Python 3.11 to 3.14. One tracked file needs 3.12 syntax, so on 3.11 this repository measures as `incomplete`.
- Columns written inside `CREATE TABLE` belong to the table. Only added columns count.

## Result

At `6a23bf2da69f6c47c258d653609350bf5d2e8c6d`, with the same reference for both:

| | Graph before | Graph now |
|---|---|---|
| TypeScript, JavaScript | 12,078 of 12,142 | 12,142 of 12,142 |
| Python | 735 of 925 (79%) | 925 of 925 |
| SQL | 169 of 231 (73%) | 231 of 231 |
| Overall | 12,982 of 13,298 (97.6%) | 13,298 of 13,298 |

The good total hid two weak languages. No trigger or view was listed, nor any
Python name bound under a compound statement. The graph now lists them.

Outside the count: 1,034 class members, 768 nested functions and 5 `.d.ts` files.

Five graph symbols are unconfirmed, all correctly: three tables that a rebuild
renames, one that a rollback creates and drops, and a trigger that
`keys-prune.sql` recreates.

## Stale lookups

`find` first checks that the graph is valid and that its commit, root tree and
every file blob are those of the commit asked about. A graph whose commit label
was edited and digest recomputed is refused too. The caller decides which commit
is current; a branch name is refused.

## Limits

- 100% here means every declaration of these forms, not every reference, call or
  type relation.
- Both sides read the same roots. Files outside them are in neither count.
- Someone who removes symbols from a graph and recomputes its digest passes the
  stale check. `measure` finds that; rebuilding the graph does too.
- The contract stays `repo-graph/v1`, with new values of `kind` (`trigger`, `view`,
  `namespace`, `default`). Rebuild stored graphs: the same commit now has another digest.
- `node:sqlite` is experimental in Node 22.

## Rollback

Revert the commit and rebuild stored graphs. Nothing in production or CI reads them.
