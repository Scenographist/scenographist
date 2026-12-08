/**
 * Studio shell states that sit around the workspace: a scene that failed to
 * load, an edit the server refused and rolled back, and the Dress mode note
 * for a scene with nothing dressed yet.
 */
import { useEffect, useRef } from "react";
import { Link } from "wouter";
import type { Scene, SceneOp } from "@shared/scene";
import { dressableObjects, objectsToDress } from "@shared/dress";
import type { RefusedEdit } from "@/hooks/use-scene";
import { Button } from "@/components/ui/button";
import { formatLength } from "@/lib/units";

export function SceneLoadFailed({
  error,
  onRetry,
  onNewScene,
  retrying = false,
}: {
  error: Error | null;
  onRetry: () => void;
  onNewScene: () => void;
  retrying?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const notFound = !error || /^404\b/.test(error.message);
  return (
    <div className="p-8 space-y-4 font-mono text-sm" role="alert">
      <h2 ref={heading} tabIndex={-1} className="font-serif text-2xl focus:outline-none">
        {notFound ? "Scene not found" : "Scene could not be opened"}
      </h2>
      {notFound ? (
        <p className="text-muted-foreground">
          It may have been deleted, or the link belongs to another account.
        </p>
      ) : (
        <>
          <p>{error.message}</p>
          <p className="text-muted-foreground">
            Nothing was changed. Retrying usually works.
          </p>
        </>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={onRetry} disabled={retrying}>
          {retrying ? "Retrying…" : "Retry"}
        </Button>
        <Link href="/studio" className="underline">
          All scenes
        </Link>
        <Button variant="outline" onClick={onNewScene}>
          New empty scene
        </Button>
      </div>
    </div>
  );
}

const point = (x: number, z: number) => `${formatLength(x)}, ${formatLength(z)}`;

/** One line per refused operation, in plain words, for the rollback notice. */
export function describeOp(scene: Scene, op: SceneOp): string {
  if (op.type === "add") {
    const o = op.object;
    return `Add ${o.name} · ${formatLength(o.size.width)} × ${formatLength(o.size.depth)} at ${point(o.position.x, o.position.z)}`;
  }
  if (op.type === "set scene setting") return `Change scene setting ${op.key}`;
  const name = scene.objects.find((o) => o.id === op.id)?.name ?? op.id;
  switch (op.type) {
    case "move":
      return `Move ${name} to ${point(op.position.x, op.position.z)}`;
    case "resize":
      return `Resize ${name} to ${formatLength(op.size.width)} × ${formatLength(op.size.depth)} × ${formatLength(op.size.height)}`;
    case "rotate":
      return `Rotate ${name} to ${Math.round((op.rotation.y * 180) / Math.PI)}°`;
    case "remove":
      return `Remove ${name}`;
    default:
      return `${op.type[0].toUpperCase()}${op.type.slice(1)} · ${name}`;
  }
}

/** Ids of the objects a batch touches, in order, without repeats. */
export function opTargets(ops: SceneOp[]): string[] {
  const ids = ops.flatMap((op) =>
    op.type === "add" ? [op.object.id] : "id" in op ? [op.id] : [],
  );
  return Array.from(new Set(ids));
}

export function RefusedEditBanner({
  scene,
  refused,
  onConsole,
  onDismiss,
}: {
  scene: Scene;
  refused: RefusedEdit;
  onConsole: () => void;
  onDismiss: () => void;
}) {
  const added = new Map(
    refused.ops.flatMap((op) => (op.type === "add" ? [[op.object.id, op.object.name] as const] : [])),
  );
  const names = opTargets(refused.ops).map(
    (id) => scene.objects.find((o) => o.id === id)?.name ?? added.get(id) ?? id,
  );
  return (
    <div
      role="alert"
      className="absolute top-3 left-3 right-3 z-10 border border-destructive/60 bg-background/95 p-3 text-xs font-mono space-y-1 rounded-[4px]"
    >
      <p className="text-destructive">
        Edit rolled back{names.length ? ` · ${names.join(", ")}` : ""}
      </p>
      <ul className="text-muted-foreground">
        {refused.ops.slice(0, 4).map((op, i) => (
          <li key={i}>{describeOp(scene, op)}</li>
        ))}
        {refused.ops.length > 4 && <li>and {refused.ops.length - 4} more</li>}
      </ul>
      <p>{refused.message}</p>
      <p className="text-muted-foreground">The scene is as it was before this edit.</p>
      <div className="flex gap-2 pt-1">
        <Button size="sm" variant="outline" onClick={onConsole}>
          Open console
        </Button>
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}

/** Dress mode with objects but nothing dressed: a note that never blocks the viewport. */
export function DressEmptyNote({
  scene,
  onDressAll,
  onSelect,
}: {
  scene: Scene;
  onDressAll: () => void;
  onSelect: (id: string) => void;
}) {
  const all = dressableObjects(scene);
  if (!all.length || all.some((o) => o.status !== "blockout")) return null;
  const first = objectsToDress(scene)[0];
  return (
    <div
      role="note"
      aria-label="Nothing dressed yet"
      className="flex flex-wrap items-center gap-3 border-b px-3 py-1.5 text-xs font-mono"
    >
      {/* Narrow screens leave little height above the command rail, so the
          note keeps to one row there: a short count and short labels. */}
      <span className="md:hidden">
        0 of {all.length} dressed
      </span>
      <span className="hidden md:inline">
        Nothing dressed yet · 0 of {all.length}
      </span>
      <span className="hidden md:inline text-muted-foreground">
        Select a grey object to generate it, or dress them all at once.
      </span>
      <span className="ml-auto flex gap-2">
        <Button size="sm" variant="outline" onClick={onDressAll}>
          Dress all…
        </Button>
        {first && (
          <Button size="sm" variant="ghost" onClick={() => onSelect(first.id)}>
            Select{" "}<span className="hidden md:inline">{first.name}</span>
          </Button>
        )}
      </span>
    </div>
  );
}
