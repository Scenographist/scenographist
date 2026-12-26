# Staging qualification

The order in which to run the outstanding staging checks, and where each procedure is.
**None has been run.** Each needs an isolated staging environment and a named person
(P1 and P4 in [platform-owner-decisions.md](platform-owner-decisions.md)). Nothing here
authorizes a deployment, a purchase or a live payment.

Rules for every run: synthetic accounts and files only; name the target and pass the
read-only preflight before the first write; keep a dated record in `docs/evidence/`
without addresses, tokens, keys or customer ids; record a failed run as failed.

| Order | Check | Procedure | Passes when | Issue |
| --- | --- | --- | --- | --- |
| 1 | The environment is separate from production | [deployment.md, preflight](deployment.md#preflight-contract) | No `CF_*`, `RESOURCE_MISSING` or `LIVE_BINDING` finding. `/api/health` names the database schema ([#1054](https://github.com/Scenographist/scenographist/pull/1054)) | #544 |
| 2 | Front end and API are one release, and roll back together | [deployment.md, rollback](deployment.md#rollback); step by step in `docs/deployed-release-acceptance.md` ([#1043](https://github.com/Scenographist/scenographist/pull/1043)) | Both report the expected build before and after | #354, #544 |
| 3 | Queue delivery, retry and dead letters | [deployment.md, queue failures](deployment.md#queue-failures-and-dlq-recovery) | A repeated delivery starts nothing new; a dead letter is found and nothing is replayed in bulk | #131 |
| 4 | Restore into an empty target | [staging-restore-handoff.md](staging-restore-handoff.md) | The known scene reopens with matching files; time and loss per store are recorded | #131 |
| 5 | Restore without bringing back deleted content or access | [project-restore-rehearsal.md](project-restore-rehearsal.md) | No problem is listed before reopening, and a named person has checked the credits. Needs P2, P5, P6 and P29 | #548 |
| 6 | Incident exercise, including a missing operator | [incident-response.md](incident-response.md) | Old access stays refused; containment time is recorded | #580 |
| 7 | Stripe test-mode webhooks | [owner-acceptance-131-132-146.md](owner-acceptance-131-132-146.md#132-test-mode-billing-replay) | The plan changes once; the resent event reads `duplicate` | #132 |
| 8 | Recovery email | [password-recovery.md](password-recovery.md#checking-real-delivery) | One real email arrives and its link works once | #844 |
| 9 | Connector session | [mcp.md](mcp.md#claude-code-client-check-142-local-2026-12-09) | Initialize, list and one scene read, then refused after revocation | #142 |
| 10 | Drive picker | [owner-acceptance-131-132-146.md](owner-acceptance-131-132-146.md#146-the-minimum-live-drive-picker-evidence) | The unselected file answers 404 | #146 |

Stop at the first failed check of 1 to 3; the later ones depend on them.
