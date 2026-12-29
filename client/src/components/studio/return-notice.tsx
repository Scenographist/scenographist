/** #156 and #5: after Field or Advanced, say once what was kept. The workspace
 * itself is as it was. */
import type { ReactNode } from "react";
import type { Scene, SceneObject } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { formatLength } from "@/lib/units";
import { cn } from "@/lib/utils";

export function ReturnNotice({ testId, className, onDismiss, children }: { testId: string; className?: string; onDismiss: () => void; children: ReactNode }) {
  return (
    <div role="status" data-testid={testId} className={cn("flex flex-wrap items-center gap-2 border-b bg-card px-3 py-1 text-xs", className)}>
      <div className="min-w-0 flex-1">{children}</div>
      <Button size="sm" variant="ghost" type="button" className="min-h-9 max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11" onClick={onDismiss}>Dismiss</Button>
    </div>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What changed between two states of the scene, the selection by name and the
 * value it replaced, the rest as a count. */
export function describeEdits(before: SceneObject[], after: SceneObject[], selected: string[]): string[] {
  const was = new Map(before.map((o) => [o.id, o])), now = new Map(after.map((o) => [o.id, o]));
  const said: string[] = [];
  const id = selected.length === 1 ? selected[0] : undefined;
  const a = id ? was.get(id) : undefined, b = id ? now.get(id) : undefined;
  if (a && b && !same(a, b)) {
    for (const [name, axis] of [["Width", "width"], ["Depth", "depth"], ["Height", "height"]] as const)
      if (a.size[axis] !== b.size[axis]) said.push(`${name} ${formatLength(a.size[axis], undefined, 2)} → ${formatLength(b.size[axis], undefined, 2)}`);
    if (a.name !== b.name) said.push(`renamed from ${a.name}`);
    if (!same(a.position, b.position)) said.push("moved");
    if (!same(a.rotation, b.rotation)) said.push("rotated");
    if (!said.length) said.push(`${b.name} edited`);
  }
  const others = after.filter((o) => o.id !== id && was.has(o.id) && !same(was.get(o.id), o)).length;
  const added = after.filter((o) => !was.has(o.id)).length, removed = before.filter((o) => !now.has(o.id)).length;
  const count = (n: number, what: string) => `${n} ${n === 1 ? "object" : "objects"} ${what}`;
  if (others) said.push(count(others, "edited").replace(/^(\d+) /, id && said.length ? "$1 other " : "$1 "));
  if (added) said.push(count(added, "added"));
  if (removed) said.push(count(removed, "removed"));
  return said;
}

export interface GuidedReturn { sceneId: string; edits: string[]; objects: string }

export function GuidedReturnNotice({ scene, selected, tool, back, canUndo, phone = false, onDismiss }: {
  scene: Scene; selected: string[]; tool: string; back: GuidedReturn; canUndo: boolean; /** On the scene, not above it. */ phone?: boolean; onDismiss: () => void;
}) {
  const object = selected.length === 1 ? scene.objects.find((o) => o.id === selected[0]) : undefined;
  const kept = ["Camera", tool !== "select" && `${tool[0].toUpperCase()}${tool.slice(1)} tool`, canUndo && "undo"].filter(Boolean) as string[];
  return (
    <ReturnNotice testId="guided-return-notice" onDismiss={onDismiss}
      // On a wide screen, a strip above the scene: with large text no corner of the scene is free. On a phone it lies on
      // the scene, under the scene controls; held sideways beside them, clear of the Plan zoom.
      className={cn(phone && ["absolute inset-x-2 top-14 z-20 rounded-md border md:left-auto md:max-w-[min(21rem,calc(100%-1rem))]",
        "[@media(min-width:560px)_and_(max-width:1023px)_and_(max-height:500px)]:left-auto [@media(min-width:560px)_and_(max-width:1023px)_and_(max-height:500px)]:top-2 [@media(min-width:560px)_and_(max-width:1023px)_and_(max-height:500px)]:max-w-[min(21rem,calc(100%-112px-4rem))]"])}>
      <p><span aria-hidden>✓ </span>Back in the simple Studio{object ? ` · ${object.name} still selected` : selected.length > 1 ? ` · ${selected.length} objects still selected` : ""}</p>
      <p className="text-muted-foreground">{kept.length > 1 ? `${kept.slice(0, -1).join(", ")} and ${kept.at(-1)}` : kept[0]} kept</p>
      {back.edits.length > 0 && <p>Changed in the full workspace: {back.edits.join(", ")}{canUndo ? " · Undo reverts your last edit" : ""}</p>}
    </ReturnNotice>
  );
}
