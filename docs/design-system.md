# Design system

The house rules for every Scenographist screen, the token table, and where the shared pieces live. Issue #4 tracks this; the roadmap is #2.

## Status of the source design

Prompt 0 was run and reviewed in the owner's existing Claude Design project by
S01. The reply confirmed Dashboard, Studio, Render queue, Integrations and Export,
and reuse of the shell, control styles, tabs, selectors, JSON mirror, estimate
line and shared typography. The owner explicitly chose to keep design links and
artboards private. Public evidence records the measured values and review;
private chat URLs and exported artboard images are not published.

The approved measurements below were read from Platform v3. S07 reuses S03's
previously unmerged measured-token follow-up rather than replacing its system.
Instrument Serif was confirmed in the prompt-0 review; JetBrains Mono remains
the interface face. Prompt 1's seven Studio states are privately saved/reviewed.
Prompt 18 is complete after feature prompts 1–17; its private completion and
export limitation are recorded below. The development gallery is the live
implementation reference; the private design sheet remains a separate artifact.


## House rules

- **Shell.** Focused shell (#149). The rail has, in this order: Search (opens Commands), Studio (`/dashboard`, still headed Scenes), New scene, Renders with how many run ("50+" when the list it reads is full, "Count unavailable" when it cannot be read), the open or last open scene, Files, then Sessions: a new one, the three newest and all of them ([sessions.md](sessions.md)). At its foot are Help, Settings and, for operators, Operations. It is 248 px wide at 1440, and 160 px on a scene, which needs the width. It has no entry for a page that does not exist; a new page gets one line in `MORE_ITEMS` or `FOOT_ITEMS`. The top bar has a compact breadcrumb (Scenes / scene / workspace chooser), the page's action, Commands (`⌘K`) and More. The chooser lists First project, Experience Studio, Review and installation, Connect and Operations; Operations stays listed with a lock for anyone without the role and is never a link for them. Apps, Tasks and the account (local clock, credits, sign out) live in More, the one disclosure for secondary controls; it has Renders, Files, All sessions, Help and Settings too, for when the rail is closed. On phones Back replaces the rail, and More holds all of the rail's rows in the rail's order. G then F, R or C switches workspace, S opens Studio, and every destination is also a palette command. The bottom status bar says the connection state in words. On phones a state that needs attention is one line with the number of changes not saved; it opens the full words and the actions (#543). Add nav items only when asked.
- **Visual language.** Near-black ground. Mint is used only for the primary action and the current selection. Hairline borders. Radii of 3 to 4 px. The serif is for display lines; the monospace is for all interface text at 11 to 12.5 px.
- **Switching keeps the scene.** Connect (`/apps`) has no scene in its address, so the shell remembers the tab's open scene (`readOpenScene` in `client/src/lib/workspaces.ts`) and the rail stays the way back to it. Studio goes on with its selection and camera after any other page (`client/src/lib/studio-visit.ts`). Things with names of their own (scene objects, scenes) reach the palette through `registerCommandSource` in `client/src/lib/command-sources.ts`, never as registered commands. Commands lists a name equal to the typed text, then commands with a word that starts with it, then names that contain it, then looser matches, and Enter runs the first row. More loads its counts and balance only when it opens. The rail reads its running count again when the tab is shown again, on a new page after 30 seconds, and when the number that Renders shows running changes; it has no timer; closed, it reads nothing.
- **Voice.** Short technical labels, real units, no marketing copy, no emoji.
- **Content.** Real scenography, never placeholder text. The four sample scenes:
  - "Orbital Opera, main stage": stage design, 24.0 m × 18.0 m × 12.0 m
  - "Derelict freighter, level blockout": game environment
  - "Mirror pavilion": architecture concept
  - "Skyline terrace lounge": interior
- **Units.** Every length is in metres with one decimal and the unit next to the number, for example `24.0 m`. Use `formatLength` from `client/src/lib/units.ts`. Workshop drawings use `formatMillimetres` from the same file. Do not write another formatter.
- **Shortcuts.** Every new control has a keyboard shortcut and appears in the command palette. Register it with `registerShortcut` or `useShortcut` from `client/src/lib/shortcuts.ts`. A key with a space is a two-key sequence (`"g f"`: G, then F within 1.5 s); its first key cannot also be a shortcut on its own. Do not add a key handler, palette or overlay of your own. Registering two commands on the same key throws. The `?` overlay groups keyed shortcuts by screen, from the optional `group` field or the id prefix (`studio-…` → Studio); palette-only commands (empty key) appear only in `⌘K`. `reserved` keeps a key from the browser while the shortcut is off (`⌘Z`), except in text fields.
- **Focus return.** The shared Dialog, Sheet and AlertDialog content return focus themselves (`client/src/lib/return-focus.ts`): to the control that was focused before, through the palette if it was opened from there; with none left, to `<main>`. Ask `nothingFocused()`, not `document.activeElement === document.body`, whether focus is free; a page that takes focus when it loads does so inside `onceFocusReturned()`. Add `onCloseAutoFocus` only when another target is right.
- **Touch targets.** The Tailwind variant `touch:` (coarse pointer, or under 768 px wide) makes a compact control 44 px, for example `touch:min-h-11`. The shared Sheet and Dialog Close buttons use it, and their headers keep clear of it.
- **Four states.** Every screen has an empty, working, done and failed state.
- **Provenance.** Anything produced by a generative model carries a "visual only" tag. Anything dimension-true carries an "exact" tag. Use `ProvenanceTag` from `client/src/components/ui/provenance-tag.tsx`. That file is the only place the label strings are defined. The server derives provenance; the client only displays it. Never describe a generated mesh as to scale or fabrication-ready unless the scene placed it in a measured box.
- **Cost before spend.** Show the cost before any action that spends credits. Use `CostLine` from `client/src/components/ui/cost-line.tsx`, in its known, estimating or unavailable state. Amounts come from `worker/services/pricing.ts`; the component computes nothing.
- **Studio Advanced gives height to the scene.** The dock is one line of tabs until the person opens it. Their choice (tab, Collapse/Expand or the backtick key, which works only where the dock is drawn) is kept in this browser; a dock the app opens for a request (Rehearse, Open console, Materials) lasts for that scene and is never stored. Use `useStudioDock` from `client/src/components/studio/dock-preference.ts`. A mode panel with nothing in progress, such as From image, is one disclosure row that still accepts a dropped file; a panel with work, a result or a failure always shows open. Closed rows share one line; an open one takes the full width and keeps at least 96 px. The empty Blockout card stays clear of the viewport readouts and gives way to a viewport alert.
- **Artboards.** Desktop artboards are 1440 × 900. Phone artboards are 390 × 844.

## Tokens

All colours are HSL channel triples used as `hsl(var(--token))`. The dark theme is the default.

| Token | Value (dark) | Use | Source |
| --- | --- | --- | --- |
| `--background` | `#07090b` | Ground | measured |
| `--card`, `--sidebar` | `#0a0d10` | Panels and rails | measured |
| `--popover`, `--accent` | `#10141a` | Menus and neutral hover | measured |
| `--secondary`, `--muted` | `#0c0f12` | Secondary panels | measured |
| `--foreground` | `#e6e9ec` | Interface text | measured |
| `--secondary-foreground`, `--sidebar-foreground` | `#a4abb3` | Secondary text | measured |
| `--muted-foreground` | `#8d959e` | Muted text | measured |
| `--primary`, `--ring` | `#53f7cc` | Primary action, selection and focus | measured |
| `--primary-foreground` | `#07090b` | Text on mint | measured |
| Hairlines | white at 8%; opaque equivalents `#1b1d1f` on ground, `#1e2023` on panels, `#23272c` on menus | Existing HSL token contract retained | measured alpha; per-surface equivalents |
| Radii | `sm` 3 px; `md`, `lg`, `xl` 4 px | Controls, tags and cards | measured 4 px control / prompt-0 range |
| Interface | JetBrains Mono; body 12.5 px, captions 11 px | Includes legacy `font-sans` alias | measured |
| Display | Instrument Serif, normal/italic 400 | Display lines, typically 22–24 px tool titles | confirmed prompt-0 review |
| Status dots | blockout muted, draft amber, final primary mint | Shared `StatusDot` | explicit #5 semantic rule |
| Error | `0 72% 58%`, dark foreground | Error text and destructive controls | contrast correction; semantic, not a measured brand colour |

The table uses RGB hex values for review; CSS stores equivalent HSL channel
triples so existing Tailwind colour/opacity contracts remain compatible. Light
and System are retained as explicit preferences; dark is the reference/default.


Both approved font families are served locally from `client/public/fonts`,
with their SIL Open Font Licenses and source/hash manifest. No external font
request is needed. The `font-sans` compatibility alias resolves to JetBrains
Mono, including older chat interfaces; Inter and Source Serif 4 are not loaded.
Mobile inputs retain the compact interface size and the viewport allows zoom.

### Text size (#137, WCAG 1.4.4)

Write text sizes in px, as the house rule gives them. The build turns every
`font-size` and `line-height` into rem (`postcss.config.js`), so text follows the
reader's own size. Spacing steps up to 11 (44 px: padding, gaps, icons, control
heights) stay in px, so the room goes to the words; larger steps, which are widths
and offsets, follow the text (`tailwind.config.ts`). At the usual size every value
is what it was.

