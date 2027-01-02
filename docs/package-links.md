# Package links

A package link lets a recipient download one handoff package without an account (#1096).

**It is off.** Whether packages may be opened without an account is an owner decision (#1136). Set `PACKAGE_SHARING` to `on` to turn it on. With any other value no link can be made (503) and none opens (404). An owner can still list and revoke the links they have.

| Route | Who | Result |
| --- | --- | --- |
| `POST /api/exports/{id}/links` with `expiresInHours`, optional `receipt`, `recipient` and `password` | Owner | Makes a link and answers its secret once. |
| `GET /api/exports/{id}/links`, `/links/{linkId}` | Owner | The links with their download counts, and one link's downloads. |
| `DELETE /api/exports/{id}/links/{linkId}` | Owner | Revokes it. |
| `GET /api/package-links/{token}` | Recipient | The files with sizes and digests, the limits, who it is for and what for, and the receipt's digest. |
| `POST /api/package-links/{token}/unlock` with `password` | Recipient | A pass for 12 hours, sent back as `X-Package-Grant` or `?grant=`. |
| `GET /api/package-links/{token}/archive`, `/files/{path}` | Recipient | The ZIP, or one file. |

## Links to an estimate (#1097)

The client copy of a saved [estimate](project-estimates.md) has the same kind of link, on the same page and under the same setting. The routes are `/api/projects/{id}/estimates/{estimateId}/links`, as above; `recipient` is required, because no receipt names one.

- It opens the one saved version it was made for. A revised estimate needs a new link.
- The recipient sees only the lines named for the client, with their amounts and lead times, and can download them as PDF or CSV. The estimate's own name, suppliers, unit costs, notes and decisions are never sent.
- It stops while the estimate is archived or its project is deleted, and works again when that is undone.
- There is no ZIP and no check to record.

## Checks from a recipient (#1097)

With `PACKAGE_RECIPIENT_CLAIMS` also `on`, `POST /api/package-links/{token}/claims` records a check on the receipt. It is off: whether a recipient may do this, and what they must show about who they are, are owner decisions. The check is stored with `source: "recipient"` and the link it came through. Nobody checks who used the link, and the app says so. One link can record 20.

## Rules

- A link stands on a receipt that is still current. It stops when that receipt is revoked or a stored file no longer matches it.
- Its end has to be chosen each time, up to a year. There is no default: that, and whether a password should be required, are owner decisions.
- The setting, the link, the scene, the package, the receipt and every file's digest are checked again on each request. When any of them fails the answer is the same 404, whatever the reason.
- Only a hash of the secret and of the password is stored.
- The recipient is shown no project, scene or take name, and nothing about the account. The files themselves may hold such names, as they do for the owner.
- Each download is counted and kept with its time and file. No address or browser is stored. A request that only asks about a file is not counted.
- Passwords can be tried 10 times a minute from one address, and 10 times a minute on one link from all addresses together.
- A package with an open link does not expire, and deleting it needs confirmation.
- A revoked link is noted in the [withdrawal record](withdrawal-record.md) when that is on.
- A copy already downloaded cannot be recalled.
