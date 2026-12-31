# Fleet registry fixture

The registry exercises enrollment and heartbeats in a Worker whose environment is `test`. App environments return 404 from the node endpoints. There is no admin issuance endpoint. Local test setup creates pools and inserts hashes of synthetic, high-entropy enrollment codes. A unique enrollment reference and a single INSERT from a matching unexpired grant arbitrate consumption. Use the repository's D1 migration history checks before landing. [D1 binding and transactions](https://developers.cloudflare.com/d1/worker-api/d1-database/)

- `POST /api/fleet/v1/enroll` accepts code, environment, pool, name, agent build and the digest of the installed worker bundle, which must be approved. It returns opaque node credentials once.
- `POST /api/fleet/v1/rotate` replaces the current node credential. Credential version and digest fence other mutations.
- `POST /api/fleet/v1/heartbeat` takes an increasing sequence and slots with device ID, device class (`cpu`, `gpu-simulated` or `gpu`), bytes and recipe/runtime digests. A stale sequence cannot age forward. A device class other than `cpu` or the one its enrolment code allowed gets 422.
- `GET /api/admin/fleet` provides bounded pool and node status to an existing Google-bound Super Admin. It does not include credentials, code hashes, hostnames or tenant identifiers.

## Registry observation

F3 and F4 can parse the registry fields with `fleetRegistrySnapshotSchema` in `shared/fleet.ts`. The v1 observation includes a server timestamp, pools, nodes and a `partial` flag. Each list returns up to 100 records, ordered by ID. The flag is set when either list has another record. The admin response also includes the fixture queue summary. [Scrubbed v1 example](evidence/fleet-registry/registry-v1.json)

- `desiredState` records the node's active, draining or revoked setting.
- `heartbeatStatus` is unreported before the first accepted heartbeat, fresh for less than 45 seconds, and stale at 45 seconds. It uses the server's receipt time.
- `credentialStatus` records whether the node credential is valid, expired or revoked. Expiry begins at the server deadline. A fresh heartbeat can coexist with an expired credential.
- `failing` is true when the node's last three attempts failed on three different jobs. It then gets no new work.
- `status` remains the compact console summary. It shows draining or revoked when that is the desired state. An active node is online while its heartbeat is fresh and its credential is valid.

The slot list reflects the last reported inventory. Read it alongside heartbeat and credential status. Claim eligibility also depends on pool dispatch, compatibility and active leases.

Run `npm run test:worker -- --maxWorkers=2 worker/test/fleet-registry.test.ts worker/test/admin.test.ts`. The acceptance fixture races two requests for one code, separates equal display names across pools, and refuses expired, cross-environment, rotated and revoked credentials. Slot reports are claims from synthetic nodes. A real node requires the boot-time posture checks and separately approved enrollment and operating policies.