From 1.5 times the usual size, `:root` has `data-large-text`. Use the `large-text:`
variant in classes and `useLargeText()` where the layout itself differs. Heights
that hold text need `min-h-*` rather than `h-*`.

## Decisions taken on the open questions in #4

These decisions preserve the approved reference and existing application behavior:

1. **Theme scope.** Dark is the default (`theme-provider.tsx`) and `<html>` starts with `class="dark"`, so there is no flash of the light theme. The light theme and the System option are still available in Settings and are not part of the house rules.
2. **Colour overrides.** The colour presets and custom HSL fields were removed from Settings, and stored overrides are cleared. A user can no longer change `--primary` or `--accent`, so mint means only one thing.
3. **The "final" status dot.** Issue #5 explicitly requires grey blockout, amber draft and mint final. S01 restored `status.final` to the shared primary mint when integrating #40. It is a semantic status colour, alongside the amber draft and error colours; it does not turn hover surfaces mint.
4. **Accent.** In shadcn, `--accent` is the hover surface for menus, selects and command items. It was mint, which put mint on every hover. It is now a neutral surface. Pages that used `text-accent` as a mint highlight now use `text-foreground` or `text-muted-foreground`.
5. **Selection in lens drawings.** Selected rows in the stage patch table and the architecture area table use `bg-primary/10 text-primary`, as the outliner does. Selected outlines in lens plans use `SELECTION_COLOUR` from `client/src/components/lens/common.tsx`, set as an inline style so the CSS variable resolves on SVG. The fixed `#6ee7b7` and `emerald-*` values that remain in the lenses are status and coverage overlays (clear line of sight, acting area, LED coverage, routes), not selection.

