# Cloudflare Pages deployment

Pages serves the Vite output at `dist/public`. Its API function forwards requests to the `scenographist-production` Worker through a service binding, retaining the browser origin for session cookies, callbacks, and live connections. The Worker runs the API, Durable Objects, and queue consumer.

Deploy the backend first using the reviewed production setup in [the deployment runbook](../docs/deployment.md). From the repository root, build the client, then deploy from this directory so Wrangler reads the Pages configuration and discovers the API function.

```sh
npm run build:client
cd cloudflare-pages
../node_modules/.bin/wrangler pages deploy ../dist/public --project-name scenographist --branch main --force
```

The pinned Wrangler release uses `--force` to target Cloudflare Pages when it defaults to Workers. The Pages project must already exist. Use the exact deployment URL from Wrangler to run the smoke test from the repository root.

```sh
npm run smoke:deployment -- https://DEPLOYMENT-HOST.pages.dev production
```

Verify the home page, session-protected API, and the About, Support, Terms, Privacy, and Cookie pages on the Pages deployment before attaching the production custom domain. The information pages preserve the published Scenographist website content as static HTML.
