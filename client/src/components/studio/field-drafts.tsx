/**
 * #156: what Field mode left in this browser, readable in Guided and Advanced:
 * the last measurement and each draft note, opened from here in Field. Nothing
 * here is posted or saved to the scene.
 */
import type { Scene } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { useDisplayUnits } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { FieldNotes } from "./field-notes";
import { measuredText, type Measured } from "./measure-model";
import { partParams } from "./part-view";

export function FieldDrafts({ scene, notes, measurement, first = [], only, onOpenNote, onOpenMeasurement, className }: {
  scene: Scene; notes: FieldNotes; measurement: Measured | null;
  /** The selection: its drafts come first. */
  first?: string[];
  /** Show this object's draft alone. */
  only?: string;
  onOpenNote: (objectId: string) => void; onOpenMeasurement: () => void; className?: string;
}) {
  useDisplayUnits();
  const drafts = Object.entries(notes).filter(([id]) => !only || id === only)
    .sort(([a], [b]) => Number(first.includes(b)) - Number(first.includes(a)));
  if (!drafts.length && measurement === null) return null;
  const open = "min-h-8 shrink-0 max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11";
  return (
    <section aria-label="From Field" data-testid="field-drafts" className={cn("space-y-2 text-xs", className)}>
      {measurement !== null && (
        <div className="flex items-center gap-2 rounded-md border px-2 py-1">
          <p className="min-w-0 flex-1"><span className="text-muted-foreground">Measured in Field</span> · {measuredText(scene, measurement)}</p>
          <Button size="sm" variant="outline" type="button" className={open} aria-label="Open in Field, the measurement" onClick={onOpenMeasurement}>Open in Field</Button>
        </div>
      )}
      {drafts.map(([id, text]) => {
        const object = scene.objects.find((o) => o.id === id);
        const name = object ? (object.kind === "part" ? partParams(object).name : object.name) : "an object no longer in the scene";
        return (
          <article key={id} aria-label={`Draft note on ${name}`} className="space-y-1 rounded-md border px-2 py-1">
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1 break-words">Note on {name}</p>
              {object?.visible && <Button size="sm" variant="outline" type="button" className={open} aria-label={`Open in Field, draft note on ${name}`} onClick={() => onOpenNote(id)}>Open in Field</Button>}
            </div>
            <p className="whitespace-pre-line break-words">{text}</p>
            <p className="flex items-center gap-1.5 text-muted-foreground"><StatusDot status="draft" decorative />Draft · not posted · kept in this browser{object && !object.visible ? " · show the object to open it" : ""}</p>
          </article>
        );
      })}
    </section>
  );
}
