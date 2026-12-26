# API routes, their callers and tests (SCENO-INT-23, #603)

The [repository graph](repo-graph.md) lists the Worker's route registrations. `scripts/intelligence/api-map.ts` adds who names them: it reads every `/api/…` path written in `client/src` and in the client, Worker and end-to-end tests, at one exact commit, and joins them to the routes. It also reads registrations that the graph does not index: `.on(["GET", "HEAD"], path)`, `.options(path)`, and paths built in the same file from a `const` or a `for (const action of ["apply", "undo"])` loop.

```bash
node --import tsx scripts/intelligence/api-map.ts --commit "$(git rev-parse HEAD)" --out api-map.json
```

It reads Git objects only. It runs no test, makes no request and feeds no gate. The `repo-graph/v1` contract is unchanged; this report (`scenographist.api-map/v1`) cites that graph's digest.

## Report

| Field | Meaning |
|---|---|
| `routes[].tests` | test files that name the path with the route's method |
| `routes[].pathOnlyTests` | test files that name the path in a call whose method could not be read |
| `routes[].clients` | client files that name the path |
| `unnamed` | routes no test names |
| `methodUnconfirmed` | routes with `pathOnlyTests` only |
| `listedOnly` | routes whose method tests state only as text such as `"POST /api/a"`: a list of routes, or a mock's reply table |
| `catchAll` | written paths that only the `/api/*` handler takes |
| `unmatched` | written paths that no route takes |

A method counts only when the code states it: `apiRequest("POST", …)`, `json("POST")`, `{ method: "POST" }`, a table row `["DELETE", "/api/…"]`, one text `"DELETE /api/…"`, or a fetch-style call with no method, which is a GET. A React Query key such as `["/api/scenes", id]` is joined with `/` and counted as a GET, as the client's shared fetcher does.

A path goes to the closest route: `/api/scenes/price` to the literal route, `/api/scenes/${id}` to the parameter route, and a wildcard only when nothing else fits.

## Reading it

**Naming is not testing.** A test that mocks a route names it too. And `unnamed` does not mean untested: a path taken from a response or built by a longer helper is not seen. `access-matrix.test.ts` must list every route, so `unnamed` should be empty here; `listedOnly` is the list to look through. It means "not visible in the source as a request", not "not tested". A test that loops over a list, as that one does, requests routes this report cannot see it request.

`catchAll` and `unmatched` are where a client or test may call something that is not there. Most entries are harmless: cache-key and URL prefixes (`/api/scenes`), regular expressions, small apps built inside a test, and deliberate wrong paths.

## Evidence

At `e4890b82347f046ecf406f11844195acbc7a604a`: 210 routes and 3,800 references, of which 3,655 matched a route and 145 only the catch-all. Without the catch-all itself, the 209 routes are exactly the `/api` routes in `access-matrix.test.ts`, which the Worker suite checks against the running app. The map covers `/api` only: the three `/.well-known/` routes in that test are left out on purpose.

`unnamed` and `methodUnconfirmed` are empty. `listedOnly` has 24 routes. Two of them appear nowhere else in any test: `GET /api/auth/twitter/callback` and `PUT /api/host-files/:token/:name`. The other 22 have tests that write the path in a call whose method could not be read, though for `GET /api/scenes/:id/materials` that is one path with a computed last part.

An earlier version missed 6 routes and listed 12 as `unnamed` that a test does name. Session 08's review of [PR #806](https://github.com/Scenographist/scenographist/pull/806) found both.

`npm run test:intelligence` runs its 11 tests on a synthetic repository.

## Limits and rollback

Python, shell and native callers are not read. Route order is not modelled beyond a literal path winning over a parameter. To roll back, revert the commit; nothing imports the module.
