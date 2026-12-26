# Rechecking approvals after a key is revoked (SCENO-INT-35 #615)

Run this after a reviewer key is marked `revoked`, and after any restore of the admission store.

Offline, a revoked key withdraws its approvals at once, because every use verifies the decision again ([admission.md](admission.md)). The ingestion Worker verifies a signature only on arrival, so its `admission_rights_current` view goes on saying `granted`. Nothing reads that view yet. Whatever does must not rely on it alone.

```bash
node scripts/intelligence/admission-recheck.mjs admissions.json public-keys.json server-rows.json
```

- `admissions.json`: the reviewer's admission store. `public-keys.json`: the current registry.
- `server-rows.json` (optional): the rows of `admission_rights_current`, from `wrangler d1 execute --json` or as a plain array. Exporting them needs the owner's access.

The command only reads. It signs, revokes and sends nothing.

| Field | Meaning | What to do |
| --- | --- | --- |
| `withdrawn` | Approvals whose key is revoked or no longer registered | Stop using them. The same item can't be approved again ([why](admission.md#limitations)): produce new evidence and review that. |
| `damaged` | Records that are altered or filed under another id | Restore the store from a backup, then run this again. |
| `server` | Rights the server grants and the signed records do not. `not-in-store` means the reviewer's store has no such decision. | Do not use these admissions. |

Exit codes: 0 for nothing to do, 1 for something listed, 2 for input that cannot be read.

## Correcting the server

The Worker accepts a withdrawal signed by a key that has since been revoked, as long as an active reviewer key sends it ([ingestion.md](ingestion.md), "Signed decisions"). For each approval under `server`:

1. Call `revoke()` from `admission.mjs` with the old key and a copy of the registry from before the revocation. With the current registry it refuses the old key.
2. Send the result with an active reviewer key, then export the rows and run this again.

If the old private key has been destroyed, the row cannot be corrected this way. So for a planned rotation, withdraw or review each approval again **before** destroying the old key.

## Not covered

- The Worker does not run this itself, and nobody has tried it against a real server.
- No real reviewer key or decision exists yet. The tests use made-up ones.

To remove it, revert the commit. Nothing imports the module.
