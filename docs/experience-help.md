# Experience Studio help and first success (#362, #136, #135)

Inline help for Plan, the visitor-journey rail and the AV inspector. It is
content plus one component, kept in independent files:

| File | Role |
| --- | --- |
| `client/src/components/experience/experience-help-content.ts` | Topics, synonyms, worked examples, `searchExperienceHelp`, `nextExperienceStep` |
| `client/src/components/experience/experience-help.tsx` | `ExperienceHelp`: native disclosure, search, context-aware next step, “Show …” buttons |
| `client/src/components/experience/experience-help-content.test.ts` | Labels exist in source; three-room plan validates; AV numbers match `inspectAv` |
| `client/src/components/experience/experience-help.test.tsx` | Mounted beside the real `BlockoutWorkspace`: focus, view-only, selection, no network, axe |
| `tests/e2e/experience-first-success.spec.ts` | Shipped walkthrough, 1440 and 320 px: free scene → saved first zone, zero credits |

Help never writes, generates or spends. A “Show …” button opens the disclosure
that holds an existing control and focuses it; the designer performs the
action. When the control is absent or disabled, help says why
(“Choose a Planning preset first.”) and keeps focus on the help button.

## Not yet mounted

Every Experience mount point (`blockout.tsx`, `experience-tools.tsx`,
`journey-rail.tsx`, `av-inspector.tsx`) is changed by open PR #364, so the
component is not wired into Studio here. After #364 lands, the integration is
one import and one line in `client/src/components/studio/blockout.tsx`:

```diff
 import { JourneyRail } from '@/components/experience/journey-rail';
+import { ExperienceHelp } from '@/components/experience/experience-help';
@@
       {experience.panel}
+      <ExperienceHelp plan={plan} zoneId={selectedJourney.zoneId} stopId={selectedJourney.stopId} avSaved={!!avOf(scene)} canEdit />
       <AvInspector …
```

Behaviour with that line: on a scene without a plan, help is a closed
“Experience help” summary and Blockout is otherwise unchanged; choosing a
Planning preset opens it once at the empty-plan step; placing zones never
collapses it while it is being read.

Browser checks that wait for that line: 320 px and 200 % zoom layout of the
open panel, keyboard Tab order between help and the planning panel, and axe on
the composed page. The jsdom tests already cover names, disclosure semantics,
focus return, view-only text and zero network calls.

## Shell owner suggestion (not applied)

The sidebar links to `/help` (`client/src/components/app-sidebar.tsx`), but no
`/help` route exists, and there is no help registry. Shared shell, onboarding
routes and the command registry are out of scope for this change. If the shell
owner wants Experience topics searchable from Commands or a Help page, the
content module is the only dependency:

```ts
import { HELP_TOPICS, searchExperienceHelp } from '@/components/experience/experience-help-content';
// Help page: render searchExperienceHelp(query) grouped by topic.section.
// Command palette: one entry per topic, label `Help: ${topic.title}`, keywords topic.terms.
```

## #362 coverage

| #362 asks | Status | Evidence |
| --- | --- | --- |
| Credit-free first success | Covered | `experience-first-success.spec.ts`: only two `POST …/ops`; scene usage `credits: null` before and after; no job group |
| Help beside actions | Component ready, mount pending #364 | `experience-help.test.tsx` mounts beside Blockout |
| Searchable from Commands/Help | Scoped search ready; shell integration suggested above | `searchExperienceHelp` synonyms test |
| Plain-language labels | Covered in help text; labels checked against source | content test “names only controls … that exist” |
| Advanced options behind disclosure | Covered | “More about …” disclosures, AV advanced text |
| Keyboard, screen reader, touch without hover | Covered at component level; composed-page browser check pending mount | axe (jsdom), focus-return, keyboard-only e2e walkthrough |
| Cost display | Not in scope here: help states reading help spends nothing; no cost UI changed | — |
| User testing with five designers | Not done. No user-study results are claimed | Novice task below is for that study |

## Reproducible novice task (for an owner-run study)

Fixture: a new account, one project, one empty 20 × 20 × 8 m scene. No credits needed.

1. Open the scene in Studio. Task: “Plan a three-room visit: Entrance, Gallery, Exit, and a route through them.”
2. Expected path: Experience / Exhibition planning → Planning preset: Experience →
   Draw zone × 3 using `THREE_ROOM_EXAMPLE` corners → Draw route (−6,0) → (0,0) → (6,0), width 1.2 m.
3. Success: the rail lists 1. Entrance, 2. Gallery, 3. Exit; “Planning edit saved”; scene usage shows no credits.
4. Record: time to first saved zone, whether help was opened, which search words were typed, and any wrong control chosen.

## Findings for owners

- **Selection after placement.** A newly finished zone is listed but not
  selected (`journey-selection` still reads “Plan · select a zone or a numbered
  stop”). Help explains how to select it. Auto-selecting the new zone is a
  design change in files owned by #364 and is left to the Experience owner.
- **View-only.** Studio has no view-only role today (controls are disabled only
  while a write is pending). `canEdit={false}` hides every edit step and
  edit action and is tested; a host passes it when such a role exists.