## Audit of older screens (input to prompt 18)

The implementation reconciliation fixes confirmed differences under issue #4.
The completed private Prompt 18 audit preserves older artboards. Current client rules:

- **Workflow status labels** use `StatusLabel`: neutral for approval, success and
  available formats; neutral emphasis for work in progress; amber for attention;
  destructive for failures. Queue, Dashboard, Takes, Export and Live link share this
  typography, spacing and radius. State text remains explicit. They do not reuse
  the mint scene-object final dot or infer permissions from a colour.
- The Dashboard current-stage marker uses the shared primary token. Mint remains
  the action/selection/focus colour, plus the explicit scene-final dot exception.
- Budget, sightline and coverage overlays are domain readouts, not workflow tags.
  Their semantics remain owned by their discipline; S08's active LOD work is
  preserved.
- Stage and architecture selection rows now use `primary`, sharing the selection token.
- Dashboard suggestions and project controls now use 4 px radii. Status dots and avatars retain circular shapes.
- Legacy `font-sans` classes now resolve to the shared monospace face; they do not load a second interface font.
- The existing shell now includes a route breadcrumb, browser-local clock and truthful signed-in/scene-unit footer; navigation is preserved.

## Where things live

S08's [integration acceptance snapshot](s08-integration-acceptance.md) records the
follow-up audit against these same foundations: real loaded fonts, computed
colors, responsive action bounds, accessible labels/list structure, keyboard
recovery and 21 automated workflow states. Private references and captures remain
local; this is bounded implementation evidence, not complete accessibility or
every-artboard certification.

