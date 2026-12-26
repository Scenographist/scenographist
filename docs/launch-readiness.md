# Launch readiness checklist (draft)

> **Draft for the owner. Nothing in this document is approved.** No line here records a
> decision, a merge, a spend, a deploy or a sign-off. Every box is unticked because nothing
> has been checked off. It carries no dates and no approvals; only the owner can add them.

This is the ordered list of what stands between today and taking paying customers. It
gathers the launch checklist and blocker map of the commercial-readiness plan into one
place, plus one line for each of the four other plans.

How to read a line:

- The number is the order. Work the groups from top to bottom.
- The square brackets hold the ids the line depends on: issue numbers for the planned work, decision ids from the register in #439 (such as D17a), and issue or pull request
  numbers that already exist. Plan items are written as their issue numbers; the index of those issues is #1448.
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

- [ ] 1. Record the launch scope: manual-first, or wait for in-house generation. [D1, D16, D22, D23, #1351, #439] (owner)
- [ ] 2. Approve one non-production environment and a Cloudflare budget; supply the production account and a read-only token. [D17a, D17b, #1350, #439] (owner)
- [ ] 3. Name the selling company, engage a lawyer and engage a tax adviser. [#1352, #1242] (owner)
- [ ] 4. Set credits per plan, signup allowance, rollover, refund rule and spend ceiling. [#1130, #1129, #547] (owner)
- [ ] 5. Choose the email sender and the outbound hosts that are allowed. [#1134, D10a] (owner)
- [ ] 6. Name the people for response, privacy, security, complaints and support. [#1356] (owner)
- [ ] 7. Decide data location and recovery targets, the deploy approval step and outside monitoring. [#1353, #1354, #1355] (owner)
- [ ] 8. Decide training use, output rights, age and verification, trackers, AI marking, sanctions, support model and lapse terms. [#1357, #1358, #1305, #1359, #1360, #1361, #1362, #1363] (owner)
- [ ] 9. If generation is in launch scope: decide the GPU account, the first rental and the first generative model. [D2a, D2b, #1238] (owner)

## Merge

- [ ] 10. Merge the migration number register once it leaves draft, then the independent fixes and the platform decisions. [PR #1054, PR #1053, PR #1075, PR #1058, PR #1031, PR #1028, PR #1039, PR #1060, PR #907, PR #1025] (owner)
- [ ] 11. Merge the export and handoff chain in this order. [PR #894, PR #1044, PR #1049, PR #890, PR #1062] (owner)
- [ ] 12. Merge the fleet control plane together with the node fixes; the first must not be deployed alone. [PR #960, PR #977] (owner)
- [ ] 13. Merge the payments chain: refuse unpriced image requests after its security review, then settlement and Studio credits, then media release, then the two restore changes. [PR #943, PR #1042, PR #1061, PR #791, PR #939, PR #1035] (owner)
- [ ] 14. Clear the one conflict and say what keeps each draft a draft. [#1349, PR #899] (engineer, owner)

## Build

- [ ] 15. Environments and the environment register. [#1316, #1317] (engineer, owner)
- [ ] 16. Release path: approval step, applied-migration check, key rotation, pause switches. [#1318, #1320, #1321, #1329] (engineer)
- [ ] 17. Safety net: backups, readiness check, outside monitoring, diagnosable errors, bill watch. [#1322, #1323, #1324, #1325, #1328] (engineer)
- [ ] 18. Operations: service targets, severity scale and outage runbooks. [#1326] (engineer)
- [ ] 19. Accounts and mail, then the account messages. [#1338, #1339, #1340] (engineer)
- [ ] 20. Legal engineering, and AI marking if it is required. No engineering-written legal wording is published. [#1331, #1332, #1375, #1333, #1269, #1261, #1197, #1334] (engineer, lawyer)
- [ ] 21. Studio double-press fix, needed before Studio credits are switched on. [#1196, PR #1061] (engineer)
- [ ] 22. Inventory of worlds with no stored copy, before the outside account is closed. [#1111] (engineer)

## Verify on real hardware and real payments

None of these can be shown by repository tests alone. Each needs the non-production
environment or the accounts from the Decide group.

- [ ] 23. Run the ten staging checks and the restore drills. [PR #1025, #131, #548] (engineer, owner)
- [ ] 24. Rehearse rollback, then make the first release since the 8 December build. [#544, #1348] (engineer, owner)
- [ ] 25. Load test and day-long soak on non-production. [#1327, #577] (engineer)
- [ ] 26. Stripe: one test-mode event sent twice, then one live payment and one refund. [#132, #1077, #1078] (owner, engineer)
- [ ] 27. One real email delivered per template. [#1338, #844] (engineer)
- [ ] 28. Device runs and, if generation is in scope, the first GPU run. [#147, #157, #415] (engineer, owner)
- [ ] 29. Alert delivery and rollback tested. [#1324, #1318] (engineer)

## Legal sign-off

- [ ] 30. Terms, Privacy, Cookies, acceptable use and refund terms written by the lawyer, approved, published and versioned. [#1331, #1332, #1261] (lawyer, owner)
- [ ] 31. Terms acceptance recorded at sign-up. [#1121] (engineer)
- [ ] 32. Tax collection confirmed by the tax adviser the owner engaged. [#1197, #1242] (owner)
- [ ] 33. Breach-notification step and privacy contact in place. [#1334, #1356] (lawyer, owner)
- [ ] 34. List of companies that handle customer data published. [#1335, #443] (engineer, lawyer)

## Launch

- [ ] 35. Sign the go or no-go. [#1330] (owner)
- [ ] 36. Open to a private allowlist using the feature switches. [#1329] (owner, engineer)
- [ ] 37. Confirm the support mailbox is read and the status notice works. [#1344, #1323] (owner, engineer)
- [ ] 38. Open sign-up, then follow with the remaining customer, release and legal items. [#1278, #1341, #1342, #1343, #1344, #1345, #1346, #1347, #1319, #1335, #1336, #1337] (owner, engineer)

## The other plans, one line each

These are not extra launch gates. Each line is the first step of another plan's build
order that needs no spend, so the work can start beside the list above. Whether any of
it is in launch scope is line 1.

- [ ] 39. Rendering infrastructure: the no-spend start that makes the interface honest, before any GPU. [#1143, #1144, #1214, #1147, #1158, #1221, PR #943, PR #960, PR #977] (engineer)
- [ ] 40. Credits and generation: record the four decisions and merge the three pull requests in order, then build the ledger core without approved prices. [#1239, #1241, #1243, #1245, PR #943, PR #1042, PR #1061, #1191, #1195, #1196, #1192, #1204] (owner, engineer)
- [ ] 41. Abuse protection and plans: after the price gate merges, the items that need no decision or spend. [PR #943, PR #1021, PR #1061, #1079, #1259, #1266, #1271, #1268, #1284, #1283, #1300] (engineer)
- [ ] 42. Sessions and commands: decide what a session is, the job boundary and the command names, then ship the items with no dependencies. [#1403, #1404, #1413, #1373, #1321, #1372, #1371, PR #977] (owner, engineer)

## Still open in this draft

- The allowlist stage (line 36) has no exit condition yet. The owner sets it; none is proposed here.
- Evidence links per line are missing. They can be added only as each check is run.
- The index of every open owner decision across #439, PR #1025 and #1129 to #1138 is not in this document.
- The roles in the Verify group are a reading of the plan, which does not name who runs each check. The owner should correct them.
- Plan items without an issue number (PRD, LEG, CUS, BLK and the other plans' ids) keep their plan id until issues exist.
- Line 34 and line 38 both name the same issue, as the plan does: the published list is a sign-off item, the agreement and change notices follow.
