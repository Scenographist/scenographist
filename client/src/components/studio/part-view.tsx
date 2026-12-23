/**
 * #23 part view: the parts of one isolated object, the selected part's
 * controls and the exploded-view slider. Parts are scene objects of kind
 * "part" whose parentId is the object they belong to.
 */
import { Trash2, Eye, EyeOff } from "lucide-react";
import {
  paletteOf,
  meshPartsOf,
  effectiveMaterialKey,
  materialName,
  type Scene,
  type SceneObject,
  type SceneOp,
  type SceneObjectInput,
} from "@shared/scene";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { Button } from "@/components/ui/button";

/** Parts below this confidence are drawn with a dashed outline. */
export const LOW_CONFIDENCE = 0.5;
export const REGENERATE_PART_UNAVAILABLE =
  "Part regeneration is not enabled. Regenerate the whole object in Dress mode.";

export interface PartParams {
  name: string;
  meshRef: number | string | null;
  source: "manual" | "automatic";
  confidence: number | null;
  hidden: boolean;
  materialId: string | null;
}
export const partParams = (o: SceneObject) => o.params as unknown as PartParams;
export function partsOf(scene: Scene, objectId: string) {
  return meshPartsOf(scene.objects, objectId);
}

/**
 * Exploded view: offset of a part's centre from the object's centre, scaled by
 * factor (0 = assembled, 1 = parts pushed out by their own distance again).
 * Pure, so the viewport can apply it to rendered part meshes.
 */
export function explodedOffset(
  object: Pick<SceneObject, "position">,
  partCentre: { x: number; y: number; z: number },
  factor: number,
) {
  return {
    x: (partCentre.x - object.position.x) * factor,
    y: (partCentre.y - object.position.y) * factor,
    z: (partCentre.z - object.position.z) * factor,
  };
}

export function ExplodeSlider({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block text-xs font-mono">
      Exploded view · {Math.round(value * 100)}%
      <input
        type="range"
        aria-label="Exploded view"
        min={0}
        max={1}
        step={0.05}
        value={value}
        onChange={(e) => onChange(e.target.valueAsNumber)}
        className="w-full"
      />
    </label>
  );
}

/** Ops that add a manual part node for one mesh of the parent's loaded GLB. */
export function manualPartOp(
  parent: SceneObject,
  name: string,
  meshRef: number | null,
  id = `part-${crypto.randomUUID().slice(0, 8)}`,
): SceneOp {
  const object: SceneObjectInput = {
    id,
    parentId: parent.id,
    name,
    group: parent.group,
    role: name,
    kind: "part",
    params: { name, meshRef, source: "manual", confidence: null, hidden: false, materialId: null },
    position: { ...parent.position },
    size: { ...parent.size },
    rotation: { ...parent.rotation },
    status: parent.status,
    asset: null,
    material: null,
    notes: null,
    visible: true,
    locked: false,
  };
  return { type: "add", object };
}

