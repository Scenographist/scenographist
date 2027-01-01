# Accessibility by page

Written by `scripts/inventory/page-accessibility.mjs` from `policy/pages.json`. Edit that file, then run the script.

**Not a conformance claim.** The automated scan (axe) runs in CI at 1440 and 390 px wide on each page as
it opens. It finds only some problems, and does not cover states behind a button unless the named test opens them.
The target, an outside audit and a public statement are owner decisions (#1367).

| Page | Address | Who | Automated scan | Screen-reader pass by a person |
| --- | --- | --- | --- | --- |
| Landing | `/` | Anyone | `page-accessibility.spec.ts` | **none recorded** |
| Sign in | `/login` | Anyone | `page-accessibility.spec.ts` | **none recorded** |
| Public help | `/knowledge` | Anyone | `page-accessibility.spec.ts` | **none recorded** |
| About | `/about.html` | Anyone | `page-accessibility.spec.ts` | **none recorded** |
| Support | `/support.html` | Anyone | `page-accessibility.spec.ts` | **none recorded** |
| Terms | `/tos.html` | Anyone | `page-accessibility.spec.ts` | **none recorded** |
| Privacy | `/privacy-policy.html` | Anyone | `page-accessibility.spec.ts` | **none recorded** |
| Cookies | `/cookie-policy.html` | Anyone | `page-accessibility.spec.ts` | **none recorded** |
| Studio home | `/dashboard` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Sessions | `/sessions` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| New session | `/sessions/new` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| All projects, in the studio home | `/projects` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| New scene | `/projects/new` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Project | `/projects/:id` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Project conversations | `/projects/:id/conversations` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Project estimates | `/projects/:id/estimates` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Reference | `/projects/:id/references/:sourceId` | Signed in | `reference-source.spec.ts` | **none recorded** |
| Two statements that disagree | `/projects/:id/references/conflict/:a/:b` | Signed in | `reference-conflict.spec.ts` | **none recorded** |
| Project deliveries | `/projects/:id/deliveries` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Recently deleted | `/recently-deleted` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Render queue | `/queue` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Connect | `/apps` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Files | `/files` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Settings | `/settings` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Plans | `/settings/plans` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Help | `/help/:article?` | Signed in | `help-links.spec.ts` | **none recorded** |
| Tasks | `/tasks` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| New scene, speaking | `/voice` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| New scene, drawing | `/draw` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Studio without a scene | `/studio` | Signed in | `page-accessibility.spec.ts` | **none recorded** |
| Studio | `/studio/:id` | Signed in | `design-accessibility.spec.ts` | **none recorded** |
| Review link | `/review/:token` | Holder of a review link | `review-journey.spec.ts` | **none recorded** |
| Package link | `/package/:token` | Holder of a package link | `package-page.spec.ts` | **none recorded** |
| Operations | `/admin/*?` | Super admin | `admin-console.spec.ts` | **none recorded** |

The 3D view cannot be read by a screen reader. Studio offers the object list, the inspector and
the 2D plan instead; [studio-accessibility-validation.md](studio-accessibility-validation.md) records what was checked there.
