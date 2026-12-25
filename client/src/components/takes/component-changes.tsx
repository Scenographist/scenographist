/**
 * What each scheduled piece is in two frozen takes (#572): which stayed the
 * same, and what changed on the others, finishes among them. One line for each
 * object, by its id, so one of five matching chairs is one line and not two
 * rows. No prices here, and moving a piece is not a change to it.
 */
import { useId, useMemo } from "react";
import { revisionDelta, type Component, type ComponentField, type ComponentFinish, type ComponentLine } from "@shared/revision-components";
import type { Scene } from "@shared/scene";
import type { Take } from "@shared/takes";
import { Button } from "@/components/ui/button";
import { formatLength } from "@/lib/units";

type Side = Pick<Take, "id" | "number"> & { snapshot: Scene };
const size = (s: Component["size"]) => `${formatLength(s.width)} × ${formatLength(s.depth)} × ${formatLength(s.height)}`;
const finishName = (f: ComponentFinish | undefined) => f?.name ?? "no finish";
const surface = (f: ComponentFinish) => (f.surface ? `${f.surface.color}, roughness ${f.surface.roughness}, metalness ${f.surface.metalness}` : "no surface");

/** "Seat: Oak → Ash", one for each finish that is not the same. */
export function finishChanges(before: Component, after: Component, partName: (id: string) => string): string[] {
  const parts = Array.from(new Set([...before.finishes, ...after.finishes].map((f) => f.partId)));
  return parts.flatMap((partId) => {
    const a = before.finishes.find((f) => f.partId === partId), b = after.finishes.find((f) => f.partId === partId);
    if (JSON.stringify(a) === JSON.stringify(b)) return [];
    const where = partId === null ? "" : `${partName(partId)}: `;
    if (!a || !b) return [`${where}${a ? `${finishName(a)}, part removed` : `${finishName(b)}, part added`}`];
    // The same finish with another surface: say what is different about it.
    return [finishName(a) === finishName(b) ? `${where}${finishName(b)} · ${surface(a)} → ${surface(b)}` : `${where}${finishName(a)} → ${finishName(b)}`];
  });
}

const fieldNames: Record<ComponentField, string> = { item: "Name", size: "Size", asset: "Model", finish: "Finish", provenance: "Provenance" };
function details(line: ComponentLine, partName: (id: string) => string): { field: string; text: string }[] {
  const { before, after } = line;
  if (!before || !after) return [];
  return line.fields.flatMap((field) => {
    const said = {
      item: () => [`${before.item} → ${after.item}`],
      size: () => [`${size(before.size)} → ${size(after.size)}`],
      asset: () => [!before.asset ? "added" : !after.asset ? "removed" : "replaced"],
      finish: () => finishChanges(before, after, partName),
      provenance: () => [`${before.provenance} → ${after.provenance}`],
    }[field]();
    return said.map((text) => ({ field: fieldNames[field], text }));
  });
}

/** Worked out here from the two takes on screen, as GET /api/takes/:id/components/:other does. */
export function useComponentDelta(a: Scene | undefined, b: Scene | undefined, from: string, to: string) {
  return useMemo(() => (a && b && a.id === b.id ? revisionDelta({ takeId: from, scene: a }, { takeId: to, scene: b }) : null), [a, b, from, to]);
}

export function ComponentChanges({ a, b, scene, onShow }: {
  a: Side; b: Side;
  /** The working scene: a piece can be shown there only while it is in it. */
  scene: Scene;
  onShow?: (objectId: string) => void;
}) {
  const ids = useId();
  const delta = useComponentDelta(a.snapshot, b.snapshot, a.id, b.id);
  const live = useMemo(() => new Set(scene.objects.map((o) => o.id)), [scene.objects]);
  if (!delta) return null;
  const partName = (id: string) => {
    const part = [...b.snapshot.objects, ...a.snapshot.objects].find((o) => o.id === id), name = part?.params?.name;
    return typeof name === "string" && name ? name : part?.name ?? "Part";
  };
  const differ = delta.lines.filter((l) => l.change !== "preserved"), same = delta.lines.filter((l) => l.change === "preserved");
  const counts = (["changed", "added", "removed", "preserved"] as const).filter((k) => delta.counts[k]).map((k) => `${delta.counts[k]} ${k === "preserved" ? "unchanged" : k}`);
  return (
    <section aria-labelledby={ids} data-testid="component-changes" className="space-y-1 text-xs">
      <h3 id={ids} className="font-serif text-lg">Components</h3>
      <p className="text-muted-foreground">
        {counts.length ? `${counts.join(" · ")} from Take ${a.number} to Take ${b.number}. Moving a piece is not counted.` : "No furniture, props, set pieces or lights in either take."}
      </p>
      {differ.length > 0 && (
        <ul aria-label="Components that differ" className="font-mono">
          {differ.map((line) => {
            const piece = (line.after ?? line.before)!;
            return (
              <li key={line.id} data-change={line.change} className="flex flex-wrap items-start gap-x-3 gap-y-1 border-t py-1">
                <span className="w-16 shrink-0 capitalize">{line.change}</span>
                <div className="min-w-0 flex-[1_1_12rem] break-words">
                  <p>{piece.item}</p>
                  <ul className="text-muted-foreground">
                    {line.before && line.after
                      ? details(line, partName).map((d, i) => <li key={i}><span className="text-foreground">{d.field}</span> · {d.text}</li>)
                      : <li>{size(piece.size)} · {finishName(piece.finishes[0])}</li>}
                    <li>{line.before && line.after ? `In Take ${a.number} and Take ${b.number}` : `Only in Take ${line.after ? b.number : a.number}`}</li>
                  </ul>
                </div>
                {onShow && (live.has(line.id)
                  ? <Button size="sm" variant="ghost" type="button" className="min-h-11 md:min-h-8" aria-label={`Show ${piece.item} in the scene`} onClick={() => onShow(line.id)}>Show in scene</Button>
                  : <span className="text-muted-foreground">Not in the working scene</span>)}
              </li>
            );
          })}
        </ul>
      )}
      {same.length > 0 && (
        <details className="group">
          <summary className="flex min-h-11 cursor-pointer items-center gap-1 text-muted-foreground md:min-h-8"><span aria-hidden className="group-open:rotate-90">▸</span>{same.length} unchanged</summary>
          <ul aria-label="Unchanged components" className="font-mono text-muted-foreground">
            {same.map((line) => <li key={line.id} className="border-t py-1"><span className="text-foreground">{line.after!.item}</span> · {size(line.after!.size)} · {finishName(line.after!.finishes[0])}</li>)}
          </ul>
        </details>
      )}
    </section>
  );
}
