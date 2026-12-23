# ChatGPT browser prompts: Scenographist dashboard settings

> **Status, 23 December 2026:** prompt 3 is done, so skip it. Nothing else here was checked again after 20 December.

These come from what `main` (6f24268) said on 20 December was still pending and can only be done in a web dashboard. Each section is one prompt to paste into ChatGPT (agent or browser mode), and they're ordered from safe to consequential.

- **Prompts 1–2 only read.** Start with these.
- **Prompts 3–7 change settings.** Run each only after you've made the decision it names. Some of them cost money or touch production.
- **The last section lists things the repo says must not be done yet.** There are no prompts for those.

Paste the **common rules** block at the top of every prompt.

---

## Common rules (prepend to every prompt)

```text
Rules for this task:
- You are working in my own browser session, on my accounts. Do only what this prompt lists. If a page asks for anything else (upgrades, trials, new plans, payment details, "recommended" settings), stop and ask me.
- Never type, copy, reveal or read back a secret value: API keys, client secrets, tokens, webhook signing secrets, passwords. When a step needs a secret, stop, tell me which field and page, and let me enter it myself. Never paste a secret into this chat.
- Before any step that creates a resource, changes a setting, costs money or affects production, show me exactly what you are about to do and wait for my "yes".
- If what you see differs from what this prompt expects (names, settings, existing resources), stop and report it instead of guessing.
- At the end, give me a report in the "Report back" format below. Names and IDs are fine to include. Secret values never are.
```

---

## 1. Cloudflare: read-only inventory (do this first)

The repo contradicts itself here. `docs/deployment.md` says the account scan found no Scenographist resources, while `docs/staging-restore-handoff.md` and `docs/recovery-drills.md` say production resources were seen. This prompt settles it without changing anything.

```text
Task: read-only audit of my Cloudflare account(s) for the app "Scenographist". Change nothing.

For each Cloudflare account I can see, list:
1. Account name and Account ID, and the plan (Free or Workers Paid).
2. Workers: every Worker whose name contains "scenographist" or "sceno". For each: name, whether workers.dev is enabled, preview URLs on or off, routes and custom domains, bindings (names and types only), and the NAMES of its secrets and variables (never values).
3. D1: databases named scenographist, scenographist-preview, scenographist-production, sceno-intel-metadata or sceno-intel-keys. Give name, ID and region/jurisdiction.
4. R2: buckets named scenographist-assets, scenographist-preview-assets, scenographist-production-assets, sceno-intel-objects or sceno-intel-quarantine. Give name, location, and whether public access or an r2.dev URL is enabled.
5. Queues: any queue starting with "scenographist" or "sceno-intel", including -dlq queues. Give name, consumers, retention and current backlog or dead-letter depth.
6. Pages: a project named "scenographist". Give its domains and service bindings.
7. Zero Trust > Access: any application or policy whose name or domain mentions scenographist or sceno-intel.
8. DNS: records pointing at any of the above (zone, record name, type, proxied yes/no).
9. API tokens on My Profile > API Tokens that mention Scenographist. Give name, permissions summary and expiry only.

Report back:
- one table per resource type with the fields above;
- "none found" for each type with nothing;
- anything public (workers.dev on, r2.dev on, public bucket) flagged at the top.
```

---

## 2. GitHub: read-only export of current repository settings

```text
Task: read-only review of the GitHub repository Scenographist/scenographist settings. Change nothing.

Report:
1. Settings > Rules > Rulesets: every ruleset. Give name, enforcement status, target branches, rules, required status checks (exact check names and the source app), and bypass list.
2. Settings > Branches: any classic branch protection rule on main, with the same details.
3. Settings > Actions > General: allowed actions policy; whether "Require actions to be pinned to a full-length commit SHA" is on; default workflow permissions; whether Actions can create or approve pull requests; fork pull request workflow settings.
4. Settings > Code security: dependency graph, Dependabot alerts, Dependabot security updates, Dependabot version updates, code scanning and secret scanning, each on or off.
5. Settings > Environments: names and protection rules (expected: none).
6. Settings > Secrets and variables > Actions: the NAMES of repository secrets and variables only (expected: none).
7. Settings > General > Pull Requests: the merge methods allowed, and whether a merge queue is on.

Report back: a short list per numbered item, with exact names. Note anything that differs from "expected".
```

