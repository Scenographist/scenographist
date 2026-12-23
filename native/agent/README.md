# Scenographist node agent (#388 F3)

An outbound-only Linux agent for an owned workstation behind NAT or an owned
dedicated host. It enrolls once with a single-use code, then pulls work over
HTTPS, runs allowlisted recipes under time, disk and scratch limits, and
reports attempt-scoped progress and one final result.

```bash
node --import tsx native/agent/main.ts --version
node --import tsx native/agent/main.ts --config agent.json --check   # validate config
node --import tsx native/agent/main.ts --config agent.json --probe   # capability report
SCENOGRAPHIST_ENROLLMENT_CODE=… node --import tsx native/agent/main.ts --config agent.json --run
```

Tests (fixture only: a mock control plane, a synthetic child-process recipe, no GPU):

```bash
npx tsc -p tsconfig.native.json
node --import tsx --test native/agent/*.test.ts
```

## Ownership and dependencies

| Area | Owner | State here |
| --- | --- | --- |
| Enrollment, identity, revocation (F1 #376) | S06 | **Unpublished.** `protocol.ts` and the paths in `http-client.ts` are local mocks behind the `ControlPlane` interface. |
| Claims, leases, attempts, results (F2 #381) | S06 | **Unpublished.** Same interface; `testing/mock-control-plane.ts` enforces the issue's rules for tests only. |
| Immutable take inputs (A1 #374) | S05 | Not used yet; the render recipe (#391) reads it through a local adapter. |
| Agent, transport policy, execution limits, restart | S07 | This directory. |

When F1/F2 publish, `http-client.ts` changes to the published routes and
`protocol.ts` to the published types. The agent loop, executor and tests use
only the interface.

## What the agent guarantees

- **Outbound only.** No listening socket. Every request stays on the configured
  HTTPS origin; redirects off it are refused before the credential is resent.
- **Credentials.** The identity is stored mode 0600, apart from restart state.
  Logs redact it by key and by value. Input URLs with a query, fragment or
  userinfo are refused, so assignments in restart state hold no secret.
- **Recipes.** A recipe id and version map to one fixed entry point. Unregistered
  versions are refused before any input is fetched.
- **Limits.** Node limits, input totals and output limits are checked before
  scratch is allocated. Scratch is private (0700) per job and attempt. Wall-clock
  and scratch-budget limits kill the recipe's process group.
- **Inputs and outputs.** Inputs are length- and sha256-checked before the
  recipe starts. Only contract-named outputs, regular files inside the attempt's
  `out/`, are uploaded.
- **Recovery.** Progress sequence numbers increase within an attempt. Leases
  renew while work runs; a lost lease stops publication. After a restart, an
  attempt resumes only if the control plane confirms it is still current;
  otherwise its scratch is removed. A late completion cannot replace an
  accepted result.
- **Transient failures.** A dropped download restarts that input from byte 0
  with a fresh digest. Uploads are attempt-scoped and retried in place. A lost
  completion reply is retried with the same body, and the final is stored in
  restart state before it is sent. If retries run out, the completion remains
  on disk for the next start. Startup replays it before claiming work and
  clears it once the control plane acknowledges it or reports that the lease
  expired or the attempt is no longer current. If the replay is also
  unavailable, startup fails and leaves the record for another restart.
  Multipart resume for large outputs waits for F2's upload grants (#381).

- **Disposable cloud host (#415).** An optional `host` block marks a rented
  VM (`class: 'cloud-ephemeral'`): display name, region, `expiresAt`,
  `drainMs`, image revision and manifest digest. The block is closed, so an
  unknown key (for example a pasted token) is a config error. `mode` stays
  `dedicated` and the protocol is unchanged. Capabilities report the profile
  and an optional backend probe. A `readiness` option (see
  `native/cloud/image.ts`) stops a node that does not match its image from
  enrolling or claiming. The agent refuses work whose wall clock would outlive
  the VM, and stops claiming at `expiresAt − drainMs`. Expiry itself is
  scheduled provider-side, independent of the agent.

## Not shown here (pending)

- A run on an owned workstation or dedicated host, and a real NAT path.
- The real F1/F2 service. Every lifecycle result here is against the mock.
- GPU capability on real hardware: this container has no GPU, and the probe
  correctly reports `unavailable`.
- CI: these tests are not wired into `.github/workflows/ci.yml` (shared file).
  Suggested step for the CI owner: `node --import tsx --test native/agent/*.test.ts`.
