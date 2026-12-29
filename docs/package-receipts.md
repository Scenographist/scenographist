# Package receipts

A receipt says exactly what was handed over, to whom and for what (#559). It is issued for a finished package made from a saved take. All routes are owner only.

| Route under `/api/exports/{id}` | Result |
| --- | --- |
| `POST /receipts` with `recipient`, `purpose`, optional `receiver`, `requires` and `rights` | Reads and hashes every stored file, then writes the receipt once. The same request again returns the same receipt with `reprint: true`. |
| `GET /receipts` | Every receipt in the order issued, and the latest number. |
| `GET /receipts/{n}` | The receipt and its digest, after hashing the stored files again. `state` is `current`, `held` or `revoked`. |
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

## Checking a delivery offline

Send the receipt digest by a different route from the package. Save the `receipt` object as `receipt.json`, then:

```sh
node --import tsx script/verify-package-receipt.ts receipt.json PACKAGE_DIRECTORY TRUSTED_SHA256
```

It reads local files only and exits with an error for a missing, altered or extra file. Package dependencies such as USD layers and textures have [their own check](engine-handoff-qualification.md#offline-verification).

## Limits

- A copy already delivered cannot be recalled. Revocation shows only when the owner reads the receipt.
- A receipt covers at most 512 files and 256 MB.
- Claims are statements by the person who enters them. Scenographist does not check the reviewer's identity, and receipts are not signed.
- Media rights are only what the issuer typed. They are not read from a file, a provider or a licence, and the file inside the package does not carry them.
- A release from before rights were recorded cannot open a receipt that states them. It opens the others as before.
