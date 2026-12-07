# Design system

The house rules for every Scenographist screen, the token table, and where the shared pieces live. Issue #4 tracks this; the roadmap is #2.

## Status of the source design

The rules below are prompt 0 ("House rules") from #4. Token values come from the "Scenographist - Platform" canvas in Claude Design:

- **Measured.** On 2026-12-07, S01 measured computed styles from the canvas's Platform v3 page in a signed-in browser and posted them on #4: ground, panel, text, mint, primary-button radius and the hairline border. They are marked "measured" below.
- **Repository decision.** Every other value is a repository decision that has not been measured. These rows are marked so.
- **Not done yet.**
  - Claude Design's reply to prompt 0 has not been attached to #4. The "Scenographist Next Stage" project shows 0 of 19 prompts run.
  - Prompt 18 (component sheet and audit) has not been run. The gallery at `/dev/gallery` follows prompt 18's component list for the components that exist in the client.
  - Platform v3 still shows the original single-model Studio, so it has no artboards for the scene workspace or the later feature prompts.

## House rules

- **Shell.** Top bar with breadcrumb, command palette and clock; left nav; bottom status bar. Add nav items only when asked.
- **Visual language.** Near-black ground. Mint is used only for the primary action and the current selection. Hairline borders. Radii of 3 to 4 px. The serif is for display lines; the monospace is for all interface text at 11 to 12.5 px.
- **Voice.** Short technical labels, real units, no marketing copy, no emoji.
- **Content.** Real scenography, never placeholder text. The four sample scenes:
  - "Orbital Opera, main stage": stage design, 24.0 m × 18.0 m × 12.0 m
  - "Derelict freighter, level blockout": game environment
  - "Mirror pavilion": architecture concept
  - "Skyline terrace lounge": interior
- **Units.** Every length is in metres with one decimal and the unit next to the number, for example `24.0 m`. Use `formatLength` from `client/src/lib/units.ts`. Workshop drawings use `formatMillimetres` from the same file. Do not write another formatter.
- **Shortcuts.** Every new control has a keyboard shortcut and appears in the command palette. Register it with `registerShortcut` or `useShortcut` from `client/src/lib/shortcuts.ts`. Do not add a key handler, palette or overlay of your own. Registering two commands on the same key throws.
- **Four states.** Every screen has an empty, working, done and failed state.
- **Provenance.** Anything produced by a generative model carries a "visual only" tag. Anything dimension-true carries an "exact" tag. Use `ProvenanceTag` from `client/src/components/ui/provenance-tag.tsx`. That file is the only place the label strings are defined. The server derives provenance; the client only displays it. Never describe a generated mesh as to scale or fabrication-ready unless the scene placed it in a measured box.
- **Cost before spend.** Show the cost before any action that spends credits. Use `CostLine` from `client/src/components/ui/cost-line.tsx`, in its known, estimating or unavailable state. Amounts come from `worker/services/pricing.ts`; the component computes nothing.
- **Artboards.** Desktop artboards are 1440 × 900. Phone artboards are 390 × 844.

## Tokens

All colours are HSL channel triples used as `hsl(var(--token))`. The dark theme is the default.

| Token | Value (dark) | Use | Source |
| --- | --- | --- | --- |
| `--background` | `210 22% 3.5%` = `#07090b` | Ground | measured (body) |
| `--card`, `--popover`, `--sidebar` | `210 23% 5.1%` = `#0a0d10` | Panels | measured (parameters panel) |
| `--foreground` | `210 14% 91.4%` = `#e6e9ec` | Interface text | measured |
| `--border` | `210 7% 11.4%` | Hairline: `rgba(255,255,255,0.08)` over the ground, stored opaque because Tailwind's `border-border` takes an HSL triple | measured (as rgba) |
| `--primary`, `--ring` | `164.3 91.1% 64.7%` = `#53f7cc` | Mint: the primary action and the current selection | measured (Generate button) |
| `--primary-foreground` | `210 22% 3.5%` = `#07090b` | Text on mint | measured (Generate label) |
| `--accent`, `--secondary` | `210 15% 10%` | Neutral hover surface for menus and lists. It is not mint. | repository decision |
| `--muted` / `--muted-foreground` | `210 15% 8%` / `210 9% 55%` | Quiet surfaces and secondary text | repository decision |
| `--input` | `210 7% 14%` | Field borders | repository decision |
| `--destructive` | `0 72% 51%` | Errors and destructive actions | repository decision |
| Radii | `sm` 3 px; `md`, `lg` and `xl` 4 px | Button, Input, Badge and Card | measured (Generate button, 4 px) |
| Interface font | JetBrains Mono (`--font-mono`) at 12.5 px, set on `body` | All interface text | measured |
| Display font | Source Serif 4 (`--font-serif`) | Display lines, via `font-serif` | not measured |
| Interface sizes | `text-xs` 11 px, `text-sm` 12.5 px | Interface text | 12.5 px measured; 11 px from prompt 0 |
| Status dots | blockout `210 9% 55%`, draft `38 92% 55%`, final `210 14% 91.4%` | `StatusDot` | repository decision |

