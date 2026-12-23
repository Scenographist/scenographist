# Owner approval checklist for live intelligence commissioning

This checklist belongs to the owner. The repository plan is offline, all its
approval steps remain unapproved, and its spending ceiling remains USD 0.
Record the approver, date, scope, evidence reference and rollback decision
separately for each step. Keep identifiers, identities, tokens and raw
recovery contents in the owner's private operational records.

## Before provisioning

- [ ] Confirm the dedicated account and hostname, and compare every binding
  and resource name with the isolated resource plan and the production
  inventory. Confirm the example still has placeholders and no public route.
- [ ] Approve each named resource separately. Verify that both evidence
  buckets have private access and public endpoints disabled. Confirm that
  metadata and public keys have separate D1 databases and that the ingest
  Worker has no write path to the public-key registry.
- [ ] Confirm the processing queue and its distinct DLQ, account retention
  capability, retries, metrics-only DLQ binding and owner-approved replay
  policy. Review the agreed DLQ monitoring exemption and the pending #601
  implementation before commissioning.
- [ ] Confirm billing for Workers, D1, R2, queues, Access and alerts against the
  chosen account and plan. Approve a ceiling, alert destination and response
  procedure. The local validator checks the written plan and budget records.
  Live pricing, account limits and enforcement require separate evidence.

## Before first deployment

- [ ] Verify default-deny Access with separately scoped machine identities and
  interactive owner access. Validate the signed-request boundary, key
  rotation and revocation. Provision only the credential names and destinations
  already approved in the plan.
- [ ] Rehearse migration, rollback and restore with synthetic data in an
  isolated target. Confirm that the restore starts engaged, preserves newer
  revocations and reports missing or altered bytes independently. Identify
  an approved private location for backup copies, independent manifest
  digests and the current revocation ledger.
- [ ] Set the recovery point and recovery time objectives, backup windows,
  restore verification steps and ordering across D1 and R2. Review D1
  recovery semantics for the actual account plan. Keep the key registry
  current rather than restoring an older copy over newer key revocations.
- [ ] Decide retention periods independently for verified evidence,
  quarantine, backups and revocation records. Review legal holds and active
  references. Approve any deletion mechanism separately from the weekly
  report. Review how historical revocations would be reconciled before
  enabling evidence access.
- [ ] Confirm monitoring coverage and the single verified owner alert
  destination. Rehearse engagement, intended cron behavior while engaged,
  service interruption and recovery before approving a first deployment.
- [ ] Keep the initial switch engaged. Record an explicit owner release
  decision after the approved runtime, billing, Access and restore evidence
  are available.

This repository verifies the local rehearsal. Account bindings, public access
settings, billing controls, provider retention and live restoration are
commissioning evidence.