| Piece | File |
| --- | --- |
| Provenance tag | `client/src/components/ui/provenance-tag.tsx` |
| Status dot | `client/src/components/ui/status-dot.tsx` |
| Workflow status labels | `client/src/components/ui/status-label.tsx` |
| Cost line | `client/src/components/ui/cost-line.tsx` |
| Stage bar (scene cards) | `client/src/components/ui/stage-bar.tsx` |
| Outliner row, tool-strip button, dimension label + snap, gizmo axis colours | `client/src/components/ui/outliner-row.tsx`, `tool-button.tsx`, `dimension-label.tsx`, `gizmo.tsx` |
| Candidate tile, take card, command-rail operation row, comment pin, shot card | `client/src/components/ui/candidate-tile.tsx`, `take-card.tsx`, `operation-row.tsx`, `comment-pin.tsx`, `shot-card.tsx` |
| Fixture symbol, seat-heatmap legend, budget bar | `client/src/components/ui/fixture-symbol.tsx`, `seat-legend.tsx`, `budget-bar.tsx` |
| Package file row and badges (Built in / Add-on / Soon / Desktop only) | `client/src/components/ui/package-file-row.tsx` |
| Job status chips and status-bar toasts (18 px above the status bar) | `client/src/components/ui/job-status.tsx` |
| Filters button with count, removable chips with undo, one Filters sheet (`F`) (#154) | `client/src/components/ui/filter-bar.tsx` |
| Shortcut registry, key formatting, overlay groups | `client/src/lib/shortcuts.ts` |
| Shell: rail, breadcrumb workspace chooser, More, workspace commands | `client/src/components/app-sidebar.tsx`, `client/src/components/app-shell-nav.tsx`, `client/src/lib/workspaces.ts` |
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
  - every gallery row in seven states, plus keyboard typing/IME/modal guards
  - the ? overlay: visible heading and esc hint, Global group, per-screen groups, palette-only commands left out, inert rows, "No shortcut matches."
  - each component-sheet component in the states the sheet shows


## S07 implementation verification

Chromium checks at 1440 × 900, 834 × 1112 and 390 × 844 assert the actual
computed ground, text, mint, font families, locally loaded fonts and 4 px control
radii. Measured contrast on the reference ground: body 16.37:1, muted 6.58:1,
error 4.93:1, primary action 14.76:1. This verifies these token pairings, not
blanket WCAG conformance for every screen or the optional light theme.

The seven-state gallery and Dashboard, Projects, Render queue, Settings, Apps,
loaded Studio viewport, Export and Live link have screenshot coverage at all
three sizes. Settings is one page of sections, with a list of them on phones; Studio reuses its
existing tabbed panels below 1024 px. Projects exercises a failed request and
Retry. The command dialog exercises initial focus and Escape. Apps marks the
unimplemented integration action unavailable. Existing account/billing demo
content remains outside this token reconciliation and must not be treated as
verified provider pricing or billing functionality.

The design detector ran once. Its two font-name warnings matched the approved
Instrument Serif face; that explicit design requirement takes precedence over
the generic suggestion to choose a different font. Private artboard screenshots
are excluded from the public repository. Prompt 18 and feature-artboard
reconciliation are complete as recorded below.

## Final component sheet and audit

Prompt18 is complete in the owner's existing private project after prerequisites
1–17. It includes every requested component, default/hover/selected/disabled/
error states, relevant loading/empty states, shortcut notes, the updated
filterable overlay and an audit of older references. Original approved pages
are preserved. The full2400×6400artboard is accompanied by six verified2400×1600
PNG export layouts because the editor's full-size export was transparent.
See [the completion record](design-reconciliation.md#completion-record-2026-12-08).
The owner's privacy instruction takes precedence over publishing design links.

## Renewed implementation audit

The live gallery includes the actual shared command dialog/shortcuts overlay,
a registered local selection preview, workflow labels and select/textarea
states alongside the existing controls. Its fixture command changes only the
preview: it cannot edit a scene or spend credits. Loading cost lines calculate;
empty/error lines show unavailable. Non-finite or negative amounts are not
presented as valid estimates, and zero remains a valid amount.

Apps' featured integration uses content height on phones/tablets so its truthful
unavailable action stays inside the card. Category and generation-mode controls
expose their pressed selection; legacy parameter pills use the shared 4 px
radius. Select errors use the same destructive boundary as Input/Textarea.

Dashboard card hover stays neutral; a recent Live link read is a neutral workflow
label, preserving its existing refresh/revocation behavior and API values.