The light theme keeps its earlier values. It is not part of the canvas.

Inter is still loaded in `client/index.html` because older chat screens use `font-sans`. Remove it once those screens have been audited.

## Decisions taken on the open questions in #4

These are recorded so they can be reversed. They are not approved by the design owner.

1. **Theme scope.** Dark is the default (`theme-provider.tsx`) and `<html>` starts with `class="dark"`, so there is no flash of the light theme. The light theme and the System option are still available in Settings and are not part of the house rules.
2. **Colour overrides.** The colour presets and custom HSL fields were removed from Settings, and stored overrides are cleared. A user can no longer change `--primary` or `--accent`, so mint means only one thing.
3. **The "final" status dot.** Prompt 1 colours the final dot mint, but prompt 0 limits mint to the primary action and the selection. Prompt 0 wins here, and the final dot is the foreground colour. Change `status.final` in `tailwind.config.ts` if the design owner decides otherwise.
4. **Accent.** In shadcn, `--accent` is the hover surface for menus, selects and command items. It was mint, which put mint on every hover. It is now a neutral surface. Pages that used `text-accent` as a mint highlight now use `text-foreground` or `text-muted-foreground`.

## Audit of older screens (input to prompt 18)

Prompt 18 says to list the differences and not change them yet. These are the places in the merged client that still disagree with the house rules:

- **Hard-coded mint-like green** (`emerald-300/400/500`) used for things other than the primary action or the selection:
  - `takes/takes-panel.tsx` (the Approved tag)
  - `lens/film.tsx` (status line)
  - `lens/games.tsx` (budget bar)
  - `export/ExportDialog.tsx` ("Built in" status)
  - `export/live-link-tab.tsx` (connected dot)
  - `dashboard/scene-card.tsx` (current stage and approved)
  - `studio/dress.tsx` (triangle budget bar)

  The rule needs either a separate "ok" status colour or neutral styling.
- **Selection drawn with `emerald-300`** instead of `primary`: `lens/stage.tsx` (table rows) and `lens/arch.tsx` (table rows).
- **`rounded-full`** on pills and chips: for example the dashboard brief suggestions and `pages/project-detail.tsx`. The rule is radii of 3 to 4 px; status dots and avatars are the exception.
- **`font-sans` (Inter)** is still used by the older chat screens: `pages/project-detail.tsx`, `pages/voice.tsx` and `pages/draw.tsx`.
- **Shell.** There is no breadcrumb, clock or bottom status bar in `App.tsx`. The first open question in #4 (rebuild the frame or not) has no answer yet.

## Where things live

| Piece | File |
| --- | --- |
| Provenance tag | `client/src/components/ui/provenance-tag.tsx` |
| Status dot | `client/src/components/ui/status-dot.tsx` |
| Cost line | `client/src/components/ui/cost-line.tsx` |
| Shortcut registry, key formatting | `client/src/lib/shortcuts.ts` |
| Command palette and shortcuts overlay (`⌘K`, `?`) | `client/src/components/command-palette.tsx`, mounted in `client/src/App.tsx` |
| Length formatting | `client/src/lib/units.ts`, which wraps `shared/units.ts` |
| Component gallery (development builds only) | `client/src/pages/gallery.tsx` at `/dev/gallery` |

## Tests

- `npm test` runs two projects. The first is the Workers pool (`vitest.config.ts`, which includes `worker/**/*.test.ts`). The second is the client project (`vitest.client.config.ts`, jsdom with Testing Library, which includes `client/**/*.test.ts(x)`).
- Pure modules under `shared/` are tested from `worker/test/` in the Workers pool. Only tests that need a DOM go in the client project. No other issue edits the include lists.
- `client/src/components/design-system.test.tsx` covers:
  - the length formatter (`24.0 m`)
  - a command registered outside `App.tsx` appearing in both the palette and the overlay
  - the duplicate-key failure
  - the two provenance strings, and that the label is defined in one file
  - the three status dots
  - the three cost-line states
  - every gallery row in all five states
