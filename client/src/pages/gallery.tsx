import { useCallback, useState, type ReactNode } from "react";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { StatusDot } from "@/components/ui/status-dot";
import { CostLine } from "@/components/ui/cost-line";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { StatusLabel } from "@/components/ui/status-label";
import { StageBar } from "@/components/ui/stage-bar";
import { OutlinerRow, OutlinerEmpty } from "@/components/ui/outliner-row";
import { ToolButton } from "@/components/ui/tool-button";
import { DimensionLabel } from "@/components/ui/dimension-label";
import { GizmoGlyph } from "@/components/ui/gizmo";
import { CandidateTile, CandidateEmpty } from "@/components/ui/candidate-tile";
import { TakeCard, TakeEmpty } from "@/components/ui/take-card";
import { OperationRow } from "@/components/ui/operation-row";
import { CommentPin } from "@/components/ui/comment-pin";
import { ShotCard, ShotEmpty } from "@/components/ui/shot-card";
import { FixtureSymbol } from "@/components/ui/fixture-symbol";
import { SeatLegend } from "@/components/ui/seat-legend";
import { BudgetBar } from "@/components/ui/budget-bar";
import { PackageFileRow, PackageBadge, PACKAGE_BADGES } from "@/components/ui/package-file-row";
import { JobStatusChip, StatusToast } from "@/components/ui/job-status";
import { CommandPalette } from "@/components/command-palette";
import {
  Command,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { useShortcut, useShortcuts, formatKey } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import { Loader2 } from "lucide-react";

/**
 * Development-only component gallery (#4). Every shared component in the
 * order the component sheet uses, each in default, hover, selected,
 * disabled and error. The states are forced with classes, not pointer
 * events, so a screenshot shows them all at once.
 */
export const GALLERY_STATES = [
  "default",
  "hover",
  "selected",
  "disabled",
  "loading",
  "empty",
  "error",
] as const;
type State = (typeof GALLERY_STATES)[number];

/** Component-sheet rows added for the shared components; each shows all seven states. */
export const SHEET_ROWS = [
  "stage-bar",
  "outliner-row",
  "tool-button",
  "dimension-label",
  "gizmo",
  "candidate-tile",
  "take-card",
  "operation-row",
  "comment-pin",
  "shot-card",
  "fixture-symbol",
  "seat-legend",
  "budget-bar",
  "package-file-row",
  "job-status",
] as const;

const stateClass: Record<State, string> = {
  default: "",
  hover: "bg-accent",
  selected: "bg-primary/10 ring-1 ring-primary",
  disabled: "opacity-50 pointer-events-none",
  loading: "bg-muted",
  empty: "border-dashed text-muted-foreground",
  error: "ring-1 ring-destructive",
};

function Row({ name, render }: { name: string; render: (s: State) => ReactNode }) {
  return (
    <section className="space-y-2" data-testid={`gallery-${name}`}>
      <h2 className="font-serif text-base">{name}</h2>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        {GALLERY_STATES.map((s) => (
          <div key={s} className="space-y-1">
            <div className="text-xs text-muted-foreground">{s}</div>
            <div
              className={`flex min-h-10 flex-wrap items-center gap-2 rounded-sm border px-2 py-1.5 ${stateClass[s]}`}
              data-state={s}
            >
              {render(s)}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export default function Gallery() {
  const [previewSelected, setPreviewSelected] = useState(false);
  const togglePreview = useCallback(() => setPreviewSelected((value) => !value), []);
  useShortcut({ id: "gallery.preview-selection", label: "Preview selection", key: "shift+p", run: togglePreview });
  const commands = useShortcuts();
  return (
    <div className="min-h-screen bg-background p-6 space-y-8" data-testid="page-gallery">
      <header className="space-y-1">
        <h1 className="font-serif text-2xl">Component gallery</h1>
        <p className="text-sm text-muted-foreground">
          Development only. Orbital Opera, main stage · {formatLength(24)} × {formatLength(18)} × {formatLength(12)}
        </p>
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <CommandPalette />
          <Button variant="outline" size="sm" aria-pressed={previewSelected} aria-keyshortcuts="Shift+P" onClick={togglePreview}>
            Preview selection <kbd>Shift+P</kbd>
          </Button>
          <span role="status" className="text-xs text-muted-foreground">Selection preview {previewSelected ? "active" : "inactive"}</span>
        </div>
        <p className="text-xs text-muted-foreground">Use ⌘ / Ctrl+K for commands and ? for the shared shortcuts overlay. Previews make no scene edits or generation requests.</p>
      </header>
      <Row
        name="status-dot"
        render={() => (
          <>
            <StatusDot status="blockout" /> blockout
            <StatusDot status="draft" /> draft
            <StatusDot status="final" /> final
            <StatusDot status="generating" /> generating
            <StatusDot status="failed" />
          </>
        )}
      />
      <Row
        name="provenance-tag"
        render={(s) => (
          <>
            <span className="truncate">{s === "error" ? "lift-01" : "rake-platform"}</span>
            <ProvenanceTag value="exact" />
            <ProvenanceTag value="visual only" />
            <ProvenanceTag value="exact" variant="sheet" />
            <ProvenanceTag value="visual only" variant="sheet" />
            <ProvenanceTag value="mixed" variant="sheet" />
          </>
        )}
      />
      <Row
        name="cost-line"
        render={(s) =>
          s === "error" || s === "empty" ? (
            <CostLine state="unavailable" />
          ) : s === "loading" ? (
            <CostLine state="estimating" />
          ) : (
            <CostLine state="known" amount={30} unit="credits" />
          )
        }
      />
      <section className="space-y-2" data-testid="gallery-cost-line-states">
        <h2 className="font-serif text-base">cost-line states</h2>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <CostLine state="known" amount={30} unit="credits" />
          <CostLine state="estimating" />
          <CostLine />
          <CostLine state="free" />
          <CostLine state="failed" />
          <CostLine unavailableReason="no verified quote · run disabled" />
        </div>
      </section>
      <Row name="workflow-status" render={(s) => (
        <StatusLabel intent={s === "error" ? "error" : s === "loading" ? "working" : "neutral"}>
          {s === "error" ? "Failed" : s === "loading" ? "Running" : s === "empty" ? "No jobs" : s === "disabled" ? "Unavailable" : "Approved"}
        </StatusLabel>
      )} />
      <Row
        name="controls"
        render={(s) => (
          <>
            <Button size="sm" disabled={s === "disabled" || s === "loading"} aria-busy={s === "loading"} data-testid={`gallery-button-${s}`}>
              {s === "loading" && <Loader2 className="animate-spin" aria-hidden />}
              {s === "loading" ? "Generating…" : "Generate"}
            </Button>
            <Badge variant="outline">{formatLength(2.4)}</Badge>
            <Input
              aria-label={`Width in metres, ${s} preview`}
              aria-invalid={s === "error"}
              disabled={s === "disabled" || s === "loading"}
              defaultValue={s === "empty" ? "" : "4.0"}
              placeholder="0.0"
              className="h-7 w-16"
            />
            <span aria-hidden>m</span>
          </>
        )}
      />
      <Row name="card" render={(s) => (
        <Card className="p-3 text-sm min-w-0" data-testid={`gallery-card-${s}`}>
          {s === "loading" ? <span role="status">Loading scene…</span>
            : s === "empty" ? "No scene selected"
            : s === "error" ? <span role="alert">Scene unavailable. Retry loading.</span>
            : <>Derelict freighter, level blockout · {formatLength(62)} × {formatLength(14)}</>}
        </Card>
      )} />
      <Row name="form-fields" render={(s) => (
        <div className="w-full min-w-0 space-y-2">
          <Select defaultValue={s === "empty" ? undefined : "oak"} disabled={s === "disabled" || s === "loading"}>
            <SelectTrigger aria-label={`Material, ${s} preview`} aria-invalid={s === "error"} aria-describedby={s === "error" ? "gallery-material-error" : undefined}>
              <SelectValue placeholder="Choose material" />
            </SelectTrigger>
            <SelectContent><SelectItem value="oak">Oak</SelectItem><SelectItem value="steel">Steel</SelectItem></SelectContent>
          </Select>
          <Textarea aria-label={`Notes, ${s} preview`} aria-invalid={s === "error"} aria-describedby={s === "error" ? "gallery-note-error" : undefined} disabled={s === "disabled" || s === "loading"} defaultValue={s === "empty" ? "" : "Check platform clearance."} placeholder="Add a scene note" className="min-h-20" />
          {s === "error" && <>
            <p id="gallery-material-error" className="text-xs text-destructive">Material unavailable. Choose another material.</p>
            <p id="gallery-note-error" className="text-xs text-destructive">Invalid note. Review the note text.</p>
          </>}
        </div>
      )} />
      <Row name="stage-bar" render={(s) => (
        <div className="w-full min-w-0">
          <StageBar
            stage="dressed"
            state={s === "loading" ? "loading" : s === "empty" ? "empty" : s === "disabled" ? "disabled" : "default"}
            failed={s === "error" ? "Dress job failed" : undefined}
          />
        </div>
      )} />
      <Row name="outliner-row" render={(s) =>
        s === "empty" ? <OutlinerEmpty /> : (
          <OutlinerRow
            name={s === "disabled" ? "Stage deck" : s === "error" ? "Lectern" : s === "loading" ? "Ring truss" : "Stepped platform A"}
            status="draft"
            provenance={s === "error" || s === "loading" ? "visual only" : "exact"}
            state={s === "selected" ? "selected" : s === "disabled" ? "locked" : s === "error" ? "failed" : s === "loading" ? "generating" : "default"}
            hidden={s === "hover"}
          />
        )
      } />
      <Row name="tool-button" render={(s) => (
        <ToolButton
          label={s === "error" ? "Ramp" : "Wall"}
          shortcut={s === "error" ? "r" : "w"}
          selected={s === "selected"}
          disabled={s === "disabled" || s === "loading"}
          error={s === "error" ? "Draw rejected: ramp over 15°" : undefined}
        />
      )} />
      <Row name="dimension-label" render={(s) => (
        <DimensionLabel
          metres={s === "empty" ? undefined : 6}
          snap={s === "empty" || s === "disabled" ? undefined : "edge · 0.5 m"}
          state={s === "selected" ? "editing" : s === "disabled" ? "locked" : s === "error" ? "error" : "default"}
          error={s === "error" ? "Below 0.1 m minimum" : undefined}
        />
      )} />
      <Row name="gizmo" render={(s) => (
        <GizmoGlyph state={s === "hover" || s === "selected" || s === "disabled" || s === "error" ? s : "default"} />
      )} />
      <Row name="candidate-tile" render={(s) =>
        s === "empty" ? <CandidateEmpty /> : (
          <CandidateTile
            letter={s === "disabled" ? "D" : s === "selected" ? "C" : "B"}
            state={s === "selected" ? "chosen" : s === "disabled" ? "gated" : s === "error" ? "failed" : s === "loading" ? "generating" : "default"}
          />
        )
      } />
      <Row name="take-card" render={(s) =>
        s === "empty" ? <TakeEmpty /> : (
          <TakeCard
            number={4}
            note="Lowered ring truss"
            state={s === "selected" ? "selected" : s === "disabled" ? "current" : s === "error" ? "failed" : s === "loading" ? "restoring" : s === "hover" ? "approved" : "default"}
            error={s === "error" ? "Approve failed · retry" : undefined}
          />
        )
      } />
      <Row name="operation-row" render={(s) =>
        s === "empty" ? <span className="font-mono text-xs text-muted-foreground">No proposal yet</span> : (
          <OperationRow
            summary={s === "error" ? "Regenerate lectern" : `Ring truss · Y ${formatLength(7.3)} → ${formatLength(5.8)}`}
            cost={s === "error" ? "unpriced" : "free"}
            state={s === "loading" ? "loading" : s === "disabled" ? "blocked" : "default"}
            reason={s === "error" ? "Blocked: no verified quote" : s === "disabled" ? "Locked structure" : undefined}
            selected={s === "selected"}
          />
        )
      } />
      <Row name="comment-pin" render={(s) =>
        s === "empty" ? <span className="font-mono text-xs text-muted-foreground">No comments yet</span> : (
          <CommentPin
            number={3}
            state={s === "selected" ? "selected" : s === "disabled" ? "resolved" : s === "error" ? "failed" : s === "hover" ? "off-stop" : "open"}
          />
        )
      } />
      <Row name="shot-card" render={(s) =>
        s === "empty" ? <ShotEmpty /> : (
          <ShotCard
            index={2}
            title="Platform A push"
            camera="Cam A"
            focalMm={s === "disabled" || s === "loading" ? undefined : 35}
            heightM={1.8}
            move="dolly"
            selected={s === "selected"}
            disabled={s === "disabled"}
            error={s === "error" ? "Tilt 120° out of range" : undefined}
          />
        )
      } />
      <Row name="fixture-symbol" render={(s) => (
        <>
          <FixtureSymbol type="profile" state={s === "selected" ? "selected" : s === "disabled" ? "disabled" : s === "error" ? "no-profile" : s === "loading" ? "preview" : "default"} />
          <FixtureSymbol type="moving" state={s === "error" ? "no-profile" : s === "loading" ? "preview" : "default"} />
        </>
      )} />
      <Row name="seat-legend" render={(s) => (
        <SeatLegend
          state={s === "selected" ? "selected" : s === "disabled" ? "disabled" : s === "error" ? "error" : s === "loading" ? "loading" : "default"}
          seat="D14"
          blockedBy="platform B"
        />
      )} />
      <Row name="budget-bar" render={(s) => (
        <BudgetBar
          label={s === "disabled" || s === "empty" ? "Draw calls" : "Triangles"}
          measured={s === "disabled" || s === "empty" || s === "loading" ? undefined : s === "error" ? 3_400_000 : 180}
          budget={s === "hover" ? undefined : 3_000_000}
          selected={s === "selected"}
          disabled={s === "disabled"}
        />
      )} />
      <Row name="package-file-row" render={(s) =>
        s === "empty" ? (
          <div className="flex flex-wrap gap-1">{PACKAGE_BADGES.map((b) => <PackageBadge key={b} value={b} />)}<span className="font-mono text-xs text-muted-foreground">unavailable</span></div>
        ) : s === "loading" ? (
          <JobStatusChip status="running" mock />
        ) : (
          <PackageFileRow
            name={s === "disabled" ? "model.dwg" : s === "error" ? "model.usdz" : "cutlist.csv"}
            format={s === "disabled" ? "DWG" : s === "error" ? "USDZ" : "CSV"}
            badge={s === "disabled" ? "Desktop only" : s === "error" ? undefined : "Built in"}
            provenance={s === "error" ? "visual only" : "exact"}
            selected={s === "selected"}
          />
        )
      } />
      <Row name="job-status" render={(s) =>
        s === "empty" ? <span className="font-mono text-xs text-muted-foreground">No jobs yet</span> : (
          <div className="w-full min-w-0 space-y-1">
            <JobStatusChip status={s === "error" ? "failed" : s === "loading" ? "running" : s === "disabled" ? "blocked" : s === "selected" ? "simulated" : s === "hover" ? "queued" : "done"} mock={s === "default"} />
            <StatusToast inline tone={s === "error" ? "error" : s === "loading" ? "working" : "default"}>
              {s === "error" ? "Clipboard denied · text is selectable" : s === "loading" ? "Saving…" : s === "disabled" ? "Nothing to undo" : "curl copied"}
            </StatusToast>
          </div>
        )
      } />
      <section className="space-y-2" data-testid="gallery-shortcuts">
        <h2 className="font-serif text-base">palette and shortcuts overlay</h2>
        <p className="text-xs text-muted-foreground">Component examples use fixture values. They do not quote or start generation.</p>
        <Command className="rounded-sm border max-w-md">
          <CommandList>
            {commands.length === 0 && (
              <div className="px-2 py-1.5 text-xs text-muted-foreground">
                No commands are registered on this page. Open Studio to see its shortcuts.
              </div>
            )}
            {commands.map((c) => (
              <CommandItem key={c.id} disabled={c.enabled?.() === false} onSelect={c.run}>
                {c.label}
                <CommandShortcut>{formatKey(c.key)}</CommandShortcut>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </section>
    </div>
  );
}
