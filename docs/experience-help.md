# Experience Studio help and first success (#362, #136, #135)

Inline help for Plan, the visitor-journey rail and the AV inspector. It is
content plus one component, kept in independent files:

| File | Role |
| --- | --- |
| `client/src/components/experience/experience-help-content.ts` | Topics, synonyms, worked examples, `searchExperienceHelp`, `nextExperienceStep` |
| `client/src/components/experience/experience-help.tsx` | `ExperienceHelp`: native disclosure, search, context-aware next step, “Show control for …” buttons |
| `client/src/components/experience/experience-help-content.test.ts` | Labels exist in source; three-room plan validates; AV numbers match `inspectAv` |
| `client/src/components/experience/experience-help.test.tsx` | Mounted beside the real `BlockoutWorkspace`: focus, view-only, selection, no network, axe |
| `tests/e2e/experience-first-success.spec.ts` | Shipped walkthrough, 1440 and 320 px: free scene → saved first zone, zero credits |

Help never writes, generates or spends. Its topics render only while it is
open, so a collapsed help adds just its summary to the page and cannot be
confused with the control labels it quotes. A “Show control for <topic>” button opens the disclosure
that holds an existing control and focuses it; the designer performs the
action. When the control is absent or disabled, help says why
(“Choose a Planning preset first.”) and keeps focus on the help button.

## Mounted in Blockout

After #364 landed, `client/src/components/studio/blockout.tsx` mounts help
with the planning panel (closed, the two summaries share a row where both fit; an open one takes the full width):

```tsx
<ExperienceHelp plan={plan} zoneId={selectedJourney.zoneId} stopId={selectedJourney.stopId} avSaved={!!avOf(scene)} canEdit />
```

On a scene without a plan, help is a closed “Experience help” summary and
Blockout is otherwise unchanged. Choosing a Planning preset opens it once at the
empty-plan step, and placing zones never collapses it while it is being read.
`tests/e2e/experience-help.spec.ts` covers this in Chromium:

- keyboard-only disclosure and focus return;
- the missing-preset message without hover;
- Show buttons that focus Draw zone and the AV inspector trigger without acting;
- axe on the open panel;
- 320 × 640 and 720 × 800 with a long project name (no horizontal overflow, Plan controls still hit-testable).

### Studio layout limit (shell owner)

At 720 × 450 (200 % zoom on a 1440 × 900 screen) and 640 × 480, the
“Viewport and mode controls” region is 0 px tall: the 176 px scene dock takes
the rest, so the planning panel cannot be reached. At 720 × 540 it is 11 px.
This was measured with and without help mounted, with the same result. It is
the Studio shell layout, not an Experience file.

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
| Help beside actions | Covered: mounted under the planning panel | `experience-help.spec.ts`, `experience-help.test.tsx` |
| Searchable from Commands/Help | Scoped search ready; shell integration suggested above | `searchExperienceHelp` synonyms test |
| Plain-language labels | Covered in help text; labels checked against source | content test “names only controls … that exist” |
| Advanced options behind disclosure | Covered | “More about …” disclosures, AV advanced text |
| Keyboard, screen reader, touch without hover | Covered in Chromium; physical touch and real screen readers not run | axe (jsdom and Chromium), keyboard-only specs, focus return |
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
  design change, left to the Experience owner.
- **View-only.** Studio has no view-only role today (controls are disabled only
  while a write is pending). `canEdit={false}` hides every edit step and
  edit action and is tested; a host passes it when such a role exists.
