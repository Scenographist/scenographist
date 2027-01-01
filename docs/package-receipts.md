# Package receipts

A receipt says exactly what was handed over, to whom and for what (#559). It is issued for a finished package made from a saved take. All routes are owner only.

| Route under `/api/exports/{id}` | Result |
| --- | --- |
| `POST /receipts` with `recipient`, `purpose`, optional `receiver`, `requires` and `rights` | Reads and hashes every stored file, then writes the receipt once. The same request again returns the same receipt with `reprint: true`. |
| `GET /receipts` | Every receipt in the order issued, and the latest number. |
| `GET /receipts/{n}` | The receipt and its digest, compared with the stored files as they are now. A file is hashed again only when it was replaced. `state` is `current`, `held` or `revoked`. |
| `POST /receipts/{n}/claims` | Records one check somebody made. |
| `POST /receipts/{n}/revoke` with `reason` | Marks it revoked. The receipt stays readable, and the first reason stands. |

In the app, the Export sheet lists a package's receipts once the package is made, and issues one, records a check and revokes one from there. A package made from the live scene has no receipt: the sheet says to choose a saved take under Export from.

## What a receipt holds

- The take: its ID, number, name, scene revision and the SHA-256 of its frozen snapshot.
- The recipient, the purpose, and the receiver build they plan to use, if known.
- The Scenographist release that wrote the files, the writer profile, and a digest of the export settings.
- Every file: path, size, SHA-256, units, fidelity, and the format version read from the file's own bytes. A file that does not state one says so.
- The limits the writers stated, saved once when the last file was written. A later release never rewords them.
- The media rights the issuer stated: words of up to 500 characters, the files they cover (every file when none are named) and the date they end. Nobody checks them. A receipt without any says so in the app.
- `receiverResult: "not run"` and `productionApproval: "not given"`. Issuing a receipt never changes either.

No receipt is issued when a file is missing, failed, a different size or no longer stored; when a file in `requires` or `rights` is not in the package; when the stated rights have ended; when the package came from the live scene; when two releases wrote parts of it; or when its limits were not saved, as in a package written before this feature. Export again in that case.

## Claims

A claim covers one aspect, such as geometry or sound, on named files in a named receiver build and environment. It states the test, the result, what was lost, who checked it, and whether the evidence is `software`, `professional review` or `physical installation`. A geometry claim says nothing about openings, materials, sound or cues.

`GET /receipts/{n}?claimsFrom={package}/{n}` judges an earlier receipt's claims against this one. A claim expires, with the reason, when one of its own files, the writer profile, the settings, the named receiver, the rights stated for one of its files or its validity date has changed. Rights that were not stated before count as changed. Other claims stay current.

Within one package, a later receipt for the same recipient and purpose that states other rights for a file also expires the earlier receipt's claims on that file. So does the day the rights end. Revoking that later receipt brings the claims back.

Every claim is something a person typed. Its `source` says who: `owner`, or `recipient`. It is never shown as a separate check.

## Lists and lookups (#1097)

- `GET /api/projects/{id}/receipts` lists who received what in a project, newest first, with each receipt's links, download counts and checks. Owner only. In the app: the project's menu, Who received what.
- `GET /api/receipt-verification?digest={sha256}` needs no account. For the digest of a receipt made here it answers whether that receipt was revoked and the SHA-256 of each file. It gives no names, dates or paths, and 404 for any other digest.

Both read rows in the database, not the packages. The files beside each package stay the record. An hourly job adds rows for receipts issued before this existed, and for any that could not be added at the time.

## Separate checks (#1099)

A separate check is a result a registered tool sent, with the tool's name and version, what it expected, what it found, and the SHA-256 of the file and of the whole package. A result stops counting when either digest changes.

| Route | Who | Result |
| --- | --- | --- |
| `POST /api/exports/{id}/validation` | Owner | Asks for a check. The checker can read the package for 24 hours. |
| `GET /api/exports/{id}/validation` | Owner | Results that still hold, and their `summary`. |
| `GET /api/exports/{id}/validation/{result}` | Owner | The report as the tool sent it. |
| `/api/validation-runner/exports/{id}`, `/files/*`, `/results` | Checker | Paths and digests, one file, and sending a result. |

- The checker sends `EXPORT_VALIDATION_SECRET` as a bearer token. While that secret is unset or shorter than 32 characters, asking for a check and every checker route answer 503.
- The server works out passed or failed from the expected and found values. The checker cannot state it.
- `summary.state` is `validated` only when every required file passed. Required files are those in `requires` on the current receipt, or every file when it names none. One failed file makes it `failed`. Some files passed is `partial`. No result is `not-yet`.
- `summary` is also `validation` in the package status and in readiness.

### The GLB checker (#1100)

`scripts/export-validation/run-glb.mjs` checks every GLB of one package with the Khronos glTF Validator and sends the results. Ask for the check in the app first, then:

```sh
EXPORT_VALIDATION_SECRET=… node scripts/export-validation/run-glb.mjs https://ADDRESS PACKAGE_ID
```

It expects no errors against the glTF 2.0 specification, and records how many it found and the validator's version. Warnings are listed in the report and do not fail a file. If a file cannot be read, or the validator stops early, it sends nothing and exits with 2, so the package stays not yet checked.

Nothing runs it on a schedule. Where it runs, and what that may cost, is an owner decision. It checks GLB files only: IFC, MVR, USD and drawings have no checker yet, so a package holding those is `partial` unless its receipt's `requires` names only the GLB files.

## Checking a delivery offline

Send the receipt digest by a different route from the package. Save the `receipt` object as `receipt.json`, then:

```sh
node --import tsx script/verify-package-receipt.ts receipt.json PACKAGE_DIRECTORY TRUSTED_SHA256
```

It reads local files only and exits with an error for a missing, altered or extra file. Package dependencies such as USD layers and textures have [their own check](engine-handoff-qualification.md#offline-verification).

## Limits

- A copy already delivered cannot be recalled. Revocation shows when the owner reads the receipt, or when somebody looks up its digest.
- A receipt covers at most 512 files and 256 MB.
- Claims are statements by the person who enters them. Scenographist does not check the reviewer's identity, and receipts are not signed.
- Media rights are only what the issuer typed. They are not read from a file, a provider or a licence, and the file inside the package does not carry them.
- A release from before rights were recorded cannot open a receipt that states them. It opens the others as before.
