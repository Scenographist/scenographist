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
   live traffic away from Pages. The intent file can now name the Pages project instead. The
   check then confirms that the address is active on that project, that `main` is its production branch,
   that its live deployment has Functions, that these pass `/api` to this Worker, and that no Worker has
   the address as its own domain. It cannot see zone routes, so step 1 has a tick box for them. That fix is newer
   than the release, and the check on `main` cannot be used for `a182cc46`, because it requires the class
   that `v3` adds. Commit `9f0a9f4917d4cba68184ef6fd4019d92022a4e26`
   (branch `claude/s39-1348-a182-tools`) is `a182cc46` plus only this fix.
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

Not rehearsed: anything on Cloudflare, real production data, queued jobs, going back, and the old
Worker reading rows that the new one wrote. The Pages check was tested against stand-in answers only.

## Tokens

Use two tokens, limited to this one account. Nobody pastes one into a chat, a file or a command.

| For | Permissions |
| --- | --- |
| Steps 1 and 2 | Read: Workers Scripts, D1, Workers R2 Storage, Queues, Cloudflare Pages. AI Gateway if one is set |
| Steps 3 and 4, and going back | Edit: Workers Scripts, D1, Queues, Cloudflare Pages. Read: Workers R2 Storage, and AI Gateway if one is set |

Put one in the terminal with `read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN`. These lists
come from what the tools ask for and were not tried. If one is short, a check says `CF_PERMISSION`.
If a step says only `OPERATION_FAILED`, Wrangler's own log has the reason: `~/.config/.wrangler/logs/`
on Linux, `~/Library/Preferences/.wrangler/logs/` on a Mac. Do not share it unread.

## Steps

### 1. Prepare (reads only)

With the read token. Two checkouts side by side:

```sh
git worktree add --detach ../release a182cc46541ea7843041fdb375f8bb75e189850f
git fetch origin claude/s39-1348-a182-tools
git worktree add --detach ../release-tools 9f0a9f4917d4cba68184ef6fd4019d92022a4e26
cd ../release && npm ci
ln -s "$PWD/node_modules" ../release-tools/node_modules
echo wrangler.local.toml >> "$(git rev-parse --git-path info/exclude)"
cp wrangler.toml wrangler.local.toml
cp deployment/intent.example.json deployment/production.local.json
export CLOUDFLARE_ACCOUNT_ID=THE_ACCOUNT_ID
```

The `exclude` line matters: a checkout with an unknown file cannot state which commit it is. It applies
to every worktree of this clone, so it is removed in step 6. The account id is exported because the Pages
config names no account.

- [ ] In `wrangler.local.toml`, under `[env.production]`: the account id, the D1 id and
      `PUBLIC_ORIGIN`. Leave `routes = []` and `workers_dev = false`.
- [ ] Compare it with the live Worker's settings in the dashboard. Copy over every variable and
      binding that is missing. For AI, see the second point above. Write down the names of its secrets.
- [ ] In `deployment/production.local.json`: the same values, `"target": "production"`,
      `"newWorker": false` and `"pagesProject": "scenographist"`.
- [ ] The D1 id belongs to the database that the config names. The check compares both.
- [ ] In the dashboard, no Worker route of the site's zone matches this address, wildcards such as
      `*example.com/*` included.
- [ ] Neither file is ever committed.

```sh
node --import tsx ../release-tools/scripts/deployment/cli.ts --target production \
  --intent deployment/production.local.json --config wrangler.local.toml --online
```

**Go on only if** it says the checks passed and the remote is verified. Any `ERROR` stops the release.

`LIVE_ENV`, `LIVE_ORIGIN` or `LIVE_BINDING` mean that the live Worker differs from the private config. Do
not change the live Worker to make the check pass. If the config is wrong, correct it. If the live Worker
is, stop and decide first: the deploy would change it.

### 2. Record the way back (reads only)

- [ ] The Worker's version id: `npx wrangler deployments list --env production --config wrangler.local.toml`
- [ ] The Pages deployment that serves now: `npx wrangler pages deployment list --project-name scenographist --environment production --json`
- [ ] What will be applied: `npx wrangler d1 migrations list DB --remote --env production --config wrangler.local.toml`.
      It must name exactly 23 files, `0013` to `0037`, in production and on staging. Otherwise stop.
- [ ] A D1 bookmark, with its time: `npx wrangler d1 time-travel info DB --env production --config wrangler.local.toml --json`
- [ ] Jobs that are queued or running. Wait until there are none. This counts them and reads nothing else:
      `npx wrangler d1 execute DB --remote --env production --config wrangler.local.toml --command "SELECT status, COUNT(*) FROM generation_jobs GROUP BY status"`.
      The queue's own backlog is in the dashboard, under Queues.
- [ ] With a disposable account on the live site: one scene, one take and one unsaved draft, in a tab
      that stays open.

### 3. Migrate (**writes**)

Change to the second token. First a full copy of the database, in a private folder outside the checkout.
It holds people's data: keep it encrypted. The database does not answer while it runs.

```sh
npx wrangler d1 export DB --remote --env production --config wrangler.local.toml --output /PRIVATE/before-release-1.sql
```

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

This also builds the front end. Do not build again. The old front end still serves, now with the new
Worker. Look at `https://HOST/api/health` and `https://HOST/api/release`.

**Go on only if** health says `ok` and the release names `a182cc46`. Otherwise do **not** deploy Pages:
roll the Worker back (Going back, step 2) and stop. Then:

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

### 6. Close

- [ ] The second token is deleted in the dashboard. The first too, if nothing else uses it.
- [ ] `wrangler.local.toml` is removed from the `exclude` file.
- [ ] The database copy is stored encrypted, or destroyed on an agreed date.

## Going back

