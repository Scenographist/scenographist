# Release 1: `a182cc46` to production, step by step (#1348)

**Status: prepared and rehearsed locally on 27 December 2026. Nothing has been deployed.** The
owner chose `a182cc46541ea7843041fdb375f8bb75e189850f` as the first release, with `main` second.
Every step marked **writes** needs the owner's go-ahead and a named person.

Why this commit, and the check for each waiting issue: `first-release-evidence.md` (#1483).
General rules for reading back and going back:
[deployed-release-acceptance.md](deployed-release-acceptance.md).

## What production is now

Read from Cloudflare on 27 December, without changing anything.

| Part | State |
| --- | --- |
| Worker `scenographist-production` | Last changed 8 December, 21:21 UTC |
| D1 `scenographist-production` | 13 migrations applied, `0001` to `0012` (two are numbered `0004`). About 0.5 MB |
| R2 `scenographist-production-assets` | Exists |
| Front end | Pages serves the site and passes `/api` to the Worker |
| Staging | None exists |

Not readable from here, so check them in step 1: the Worker's variables, secrets and bindings, the
queues, the Pages project and the public address.

## What the release changes

- 23 D1 migrations, `0013` to `0037`. `0014` copies `generation_jobs` to a new table. The others add
  to the schema, except `0026`, which rebuilds a table that `0025` has just made.
- The Worker, with an hourly task that clears old telemetry and repairs stuck exports.
- The front end.
- No Durable Object migration, so Cloudflare allows going back.

## Two things that would go wrong without care

1. **The deploy check refuses this set-up.** It asked for a public route on the Worker, which has
   none because Pages serves the site. Do **not** add a route for the site's address: it would take
   live traffic away from Pages. The intent file can now name the Pages project instead, and the
   check confirms that Pages serves the address and passes `/api` to this Worker. That fix is newer
   than the release, and the check on `main` cannot be used for `a182cc46`, because it requires the class
   that `v3` adds. The branch `claude/s39-1348-a182-tools` is `a182cc46` plus only this fix.
2. **A deploy replaces variables and bindings with those in the config.** The production part of
   `wrangler.toml` has no AI binding. If the live Worker has one, or variables set in the dashboard,
   they disappear unless they are in the private config first. Secrets stay. With an AI binding the
   check refuses the release (`PROVIDER_UNCONFIRMED`), because the terms of the brief breakdown model are
   not confirmed in the provider register. So if the live Worker has AI, the owner decides: confirm the
   terms first, or release without it, and the AI breakdown is then unavailable.

## Rehearsed locally

| Check | Result |
| --- | --- |
| Clean checkout of `a182cc46`: `npm ci`, build | Passed |
| Its own deployment tests | 151 passed, 5 skipped (browser cases) |
| Front end and Worker as a pair, with a browser | `hydration: passed`, contracts match |
| Production's 13 migrations plus sample data (33 rows, 26 tables), then the 23 new ones, with Wrangler | All applied in 14 s. No row lost, no broken reference |
| The same from every earlier version, with a row in every table | Passed |
| Deploy check with the fix, offline, with a stand-in account | Passed |
| `wrangler deploy --dry-run` for production | Packages. 736 KiB compressed, no `v3` |

Not rehearsed: anything on Cloudflare, real production data, queued jobs, and going back.

## Steps

### 1. Prepare (reads only)

Two checkouts side by side, and a read-only Cloudflare token in `CLOUDFLARE_API_TOKEN`:

```sh
git worktree add --detach ../release a182cc46541ea7843041fdb375f8bb75e189850f
git worktree add ../release-tools origin/claude/s39-1348-a182-tools
cd ../release && npm ci
ln -s "$PWD/node_modules" ../release-tools/node_modules
echo wrangler.local.toml >> "$(git rev-parse --git-path info/exclude)"
cp wrangler.toml wrangler.local.toml
cp deployment/intent.example.json deployment/production.local.json
```

The `exclude` line matters: a checkout with an unknown file cannot state which commit it is.

- [ ] In `wrangler.local.toml`, under `[env.production]`: the account id, the D1 id and
      `PUBLIC_ORIGIN`. Leave `routes = []` and `workers_dev = false`.
- [ ] Compare it with the live Worker's settings in the dashboard. Copy over every variable and
      binding that is missing. For AI, see the second point above. Write down the names of its secrets.
- [ ] In `deployment/production.local.json`: the same values, `"target": "production"`,
      `"newWorker": false` and `"pagesProject": "scenographist"`.
- [ ] Neither file is ever committed.

```sh
node --import tsx ../release-tools/scripts/deployment/cli.ts --target production \
  --intent deployment/production.local.json --config wrangler.local.toml --online
```

**Go on only if** it says the checks passed and the remote is verified. Any `ERROR` stops the release.

### 2. Record the way back (reads only)

- [ ] The Worker's version id: `npx wrangler deployments list --env production --config wrangler.local.toml`
- [ ] The Pages deployment that serves now.
- [ ] A D1 bookmark, with its time: `npx wrangler d1 time-travel info DB --env production --config wrangler.local.toml --json`
- [ ] A D1 export, kept encrypted and outside Git. The database does not answer while it runs.
- [ ] Jobs that are queued or running. Wait until there are none.
- [ ] With a disposable account on the live site: one scene, one take and one unsaved draft, in a tab
      that stays open.

### 3. Migrate (**writes**)

```sh
node --import tsx ../release-tools/scripts/deployment/operate.ts migrate --target production \
  --intent deployment/production.local.json --config wrangler.local.toml --online
npx wrangler d1 migrations list DB --remote --env production --config wrangler.local.toml
```

**Go on only if** nothing is pending. If one fails, stop: the earlier ones stay, and the old Worker
works with them. The same command continues after the cause is fixed. Check that the live site still
signs in and opens a scene.

### 4. Worker, then front end (**writes**)

```sh
node --import tsx ../release-tools/scripts/deployment/operate.ts deploy --target production \
  --intent deployment/production.local.json --config wrangler.local.toml --online
```

This also builds the front end. Do not build again. Check `/api/health` and that `/api/release` names
`a182cc46`, then:

```sh
cd cloudflare-pages
../node_modules/.bin/wrangler pages deploy ../dist/public --project-name scenographist --branch main --force
cd ..
```

### 5. Read back

```sh
npm run smoke:deployment -- https://HOST production --build dist/public/build.json --api-release dist/api-release.json
```

- [ ] It ends with `paired smoke passed`.
- [ ] The tab from step 2 still saves its draft, once. The scene and the take look the same.
- [ ] Sign in, upload, download and one free export work.
- [ ] The eight issue checks in `first-release-evidence.md`. Record each on its issue.
- [ ] Error rate and queue after 15 minutes, 1 hour and 24 hours.

## Going back

Go back at once if signed-out people can read projects, people cannot sign in, a scene does not open
or loses content, or the smoke still fails on a second run.

1. Pages: return to the deployment from step 2.
2. Worker: `npx wrangler rollback VERSION_ID --env production --config wrangler.local.toml`
3. Leave the migrations applied. The 8 December Worker passed its own tests on newer tables than
   these (#1483). Do not rewind the database to undo code.
4. The hourly task may stay switched on. The old Worker has no code for it, so remove it in the
   dashboard if it reports errors.

**This holds only until release 2.** Once `main` is deployed, nobody can go back past it. Let release 1
run well for at least a day first.

## Needed from the owner

1. Staging first, or straight to production. Recommended: staging first (#1350, #1317). Going back has
   never been tried on Cloudflare, and #1348 asks for that before the release. It means creating a
   database, a bucket, two queues, a Worker and a Pages project.
2. A named person with Cloudflare access for steps 1 to 5.
3. If the live Worker has an AI binding: confirm the model's terms, or release without AI.
4. A time, and who may decide to go back.
