# Design system

The house rules for every Scenographist screen, the token table, and where the shared pieces live. Issue #4 tracks this; the roadmap is #2.

## Status of the source design

The rules below are prompt 0 ("House rules") from #4. The tokens are meant to be read from the "Scenographist — Platform" canvas in Claude Design. **S01 subsequently read the owner-supplied canvas and recorded measured values in `docs/s01-scene-audit.md` and on #4.** The table below still records #40's repository values pending S03's reconciliation, so:

- Claude Design's reply to prompt 0 has not been attached to #4.
- The token values below are the values in the repository (`client/src/index.css`, `tailwind.config.ts`, `client/index.html`). S01 has recorded the differences against the canvas; the repository palette has not yet been reconciled to those measurements. Each row below still marks the provisional values.
- Prompt 18 (component sheet and audit) has not been run. The gallery at `/dev/gallery` follows the component list in prompt 18 for the components that exist in the client.

When someone with access to the canvas records the values, replace the "Repository value" column and remove the "not verified" notes.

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

| Token | Repository value (dark) | Use | Verified against canvas |
| --- | --- | --- | --- |
| `--background` | `220 15% 8%` | Ground | not verified |
| `--card`, `--popover` | `220 15% 11%` | Raised surfaces | not verified |
| `--border` | `220 13% 18%` | Hairline borders | not verified |
| `--primary` | `174 62% 47%` | Mint: the primary action and the current selection | not verified |
| `--ring` | `174 62% 47%` | Focus ring, which marks the current selection | not verified |
| `--accent` | `220 15% 16%` | Neutral hover surface for menus and lists. It is not mint. | n/a (repository decision) |
| `--destructive` | `0 72% 51%` | Errors and destructive actions | not verified |
| Radii | `sm` 2 px, `md` 3 px, `lg` and `xl` 4 px | Button and Input use `md`; Card uses `lg` | range from prompt 0 |
| Interface font | JetBrains Mono (`--font-mono`), set on `body` | All interface text | not verified |
| Display font | Source Serif 4 (`--font-serif`) | Display lines, via `font-serif` | not verified |
| Interface sizes | `text-xs` 11 px, `text-sm` 12.5 px (the `body` default) | Interface text | range from prompt 0 |
| Status dots | blockout `220 9% 55%`, draft `38 92% 55%`, final `hsl(var(--primary))` | `StatusDot` | n/a (repository decision) |

Inter is still loaded in `client/index.html` because older chat screens use `font-sans`. Remove it once those screens have been audited.

## Decisions taken on the open questions in #4

These are recorded so they can be reversed. They are not approved by the design owner.

1. **Theme scope.** Dark is the default (`theme-provider.tsx`) and `<html>` starts with `class="dark"`, so there is no flash of the light theme. The light theme and the System option are still available in Settings and are not part of the house rules.
2. **Colour overrides.** The colour presets and custom HSL fields were removed from Settings, and stored overrides are cleared. A user can no longer change `--primary` or `--accent`, so mint means only one thing.
3. **The "final" status dot.** Issue #5 explicitly requires grey blockout, amber draft and mint final. S01 restored `status.final` to the shared primary mint when integrating #40. It is a semantic status colour, alongside the amber draft and error colours; it does not turn hover surfaces mint.
4. **Accent.** In shadcn, `--accent` is the hover surface for menus, selects and command items. It was mint, which put mint on every hover. It is now a neutral surface. Pages that used `text-accent` as a mint highlight now use `text-foreground` or `text-muted-foreground`.
5. **Selection in lens drawings.** Selected rows in the stage patch table and the architecture area table use `bg-primary/10 text-primary`, as the outliner does. Selected outlines in lens plans use `SELECTION_COLOUR` from `client/src/components/lens/common.tsx`, set as an inline style so the CSS variable resolves on SVG. The fixed `#6ee7b7` and `emerald-*` values that remain in the lenses are status and coverage overlays (clear line of sight, acting area, LED coverage, routes), not selection.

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
