# Client source coverage (SCENO-INT-26, #606)

`coverage.mjs` measures `node --test` files. `scripts/intelligence/source-coverage.ts`
measures the client in the two places it really runs: the client Vitest suite,
and a page in Chromium. It answers which functions and statement lines were
**executed**. It does not say they are correct (claim `execution-only`).

No coverage provider is installed. The counters come from V8: a Vitest setup
file reads them inside the worker, and Playwright reads them in Chromium. The
source maps that Vite writes lead back to the source.

```bash
SHA="$(git rev-parse HEAD)"
node --import tsx scripts/intelligence/source-coverage.ts vitest --commit "$SHA" --out client.json client/src/lib/lod-core.test.ts
node --import tsx scripts/intelligence/source-coverage.ts browser --commit "$SHA" --out browser.json /dev/gallery
```

Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to use an installed Chromium. Exit
codes: 0 written; 1 written, but a run failed; 2 refused, nothing written.

## Denominators

They come from the source at the commit, not from V8, which does not report a
function it never compiled:

- **functions:** every function with a body. Two functions with the same name
  on one line are one symbol.
- **lines:** every line where a statement starts, without imports, function
  declarations, types and directives such as `"use client"`.
- **files:** every `.ts` and `.tsx` file in `client/src` and `shared` except
  tests. A file that no run loaded is listed in `notLoaded` and counts as not
  executed.

`unmapped` counts sites that the transform left no trace of. They count as not
executed. `notMeasured` is always in the report: worker tests (workerd),
branches and correctness.

## What is refused

A script made from text other than the commit's, an untracked file, a missing
source map, a test outside `client/src`, and a report whose totals, symbols or
digest disagree. A page that shows nothing, throws, or fails to load a module is
recorded as `passed: false`. In the browser only the local dev server is
reachable, and it has no API, so pages that need data show their empty state.

## Evidence (23 December 2026, main at `6a23bf2d`)

| Run | Files loaded | Functions | Statement lines |
|---|---|---|---|
| All 126 client test files, each alone, all passed | 351/436 | 4,530/7,864 (57.6%) | 12,440/20,883 (59.6%) |
| `/dev/gallery` in Chromium | 173/436 | 108/7,864 | 928/20,883 |

The full client run takes about three minutes on four cores. It is not a CI step.

The executed counts vary slightly between runs. An independent run at `1a89255b`
gave 4,532 functions and 12,447 lines. The cause is not known, so do not set an
exact threshold on them.

**Independent check.** A one-off script put an explicit counter call at the
start of every function body and before every statement, and ran the same code
without V8's counters or source maps. Two test files (209 and 6 functions) and
the browser page (108) gave exactly the same functions. Lines agreed on 952 of
953 and 928 of 928. A separate count with Babel found the same 8,360 functions,
and 20,884 lines against 20,883 here.

That check found four faults, now fixed and tested: an import that Vite adds was
read as the function it maps to, a branch without braces was read from its
indentation, `a => b => c` read the inner function, and a page was recorded as
passed before it had rendered.

## Limits

- V8 counts a statement as executed when it follows `a ?? b` in code that never
  ran. That is the one differing line (`shared/lens/games/collision.ts:80`).
- The independent check covers two test files and one page, not all 126 files.
- An unknown route shows the app's own "not found" page and counts as passed.
- The browser collector has no automated test; it was run by hand.
- Worker tests are not measured, but `vitest-mutation.ts` can test their
  [mutation sensitivity](coverage.md#vitest-suites).
- The digest shows that a report agrees with itself, not that the runs happened.

## Rollback

Delete `source-coverage.ts`, its setup, config and test files and this page. No
gate, workflow or product code uses them.
