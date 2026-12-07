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
  "error",
] as const;
type State = (typeof GALLERY_STATES)[number];

const stateClass: Record<State, string> = {
  default: "",
  hover: "bg-accent",
  selected: "bg-primary/10 ring-1 ring-primary",
  disabled: "opacity-50 pointer-events-none",
  error: "ring-1 ring-destructive",
};

function Row({ name, render }: { name: string; render: (s: State) => ReactNode }) {
  return (
    <section className="space-y-2" data-testid={`gallery-${name}`}>
      <h2 className="font-serif text-base">{name}</h2>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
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
            <Button size="sm" disabled={s === "disabled"} data-testid={`gallery-button-${s}`}>
              Generate
            </Button>
            <Badge variant="outline">{formatLength(2.4)}</Badge>
            <Input
              aria-invalid={s === "error"}
              disabled={s === "disabled"}
              defaultValue="4.0"
              className="h-7 w-16"
            />
          </>
        )}
      />
      <section className="space-y-2">
        <h2 className="font-serif text-base">card</h2>
        <Card className="p-3 text-sm" data-testid="gallery-card">
          Derelict freighter, level blockout · {formatLength(62)} × {formatLength(14)}
        </Card>
      </section>
      <section className="space-y-2" data-testid="gallery-shortcuts">
        <h2 className="font-serif text-base">palette and shortcuts overlay</h2>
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
