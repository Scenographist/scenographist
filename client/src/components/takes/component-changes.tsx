/**
 * What each piece is in two frozen takes (#572): which stayed the
 * same, and what changed on the others, finishes among them. One line for each
 * object, by its id, so one of five matching chairs is one line and not two
 * rows. No prices here, and moving a piece is not a change to it.
 */
import { memo, useId, useMemo } from "react";
import { buildChanges, revisionDelta, type Component, type ComponentField, type ComponentFinish, type ComponentLine, type ComponentList, type RevisionDelta } from "@shared/revision-components";
import type { Scene } from "@shared/scene";
import type { Take } from "@shared/takes";
import { Button } from "@/components/ui/button";
import { formatLength, formatVolume, formatWorkshop } from "@/lib/units";

type Side = Pick<Take, "id" | "number"> & { snapshot: Scene };
const size = (s: Component["size"]) => `${formatLength(s.width)} × ${formatLength(s.depth)} × ${formatLength(s.height)}`;
const finishName = (f: ComponentFinish | undefined) => f?.name ?? "no finish";
const surface = (f: ComponentFinish) => (f.surface ? `${f.surface.color}, roughness ${f.surface.roughness}, metalness ${f.surface.metalness}` : "no surface");

/** The finish of the piece, and of each part that has another. */
function finishes(piece: Component, partName: (id: string) => string) {
  const [body, ...parts] = piece.finishes;
  return [finishName(body), ...parts.filter((f) => f.key !== null && f.key !== body?.key).map((f) => `${partName(f.partId!)}: ${finishName(f)}`)].join(", ");
}

/** "Seat: Oak → Ash", one for each finish that is not the same. A palette entry that was renamed or recoloured is not another finish. */
export function finishChanges(before: Component, after: Component, partName: (id: string) => string): string[] {
  const parts = Array.from(new Set([...before.finishes, ...after.finishes].map((f) => f.partId)));
  return parts.flatMap((partId) => {
    const a = before.finishes.find((f) => f.partId === partId), b = after.finishes.find((f) => f.partId === partId);
    if (JSON.stringify(a) === JSON.stringify(b)) return [];
    const where = partId === null ? "" : `${partName(partId)}: `;
    if (!a || !b) return [`${where}${a ? `${finishName(a)}, part removed` : `${finishName(b)}, part added`}`];
    const recoloured = surface(a) !== surface(b) ? `${surface(a)} → ${surface(b)}` : "";
    if (a.key === b.key) return [where + [a.name !== b.name ? `${finishName(a)} renamed ${finishName(b)}` : finishName(b), recoloured].filter(Boolean).join(" · ")];
    if (finishName(a) !== finishName(b)) return [`${where}${finishName(a)} → ${finishName(b)}`];
    return [`${where}another finish named ${finishName(b)} · ${recoloured || "it looks the same"}`];
  });
}

/** Only the sides that changed, finely enough to see it. */
function sizeChanges(a: Component["size"], b: Component["size"]) {
  return ([["Length", "width"], ["Depth", "depth"], ["Height", "height"]] as const).filter(([, k]) => a[k] !== b[k]).map(([name, k]) => {
    const [x, y] = [formatWorkshop(a[k]), formatWorkshop(b[k])];
    return x === y ? `${name} ${y}, changed by less than this shows` : `${name} ${x} → ${y}`;
  });
}

