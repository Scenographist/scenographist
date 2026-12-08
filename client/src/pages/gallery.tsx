import type { ReactNode } from "react";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { StatusDot } from "@/components/ui/status-dot";
import { CostLine } from "@/components/ui/cost-line";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Command,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { useShortcuts, formatKey } from "@/lib/shortcuts";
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
  const commands = useShortcuts();
  return (
    <div className="min-h-screen bg-background p-6 space-y-8" data-testid="page-gallery">
      <header className="space-y-1">
        <h1 className="font-serif text-2xl">Component gallery</h1>
        <p className="text-sm text-muted-foreground">
          Development only. Orbital Opera, main stage · {formatLength(24)} × {formatLength(18)} × {formatLength(12)}
        </p>
      </header>
      <Row
        name="status-dot"
        render={() => (
          <>
            <StatusDot status="blockout" /> blockout
            <StatusDot status="draft" /> draft
            <StatusDot status="final" /> final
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
          </>
        )}
      />
      <Row
        name="cost-line"
        render={(s) =>
          s === "error" ? (
            <CostLine state="unavailable" />
          ) : s === "hover" ? (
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
        </div>
      </section>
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
              <CommandItem key={c.id} disabled={c.enabled?.() === false}>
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
