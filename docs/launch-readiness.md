# Launch readiness checklist (draft)

> **Draft for the owner. Nothing in this document is approved.** No line here records a
> decision, a merge, a spend, a deploy or a sign-off. Every box is unticked because nothing
> has been checked off. It carries no dates and no approvals; only the owner can add them.

This is the ordered list of what stands between today and taking paying customers. It
gathers the launch checklist and blocker map of the commercial-readiness plan into one
place, plus one line for each of the four other plans.

How to read a line:

- The number is the order. Work the groups from top to bottom.
- The square brackets hold the ids the line depends on: plan item ids (such as PRD2 or
  OD-C3), decision ids from the register in #439 (such as D17a), and issue or pull request
  numbers that already exist. Plan items that have no issue number yet will get one later;
  the plan id stays until then.
- The round brackets say who can do it: `owner`, `lawyer` or `engineer`. Where two are
  named, the first does the work and the second must approve or supply something.
  Merging a pull request is the owner's (A4 in #439), so every engineer line still ends
  with an owner merge.

`scripts/ci/launch-readiness.test.mjs` fails if a line lacks an id or a role.

Related documents, not restated here: [deployment](deployment.md),
[billing live-configuration checklist](billing-live-configuration-checklist.md),
[incident response](incident-response.md). The platform decisions and the ten staging
checks live in PR #1025 until it merges.

## Decide

