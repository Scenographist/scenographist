# Fleet registry fixture

The registry exercises enrollment and heartbeats in a Worker whose environment is `test`. App environments return 404 from the node endpoints. There is no admin issuance endpoint. Local test setup creates pools and inserts hashes of synthetic, high-entropy enrollment codes. A unique enrollment reference and a single INSERT from a matching unexpired grant arbitrate consumption. Use the repository's D1 migration history checks before landing. [D1 binding and transactions](https://developers.cloudflare.com/d1/worker-api/d1-database/)

- `POST /api/fleet/v1/enroll` accepts code, environment, pool, name and agent build. It returns opaque node credentials once.
- `POST /api/fleet/v1/rotate` replaces the current node credential. Credential version and digest fence other mutations.
- `POST /api/fleet/v1/heartbeat` takes an increasing sequence and GPU slots with device ID, bytes and recipe/runtime digests. A stale sequence cannot age forward.
- `GET /api/admin/fleet` provides bounded pool and node status to an existing Google-bound Super Admin. It does not include credentials, code hashes, hostnames or tenant identifiers.

Run `npm run test:worker -- --maxWorkers=2 worker/test/fleet-registry.test.ts worker/test/admin.test.ts`. The acceptance fixture races two requests for one code, separates equal display names across pools, and refuses expired, cross-environment, rotated and revoked credentials. Slot reports are claims from synthetic nodes. A real node requires the boot-time posture checks and separately approved enrollment and operating policies.
