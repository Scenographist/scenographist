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
| Enrollment, identity, revocation (F1 #376) | S06 | `http-client.ts` speaks the `/api/fleet/v1` routes. They answer only in the test environment. |
| Claims, leases, attempts, results (F2 #381) | S06 | Same routes, checked in `fleet-service.test.ts` against the real Worker in local emulation. The other tests use `testing/mock-control-plane.ts`. |
| Immutable take inputs (A1 #374) | S05 | Not used yet; the render recipe (#391) reads it through a local adapter. |
| Agent, transport policy, execution limits, restart | S07 | This directory. |

The agent loop, executor and most tests use only the `ControlPlane` interface.
The service leases one job to a node at a time, whatever `slots` says. It
keeps the latest step of each attempt, not partial results: an interrupted recipe
starts again from its inputs.

## What the agent guarantees

- **Outbound only.** No listening socket. Every request stays on the configured
  HTTPS origin; redirects off it are refused before the credential is resent.
- **Credentials.** The identity is stored mode 0600, apart from restart state.
  Logs redact it by key and by value. Input URLs with a query, fragment or
  userinfo are refused, so assignments in restart state hold no secret. The
  agent renews the credential half way through its life, between attempts. It
  saves the new one before asking, so a lost reply does not lock the node out.
- **Recipes.** A recipe id and version map to one fixed entry point. Unregistered
  versions are refused before any input is fetched.
- **Limits.** Node limits, input totals and output limits are checked before
  scratch is allocated. Scratch is private (0700) per job and attempt. Passing a
  time, scratch, memory, process or processor limit kills the recipe's process
  group. The last four are sampled, so a recipe can pass one briefly. Set them
  under `limits.recipe`; `usage.ts` holds the defaults. With a
  `recipeCgroup` the kernel enforces them, with a limit on processors, and a
  watchdog holds the run time without the agent; see
  [Limits on a recipe](../../docs/fleet-boot-posture.md#limits-on-a-recipe).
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
  on disk and is sent again before the next claim, or at the next start. Startup
  replays it before claiming work and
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
- A deployed control plane. The real routes run only in local emulation here.
- GPU capability on real hardware: this container has no GPU, and the probe
  correctly reports `unavailable`.
