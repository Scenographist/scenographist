/**
 * Preview of a size change that linked copies share (#379). The server works
 * out what would change at one exact revision; nothing is saved until Apply.
 * If the scene moves on, the same change is previewed again on top of it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { hasPartEdits, linkedCopies, resizeShared, type Dimensions, type Placement } from "@/lib/native-edits";
import type { NativeComposition, nativeRegenerationDiff } from "@shared/native/composition";
import { compileNativeRecipe, nativeRecipeSchema } from "@shared/native/recipe";
import { paletteOf, type Scene } from "@shared/scene";

export interface SharedEdit {
  instanceId: string;
  dimensions: Dimensions;
  placement: Placement;
}

export function NativeSharedEdit({ scene, saved, edit, name, disabled, onApply, onCancel }: {
  scene: Scene;
  saved: NativeComposition;
  edit: SharedEdit;
  /** What the instance picker calls this instance. */
  name: (id: string) => string;
  disabled: boolean;
  onApply: (composition: NativeComposition) => void;
  onCancel: () => void;
}) {
  const [scope, setScope] = useState<"all" | "one">("all");
  const [ownId] = useState(() => crypto.randomUUID());
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const instance = saved.instances.find((item) => item.id === edit.instanceId);
  const copies = instance ? linkedCopies(saved, instance) : [];
  const edited = !!instance && hasPartEdits(instance);
  const full = saved.definitions.length >= 64;
  const whyNotOne = edited ? "This copy has its own part names or materials, which belong to the shared shape. It can only change with the others."
    : full ? "The scene already has 64 different shapes." : "";
  const proposed = useMemo(
    () => resizeShared(saved, edit.instanceId, edit.dimensions, edit.placement, whyNotOne ? "all" : scope, () => ownId),
    [saved, edit, scope, whyNotOne, ownId],
  );
  // Someone else may have changed the shape since: this size may no longer fit it.
  const invalid = proposed?.definitions.map((item) => nativeRecipeSchema.safeParse(item)).find((result) => !result.success)?.error?.issues[0].message;
  const preview = useQuery<{ baseRevision: number; diff: ReturnType<typeof nativeRegenerationDiff> }>({
    queryKey: ["native-composition-preview", scene.id, scene.revision, proposed],
    enabled: !!proposed && !invalid,
    retry: false,
    gcTime: 0,
    queryFn: async () =>
      (await apiRequest("POST", `/api/scenes/${scene.id}/native-composition/preview`, { baseRevision: scene.revision, composition: proposed })).json(),
  });
  const diff = preview.data?.diff;
  const materials = new Map(paletteOf(scene)?.materials.map((item) => [item.id, item.name]) ?? []);
  const recipe = saved.definitions.find((item) => item.id === instance?.definitionId);
  const features = recipe ? compileNativeRecipe(recipe).features : [];
  const partName = (id: string, featureId: string) =>
    saved.instances.find((item) => item.id === id)?.partEdits?.[featureId]?.name ?? features.find((item) => item.id === featureId)?.name ?? featureId;
  const problem = !proposed ? "This object is no longer in the scene."
    : invalid ?? (preview.error ? serverReason(preview.error.message) : diff && !diff.applicable ? "This would lose part names or materials, so it cannot be applied." : "");

  return (
    <section aria-label="Preview shared change" className="grid gap-3 rounded-sm border border-dashed p-3 text-xs">
      <h3 ref={heading} tabIndex={-1} className="text-sm outline-none">{copies.length} linked copies share this shape</h3>
      <fieldset className="grid gap-1" disabled={disabled}>
        <legend className="mb-1 text-muted-foreground">Change</legend>
        <label className="flex min-h-6 items-center gap-2">
          <input type="radio" name="native-scope" className="accent-primary" checked={!!whyNotOne || scope === "all"} onChange={() => setScope("all")} /> All {copies.length} linked copies
        </label>
        <label className="flex min-h-6 items-center gap-2">
          <input type="radio" name="native-scope" className="accent-primary" checked={!whyNotOne && scope === "one"} disabled={!!whyNotOne}
            aria-describedby={whyNotOne ? "native-scope-why" : undefined} onChange={() => setScope("one")} /> Only this one
        </label>
        {whyNotOne && <p id="native-scope-why" className="text-muted-foreground">{whyNotOne}</p>}
      </fieldset>
      {problem ? <p role="alert" className="text-destructive">{problem}</p>
        : !diff ? <p role="status">Checking what would change…</p>
        : <div role="status" className="grid gap-1">
            <p>{diff.changedIds.length} {diff.changedIds.length === 1 ? "object changes" : "objects change"}. Nothing is saved yet.</p>
            <ul className="grid gap-1">
              {diff.instanceChanges.map((row) => (
                <li key={row.id}>
                  {name(row.id)}
                  {row.retainedMaterialOverrides.map(({ featureId, materialId }) => (
                    <span key={featureId} className="block text-muted-foreground">
                      {partName(row.id, featureId)} keeps {materialId ? (materials.get(materialId) ?? materialId) : "the recipe material"}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          </div>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={disabled || !!problem || preview.data?.baseRevision !== scene.revision} onClick={() => proposed && onApply(proposed)}>
          Apply to {!whyNotOne && scope === "one" ? "this one" : `all ${copies.length}`}
        </Button>
        {preview.error && <Button size="sm" variant="outline" onClick={() => void preview.refetch()}>Check again</Button>}
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </section>
  );
}