- [ ] 1. Record the launch scope: manual-first, or wait for in-house generation. [D1, D16, D22, D23, OD-C2, #439] (owner)
- [ ] 2. Approve one non-production environment and a Cloudflare budget; supply the production account and a read-only token. [D17a, D17b, OD-C1, #439] (owner)
- [ ] 3. Name the selling company, engage a lawyer and engage a tax adviser. [OD-C3, OD-C12] (owner)
- [ ] 4. Set credits per plan, signup allowance, rollover, refund rule and spend ceiling. [#1130, #1129, #547] (owner)
- [ ] 5. Choose the email sender and the outbound hosts that are allowed. [#1134, D10a] (owner)
- [ ] 6. Name the people for response, privacy, security, complaints and support. [OD-C7] (owner)
- [ ] 7. Decide data location and recovery targets, the deploy approval step and outside monitoring. [OD-C4, OD-C5, OD-C6] (owner)
- [ ] 8. Decide training use, output rights, age and verification, trackers, AI marking, sanctions, support model and lapse terms. [OD-C8, OD-C9, OD-C10, OD-C11, OD-C13, OD-C14, OD-C15, OD-C16] (owner)
- [ ] 9. If generation is in launch scope: decide the GPU account, the first rental and the first generative model. [D2a, D2b, OD-C19] (owner)

## Merge

- [ ] 10. Merge the migration number register once it leaves draft, then the independent fixes and the platform decisions. [PR #1054, PR #1053, PR #1075, PR #1058, PR #1031, PR #1028, PR #1039, PR #1060, PR #907, PR #1025] (owner)
- [ ] 11. Merge the export and handoff chain in this order. [PR #894, PR #1044, PR #1049, PR #890, PR #1062] (owner)
- [ ] 12. Merge the fleet control plane together with the node fixes; the first must not be deployed alone. [PR #960, PR #977] (owner)
- [ ] 13. Merge the payments chain: refuse unpriced image requests after its security review, then settlement and Studio credits, then media release, then the two restore changes. [PR #943, PR #1042, PR #1061, PR #791, PR #939, PR #1035] (owner)
- [ ] 14. Clear the one conflict and say what keeps each draft a draft. [BLK3, PR #899] (engineer, owner)

## Build

- [ ] 15. Environments and the environment register. [PRD1, PRD2] (engineer, owner)
- [ ] 16. Release path: approval step, applied-migration check, key rotation, pause switches. [PRD3, PRD5, PRD6, PRD14] (engineer)
- [ ] 17. Safety net: backups, readiness check, outside monitoring, diagnosable errors, bill watch. [PRD7, PRD8, PRD9, PRD10, PRD13] (engineer)
- [ ] 18. Operations: service targets, severity scale and outage runbooks. [PRD11] (engineer)
- [ ] 19. Accounts and mail, then the account messages. [CUS1, CUS2, CUS3] (engineer)
- [ ] 20. Legal engineering, and AI marking if it is required. No engineering-written legal wording is published. [LEG1, LEG2, LEG3, LEG4, LEG5, LEG6, LEG7, LEG8] (engineer, lawyer)
- [ ] 21. Studio double-press fix, needed before Studio credits are switched on. [BLK2, PR #1061] (engineer)
- [ ] 22. Inventory of worlds with no stored copy, before the outside account is closed. [#1111] (engineer)

## Verify on real hardware and real payments

None of these can be shown by repository tests alone. Each needs the non-production
environment or the accounts from the Decide group.

- [ ] 23. Run the ten staging checks and the restore drills. [PR #1025, #131, #548] (engineer, owner)
- [ ] 24. Rehearse rollback, then make the first release since the 8 December build. [#544, BLK1] (engineer, owner)
- [ ] 25. Load test and day-long soak on non-production. [PRD12, #577] (engineer)
- [ ] 26. Stripe: one test-mode event sent twice, then one live payment and one refund. [#132, #1077, #1078] (owner, engineer)
- [ ] 27. One real email delivered per template. [CUS1, #844] (engineer)
- [ ] 28. Device runs and, if generation is in scope, the first GPU run. [#147, #157, #415] (engineer, owner)
- [ ] 29. Alert delivery and rollback tested. [PRD9, PRD3] (engineer)

## Legal sign-off

- [ ] 30. Terms, Privacy, Cookies, acceptable use and refund terms written by the lawyer, approved, published and versioned. [LEG1, LEG2, LEG6] (lawyer, owner)
- [ ] 31. Terms acceptance recorded at sign-up. [#1121] (engineer)
- [ ] 32. Tax collection confirmed by the tax adviser the owner engaged. [LEG7, OD-C12] (owner)
- [ ] 33. Breach-notification step and privacy contact in place. [LEG8, OD-C7] (lawyer, owner)
- [ ] 34. List of companies that handle customer data published. [LEG9, #443] (engineer, lawyer)

## Launch

- [ ] 35. Sign the go or no-go. [PRD15] (owner)
- [ ] 36. Open to a private allowlist using the feature switches. [PRD14] (owner, engineer)
- [ ] 37. Confirm the support mailbox is read and the status notice works. [CUS8, PRD8] (owner, engineer)
- [ ] 38. Open sign-up, then follow with the remaining customer, release and legal items. [CUS4, CUS5, CUS6, CUS7, CUS8, CUS9, CUS10, CUS11, PRD4, LEG9, LEG10, LEG11] (owner, engineer)

## The other plans, one line each

These are not extra launch gates. Each line is the first step of another plan's build
order that needs no spend, so the work can start beside the list above. Whether any of
it is in launch scope is line 1.

- [ ] 39. Rendering infrastructure: the no-spend start that makes the interface honest, before any GPU. [R1, R2, T1, S1, Q1, M4, PR #943, PR #960, PR #977] (engineer)
- [ ] 40. Credits and generation: record the four decisions and merge the three pull requests in order, then build the ledger core without approved prices. [OD-G2, OD-G4, OD-G6, OD-G8, PR #943, PR #1042, PR #1061, L1, L5, L6, L2, L14] (owner, engineer)
- [ ] 41. Abuse protection and plans: after the price gate merges, the items that need no decision or spend. [PR #943, PR #1021, PR #1061, #1079, SEC8, SEC15, SEC20, SEC17, APP2, APP1, OPS8] (engineer)
- [ ] 42. Sessions and commands: decide what a session is, the job boundary and the command names, then ship the items with no dependencies. [OD-X1, OD-X2, OD-X12, ISO6, ISO7, ISO5, ISO4, PR #977] (owner, engineer)

## Still open in this draft

- The allowlist stage (line 36) has no exit condition yet. The owner sets it; none is proposed here.
- Evidence links per line are missing. They can be added only as each check is run.
- The index of every open owner decision across #439, PR #1025 and #1129 to #1138 is not in this document.
- The roles in the Verify group are a reading of the plan, which does not name who runs each check. The owner should correct them.
- Plan items without an issue number (PRD, LEG, CUS, BLK and the other plans' ids) keep their plan id until issues exist.
- Line 34 and line 38 both name LEG9, as the plan does: the published list is a sign-off item, the agreement and change notices follow.
