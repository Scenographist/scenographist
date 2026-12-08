# Dependency security audit (2026-12-08, #2)

The initial `npm audit --omit=dev --json` reported 29 production-tree findings
(3 critical, 16 high, 10 moderate). Compatible lockfile updates reduced this to
10; targeted dependency updates and source compatibility changes reduced the
production-tree report to **zero**. This is a dated registry/advisory result,
not a claim that the application has no vulnerabilities.

Patched Hono, UUID, ws, Axios and transitive dependencies are locked. Drizzle ORM
and its schema bridge, Sharp, Zod and form resolvers are updated together. The
unused direct zod-validation-error dependency is removed. Zod 4 uses explicit
record keys and `.issues`; object prefaults retain nested default evaluation.
Tool outputs are checked as records after their own strict schema validation.

The legacy Express Twitter strategy is still imported by the legacy server;
it is not silently removed or changed to an older OAuth implementation. Its
xtraverse XML dependency resolves to maintained `@xmldom/xmldom` 0.9.12 through a
scoped npm alias override. The retained Express strategy adapts only error parsing to the explicit MIME
type required by the maintained XML API, caps error bodies at64KiB and handles
malformed responses. Node smoke tests exercise valid JSON/XML error parsing
through that actual consumer and reject multiple XML roots. The deployed
Worker's OAuth2/PKCE implementation remains separate.

Primary references:

- [Hono scoped-middleware advisory](https://github.com/honojs/hono/security/advisories/GHSA-4m76-xfj5-7975)
- [UUID buffer-bound advisory](https://github.com/uuidjs/uuid/security/advisories/GHSA-w5hq-g745-h8pq)
- [Zod collection resource advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
  and [official migration guide](https://zod.dev/v4/changelog)
- [xmldom security release notes](https://github.com/xmldom/xmldom/blob/master/CHANGELOG.md)

Reproduce with `npm ci`, `npm audit --omit=dev`, `npm run check`, `npm test`,
`node --import tsx --test scripts/security-smoke.test.mjs` and `npm run build`. The Worker
regression submits 100,000 invalid operations and requires a bounded 400 response
with an unchanged scene. Full existing schema, ownership, geometry and provider
regressions remain enabled. No audit exclusions or weakening of tests.
