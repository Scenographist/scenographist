# Responding to a security incident (#580)

**Status: exercised locally with mock identities. No staging or production exercise has been run, and nothing here authorizes one.**

[`policy/security-controls.json`](../policy/security-controls.json) maps each security control to the code that enforces it, the tests that prove it and its known gaps. `scripts/ci/security-controls.test.mjs` fails if a listed file or test disappears, or if a listed test is skipped.

An outage, a stuck queue or failing payments: see [service-incidents.md](service-incidents.md).

## Who responds

The map gives every control one of four response roles. **No person is assigned to any of them yet; the owner has to name them**, with a second person for `identity` so that losing one operator does not lock everyone out.

| Role | Covers | Person | Backup |
| --- | --- | --- | --- |
| `identity` | Accounts, sessions, connector tokens, super admin grants | not assigned | not assigned |
| `media` | Uploaded files, storage, delivery | not assigned | not assigned |
| `platform` | Worker, queues, database, rate limits, telemetry | not assigned | not assigned |
| `release` | Builds, dependencies, deployment, rollback | not assigned | not assigned |

Escalation times and how long audit and deletion records are kept are also undecided. Request rollups and error samples are kept for 14 days. The admin audit trail is append-only and has no expiry.

## Someone with admin access leaves

1. Another operator revokes the grant with a reason: `POST /api/admin/grants/:userId/revoke`. The same step signs them out everywhere, disconnects their apps and closes their open scenes. The audit trail records who, when, why and the correlation id.
2. Remove their Cloudflare and GitHub access in those services. The app cannot do this.
3. **This is not a ban.** The account stays and they can sign in again as an ordinary user. Suspending or deleting an account is [not built](super-admin.md#ended-suspended-deleted).
4. Someone who never had admin access: use `POST /api/admin/users/:userId/end-access` instead.

## An operator loses their account

A second operator is unaffected and can revoke the lost grant. The last usable grant cannot be revoked. If no usable operator remains, follow [the recovery procedure](super-admin.md#recovery-if-no-usable-admin-remains).

## A connector grant expires or leaks

An expired token is refused and the refusal is recorded. Revoking the connection in Connect ends its access and refresh tokens at once. Using an already-used refresh token revokes the whole grant.

## A secret of the app leaks

1. Find its row in [the list of secrets](outside-parties.md#secrets) and follow "If it leaked". Do not paste the value anywhere, this file and tickets included.
2. Replace the value with `wrangler secret put NAME`, then check that the feature works again.
3. Revoke the old value where it was issued, unless the row says to do that first.
4. Look at the issuer's own log for use you do not recognise, from the time it may have leaked.
5. Record the name, the times and what was found. Never the value.

These steps have not been rehearsed.

## Monitoring goes quiet

The operations overview says `degraded` with no figures when collection has stopped, never zero. Treat that as unknown, not healthy.

## A release has to be rolled back

`scripts/deployment/receipt.ts` compares the two releases first. Rolling back across a database or Durable Object migration is refused and the migration is named. See [deployment.md](deployment.md).

## What was exercised

| Case | Expected | Observed | Evidence |
| --- | --- | --- | --- |
| Offboarding, two open admin sessions | Both refused after revocation; audit entry without personal data | As expected | `worker/test/containment-exercise.test.ts` |
| Offboarding, ordinary account, token and open scene | All stopped; the account stays | As expected | same file and `worker/test/end-operator-access.test.ts` |
| Loss of one operator | Second operator works; last grant protected | As expected | same file |
| Expired connector grant | Refused and audited | As expected | `worker/test/mcp-oauth.test.ts` |
| Stale telemetry | Reads degraded, not zero | As expected | `worker/test/admin.test.ts` |
| Rollback across a migration | Refused, migration named | As expected | `scripts/deployment/receipt.test.ts` |
| Restore without reviving old access | Old editors, messages and attempts refused | As expected | `worker/test/restore-rehearsal.test.ts` |
| Pause new work at a policy revision | New work held, older work delivered | As expected for a pause by an operator (#1329). A pause tied to a policy revision does not exist (#130) | `worker/test/service-switches.test.ts` |
| Any case on staging or production | - | **Not run** | none |

Containment took 22 ms in one local run: one revocation and two refused requests against a local database. It says nothing about how long people or production would take. To measure it again:

```sh
npx vitest run worker/test/containment-exercise.test.ts --disable-console-intercept
```
