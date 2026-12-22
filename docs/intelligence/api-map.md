# API routes, their callers and tests (SCENO-INT-23, #603)

The [repository graph](repo-graph.md) lists the Worker's route registrations. `scripts/intelligence/api-map.ts` adds who names them: it reads every `/api/…` path written in `client/src` and in the client, Worker and end-to-end tests, at one exact commit, and joins them to the routes. It also reads two kinds of registration that the graph does not index: `.on(["GET", "HEAD"], path)` and paths built from a string constant in the same file.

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
| `catchAll` | written paths that only the `/api/*` handler takes |
| `unmatched` | written paths that no route takes |

A method counts only when the code states it: `apiRequest("POST", …)`, `json("POST")`, `{ method: "POST" }`, a table row `["DELETE", "/api/…"]`, or a fetch-style call with no method, which is a GET. A React Query key such as `["/api/scenes", id]` is joined with `/` and counted as a GET, as the client's shared fetcher does.

A path goes to the closest route: `/api/scenes/price` to the literal route, `/api/scenes/${id}` to the parameter route, and a wildcard only when nothing else fits.

## Reading it

**Naming is not testing.** A test that mocks a route names it too. And `unnamed` does not mean untested: a path built by a helper (`` `${path(id)}/compiled` ``) or taken from a response is not seen. Use both lists as places to look.

`catchAll` and `unmatched` are where a client or test may call something that is not there. Most entries are harmless: cache-key and URL prefixes (`/api/scenes`), regular expressions, small apps built inside a test, and deliberate wrong paths.

## Evidence

At `b948c28b471fef461d707803ef2ed49e50c7c581`, in about 6 seconds: 200 routes (172 from the graph, 28 that it does not index) and 3,004 references, of which 2,881 matched a route, 120 only the catch-all and 3 nothing. The 3 are traversal attempts in `admin.test.ts`.

`unnamed` lists 14 routes. Searching by hand:

- 3 have no test: `GET /api/auth/twitter/callback`, `GET /api/scenes/:id/materials` and `POST /api/projects/:id/versions`. No client file names them either.
- The other 11 use a helper or a signed URL to build the path, or have tests that call the service function instead of the route. This report cannot tell which.

`npm run test:intelligence` runs its 8 tests on a synthetic repository.

## Limits and rollback

Python, shell and native callers are not read. Route order is not modelled beyond a literal path winning over a parameter. To roll back, revert the commit; nothing imports the module.
