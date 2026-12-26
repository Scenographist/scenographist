/**
 * #23 material palette: every material in the scene with a shaded sphere,
 * where it is used and a count, derived from the document. Writes are scene
 * operations; init and replace use the server routes that build one batch.
 */
import { useEffect, useRef, useState } from "react";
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
import { serverReason } from "@/hooks/use-scene";
import { Button } from "@/components/ui/button";
import { useMaterialHistory } from "./material-history";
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
  onDressMode,
}: {
  scene: Scene;
  onEdit: (ops: SceneOp[]) => void;
  /** Select every surface (object or part id) that uses a material. */
  onSelect: (ids: string[]) => void;
  disabled: boolean;
  /** An all-grey scene has no materials yet; this goes to Dress mode. */
  onDressMode?: () => void;
}) {
  const client = useQueryClient();
  const palette = paletteOf(scene);
  const usage = materialUsage(scene, true);
  const history = useMaterialHistory(scene);
  const [replacing, setReplacing] = useState<{ from: string; to: string; count: number | null; sceneId:string; revision:number; affected:Array<{id:string;name:string;inherited?:boolean}> } | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  // A failed apply is shown inside the Replace dialog, not at the bottom.
  const [applyError, setApplyError] = useState("");
  const [applying, setApplying] = useState(false);
  const counting = useRef(0), activeWork = useRef(0), sceneIdentity = useRef(scene.id);
  sceneIdentity.current = scene.id;
  useEffect(() => { counting.current++; activeWork.current++; setReplacing(null); setError(''); setWorking(false); setApplyError(''); setApplying(false); }, [scene.id]);
  const refresh = () => client.invalidateQueries({ queryKey: ["/api/scenes", scene.id] });
  const run = async (fn: () => Promise<unknown>) => {
    const ticket=++activeWork.current, owner=scene.id;
    setError("");
    setWorking(true);
    try {
      await fn();
    } catch (e) {
      if(ticket===activeWork.current && owner===sceneIdentity.current) setError(serverReason(e instanceof Error ? e.message : "Refused"));
    } finally {
      if(ticket===activeWork.current && owner===sceneIdentity.current) setWorking(false);
      await refresh();
    }
  };
  const preview = (from:string,to:string) => {
    const request=++counting.current;
    setError("");
    setReplacing({from,to,count:null,sceneId:scene.id,revision:scene.revision,affected:[]});
    void apiRequest("POST", `/api/scenes/${scene.id}/materials/replace`, {
      baseRevision:scene.revision,from,to:to||null,dryRun:true,
    }).then(res=>res.json()).then(({changed,revision=scene.revision,affected=usage.get(from)?.surfaces.map(s=>({id:s.partId??s.objectId,name:s.name,inherited:s.inherited}))??[]})=>{
      if(counting.current===request && sceneIdentity.current===scene.id) setReplacing(current=>current?.from===from?{...current,count:changed,revision,affected}:current);
    }).catch((e:unknown)=>{if(counting.current===request && sceneIdentity.current===scene.id)setError(e instanceof Error?serverReason(e.message):'Could not preview surfaces');});
  };
  if (!palette && usage.size === 0)
    return (
      <section aria-label="Material palette" className="p-3 text-xs font-mono space-y-2">
        <h3 className="uppercase tracking-wider">Materials</h3>
        <p>No materials yet</p>
        <p className="text-muted-foreground">
          Blockout primitives are grey. Materials appear here once objects are
          dressed, and a palette can then keep them consistent.
        </p>
        {onDressMode && (
          <Button size="sm" onClick={onDressMode}>
            Go to Dress mode
          </Button>
        )}
      </section>
    );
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
  const materialName = (id: string) =>
    id ? (palette.materials.find((m) => m.id === id)?.name ?? id) : "no material";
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
          const surfaceNames = use?.surfaces.slice(0, 3).map((s) => s.name).join(", ") || "unused";
          return (
            <li key={m.id} className="flex items-center gap-2">
              <button
                className="flex flex-1 items-center gap-2 text-left"
                aria-label={`Select surfaces using ${m.name} ${surfaceNames} ${use?.count ?? 0}`}
                onClick={() => onSelect(use?.surfaces.map((s) => s.partId ?? s.objectId) ?? [])}
              >
                <span aria-hidden className="inline-block h-5 w-5 rounded-full" style={sphereStyle(m)} />
                <span className="flex-1 truncate">{m.name}</span>{" "}
                <span className="text-muted-foreground truncate max-w-[40%]">
                  {surfaceNames}
                </span>{" "}
                <span data-testid={`count-${m.id}`}>{use?.count ?? 0}</span>
              </button>
              <button
                className="underline"
                disabled={disabled || working || !use}
                onClick={() => {
                  preview(m.id, palette.materials.find((x) => x.id !== m.id)?.id ?? "");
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
              disabled={applying}
              onChange={(e) => { setApplyError(""); preview(replacing.from, e.target.value); }}
            >
              <option value="">No material</option>
              {palette.materials.filter((x) => x.id !== replacing.from).map((x) => (
                <option key={x.id} value={x.id}>{x.name}</option>
              ))}
            </select>
          </label>
          <p>
            {replacing.count === null ? "Counting surfaces…" : `${replacing.count} explicit assignment${replacing.count === 1 ? "" : "s"} will change; ${replacing.affected.length} object${replacing.affected.length === 1 ? "" : "s"} or part${replacing.affected.length === 1 ? "" : "s"} affected.`}
          </p>
          <ul aria-label="Affected material surfaces" className="max-h-40 overflow-auto">
            {replacing.affected.map(surface => <li key={surface.id}>{surface.name} · {surface.id}{surface.inherited ? ' · inherits assignment' : ''}</li>)}
          </ul>
          {(replacing.sceneId !== scene.id || replacing.revision !== scene.revision) && !applying && <p role="alert">Scene changed. Cancel and refresh the replacement preview.</p>}
          {applying && (
            <p role="status">
              Replacing {materialName(replacing.from)} → {materialName(replacing.to)} on {replacing.count ?? 0} surface{replacing.count === 1 ? "" : "s"}…
            </p>
          )}
          {applyError && !applying && (
            <div role="alert" className="space-y-1 border border-destructive/60 p-2 rounded-[4px]">
              <p className="text-destructive">Replace failed · nothing changed</p>
              <p>{applyError}</p>
            </div>
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={disabled || working || !replacing.count || (replacing.sceneId !== scene.id || replacing.revision !== scene.revision)}
              onClick={() => {
                const request = { from: replacing.from, to: replacing.to, revision: replacing.revision };
                setApplyError("");
                setApplying(true);
                void run(async () => {
                  try {
                    const response = await apiRequest("POST", `/api/scenes/${scene.id}/materials/replace`, {
                      baseRevision: request.revision, from: request.from, to: request.to || null,
                    });
                    const result = await response.json();
                    history.record(scene, result.scene, 'material replacement');
                    counting.current++;
                    setReplacing(null);
                  } catch (e) {
                    setApplyError(serverReason(e instanceof Error ? e.message : "Refused"));
                  } finally {
                    setApplying(false);
                  }
                });
              }}
            >
              {applyError ? "Retry" : `Replace ${replacing.count ?? ""}`}
            </Button>
            <Button size="sm" variant="outline" disabled={applying} onClick={() => { counting.current++; setReplacing(null); setError(""); setApplyError(""); }}>Cancel</Button>
          </div>
        </div>
      )}
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={disabled || working || !history.canUndo} onClick={() => run(history.undo)}>Undo material change</Button>
        <Button size="sm" variant="outline" disabled={disabled || working || !history.canRedo} onClick={() => run(history.redo)}>Redo material change</Button>
      </div>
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
