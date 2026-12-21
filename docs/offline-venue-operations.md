# Offline venue operations

The venue record is keyed to the exact master take and master digest. A smaller room or an equipment substitution is a venue override. A change to the master digest stops the preview for review. The preview returns the affected checks, missing equipment and ordered visits with stable IDs. A saved override never rewrites the master.

## Field record and local persistence

Use a private outbox on an encrypted device. Keep record IDs stable across retries. The finding carries the project, original take/revision/digest, subject, measurement and unit, assignee, due date, and exact photo identity. Enter the image byte count and SHA-256 in the input record.

```sh
node --import tsx scripts/venue/field.mts save /private/outbox finding.json photo.png
node --import tsx scripts/venue/field.mts restore inventory.json APPROVED_SHA256 /private/media
node --import tsx --test scripts/venue/field.test.mts
```

Restore is read-only. It requires the independently supplied inventory digest, rejects nonportable filenames and refuses linked files. Exit 2 reports held components. The inventory has explicit version-one migration instructions, relative files and dependency checks. Version one restore preserves the original bytes and take. A correction produces a new inventory and a new digest.

The outbox saves photo and record together before a transfer. A caller implementing the sync port must check current project access on the server for both writes, store content once in private storage, and conditionally commit the stable finding ID plus exact payload digest. A repeated commit with the same digest must acknowledge the original. A changed payload under the original ID must conflict. After a lost reply the outbox keeps the exact bytes and tries the same record again. The receiver acknowledges the payload before the outbox records it. Reconciliation against B leaves the original observation against A available for review.

## Review and custody

Professional review records retain authority, brief, original revision, evidence method, threshold and rationale. An expired or changed dependency reopens the affected review. Predictions and missing thresholds remain pending. A witnessed or measured observation has a scoped disposition. Silent, seated, quiet and assisted alternatives are explicit. Queue and engagement durations remain separate. Optional study observations require consent. These records carry no site clearance or equipment control.

Custody reconciliation uses the latest destination receipt per stable component. Planned reuse and unknown quantities remain visible outside measured totals. An offline copy can be inspected for fixity. Distribution requires current, authenticated policy attached to the selected project and inventory. An expired policy, embargo or missing approval evidence holds new distribution. Notification and unresolved custody remain visible after withdrawal.

The repository tests use synthetic records and a test sync port. The Cloudflare endpoint, Field UI, actual second-operator venue reinstall, professional sign-off and downstream notification delivery remain separate acceptance items.
