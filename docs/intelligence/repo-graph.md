# Pinned repository graph (SCENO-INT-23, #603)

`scripts/intelligence/repo-graph.ts` indexes the repository at one exact commit. It writes a graph under the closed, versioned contract `scenographist.repo-graph/v1`.

It reads git objects only, so uncommitted or untracked files never enter a graph. It makes no network calls and needs no new dependencies: it uses the TypeScript compiler already in `node_modules`, plus `python3` for the `gpu` sources.

The [engineering evidence graph](engineering-graph.md) adds an expanded profile, traversal and a commit-pinned join with coverage and mutation evidence.

## What it records

| Field | Content |
|---|---|
| `commit`, `tree`, `roots[].tree` | The full commit id, its root tree, and the tree id of each indexed root (`client`, `worker`, `native`, `gpu`, `shared`, `migrations`). A missing root is `null`. |
| `inputs` | Blob ids of `package*.json`, `tsconfig*.json`, the vite and vitest configs, `wrangler.toml` and `.github/workflows/*`. |
| `files` | Path, blob id, size, language (`ts`, `python`, `sql`, `other`) and whether the file is a test. |
| `symbols` | Module-level declarations. TypeScript from the AST, including destructured names, namespaces and `export default` expressions. Python from `ast`, including names bound under `if`, `for`, `while`, `with`, `try` and `match`. SQL tables, indexes, triggers, views, renamed tables and added columns. [Symbol coverage](symbol-coverage.md) measures how complete this is. |
| `imports` | Local import edges. `@/`, `@shared/` and `@assets/` are resolved, and Vite `?raw` queries are stripped. `indexed: false` marks a target inside the repository but outside the six roots. |
| `packages` | Package names each file imports. |
| `routes` | Hono registrations in `worker/` (`get`, `post`, `put`, `patch`, `delete`, `all`, `route`, `on`) with a literal path. |
| `tests` | Each test file, the command that runs it, whether a workflow at that commit runs that lane (`inCi`), and every indexed file the test reaches through imports. |
| `unknowns` | Anything not indexed, with a reason (see below). |
| `digest` | The SHA-256 of the canonical JSON of everything else. |

## Commands

```bash
node --import tsx scripts/intelligence/repo-graph.ts index --commit <40-hex sha> --out graph.json
```

```bash
node --import tsx scripts/intelligence/repo-graph.ts validate graph.json
```

```bash
node --import tsx scripts/intelligence/repo-graph.ts invalidate --from graph.json --commit <40-hex sha>
```

```bash
npm run test:intelligence
```

```bash
npm run check:intelligence
```

- **`index`** refuses refs (`main`, `HEAD`), short ids, unknown ids and non-commit objects. A graph is always tied to one exact revision.
- **`invalidate`** builds the graph for the new commit and lists:
  - `changed`: files whose blob differs;
  - `affected`: the changed files plus everything that imports them, transitively, in either revision;
  - `tests`: the tests that cover an affected file.

  A changed global input, TypeScript version or size limit sets `full: true` and selects every test.

## Failure handling

A file is never guessed at. These cases go to `unknowns`:

| Reason | Case |
|---|---|
| `symlink` | Symlinks inside a root. They are not followed or indexed. |
| `submodule` | Submodule gitlinks. |
| `too-large` | Files above `limits.maxFileBytes` (1 MiB by default). They are never read. |
| `not-utf8` | Invalid UTF-8. |
| `parse-error` | TypeScript or Python syntax errors. Symbols before the error are kept. |
| `import-escapes-repo` | Imports that resolve outside the repository. |
| `unresolved-import` | Local imports with no matching file. |
| `dynamic-import` | A dynamic import or require call with no literal module specifier. |
| `no-test-lane` | Test files with no known command. |
| `python-unavailable` | Python sources when `python3` is missing. |

Errors that stop a run exit with status 2 and a coded message: `unpinned-revision`, `unknown-commit`, `not-a-commit`, `python-failed` or `invalid-graph`.

`validate` is closed. It refuses:
- unknown or missing fields, and wrong types;
- absolute paths, or paths containing `..`;
- unsorted or duplicate entries;
- references to files that aren't indexed;
- a wrong root list, contract or digest.

`invalidate` refuses either graph if it fails validation.

## Evidence at the baseline

All of this ran locally on 2026-12-19 at `9f0cde63ad632c58d2c03a0cfa8896b4de8438ce`, with TypeScript 5.9.3, Python 3.13 and Node 22.

| Measure | Result |
|---|---|
| Files | 916 |
| Symbols | 6,830 |
| Import edges | 3,494 (124 to repository files outside the roots) |
| Worker route registrations | 213 |
| Test files | 280 |
| Unknowns | 0 |
| Time | about 5 s |
| Determinism | Two runs gave byte-identical output (digest `6d7a8cf6…`) |

What the test map shows:
- Every `worker` and `client` vitest file, `native/cloud` and `gpu/sam3d` are run by CI.
- The 7 tests under `native/agent` and `native/render` match no workflow step, so they report `inCi: false`.

Invalidating from the baseline's first parent (`9575565`) to the baseline gave:
- `changed`: `client/src/pages/studio.tsx`;
- 8 affected files;
- 4 client tests selected.

The e2e spec changed in the same merge is outside the roots (see limitations).

`npm run test:intelligence` passes 8 of 8 tests. They build synthetic git repositories with fixed dates and cover:
- positive indexing;
- byte-identical repeats with the working tree tampered;
- refused revisions;
- adversarial content: path escape, symlink, submodule, a large file, non-UTF-8, syntax errors and unusual paths;
- 14 validator refusals;
- invalidation through importers, a deletion and a global input;
- tampered graphs;
- the CLI.

`npm run check:intelligence` (tsc) passes.

## Limitations

- **Syntax, not semantics.** There is no type-checker or LSP pass. Re-exports are edges, not symbol-level links, so call graphs and type references are not recorded.
- **Route paths are as written.** `app.route("/", sub)` mounts are listed, but prefixes are not composed into full URLs. Routes built from non-literal paths are not seen.
- **Test-to-command mapping is a table in the script.** It mirrors `package.json` and `ci.yml` at the baseline. `inCi` is a text match on the workflows, not proof the step passed.
- **`tests/e2e`, `tests/advisory`, `scripts` and `server` are outside the six roots.** Their changes don't select tests. Adding a root is a contract change (v2).
- **Python imports resolve relative to the importing file's directory**, which is how `gpu/sam3d` runs. Other layouts may show as packages.
- **The digest binds content, not authority.** Anyone can recompute it, so provenance and admission belong to SCENO-INT-03 (#583) and SCENO-INT-35 (#615). This contract will align with #583's schema conventions once they land.
- **Results depend on the TypeScript and Python versions**, which are recorded in `generator`. A different version invalidates everything.
- **CI runs only the fixture tests.** One `validate` step runs `npm run test:intelligence`. The repository's test-discovery gate requires every test file to be run by a workflow. CI doesn't index the baseline or publish graphs.

## Rollback

The change only adds:
- `scripts/intelligence/repo-graph.ts` and its test;
- `tsconfig.intelligence.json`;
- two `package.json` scripts;
- one `validate` step in `ci.yml`;
- this page.

Nothing in production, CI or the application imports them. To roll back, revert the commit. No data, state or deployment is involved.