---

## 3. GitHub: protect `main` (done, do not run)

The ruleset "Protect main" (30242559) is active. Read through the GitHub API on 23 December 2026, it requires a pull request and the checks `ci-gate`, `design-coverage` and `experience-geometry` from GitHub Actions, and blocks deletion and force pushes. It does not require branches to be up to date before merging, which the prompt below asks for. That difference is an open owner decision. #457 stays open until the protected-merge rehearsals are verified.

The original prompt is kept for reference only. Running it would create a second ruleset.

```text
Task: create a GitHub repository ruleset on Scenographist/scenographist. Do the rehearsal first, then wait for my yes before the real one.

Step A, rehearsal:
1. Settings > Rules > Rulesets > New branch ruleset.
2. Name: "main-protection-rehearsal". Enforcement: Active. Target: include branch pattern "ruleset-rehearsal" (only that branch).
3. Rules:
   - Require a pull request before merging (no extra approvals unless I say otherwise).
   - Require status checks to pass. Turn on "Require branches to be up to date before merging". Add exactly these checks, each with source "GitHub Actions": ci-gate, design-coverage, experience-geometry.
   - Block force pushes. Restrict deletions.
4. Bypass list: empty. Do not add anyone.
5. Show me the summary page before saving, and wait for my yes.

Step B, real ruleset. Only after I say the rehearsal behaved as expected:
- Same settings, name "main-protection", target the default branch (main) only.
- Do NOT add Draw input, Experience Studio or Review walkthrough as required checks; they stay advisory.
- Do NOT add dependency-review unless I say so in this chat.
- Do NOT enable a merge queue.

Report back: the ruleset names, IDs, targets, the exact required check names and sources, and bypass list (should be empty).
```

**Optional, only if you decide yes:** add `dependency-review` as a required check (`docs/ci.md:313`). It needs the dependency graph on (prompt 4).

---

## 4. GitHub: Actions pinning and code security

```text
Task: change two settings groups on Scenographist/scenographist. Show me each change and wait for my yes before saving.

1. Settings > Actions > General: turn ON "Require actions to be pinned to a full-length commit SHA". Change nothing else on that page.
2. Settings > Code security: turn ON the Dependency graph. Turn ON Dependabot version updates if it is a separate toggle (the repo already has .github/dependabot.yml). Leave everything else as it is, and tell me what each other toggle is currently set to.

Report back: each setting's before and after state.
```

---

## 5. Google Cloud: project for Drive import and sign-in

From `docs/drive-import.md` (lines ~57–64, 114) and `docs/owner-acceptance-131-132-146.md`. **Keep `DRIVE_IMPORT_ENABLED=false`** until a live Picker run passes. The Worker secret names for the Picker key and app ID aren't defined in the repo yet, so this prompt only creates the Google side.

```text
Task: set up a Google Cloud project for the Scenographist web app's Google sign-in and Drive Picker. Ask me before each create step, and before any step that mentions billing.

1. Google Cloud Console: create (or pick, if I say so) a project. Ask me for the project name. Do not attach a billing account unless I explicitly say to.
2. APIs & Services > Library: enable "Google Picker API" and "Google Drive API".
3. APIs & Services > OAuth consent screen: user type as I tell you (ask me). App name "Scenographist". Scopes: openid, email, profile, and https://www.googleapis.com/auth/drive.file only. No other scopes. If Google asks for verification, stop and tell me what it wants.
4. APIs & Services > Credentials > Create OAuth client ID, type "Web application":
   - Authorized JavaScript origins: ask me for the app origin(s).
   - Authorized redirect URI: https://<origin>/api/auth/google/callback, using the origin I give you.
   - When the client secret is shown, do not copy or read it. Tell me it is on screen so I can store it myself.
5. Credentials > Create API key, for the Picker: restrict it to the Google Picker API, with HTTP referrer restrictions set to the same origins. Do not read the key value back to me.
6. Note the project number (the Picker "app id").

Report back: project ID, project number, enabled APIs, consent screen status and scopes, OAuth client name and client ID (the ID is not secret), redirect URIs, API key name and restrictions. No secrets.
```

After this you set these yourself as Worker secrets on **preview** only: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and the Picker key/app ID once their secret names are defined in the repo.

