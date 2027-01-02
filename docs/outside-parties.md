# Outside companies and secrets

Written by `scripts/inventory/outside-parties.mjs` from `policy/outside-parties.json`. Edit that file, then run the script.
It is an engineering inventory for the owner and a lawyer. It is not the published list of
#1335 and not legal text. CI fails when the code contacts a host, uses a Cloudflare resource, registers a
provider or reads a setting that is not listed. It cannot see an address that exists only in
a setting or comes back from a provider, a setting whose type is not plain text, or a
service binding such as `FILE_SCANNER`.

## Who can receive data

| Company | For | What it gets | When | Where | Agreement | Approved |
| --- | --- | --- | --- | --- | --- | --- |
| Cloudflare | Runs the app and stores everything in it | All account and project data, uploaded files, logs | Always | **not decided** | **not decided** | **not decided** |
| Stripe | Takes payments and runs the billing portal | Email address, account id, chosen plan. Card details go to Stripe directly and never to the app | Someone starts a payment or opens billing | **not decided** | **not decided** | **not decided** |
| Google sign-in | Lets people sign in with a Google account | Received: Google account id, email address, name, picture address. Sent: the sign-in request | Someone chooses Google to sign in | **not decided** | **not decided** | **not decided** |
| Google Drive | Imports files a person selects | Received: the selected files. Sent: their ids and a short-lived access token | Never yet: the import has no route and is switched off | **not decided** | **not decided** | **not decided** |
| X sign-in | Lets people sign in with an X account | Received: X account id, name, picture address. Sent: the sign-in request | Someone chooses X to sign in | **not decided** | **not decided** | **not decided** |
| Meshy | Makes 3D objects from text or an image | The prompt and, for an image request, the image | Someone starts such a job, and a key is set | **not decided** | **not decided** | **not decided** |
| Tripo | Makes 3D objects and splits them into parts | The prompt, image or model of the job | Someone starts such a job, and a key is set | **not decided** | **not decided** | **not decided** |
| World Labs | Makes 3D worlds | The prompt, any image of the job, and the name given to the world | Someone starts such a job, and a key is set | **not decided** | **not decided** | **not decided** |
| GPU host for image to layout (RunPod in the code's comments) | Runs the SAM 3D model on a rented machine | The image of the job, through signed addresses that last two hours | Never yet: refused until the owner confirms the provider and sets an endpoint | **not decided** | **not decided** | **not decided** |
| Speckle servers the owner allows | Reads a model that a person chose to import | Sent: the address of the model and the person's Speckle token, if they gave one. Received: the model | Never yet: refused until the owner turns the import on and names a server in SPECKLE_ALLOWED_HOSTS | **not decided** | **not decided** | **not decided** |
| The service that takes operator alerts (the owner chooses it) | Tells operators when a part of the service has trouble | Names of console sections, their state and counts. Never an account, a prompt or an id | Never yet: only once the owner sets an address, and then when a state changes | **not decided** | **not decided** | **not decided** |

People can also connect their own tools through [Connect](connect.md). Those read what the
person allows, and the person chooses them, so they are not in this table.

## Secrets

Names only. **No value belongs in this file or anywhere in the repository.** Still needed from the owner for
each: where the master copy is kept, who holds it, when it was last changed and how often it should be.

| Secret | For | To change it | If it leaked |
| --- | --- | --- | --- |
| `SESSION_SECRET` | Signs the pass a reviewer gets after typing a password, and file addresses for GPU jobs | Two-key window: docs/deployment.md, Rotating SESSION_SECRET | Skip the window. Reviewers type the password again; running GPU jobs are retried |
| `SESSION_SECRET_PREVIOUS` | The value before the last rotation, for 12 hours | Delete it after 12 hours | Delete it at once |
| `GOOGLE_CLIENT_SECRET` | Google sign-in | Add a second secret in Google Cloud, set it here, then delete the old one | Delete the old one first; sign-in with Google stops until the new one is set |
| `X_CLIENT_SECRET` | X sign-in | Regenerate at X and set it here; sign-in with X fails in between | Regenerate at once |
| `STRIPE_SECRET_KEY` | Payments and billing portal | Roll the key in Stripe with an overlap, set it here, then expire the old one | Expire it in Stripe at once and remove it here, which stops new payments, then set a new key and review Stripe's request log |
| `STRIPE_WEBHOOK_SECRET` | Proves that a payment message comes from Stripe | Roll it in Stripe with an overlap and set it here within that time | Roll without an overlap; Stripe sends refused messages again |
| `MESHY_API_KEY` | Meshy jobs | New key there, set it here, then delete the old one | Delete at once; running jobs can no longer be read |
| `TRIPO_API_KEY` | Tripo jobs | New key there, set it here, then delete the old one | Delete at once; running jobs can no longer be read |
| `WORLDLABS_API_KEY` | World Labs jobs | New key there, set it here, then delete the old one | Delete at once; running jobs can no longer be read |
| `SAM3D_API_KEY` | GPU host for image to layout | New key there, set it here, then delete the old one | Delete at once; running jobs can no longer be read |
| `SAM3D_ENDPOINT` | Address of that GPU host, kept private | Only when the host changes | It opens nothing without the key |
| `SUPER_ADMIN_BOOTSTRAP_SHA256` | Lets the first operator in, once | Delete it after the first grant: docs/super-admin.md | Delete it. It has no effect once a grant exists |
| `READINESS_SECRET` | Opens the deep readiness check | Set a new one here and in the probe | Set a new one. It shows states only |
| `ALERT_WEBHOOK_URL` | Address that operator alerts are sent to. Whoever has it can post there | Make a new address at that service, set it here, then delete the old one | Delete the old address first; no alert is sent until the new one is set |
| `MAINTENANCE_TOKEN_SHA256` | Digest of the token that opens the maintenance Worker during a restore | New token for every restore; delete the digest afterwards | A digest does not open anything. If the token leaked, set RESTORE_READS and RESTORE_RAISES to off |
| `EXPORT_VALIDATION_SECRET` | Lets the one registered checker record what it found in a handoff package | Set a new one here and in the checker | Set a new one. Whoever had it could record false results: compare those recorded since with the checker's own log |
| `CONNECTOR_TOKEN_KEY` | Encrypts the access tokens people give for outside servers | Set a new one. Tokens stored with the old one can no longer be read, so people enter theirs again | Set a new one, and ask people to revoke the tokens they gave: with the database, the old key reads them |

Cloudflare account tokens and the GitHub token of CI are not read by the app. They need the same record in the
owner's own register (#1316).