export function PartList({
  scene,
  object,
  selected,
  hovered,
  onSelect,
  onHover,
  onEdit,
  onExit,
  disabled,
}: {
  scene: Scene;
  object: SceneObject;
  selected: string[];
  hovered?: string | null;
  onSelect: (id: string, extend: boolean) => void;
  onHover?: (id: string | null) => void;
  onEdit: (ops: SceneOp[]) => void;
  onExit?: () => void;
  disabled: boolean;
}) {
  const parts = partsOf(scene, object.id);
  return (
    <section aria-label={`Parts of ${object.name}`} className="font-mono text-xs space-y-1">
      <div className="flex justify-between items-center mb-2">
        <h3 className="uppercase tracking-wider text-muted-foreground">
          {object.name} · parts
        </h3>
        {onExit && (
          <button className="underline" onClick={onExit}>
            Back to scene
          </button>
        )}
      </div>
      {!parts.length && (
        <p className="text-muted-foreground">
          No parts yet. Add a manual part for a mesh of this object.
        </p>
      )}
      {parts.map((p) => {
        const params = partParams(p);
        const low = params.confidence !== null && params.confidence < LOW_CONFIDENCE;
        const unmapped = params.meshRef === null && !p.asset;
        const mappingStatus = `part-mapping-${p.id}`;
        return (
          <div
            key={p.id}
            style={{ marginLeft: p.parentId === object.id ? 0 : 12 }}
            data-testid={`part-row-${p.id}`}
            onMouseEnter={() => onHover?.(p.id)}
            onMouseLeave={(event) => {
              if (!event.currentTarget.contains(document.activeElement)) onHover?.(null);
            }}
            onFocus={() => onHover?.(p.id)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onHover?.(null);
            }}
            className={`flex items-center gap-1 py-1 px-1 ${low ? "border border-dashed" : "border-l-2"} ${selected.includes(p.id) ? "border-primary bg-primary/10" : hovered === p.id ? "bg-muted" : "border-transparent"}`}
          >
            <button
              aria-label={params.name}
              aria-describedby={unmapped ? mappingStatus : undefined}
              className="flex-1 text-left truncate"
              onClick={(e) => onSelect(p.id, e.shiftKey)}
            >
              {params.name}
              {params.confidence !== null && (
                <span className="text-muted-foreground"> · {Math.round(params.confidence * 100)}%</span>
              )}
            </button>
            {unmapped && <span id={mappingStatus} className="shrink-0 text-muted-foreground">Unmapped</span>}
            <button
              aria-label={`${params.hidden ? "Show" : "Hide"} ${params.name}`}
              disabled={disabled}
              onClick={() =>
                onEdit([{ type: "set params", id: p.id, params: { ...p.params, hidden: !params.hidden } }])
              }
            >
              {params.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>
          </div>
        );
      })}
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => {
          const name = prompt("Part name", `Part ${parts.length + 1}`)?.trim();
          if (name) onEdit([manualPartOp(object, name, parts.length)]);
        }}
      >
        Add manual part
      </Button>
    </section>
  );
}

export function PartInspector({
  scene,
  part,
  parent,
  onEdit,
  disabled,
}: {
  scene: Scene;
  part: SceneObject;
  parent?: SceneObject;
  onEdit: (ops: SceneOp[]) => void;
  disabled: boolean;
}) {
  const params = partParams(part);
  const palette = paletteOf(scene);
  // A part of a generated object is never more certain than its object.
  const provenance = parent?.provenance === "visual only" ? "visual only" : part.provenance;
  return (
    <section aria-label="Part" className="space-y-3 text-xs font-mono">
      <div className="flex justify-between items-center">
        <span className="uppercase tracking-wider">Part · {params.name}</span>
        <ProvenanceTag value={provenance} />
      </div>
      {params.confidence !== null && (
        <p>Segmentation confidence · {Math.round(params.confidence * 100)}%</p>
      )}
      {params.meshRef === null && !part.asset && (
        <p role="status" className="rounded border p-2 text-muted-foreground">
          Unmapped part. Its label and material are saved and will be used when the part is matched again.
        </p>
      )}
      <label className="block">
        Material
        <select
          aria-label="Part material"
          className="w-full border bg-background p-2"
          disabled={disabled || !palette || !part.parentId}
          value={params.materialId ?? ""}
          onChange={(e) =>
            onEdit([
              {
                type: "set material",
                id: part.parentId!,
                partId: part.id,
                material: e.target.value || null,
              },
            ])
          }
        >
          <option value="">Inherit parent material{parent ? ` · ${materialName(scene, effectiveMaterialKey(scene, parent)) ?? "none"}` : ""}</option>
          {palette?.materials.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        {!palette && (
          <span className="text-muted-foreground">
            Create the scene palette to assign part materials.
          </span>
        )}
      </label>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() =>
            onEdit([{ type: "set params", id: part.id, params: { ...part.params, hidden: !params.hidden } }])
          }
        >
          {params.hidden ? "Show part" : "Hide part"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          aria-label="Delete part"
          onClick={() => onEdit([{ type: "remove", id: part.id }])}
        >
          <Trash2 size={13} /> Delete
        </Button>
      </div>
      <div>
        <Button size="sm" disabled aria-describedby="regen-reason">
          Regenerate this part
        </Button>
        <p id="regen-reason" className="text-muted-foreground mt-1">
          {REGENERATE_PART_UNAVAILABLE}
        </p>
      </div>
    </section>
  );
}
