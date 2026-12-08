import { useQuery } from "@tanstack/react-query";
import { paletteOf, type Scene, type SceneObject, type SceneOp, type SceneLog } from "@shared/scene";
import { PartInspector } from "./part-view";
import { WorldInspector } from "./world-inspector";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { Input } from "@/components/ui/input";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { GenerateControls } from "./generate-controls";
import { blockoutKinds, blockoutSettings } from "@shared/scene";
import { Switch } from "@/components/ui/switch";
import type { ReactNode } from "react";
import { inspectorSection } from "./mode-panels";
export function Inspector({
  scene,
  object,
  onEdit,
  disabled,
  generate,
}: {
  scene: Scene;
  object?: SceneObject;
  onEdit: (ops: SceneOp[]) => void;
  disabled: boolean;
  /** Mode-specific section, e.g. Dress mode's Generate controls (#9). */
  generate?: ReactNode;
}) {
  useDisplayUnits();
  const history = useQuery<SceneLog[]>({
    queryKey: [`/api/scenes/${scene.id}/ops?since=0&objectId=${object?.id}`],
    enabled: !!object,
    staleTime: 0,
  });
  if (!object)
    return (
      <aside className="p-4 text-xs text-muted-foreground">
        Select an object to inspect its transform and history.
      </aside>
    );
  if (object.kind === "part")
    return (
      <aside className="p-4 overflow-auto h-full">
        <PartInspector
          scene={scene}
          part={object}
          parent={scene.objects.find((o) => o.id === object.parentId)}
          onEdit={onEdit}
          disabled={disabled}
        />
      </aside>
    );
  if (object.kind === "world")
    return (
      <aside className="p-4 overflow-auto h-full font-mono">
        <WorldInspector key={object.id} scene={scene} object={object} onEdit={onEdit} disabled={disabled} />
      </aside>
    );
  const palette = paletteOf(scene);
  const field = (
    name: string,
    value: string,
    op: (value: string) => SceneOp,
  ) => (
    <label className="block text-xs" key={name}>
      {name}
      <Input
        key={`${object.id}-${name}-${value}`}
        aria-label={name}
        defaultValue={value}
        disabled={disabled}
        onBlur={(e) => {
          if (e.target.value !== value) onEdit([op(e.target.value)]);
        }}
      />
    </label>
  );
  return (
    <aside className="p-4 space-y-4 overflow-auto h-full font-mono">
      <div className="flex justify-between items-center">
        <span className="text-xs uppercase tracking-wider">Inspector</span>
        <ProvenanceTag value={object.provenance} />
      </div>
      {field("Name", object.name, (name) => ({
        type: "rename",
        id: object.id,
        name,
      }))}
      {field("Role", object.role, (role) => ({ type: "set role", id: object.id, role }))}
      <label className="block text-xs">
        Parent
        <select aria-label="Parent" value={object.parentId ?? ""}
          disabled={disabled || object.locked || blockoutSettings(scene).structureLocked}
          className="w-full border bg-background p-2"
          onChange={(e) => onEdit([{ type: "reparent", id: object.id, parentId: e.target.value || null }])}>
          <option value="">Scene root</option>
          {scene.objects.filter((candidate) => {
            // A descendant cannot become this object's parent.
            const seen = new Set<string>();
            let current: SceneObject | undefined = candidate;
            while (current && !seen.has(current.id)) {
              if (current.id === object.id) return false;
              seen.add(current.id);
              current = scene.objects.find((o) => o.id === current?.parentId);
            }
            return true;
          }).map((parent) => <option key={parent.id} value={parent.id}>{parent.name}</option>)}
        </select>
        <span className="text-muted-foreground">Positions stay in world metres.</span>
      </label>
      <label className="block text-xs">
        Status
        <select
          value={object.status}
          disabled={disabled}
          className="w-full border bg-background p-2"
          onChange={(e) =>
            onEdit([
              {
                type: "set status",
                id: object.id,
                status: e.target.value as SceneObject["status"],
              },
            ])
          }
        >
          {["blockout", "draft", "final"].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      {(blockoutKinds as readonly string[]).includes(object.kind) && (
        <BlockoutFields scene={scene} object={object} onEdit={onEdit} disabled={disabled} />
      )}
      {(["position", "rotation", "size"] as const).map((transform) => (
        <fieldset
          key={transform}
          disabled={disabled || object.locked || blockoutSettings(scene).structureLocked}
        >
          <legend className="text-xs capitalize mb-2">
            {transform} · {transform === "rotation" ? "degrees" : "metres"}
          </legend>
          <div className="grid grid-cols-3 gap-2">
            {Object.entries(object[transform]).map(([axis, value]) => (
              <label className="text-[11px]" key={axis}>
                {axis}
                <Input
                  key={`${object.id}-${transform}-${axis}-${value}`}
                  aria-label={`${transform} ${axis}`}
                  type="number"
                  step="0.1"
                  defaultValue={value}
                  onBlur={(e) => {
                    const v = e.target.valueAsNumber;
                    if (Number.isFinite(v) && v !== value) {
                      const next = { ...object[transform], [axis]: v };
                      onEdit([
                        transform === "position"
                          ? {
                              type: "move",
                              id: object.id,
                              position: next as SceneObject["position"],
                            }
                          : transform === "rotation"
                            ? {
                                type: "rotate",
                                id: object.id,
                                rotation: next as SceneObject["rotation"],
                              }
                            : {
                                type: "resize",
                                id: object.id,
                                size: next as SceneObject["size"],
                              },
                      ]);
                    }
                  }}
                />
                <span className="text-muted-foreground">
                  {transform === "rotation"
                    ? `${value.toFixed(1)}°`
                    : formatLength(value)}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      {(() => {
        const Section = inspectorSection(object.kind);
        return Section ? (
          <Section scene={scene} object={object} onEdit={onEdit} disabled={disabled} />
        ) : null;
      })()}
      {palette ? (
        <label className="block text-xs">
          Material
          <select
            aria-label="Material"
            value={object.material ?? ""}
            disabled={disabled}
            className="w-full border bg-background p-2"
            onChange={(e) =>
              onEdit([
                {
                  type: "set material",
                  id: object.id,
                  material: e.target.value || null,
                },
              ])
            }
          >
            <option value="">No material</option>
            {palette.materials.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        field("Material", object.material ?? "", (material) => ({
          type: "set material",
          id: object.id,
          material: material || null,
        }))
      )}
      {field("Notes", object.notes ?? "", (notes) => ({
        type: "set notes",
        id: object.id,
        notes: notes || null,
      }))}
      {generate ?? <GenerateControls />}
      <section className="border-t pt-3 text-xs">
        <h3 className="mb-2">History</h3>
        {history.isLoading && <p>Loading history…</p>}
        {history.error && <p role="alert">{history.error.message}</p>}
        {history.data?.length === 0 && (
          <p className="text-muted-foreground">No accepted operations.</p>
        )}
        <ol className="space-y-2">
          {history.data
            ?.slice()
            .reverse()
            .map((entry) => (
              <li key={entry.revision}>
                <time className="text-muted-foreground">
                  {new Date(entry.time).toLocaleTimeString()}
                </time>{" "}
                · {entry.source}
                <p>{entry.ops.map((op) => op.type).join(", ")}</p>
              </li>
            ))}
        </ol>
      </section>
    </aside>
  );
}

/** Blockout fields for a primitive (#7): edits go through scene operations. */
export function BlockoutFields({
  scene,
  object,
  onEdit,
  disabled,
}: {
  scene: Scene;
  object: SceneObject;
  onEdit: (ops: SceneOp[]) => void;
  disabled: boolean;
}) {
  useDisplayUnits();
  const structure = blockoutSettings(scene).structureLocked;
  const fixed = structure || object.locked;
  const elevation = object.position.y - object.size.height / 2;
  const number = (
    label: string,
    value: number,
    apply: (v: number) => SceneOp[],
    unit = "m",
  ) => (
    <label className="text-[11px]" key={label}>
      {label}
      <Input
        key={`${object.id}-${label}-${value}`}
        aria-label={label}
        type="number"
        step="0.1"
        defaultValue={Number(value.toFixed(3))}
        disabled={disabled || fixed}
        onBlur={(e) => {
          const v = e.target.valueAsNumber;
          if (Number.isFinite(v) && Math.abs(v - value) > 1e-9) onEdit(apply(v));
        }}
      />
      <span className="text-muted-foreground">
        {unit === "m" ? formatLength(value) : `${value.toFixed(1)}°`}
      </span>
    </label>
  );
  const resize = (axis: "width" | "depth" | "height") => (v: number): SceneOp[] => {
    const size = { ...object.size, [axis]: v };
    // Height grows upward from the current elevation.
    return axis === "height"
      ? [
          { type: "resize", id: object.id, size },
          {
            type: "move",
            id: object.id,
            position: { ...object.position, y: elevation + v / 2 },
          },
        ]
      : [{ type: "resize", id: object.id, size }];
  };
  return (
    <fieldset className="space-y-2 border-t pt-3" aria-label="Blockout">
      <legend className="text-xs">Blockout · {object.kind}</legend>
      <div className="grid grid-cols-3 gap-2">
        {number("Width", object.size.width, resize("width"))}
        {number("Depth", object.size.depth, resize("depth"))}
        {number("Height", object.size.height, resize("height"))}
        {number("Elevation", elevation, (v) => [
          {
            type: "move",
            id: object.id,
            position: { ...object.position, y: v + object.size.height / 2 },
          },
        ])}
        {number(
          "Rotation",
          object.rotation.y,
          (v) => [
            { type: "rotate", id: object.id, rotation: { ...object.rotation, y: v } },
          ],
          "deg",
        )}
      </div>
      {object.kind === "opening" && (
        <div className="grid grid-cols-3 gap-2 text-[11px]">
          {(
            [
              ["type", "Opening type", ["door", "window"]],
              ["hinge", "Hinge", ["left", "right"]],
              ["swing", "Swing", ["in", "out"]],
            ] as const
          )
            .filter(([key]) => key === "type" || object.params.type === "door")
            .map(([key, label, values]) => (
              <label key={key}>
                {label}
                <select
                  aria-label={label}
                  value={(object.params[key] as string | undefined) ?? ""}
                  disabled={disabled || fixed}
                  className="w-full border bg-background p-1"
                  onChange={(e) => {
                    const params: Record<string, unknown> = { ...object.params };
                    if (e.target.value) params[key] = e.target.value;
                    else delete params[key];
                    // A window has no hinge or swing.
                    if (key === "type" && e.target.value !== "door") {
                      delete params.hinge;
                      delete params.swing;
                    }
                    onEdit([{ type: "set params", id: object.id, params }]);
                  }}
                >
                  <option value="">{key === "type" ? "not set" : "—"}</option>
                  {values.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            ))}
        </div>
      )}
      {fixed && (
        <p className="text-[11px] text-amber-400" role="note">
          {structure
            ? "Structure locked: position and size are fixed. Turn the switch off in the footer to edit them."
            : "This object is locked: position and size are fixed."}
        </p>
      )}
      <label className="block text-xs">
        Role
        <Input
          key={`${object.id}-role-${object.role}`}
          aria-label="Role"
          placeholder="e.g. bar counter, proscenium frame"
          defaultValue={object.role}
          disabled={disabled}
          onBlur={(e) => {
            if (e.target.value !== object.role)
              onEdit([{ type: "set role", id: object.id, role: e.target.value }]);
          }}
        />
      </label>
      <label className="flex items-center gap-2 text-xs">
        <Switch
          aria-label="Lock object"
          checked={object.locked}
          disabled={disabled}
          onCheckedChange={(locked) =>
            onEdit([{ type: "set locked", id: object.id, locked }])
          }
        />
        Locked
      </label>
    </fieldset>
  );
}
