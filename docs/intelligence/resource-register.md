# Research resource register

SCENO-INT-33 (#613). One private record for each research resource: where it came from, what a person has checked, and what it may be used for. It builds on the [research import](research-reconciliation.md). **Tested on made-up archives only. Nobody has run it on the real ones.**

## Ask for the missing archives

The import needs seven archives. This lists each one as `present`, `missing`, `unreadable` or `incomplete`, with its SHA-256 and the tables it still lacks. It reads no row.

```bash
python3 -I scripts/intelligence/research-catalogue.py --source /path/to/archives --request
```

It exits with 1 while anything is missing. The files must keep their names, `SCENO-CHATGPT2-LOCAL-INTEL-Wave01-Bundle.zip` to `Wave07`. Put them in a folder outside the repository.

`present` says that the tables are there and aren't empty or encrypted. It doesn't say that they are the original ones. The owner has to confirm the SHA-256 of each archive.

## Make the register

Import first, with `--ids 162`. Then:

```bash
node scripts/intelligence/resource-register.mjs --crosswalk /private/catalogue.json --reviews /private/reviews.json --out /private/register.json
```

Without `--reviews`, every use of every resource is denied. The register holds historical source text, so the command refuses a place inside any repository or worktree, writes a file that only you can read, and prints counts only.

| Field | What it says |
| --- | --- |
| `origin`, `provenance` | Original or later revised by its source; the archive, table, line and digest of both rows |
| `contentSha256` | The exact bytes that were reviewed. Null until then: the archives hold rows about the resources, not the resources |
| `licence` | What the source claims, kept apart from what a reviewer verified |
| `access` | `public`, `account`, `purchased`, `private`, or `unknown` |
| `duplicates` | Other IDs with the same address or the same reviewed bytes, and which one this is a copy of |
| `verification` | `unreviewed`, `reviewed`, `review-expired`, `review-withdrawn` or `review-in-the-future` |
| `testCoverage` | Evidence rows that name the resource, and the test files a reviewer linked |
| `uses` | For each use, `eligible` or `denied`, with every reason |
| `retention` | When the review ends, and what ends it earlier |

Resources that a source names without an original row are listed under `missingOriginals`. They get no record. Evidence without a settled resource is listed too.

## Reading is not using

| Use | Needs |
| --- | --- |
| `read` | A current review by someone who didn't collect it, the exact bytes, and that use granted |
| `retrieval`, `evaluation`, `repair-guidance` | The same, and a verified licence text |
| `training` | Always denied here. Only the owner can decide on it |

**Eligible is not admitted.** A signed [admission](admission.md) still decides, and `admitted` is always 0 in this file. A duplicate has to be settled first: a current review of the copy names the ID it is a copy of. When that review ends, the question is open again.

## The reviews file

```json
{ "schema": "sceno.intelligence.resource-reviews/v1", "crosswalk": "<digest of the crosswalk>", "collectedBy": "name", "reviews": [
  { "id": "SCENO-CHATGPT2-LOCAL-INTEL-001", "reviewer": "name", "reviewedAt": "2027-01-10T09:00:00.000Z", "expiresAt": "2027-07-10T09:00:00.000Z",
    "contentSha256": "<64 hex>", "licence": { "name": "CC-BY-4.0", "textSha256": "<64 hex>" }, "access": "public",
    "uses": ["read", "retrieval"], "duplicateOf": null, "tests": [], "revokedAt": null } ] }
```

A review lasts at most 366 days. To withdraw one, set `revokedAt` and make a new register.

## Limits

- Two rows count as duplicates when they share any address outside the licence columns. Different resources on one page are therefore denied until someone settles them. The same resource at two addresses is noticed only by its bytes.
- When a reviewer names a copy, the two may have different bytes, such as a web page and its PDF. Only the original can become eligible.
- The check trusts the names it is given. It can't tell whether a reviewer is really someone else.
- It doesn't open any address, so it can't notice that a source changed.
- It doesn't take a resource out of an installed generation. Withdrawing an admission does that: see [admission-recheck.md](admission-recheck.md).
- Rollback: revert the PR. Nothing else imports the module.
