/**
 * Takes panel (#10): a version tree with branches, a contact sheet rendered
 * from one stored camera, and a compare view with a wipe and a tinted overlay
 * over a list of differences. Opened from the top bar, with t, or from the
 * command palette.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as THREE from "three";
import type { Scene } from "@shared/scene";
import {
  describeDifference,
  takesSettings,
  type Take,
  type TakeDifference,
} from "@shared/takes";
import { apiRequest } from "@/lib/queryClient";
import { registerShortcut } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { Input } from "@/components/ui/input";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Viewport, type ViewportExtras } from "@/components/studio/viewport";

const THUMB = { width: 320, height: 200 };
const assetUrl = (key: string) =>
  `/api/assets/${key.split("/").map(encodeURIComponent).join("/")}`;

interface TakeList {
  takes: Take[];
}

export function takeLink(sceneId: string, takeId: string) {
  return `${location.origin}/studio/${sceneId}?take=${encodeURIComponent(takeId)}`;
}

/** Depth-first order with a branch column: the first child continues the line. */
export function takeTree(takes: Take[]) {
  const children = new Map<string | null, Take[]>();
  for (const t of takes) {
    const list = children.get(t.parentTakeId) ?? [];
    list.push(t);
    children.set(t.parentTakeId, list);
  }
  const out: { take: Take; column: number }[] = [];
  const walk = (parent: string | null, column: number) => {
    (children.get(parent) ?? []).forEach((take, i) => {
      out.push({ take, column: column + (i > 0 ? 1 : 0) });
      walk(take.id, column + (i > 0 ? 1 : 0));
    });
  };
  walk(null, 0);
  // Orphans (parent deleted) still show.
  for (const t of takes) if (!out.some((o) => o.take.id === t.id)) out.push({ take: t, column: 0 });
  return out;
}

function useTake(id: string | null) {
  return useQuery<Take>({ queryKey: [`/api/takes/${id}`], enabled: !!id, staleTime: Infinity });
}

/** Renders one take's snapshot from the stored camera and attaches the PNG. */
function ThumbnailRenderer({ take, scene, onDone }: { take: Take; scene: Scene; onDone: () => void }) {
  const full = useTake(take.id);
  const camera = takesSettings(scene).camera;
  const done = useRef(false);
  if (!full.data?.snapshot) return null;
  return (
    <div style={{ position: "fixed", left: -10000, top: 0, ...THUMB }} aria-hidden>
      <Viewport
        scene={full.data.snapshot}
        assetUrl={assetUrl}
        readOnly
        cameraPose={camera}
        onReady={(canvas) => {
          // Give stored models a moment to load before the capture.
          setTimeout(() => {
            if (done.current) return;
            done.current = true;
            canvas.toBlob(async (blob) => {
              try {
                if (!blob) throw new Error("No image");
                const res = await fetch("/api/assets", {
                  method: "POST",
                  credentials: "include",
                  headers: { "Content-Type": "image/png" },
                  body: blob,
                });
                if (!res.ok) throw new Error(String(res.status));
                await apiRequest("PATCH", `/api/takes/${take.id}`, {
                  thumbnailKey: (await res.json()).key,
                });
              } catch {
                // The tile keeps its placeholder; the next panel open retries.
              } finally {
                onDone();
              }
            }, "image/png");
          }, 1500);
        }}
      />
    </div>
  );
}

function Tile({ take, selected, onToggle }: { take: Take; selected?: boolean; onToggle?: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={selected}
      className={`border text-left text-[11px] font-mono ${selected ? "border-primary ring-1 ring-primary" : ""}`}
    >
      {take.thumbnailUrl ? (
        <img
          alt={`${take.name} thumbnail`}
          src={take.thumbnailUrl}
          width={THUMB.width}
          height={THUMB.height}
          className="w-full aspect-[8/5] object-cover"
        />
      ) : (
        <div className="w-full aspect-[8/5] bg-muted grid place-items-center text-muted-foreground">
          Rendering…
        </div>
      )}
      <span className="block p-1">
        Take {take.number} · {take.name}
      </span>
    </button>
  );
}