const metres = new Set(["deckThickness", "riser", "going", "treadDepth", "riserHeight", "thickness", "rowSpacing", "seatSpacing", "floorLevel", "risePerRow", "eyeHeight", "length", "width", "height", "radius", "offset"]);
const words = (key: string) => (key === "volumeM3" ? "volume" : key.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`));
/** Null when the value has no short form of its own. */
function said(key: string, value: unknown): string | null {
  if (value === undefined || value === null || value === "") return "not set";
  if (typeof value === "string") return key === "recipe" || key.endsWith("Id") || value.length > 60 ? null : value;
  if (typeof value !== "number") return null;
  return key === "volumeM3" ? formatVolume(value) : metres.has(key) ? formatWorkshop(value) : key === "beamAngle" || key === "arc" ? `${value}°` : String(value);
}
/** "riser 150 mm → 170 mm", one for each parameter that differs. */
export function buildDetails(before: Component, after: Component): string[] {
  return buildChanges(before, after).map((key) => {
    const [x, y] = [said(key, before.build[key]), said(key, after.build[key])];
    return x === null || y === null ? `${words(key)} changed` : x === y ? `${words(key)} ${y}, changed by less than this shows` : `${words(key)} ${x} → ${y}`;
  });
}

const fieldNames: Record<ComponentField, string> = { item: "Name", size: "Size", build: "Build", asset: "Model", finish: "Finish", provenance: "Provenance" };
function details(line: ComponentLine, partName: (id: string) => string): { field: string; text: string }[] {
  const { before, after } = line;
  if (!before || !after) return [];
  return line.fields.flatMap((field) => {
    const texts = {
      item: () => [`${before.item} → ${after.item}`],
      size: () => sizeChanges(before.size, after.size),
      build: () => buildDetails(before, after),
      asset: () => [!before.asset ? "added" : !after.asset ? "removed" : "replaced"],
      finish: () => finishChanges(before, after, partName),
      provenance: () => [`${before.provenance} → ${after.provenance}`],
    }[field]();
    return texts.map((text) => ({ field: fieldNames[field], text }));
  });
}

/** Worked out here from the two takes on screen, as GET /api/takes/:id/components/:other does. */
export function useComponentDelta(a: Scene | undefined, b: Scene | undefined, from: string, to: string, list: ComponentList = "furniture") {
  return useMemo(() => (a && b && a.id === b.id ? revisionDelta({ takeId: from, scene: a }, { takeId: to, scene: b }, list) : null), [a, b, from, to, list]);
}

const LISTS = {
  furniture: {
    id: "component-changes", title: "Components", differ: "Components that differ", same: "Unchanged components",
    empty: "No furniture or props on the schedule in either take.", note: "Walls, platforms, stairs, columns, seating and light fixtures are under Building and stage.",
    once: "on the schedule in one take only", only: "on the furniture schedule only in Take",
  },
  building: {
    id: "building-changes", title: "Building and stage", differ: "Building and stage elements that differ", same: "Unchanged building and stage elements",
    empty: "No walls, openings, platforms, stairs, columns, seating, bars or fixtures in either take.", note: "Cameras, figures and sound are not listed here.",
    once: "listed here in one take only", only: "listed here only in Take",
  },
} as const;

/** Drawn again only when the takes or the scene change: the wipe beside it moves often. */
export const ComponentChanges = memo(function ComponentChanges({ a, b, delta, scene, onShow, list = "furniture" }: {
  a: Side; b: Side; delta: RevisionDelta | null;
  /** The working scene: a piece can be shown there only while it is in it. */
  scene: Scene;
  onShow?: (objectId: string) => void;
  list?: ComponentList;
}) {
  const ids = useId(), say = LISTS[list];
  const live = useMemo(() => new Map(scene.objects.map((o) => [o.id, o])), [scene.objects]);
  const both = useMemo(() => { const inB = new Set(b.snapshot.objects.map((o) => o.id)); return new Set(a.snapshot.objects.map((o) => o.id).filter((id) => inB.has(id))); }, [a.snapshot, b.snapshot]);
  if (!delta) return null;
  const partName = (id: string) => {
    const part = [...b.snapshot.objects, ...a.snapshot.objects].find((o) => o.id === id), name = part?.params?.name;
    return typeof name === "string" && name ? name : part?.name ?? "Part";
  };
  const differ = delta.lines.filter((l) => l.change !== "preserved"), same = delta.lines.filter((l) => l.change === "preserved");
  // In both takes, but on this list in only one of them: a new name or role did that, nothing was added or removed.
  const relisted = (line: ComponentLine) => line.change !== "changed" && line.change !== "preserved" && both.has(line.id);
  const counts = ([["changed", "changed"], ["added", "added"], ["removed", "removed"], ["listed", say.once], ["preserved", "unchanged"]] as const)
    .map(([k, word]) => [delta.lines.filter((l) => (relisted(l) ? "listed" : l.change) === k).length, word] as const).filter(([n]) => n).map(([n, word]) => `${n} ${word}`);
  return (
    <section aria-labelledby={ids} data-testid={say.id} className="space-y-1 text-xs">
      <h3 id={ids} className="font-serif text-lg">{say.title}</h3>
      <p className="text-muted-foreground">
        {counts.length ? `${counts.join(" · ")} from Take ${a.number} to Take ${b.number}. Moving a piece is not counted.` : say.empty}{" "}
        {say.note}
      </p>
      {differ.length > 0 && (
        <ul aria-label={say.differ} className="font-mono">
          {differ.map((line) => {
            const piece = (line.after ?? line.before)!;
            const now = live.get(line.id);
            return (
              <li key={line.id} data-change={line.change} className="flex flex-wrap items-start gap-x-3 gap-y-1 border-t py-1">
                <span className="w-16 shrink-0 capitalize">{relisted(line) ? "Listing" : line.change}</span>
                <div className="min-w-0 flex-[1_1_12rem] break-words">
                  <p>{piece.item}</p>
                  <ul className="text-muted-foreground">
                    {line.before && line.after
                      ? details(line, partName).map((d, i) => <li key={i}><span className="text-foreground">{d.field}</span> · {d.text}</li>)
                      : <li>{size(piece.size)} · {finishes(piece, partName)}</li>}
                    <li>{relisted(line) ? `In both takes · ${say.only} ${line.after ? b.number : a.number}` : line.before && line.after ? `In Take ${a.number} and Take ${b.number}` : `Only in Take ${line.after ? b.number : a.number}`}</li>
                  </ul>
                </div>
                {onShow && (now
                  ? <><Button size="sm" variant="ghost" type="button" className="min-h-11 md:min-h-8" aria-label={`Show in scene: ${piece.item}`} onClick={() => onShow(line.id)}>Show in scene</Button>{!now.visible && <span className="text-muted-foreground">Hidden in the working scene</span>}</>
                  : <span className="text-muted-foreground">Not in the working scene</span>)}
              </li>
            );
          })}
        </ul>
      )}
      {same.length > 0 && (
        <details className="group">
          <summary className="flex min-h-11 cursor-pointer items-center gap-1 text-muted-foreground md:min-h-8"><span aria-hidden className="group-open:rotate-90">▸</span>{same.length} unchanged</summary>
          <ul aria-label={say.same} className="font-mono text-muted-foreground">
            {same.map((line) => <li key={line.id} className="border-t py-1"><span className="text-foreground">{line.after!.item}</span> · {size(line.after!.size)} · {finishes(line.after!, partName)}</li>)}
          </ul>
        </details>
      )}
    </section>
  );
});
