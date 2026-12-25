import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import type { CadApplyInput, CadApplyReceipt, SavedCadParams } from "@shared/native-cad/saved";
import type { SceneObject } from "@shared/scene";
import { CadOpeningEditor, editableCadOpening, type CadOpeningPreview } from "./cad-opening-editor";
import { BoreFields, BoreReadout, boreWithEdits, defaultBoreRecipe, type BoreEdits } from "./cad-bore-fields";
import { PlanarSketchFields, planarSketch, planarSketchRecipe, sketchProblem } from "./cad-planar-sketch";

interface CadPreview {
  spec: SavedCadParams["recipe"];
  volumeM3: number;
  triangles?: number[][];
}

export function CadRecipeEditor({ sceneId, revision, objectId, object, saved, active = true, disabled, onSelect }: {
  sceneId: string;
  revision: number;
  objectId?: string;
  object?: SceneObject;
  saved?: SavedCadParams;
  active?: boolean;
  disabled?: boolean;
  onSelect?: (ids: string[]) => void;
}) {
  const opening = saved && object ? editableCadOpening(saved, object) : null;
  const savedBore = saved?.recipe.version === 3 && saved.recipe.kind === "plate-bore" ? saved.recipe : undefined;
  const [expanded, setExpanded] = useState(!!saved && !opening);
  const savedProfile = saved?.recipe.version === 2 ? saved.recipe : undefined;
  const [format, setFormat] = useState(savedBore ? "hole" : savedProfile ? "planar" : saved ? "recipe" : "dimensions");
  const [description, setDescription] = useState("panel width 2m depth 10cm height 1m");
  const [recipe, setRecipe] = useState(saved ? JSON.stringify(saved.recipe, null, 2) : "");
  const [boreEdits, setBoreEdits] = useState<BoreEdits>({});
  const [sketch, setSketch] = useState(() => planarSketch(savedProfile));
  const [preview, setPreview] = useState<(CadPreview & { revision: number }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const retry = useRef<CadApplyInput | null>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const running = useRef(false);
  const client = useQueryClient();
  const base = `/api/scenes/${sceneId}/cad-parts`;
  const historyKey = [`${base}/${objectId}/history`];
  const history = useQuery<CadApplyReceipt[]>({ queryKey: historyKey, enabled: expanded && !!objectId });

  function invalidatePreview() {
    setPreview(null);
    setError("");
  }

  async function run<T>(action: () => Promise<T>): Promise<T | undefined> {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      return await action();
    } catch (error) {
      setError(error instanceof Error ? serverReason(error.message) : "CAD request failed");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function evaluate() {
    setPreview(null);
    void run(async () => {
      const spec = format === "hole" ? boreWithEdits(savedBore ?? defaultBoreRecipe, boreEdits)
        : format === "planar" ? planarSketchRecipe(sketch) : format === "recipe" ? JSON.parse(recipe) : undefined;
      const route = spec?.version === 2 || spec?.version === 3 ? "native-preview" : "preview";
      const input = format === "dimensions" ? { description } : { spec };
      const response = await fetch(`${base}/${route}`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error ?? `Preview failed (${response.status})`);
      }
      const result: CadPreview = await response.json();
      setPreview({ ...result, revision });
    });
  }

  function apply(input: CadApplyInput) {
    void run(async () => {
      retry.current = input;
      const response = await fetch(`${base}/apply`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!response.ok) {
        if (response.status < 500) retry.current = null;
        const body = await response.json().catch(() => null);
        if (response.status === 409) void client.invalidateQueries({ queryKey: ["/api/scenes", sceneId] });
        throw new Error(body?.error ?? `Save failed (${response.status})`);
      }
      const receipt: CadApplyReceipt = await response.json();
      retry.current = null;
      setRecipe(JSON.stringify(receipt.params.recipe, null, 2));
      setBoreEdits({});
      if (format === "hole" && (receipt.params.recipe.version !== 3 || receipt.params.recipe.kind !== "plate-bore")) setFormat("recipe");
      if (receipt.params.recipe.version === 2) setSketch(planarSketch(receipt.params.recipe));
      else if (format === "planar") setFormat("recipe");
      setPreview(null);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["/api/scenes", sceneId] }),
        client.invalidateQueries({ queryKey: historyKey }),
      ]);
      onSelect?.([receipt.objectId]);
    });
  }

  return (
    <div className="space-y-2 text-xs">
      {opening && saved && object && (
        <CadOpeningEditor object={object} saved={saved} opening={opening} revision={revision} active={active}
          busy={busy} blocked={!!disabled || busy || !!retry.current}
          onStart={() => { setExpanded(false); invalidatePreview(); }}
          onInput={() => setError("")}
          onPreview={spec => run(async () => {
            const response = await apiRequest("POST", `${base}/preview`, { spec });
            return response.json() as Promise<CadOpeningPreview>;
          })}
          onApply={apply} />
      )}
      <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)} className="space-y-2 border-t pt-3">
        <summary className="cursor-pointer font-medium">{opening ? "CAD details" : saved ? "CAD features" : "Parametric CAD"}</summary>
        <p className="text-muted-foreground">Metre-based recipes. Review dimensions and fabrication before use.</p>
        {saved && <p>{saved.featureIds.join(", ")} · {saved.volumeM3.toPrecision(5)} m³</p>}
        {savedBore && <BoreReadout spec={savedBore} />}
        <fieldset disabled={disabled || busy || !!retry.current} className="space-y-2">
          <label className="block">
            CAD input
            <select value={format} onChange={event => { setFormat(event.target.value); invalidatePreview(); }}
              className="block w-full rounded border bg-background p-2">
              <option value="dimensions">Explicit dimensions</option>
              <option value="hole">Round through-hole</option>
              {(!saved || savedProfile) && <option value="planar">Planar profile</option>}
              <option value="recipe">Recipe JSON</option>
            </select>
          </label>
          {format === "dimensions" ? (
            <label className="block">
              Part dimensions
              <Input value={description} onChange={event => { setDescription(event.target.value); invalidatePreview(); }} />
            </label>
          ) : format === "hole" ? (
            <BoreFields base={savedBore ?? defaultBoreRecipe} edits={boreEdits} onChange={edits => { setBoreEdits(edits); invalidatePreview(); }} />
          ) : format === "planar" ? (
            <PlanarSketchFields sketch={sketch} onChange={next => { setSketch(next); invalidatePreview(); }} />
          ) : (
            <label className="block">
              CAD recipe JSON
              <Textarea value={recipe} rows={8} onChange={event => { setRecipe(event.target.value); invalidatePreview(); }} />
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button ref={previewButton} type="button" size="sm" variant="outline" disabled={format === "planar" && !!sketchProblem(sketch)}
              onClick={evaluate}>Preview CAD</Button>
            <Button type="button" size="sm" disabled={!preview || preview.revision !== revision} onClick={() => {
              if (preview) apply({ baseRevision: revision, operationId: crypto.randomUUID(), objectId, spec: preview.spec });
            }}>Apply CAD</Button>
            {format === "hole" && (error || preview || Object.keys(boreEdits).length > 0) && <Button type="button" size="sm" variant="ghost" onClick={() => {
              setBoreEdits({});
              invalidatePreview();
              previewButton.current?.focus();
            }}>Cancel hole draft</Button>}
            {format === "planar" && <Button type="button" size="sm" variant="ghost" onClick={() => {
              setSketch(planarSketch(savedProfile));
              invalidatePreview();
              requestAnimationFrame(() => previewButton.current?.focus());
            }}>Reset sketch draft</Button>}
          </div>
        </fieldset>
        {preview && (preview.revision === revision
          ? <p role="status">Preview volume {preview.volumeM3.toPrecision(5)} m³</p>
          : <p role="status">Scene changed. Preview the recipe again before applying.</p>)}
        {preview?.revision === revision && preview.spec.version === 3 && preview.spec.kind === "plate-bore" && (
          <BoreReadout spec={preview.spec} preview triangles={preview.triangles?.length} />
        )}
        {saved && objectId && (
          <section aria-label="CAD recipe history" className="space-y-2">
            <h4>Recipe history</h4>
            {history.isLoading && <p role="status">Loading recipe history…</p>}
            {history.error && <p role="alert">Recipe history unavailable.</p>}
            <ol className="space-y-1">
              {history.data?.map(entry => (
                <li key={entry.operationId} className="flex flex-wrap items-center gap-2">
                  <span>Revision {entry.sceneRevision}</span>
                  {entry.operationId === saved.operationId ? <span>Current</span> : (
                    <Button type="button" size="sm" variant="ghost" disabled={disabled || busy || !!retry.current}
                      aria-label={`Restore CAD revision ${entry.sceneRevision}`}
                      onClick={() => apply({ baseRevision: revision, operationId: crypto.randomUUID(), objectId, restoreOperationId: entry.operationId })}>
                      Restore
                    </Button>
                  )}
                </li>
              ))}
            </ol>
          </section>
        )}
      </details>
      {busy && <p role="status">Processing CAD…</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {retry.current && !busy && (
        <Button type="button" size="sm" disabled={disabled} onClick={() => { if (retry.current) apply(retry.current); }}>Retry CAD save</Button>
      )}
    </div>
  );
}