---

## 6. Cloudflare: provision the main app, preview first (costs money, approval needed)

`docs/deployment.md:46` says this is an owner operation that happens only after "explicit resource/hosting authorization". `wrangler.toml` placeholders are replaced only after owner-approved creation. Run prompt 1 first, so nothing gets created twice.

```text
Task: create the PREVIEW environment resources for the Scenographist Worker in the Cloudflare account I name. Preview only: do not create or change anything named *-production, and do not touch DNS. Ask before each create step, and stop if anything with the same name already exists.

1. D1 > Create database "scenographist-preview" (location: ask me). Report its database ID.
2. R2 > Create bucket "scenographist-preview-assets", private. Keep public access and the r2.dev URL OFF. Same location/jurisdiction as I give you.
3. Queues > Create "scenographist-preview-generation" and "scenographist-preview-generation-dlq", in the same jurisdiction. If a step asks to upgrade the plan, stop and ask me.
4. Do NOT add a Workers AI binding or an AI Gateway; those are blocked until model, access and terms are approved.
5. Do NOT create routes, custom domains or DNS records, and do not enable workers.dev, unless I say so in this chat.
6. Secrets: do not create any. Tell me where Worker > Settings > Variables and Secrets is, so I can add SESSION_SECRET myself after the first deploy (it must be unique to preview).

Report back: account ID, the D1 database ID, bucket name and location, queue names and IDs, and the confirmation that no AI binding, routes, DNS or public access were created.
```

Send me the report and I'll put the IDs into `wrangler.toml` in a PR. The repo keeps deploy itself as an owner operation (`docs/deployment.md`).

**Production** uses the same steps with the `-production` names, plus the Pages project `scenographist` (`cloudflare-pages/README.md`), a custom domain, DNS and an Access policy. The repo says not to touch production DNS without explicit authorization, so I haven't written that prompt. Ask when you've decided.

---

## 7. Stripe: test mode only, preview only

From `docs/billing.md` and `docs/owner-acceptance-131-132-146.md`. Never use live keys or real payments, and never configure production.

```text
Task: set up Stripe TEST MODE for the Scenographist preview environment. Confirm the dashboard shows "Test mode" before every step; if it does not, stop.

1. Product catalog: create products/prices with lookup keys exactly "concept", "studio" and "production". Ask me for names, amounts, currency and interval.
2. Developers > Webhooks > Add endpoint: URL https://<preview origin>/api/stripe/webhook (ask me for the origin). Ask me which events to send. Do not reveal the signing secret; tell me when it is on screen.
3. If I want a restricted key instead of the test secret key, create it with at least read access to Subscriptions. Ask me for the other permissions. Do not reveal its value.

Report back: product and price IDs with their lookup keys, the webhook endpoint ID, URL and events, and the restricted key name and permissions. No secrets.
```

You then set `STRIPE_SECRET_KEY` (must start with `sk_test_`) and `STRIPE_WEBHOOK_SECRET` on the preview Worker. Migrations 0018 and 0024 have to be applied before deploy, and 0018 needs your approval.

---

## Not yet: the repo says don't do these now

- **Intelligence stack** (`sceno-intel-*` Worker, D1, R2, Queues, Access, email alerts, budget): every step in `docs/intelligence/resource-plan.json` is `not-approved`. Record approval per step in that file through a PR first. A separate Cloudflare account is preferred, and the 14-day queue retention needs Workers Paid.
- **Workers AI binding / AI Gateway**: blocked until model, access and terms are approved.
- **Production DNS, custom domains, Pages domain**: not without explicit authorization.
- **Model and GPU providers**: SAM 3D (gated Hugging Face checkpoints plus a paid RunPod endpoint), Tripo, World Labs and Meshy all need register and price approval first. Hunyuan is blocked by its licence. The native-execution decision says hosted geometry and segmentation services should not be reactivated.
- **GitHub Environments, Actions secrets, GitHub Apps**: nothing in the repo uses them; CI deliberately holds no Cloudflare credentials.
- **Collector read token** (`INTEL_COLLECTOR_GITHUB_READ_TOKEN`, fine-grained, Actions: read only): only when you approve running the collector. Create it yourself; don't have ChatGPT handle it.
