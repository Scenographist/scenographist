/**
 * #23 material palette: every material in the scene with a shaded sphere,
 * where it is used and a count, derived from the document. Writes are scene
 * operations; init and replace use the server routes that build one batch.
 */
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  materialUsage,
  paletteOf,
  PARTS_MATERIALS_KEY,
  type Scene,
  type SceneMaterial,
  type SceneOp,
} from "@shared/scene";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

export function sphereStyle(m: Pick<SceneMaterial, "color" | "roughness" | "metalness">) {
  const highlight = m.metalness > 0.5 ? "#ffffff" : "rgba(255,255,255,0.85)";
  const spot = Math.round(10 + m.roughness * 30);
  return {
    background: `radial-gradient(circle at 35% 30%, ${highlight} 0%, ${m.color} ${spot}%, #000 ${m.metalness > 0.5 ? 85 : 120}%)`,
  };
}

export function MaterialPalette({
  scene,
  onEdit,
  onSelect,
  disabled,
}: {
  scene: Scene;
  onEdit: (ops: SceneOp[]) => void;
  /** Select every surface (object or part id) that uses a material. */
  onSelect: (ids: string[]) => void;
  disabled: boolean;
}) {
  const client = useQueryClient();
  const palette = paletteOf(scene);
  const usage = materialUsage(scene);
  const [replacing, setReplacing] = useState<{ from: string; to: string; count: number | null } | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const counting = useRef(0);
  const refresh = () => client.invalidateQueries({ queryKey: ["/api/scenes", scene.id] });
  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    setWorking(true);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refused");
    } finally {
      setWorking(false);
      await refresh();
    }
  };
  if (!palette)
    return (
      <section aria-label="Material palette" className="p-3 text-xs font-mono space-y-2">
        <h3 className="uppercase tracking-wider">Materials</h3>
        <p className="text-muted-foreground">
          {usage.size} material name{usage.size === 1 ? "" : "s"} in use. Create a palette to manage them.
        </p>
        <Button
          size="sm"
          disabled={disabled || working}
          onClick={() => run(() => apiRequest("POST", `/api/scenes/${scene.id}/materials/init`, { baseRevision: scene.revision }))}
        >
          Create palette
        </Button>
        {error && <p role="alert">{error}</p>}
      </section>
    );
  const setPalette = (next: typeof palette) =>
    onEdit([{ type: "set scene setting", key: PARTS_MATERIALS_KEY, value: next }]);
  return (
    <section aria-label="Material palette" className="p-3 text-xs font-mono space-y-2">
      <div className="flex justify-between items-center">
        <h3 className="uppercase tracking-wider">Materials</h3>
        <label className="flex items-center gap-2">
          Lock palette
          <Switch
            aria-label="Lock palette"
            checked={palette.locked}
            disabled={disabled || working}
            onCheckedChange={(locked) => setPalette({ ...palette, locked })}
          />
        </label>
      </div>
      {palette.locked && (
        <p className="text-muted-foreground">New generations in this scene are asked to use only these materials.</p>
      )}
      <ul className="space-y-1">
        {palette.materials.map((m) => {
          const use = usage.get(m.id);
          return (
            <li key={m.id} className="flex items-center gap-2">
              <button
                className="flex flex-1 items-center gap-2 text-left"
                aria-label={`Select surfaces using ${m.name}`}
                onClick={() => onSelect(use?.surfaces.map((s) => s.partId ?? s.objectId) ?? [])}
              >
                <span aria-hidden className="inline-block h-5 w-5 rounded-full" style={sphereStyle(m)} />
                <span className="flex-1 truncate">{m.name}</span>
                <span className="text-muted-foreground truncate max-w-[40%]">
                  {use?.surfaces.slice(0, 3).map((s) => s.name).join(", ") || "unused"}
                </span>
                <span data-testid={`count-${m.id}`}>{use?.count ?? 0}</span>
              </button>
              <button
                className="underline"
                disabled={disabled || working || !use}
                onClick={() => {
                  const request = ++counting.current;
                  setError("");
                  const to = palette.materials.find((x) => x.id !== m.id)?.id ?? "";
                  setReplacing({ from: m.id, to, count: null });
                  void apiRequest("POST", `/api/scenes/${scene.id}/materials/replace`, {
                    baseRevision: scene.revision, from: m.id, to: to || null, dryRun: true,
                  }).then((res) => res.json()).then(({ changed }: { changed: number }) => {
                    if (counting.current === request) setReplacing((current) => current?.from === m.id ? { ...current, count: changed } : current);
                  }).catch((e: unknown) => {
                    if (counting.current === request) setError(e instanceof Error ? e.message : "Could not count surfaces");
                  });
                }}
              >
                Replace
              </button>
              <button
                className="underline"
                disabled={disabled || working}
                onClick={() => {
                  const name = prompt("Rename material", m.name)?.trim();
                  if (name && name !== m.name)
                    setPalette({ ...palette, materials: palette.materials.map((x) => (x.id === m.id ? { ...x, name } : x)) });
                }}
              >
                Rename
              </button>
              <button
                className="underline"
                disabled={disabled || working}
                onClick={() => setPalette({ ...palette, materials: palette.materials.filter((x) => x.id !== m.id) })}
              >
                Delete
              </button>
            </li>
          );
        })}
      </ul>
      {replacing && (
        <div role="dialog" aria-label="Replace material" className="border p-2 space-y-2">
          <label className="block">
            Replace with
            <select
              aria-label="Replacement material"
              className="w-full border bg-background p-1"
              value={replacing.to}
              onChange={(e) => setReplacing({ ...replacing, to: e.target.value })}
            >
              <option value="">No material</option>
              {palette.materials.filter((x) => x.id !== replacing.from).map((x) => (
                <option key={x.id} value={x.id}>{x.name}</option>
              ))}
            </select>
          </label>
          <p>
            {replacing.count === null ? "Counting surfaces…" : `${replacing.count} surface${replacing.count === 1 ? "" : "s"} will change.`}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={disabled || working || !replacing.count}
              onClick={() =>
                run(async () => {
                  await apiRequest("POST", `/api/scenes/${scene.id}/materials/replace`, {
                    baseRevision: scene.revision, from: replacing.from, to: replacing.to || null,
                  });
                  setReplacing(null);
                })
              }
            >
              Replace {replacing.count ?? ""}
            </Button>
            <Button size="sm" variant="outline" onClick={() => { counting.current++; setReplacing(null); setError(""); }}>Cancel</Button>
          </div>
        </div>
      )}
      <Button
        size="sm"
        variant="outline"
        disabled={disabled || working}
        onClick={() => {
          const name = prompt("Material name")?.trim();
          if (!name) return;
          setPalette({
            ...palette,
            materials: [...palette.materials, { id: `mat-${crypto.randomUUID().slice(0, 8)}`, name, color: "#9a9a9a", roughness: 0.7, metalness: 0 }],
          });
        }}
      >
        New material
      </Button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