Go back at once if signed-out people can read projects, people cannot sign in, a scene does not open
or loses content, or the smoke still fails on a second run.

1. Pages: in the dashboard, Workers & Pages, the project, **Deployments**, the deployment from step 2,
   **Rollback to this deployment**. Wrangler has no command for it.
2. Worker: `npx wrangler rollback VERSION_ID --env production --config wrangler.local.toml`
3. Leave the migrations applied. The 8 December Worker passed its own tests on newer tables than
   these (#1483). That it can read everything the new Worker wrote is not proved, so open a scene and a
   take changed after the release. Do not rewind the database to undo code.
4. The hourly task may stay switched on. The old Worker has no code for it, so remove it in the
   dashboard if it reports errors.

**This holds only until release 2.** Once `main` is deployed, nobody can go back past it. Let release 1
run well for at least a day first.

## Staging first

A rehearsal of going back needs something to go back to. So staging starts with the 8 December version
(`4489feba`), and then gets release 1 by the steps above. All of this **writes** and creates resources,
so it needs the owner's go-ahead. Use synthetic data only: a `pages.dev` address is public.

Rehearsed locally: the check passes offline for both versions, and both package with a dry run.

First make `../release` and `../release-tools` with the commands of step 1. The staging token needs Edit on
Workers Scripts, D1, Workers R2 Storage, Queues and Cloudflare Pages, because these steps create a bucket.

1. Create a D1 database, a private R2 bucket, a queue and its dead-letter queue with exactly the names
   under `[env.preview]` in `wrangler.toml`, and an empty Pages project:
   `npx wrangler pages project create scenographist-staging --production-branch main`.
   Use the `pages.dev` address it gives; it can differ from the name.
2. Make a third checkout, of the 8 December version:

   ```sh
   git worktree add --detach ../staging-old 4489febadc783990fa0b67038d40c048bb729c26
   cd ../staging-old && npm ci
   cp wrangler.toml wrangler.local.toml
   cp deployment/intent.example.json deployment/preview.local.json
   node --import tsx ../release-tools/scripts/deployment/history.ts wrangler.local.toml
   ```

   The last command makes the list of migrations that this version lacks. Fill in the two files as in
   step 1, but under `[env.preview]`, with `"target": "preview"`, the Pages address as `PUBLIC_ORIGIN`,
   `"pagesProject": "scenographist-staging"` and `"newWorker": true`. Put
   `{"SESSION_SECRET": "a new random value"}` in `deployment/preview.secrets.json` (`chmod 600`), never
   the production value.
3. Migrate, then deploy:

   ```sh
   for operation in migrate deploy; do
     node --import tsx ../release-tools/scripts/deployment/operate.ts $operation --target preview \
       --intent deployment/preview.local.json --config wrangler.local.toml \
       --secrets-file deployment/preview.secrets.json --online || break
   done
   ```

   The first line says `first deploy`, and the check warns `PAGES_INITIAL`, because Pages has nothing to
   pass on yet. This exception exists for `preview` only.
4. Copy the Pages folder and deploy from the copy. **Never deploy a checkout's own `cloudflare-pages`
   folder to staging:** it names the production Worker.

   ```sh
   cp -r cloudflare-pages ../staging-pages
   ```

   In `../staging-pages/wrangler.toml`, set `name = "scenographist-staging"`,
   `service = "scenographist-preview"` and `pages_build_output_dir = "../staging-old/dist/public"`. Then:

   ```sh
   (cd ../staging-pages && ../staging-old/node_modules/.bin/wrangler pages deploy ../staging-old/dist/public \
     --project-name scenographist-staging --branch main --force)
   ```
5. Take `newWorker` out and run the check again. It must pass without `PAGES_INITIAL`. Then make a scene
   and a take.
6. In `../release`, do steps 1 to 5 above with these changes everywhere:

   | Instead of | Use |
   | --- | --- |
   | `--env production`, `[env.production]` | `--env preview`, `[env.preview]` |
   | `--target production` | `--target preview` |
   | `deployment/production.local.json` | `deployment/preview.local.json` |
   | `--project-name scenographist` | `--project-name scenographist-staging` |
   | `"target": "production"`, `"pagesProject": "scenographist"` in the intent file | `"target": "preview"`, `"pagesProject": "scenographist-staging"` |
   | `/PRIVATE/before-release-1.sql` | `/PRIVATE/staging-before-release-1.sql` |

   The commands under "Going back" change in the same way.

   `"newWorker"` is `false`. The smoke command keeps the word `production`: staging runs in that mode too.
   Instead of the three `cloudflare-pages` lines of step 4, set `pages_build_output_dir` in
   `../staging-pages/wrangler.toml` to `"../release/dist/public"` and run:

   ```sh
   (cd ../staging-pages && ../release/node_modules/.bin/wrangler pages deploy ../release/dist/public \
     --project-name scenographist-staging --branch main --force)
   ```
7. Go back, look at the scene and the take, and release again. Record each result on #1348.

- [ ] `deployment/preview.secrets.json` is deleted.
- [ ] The staging token is deleted.
- [ ] `../staging-pages` is deleted, and `../staging-old` with `git worktree remove --force ../staging-old`
      (its private files go with it).
- [ ] Production next: keep the `exclude` line for it. Otherwise remove `wrangler.local.toml` from the
      `exclude` file.

## Needed from the owner

1. Staging first, or straight to production. Recommended: staging first (#1350, #1317). Going back has
   never been tried on Cloudflare, and #1348 asks for that before the release. It means creating a
   database, a bucket, two queues, a Worker and a Pages project.
2. A named person with Cloudflare access for steps 1 to 5.
3. If the live Worker has an AI binding: confirm the model's terms, or release without AI.
4. A time, and who may decide to go back.