/** Tint the objects that differ between the two takes. */
function tintExtras(diff: TakeDifference[]): ViewportExtras {
  const colours: Record<TakeDifference["kind"], number> = {
    moved: 0xe9c97c,
    resized: 0x7cc4e9,
    swapped: 0xc97ce9,
    added: 0x88e9bd,
    removed: 0xe97c7c,
  };
  return ({ roots }) => {
    for (const d of diff) {
      const root = roots.get(d.objectId);
      root?.traverse((node) => {
        const mesh = node as THREE.Mesh;
        if (!mesh.isMesh) return;
        const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
        if (material?.emissive) {
          mesh.material = material.clone();
          (mesh.material as THREE.MeshStandardMaterial).emissive.setHex(colours[d.kind]);
          (mesh.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.6;
        }
      });
    }
  };
}

function differenceValue(d: TakeDifference) {
  if (d.kind === "moved")
    return `Δ ${formatLength(d.distance!)} (x ${formatLength(d.delta!.x)}, y ${formatLength(d.delta!.y)}, z ${formatLength(d.delta!.z)})${d.rotation ? `, turned ${d.rotation.y.toFixed(1)}°` : ""}`;
  if (d.kind === "resized")
    return `${formatLength(d.before!.width)} × ${formatLength(d.before!.depth)} × ${formatLength(d.before!.height)} → ${formatLength(d.after!.width)} × ${formatLength(d.after!.depth)} × ${formatLength(d.after!.height)}`;
  return "";
}

export function Compare({ a, b, scene }: { a: Take; b: Take; scene: Scene }) {
  const [mode, setMode] = useState<"wipe" | "overlay">("wipe"),
    [split, setSplit] = useState(50);
  const left = useTake(a.id),
    right = useTake(b.id);
  const diff = useQuery<{ differences: TakeDifference[] }>({
    queryKey: [`/api/takes/${a.id}/diff/${b.id}`],
  });
  const camera = takesSettings(scene).camera;
  const box = useRef<HTMLDivElement>(null);
  const extras = useMemo(() => tintExtras(diff.data?.differences ?? []), [diff.data]);
  if (!left.data?.snapshot || !right.data?.snapshot) return <p role="status">Loading takes…</p>;
  const drag = (e: React.PointerEvent) => {
    const rect = box.current!.getBoundingClientRect();
    setSplit(Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100)));
  };
  return (
    <section aria-label="Compare takes" className="space-y-2">
      <div className="flex gap-1 text-xs">
        <span className="mr-2">
          Take {a.number} ↔ Take {b.number}
        </span>
        {(["wipe", "overlay"] as const).map((m) => (
          <Button key={m} size="sm" variant={mode === m ? "secondary" : "ghost"} onClick={() => setMode(m)} className="capitalize">
            {m}
          </Button>
        ))}
      </div>
      <div ref={box} className="relative h-72 border select-none">
        {mode === "wipe" ? (
          <>
            <div className="absolute inset-0">
              <Viewport scene={left.data.snapshot} assetUrl={assetUrl} readOnly cameraPose={camera} />
            </div>
            <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${split}%)` }}>
              <Viewport scene={right.data.snapshot} assetUrl={assetUrl} readOnly cameraPose={camera} />
            </div>
            <div
              role="slider"
              aria-label="Wipe position"
              aria-valuenow={Math.round(split)}
              aria-valuemin={0}
              aria-valuemax={100}
              tabIndex={0}
              className="absolute top-0 bottom-0 w-1 bg-primary cursor-ew-resize"
              style={{ left: `${split}%` }}
              onPointerDown={(e) => (e.target as HTMLElement).setPointerCapture(e.pointerId)}
              onPointerMove={(e) => e.buttons === 1 && drag(e)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") setSplit((v) => Math.max(0, v - 5));
                if (e.key === "ArrowRight") setSplit((v) => Math.min(100, v + 5));
              }}
            />
          </>
        ) : (
          <Viewport scene={right.data.snapshot} assetUrl={assetUrl} readOnly cameraPose={camera} extras={extras} />
        )}
      </div>
      <table className="w-full text-xs font-mono" aria-label="Differences">
        <tbody>
          {diff.data?.differences.length === 0 && (
            <tr>
              <td className="text-muted-foreground">No differences.</td>
            </tr>
          )}
          {diff.data?.differences.map((d, i) => (
            <tr key={i} className="border-t">
              <td className="py-1 pr-2 capitalize">{d.kind}</td>
              <td className="pr-2">{d.name}</td>
              <td className="pr-2">{differenceValue(d)}</td>
              <td className="text-right">
                <ProvenanceTag value={d.provenance} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function TakesPanel({
  scene,
  open,
  onOpenChange,
  initialTakeId,
}: {
  scene: Scene;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTakeId?: string | null;
}) {
  const client = useQueryClient();
  const key = [`/api/scenes/${scene.id}/takes`];
  const list = useQuery<TakeList>({ queryKey: key, enabled: open });
  const [view, setView] = useState<"tree" | "sheet">("tree"),
    [focus, setFocus] = useState<string | null>(initialTakeId ?? null),
    [picked, setPicked] = useState<string[]>([]),
    [renaming, setRenaming] = useState<string | null>(null),
    [error, setError] = useState(""),
    [rendering, setRendering] = useState<string | null>(null);
  useEffect(() => {
    if (initialTakeId) setFocus(initialTakeId);
  }, [initialTakeId]);
  const refresh = () =>
    client.invalidateQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" &&
        (q.queryKey[0] === key[0] || q.queryKey[0] === `/api/scenes/${scene.id}`),
    });
  const action = useMutation({
    mutationFn: async ({ method, path, body }: { method: string; path: string; body?: unknown }) =>
      (await apiRequest(method, path, body ?? {})).json(),
    onSuccess: () => {
      setError("");
      void refresh();
    },
    onError: (e: Error) => setError(e.message),
  });
  const takes = list.data?.takes ?? [];
  const focused = takes.find((t) => t.id === focus) ?? takes.find((t) => t.current);
  const run = (path: string, body?: unknown, method = "POST") => action.mutate({ method, path, body });
  // Palette entries for the panel's actions, on the focused take.
  useEffect(() => {
    if (!open || !focused) return;
    const off = [
      registerShortcut({ id: "takes-save", label: "Takes: save a take", key: "shift+t", run: () => run(`/api/scenes/${scene.id}/takes`) }),
      registerShortcut({ id: "takes-restore", label: `Takes: restore Take ${focused.number}`, key: "", run: () => run(`/api/takes/${focused.id}/restore`) }),
      registerShortcut({ id: "takes-branch", label: `Takes: branch from Take ${focused.number}`, key: "", run: () => run(`/api/takes/${focused.id}/branch`) }),
      registerShortcut({ id: "takes-approve", label: `Takes: approve Take ${focused.number}`, key: "", run: () => run(`/api/takes/${focused.id}/approve`) }),
      registerShortcut({ id: "takes-rename", label: `Takes: rename Take ${focused.number}`, key: "", run: () => setRenaming(focused.id) }),
      registerShortcut({ id: "takes-link", label: `Takes: copy link to Take ${focused.number}`, key: "", run: () => void navigator.clipboard?.writeText(takeLink(scene.id, focused.id)) }),
    ];
    return () => off.forEach((fn) => fn());
  }, [open, focused?.id, focused?.number, scene.id]);
  const missing = takes.find((t) => !t.thumbnailKey && t.id !== rendering);
  useEffect(() => {
    if (open && !rendering && missing) setRendering(missing.id);
  }, [open, rendering, missing?.id]);
  const renderingTake = takes.find((t) => t.id === rendering);
  const pair = picked.length === 2 ? picked.map((id) => takes.find((t) => t.id === id)!) : null;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-[720px] sm:max-w-[720px] overflow-auto font-mono">
        <SheetHeader>
          <SheetTitle>Takes</SheetTitle>
        </SheetHeader>
        {renderingTake && (
          <ThumbnailRenderer
            key={renderingTake.id}
            take={renderingTake}
            scene={scene}
            onDone={() => {
              setRendering(null);
              void client.invalidateQueries({ queryKey: key });
            }}
          />
        )}
        <div className="flex gap-1 my-3">
          <Button size="sm" variant={view === "tree" ? "secondary" : "ghost"} onClick={() => setView("tree")}>
            Tree
          </Button>
          <Button size="sm" variant={view === "sheet" ? "secondary" : "ghost"} onClick={() => setView("sheet")}>
            Contact sheet
          </Button>
          <Button size="sm" className="ml-auto" disabled={action.isPending} onClick={() => run(`/api/scenes/${scene.id}/takes`)}>
            Save take <kbd className="ml-2">⇧T</kbd>
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive mb-2">
            {error}
          </p>
        )}
        {action.isPending && <p role="status" className="text-xs">Working…</p>}
        {list.isLoading ? (
          <p role="status">Loading takes…</p>
        ) : list.error ? (
          <p role="alert">{list.error.message}</p>
        ) : view === "tree" ? (
          <>
            {takes.length === 1 && (
              <div className="border border-dashed p-4 text-xs mb-3 space-y-1">
                <p>This scene has one take.</p>
                <p className="text-muted-foreground">
                  Save a take before trying an option; restore or branch from any take later. Assets are stored
                  once, so a take costs almost nothing.
                </p>
              </div>
            )}
            <ol className="space-y-2" aria-label="Take tree">
              {takeTree(takes).map(({ take, column }) => (
                <li
                  key={take.id}
                  style={{ marginLeft: column * 24 }}
                  className={`border p-2 flex gap-3 ${focused?.id === take.id ? "border-primary" : ""}`}
                  onClick={() => setFocus(take.id)}
                >
                  {take.thumbnailUrl ? (
                    <img alt="" src={take.thumbnailUrl} className="w-24 aspect-[8/5] object-cover" />
                  ) : (
                    <div className="w-24 aspect-[8/5] bg-muted" />
                  )}
                  <div className="flex-1 min-w-0 text-xs space-y-1">
                    <div className="flex items-center gap-2">
                      {renaming === take.id ? (
                        <Input
                          autoFocus
                          aria-label="Take name"
                          defaultValue={take.name}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              run(`/api/takes/${take.id}`, { name: e.currentTarget.value }, "PATCH");
                              setRenaming(null);
                            }
                            if (e.key === "Escape") setRenaming(null);
                          }}
                        />
                      ) : (
                        <strong>
                          Take {take.number} · {take.name}
                        </strong>
                      )}
                      {take.current && <StatusLabel className="border-primary text-primary">Current</StatusLabel>}
                      {take.approved && <StatusLabel>Approved</StatusLabel>}
                    </div>
                    <p className="text-muted-foreground">
                      {take.author} · {new Date(take.createdAt).toLocaleString()}
                    </p>
                    <p>{take.summary}</p>
                    <div className="flex flex-wrap gap-1">
                      <Button size="sm" variant="ghost" onClick={() => run(`/api/takes/${take.id}/restore`)}>
                        Restore
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => run(`/api/takes/${take.id}/branch`)}>
                        Branch from here
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setRenaming(take.id)}>
                        Rename
                      </Button>
                      <Button size="sm" variant="ghost" disabled={take.approved} onClick={() => run(`/api/takes/${take.id}/approve`)}>
                        Approve
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void navigator.clipboard?.writeText(takeLink(scene.id, take.id))}>
                        Copy link
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground">
              Every tile is rendered from the same camera at {THUMB.width} × {THUMB.height}. Select two to compare.
            </p>
            <div className="grid grid-cols-3 gap-2" aria-label="Contact sheet">
              {takes.map((take) => (
                <Tile
                  key={take.id}
                  take={take}
                  selected={picked.includes(take.id)}
                  onToggle={() =>
                    setPicked((ids) =>
                      ids.includes(take.id) ? ids.filter((x) => x !== take.id) : [...ids, take.id].slice(-2),
                    )
                  }
                />
              ))}
            </div>
            {pair && <Compare a={pair[0]} b={pair[1]} scene={scene} />}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

export { describeDifference };
