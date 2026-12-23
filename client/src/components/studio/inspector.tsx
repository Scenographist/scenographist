import { useQuery } from "@tanstack/react-query";
import { combinedBox, paletteOf, type Scene, type SceneObject, type SceneOp, type SceneLog } from "@shared/scene";
import { CadRecipeEditor } from "./cad-recipe-editor";
import { FabricationFitCheck } from "./fabrication-fit-check";
import { CAD_KIND, savedCadParamsSchema } from "@shared/native-cad/saved";
import { PartInspector } from "./part-view";
import { WorldInspector } from "./world-inspector";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { LengthInput } from "@/components/ui/length-input";
import { Input } from "@/components/ui/input";
import { serverReason } from "@/lib/request-reason";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { envelopeStatus } from "@shared/lens/stage/envelope";
import { GenerateControls } from "./generate-controls";
import { blockoutKinds, blockoutSettings } from "@shared/scene";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import type { ReactNode } from "react";
import { inspectorSection, type StudioMode } from "./mode-panels";
import { dressSettings } from "@shared/dress";
import { PlanCalibration } from "@/components/experience/plan-calibration";
export function Inspector({
  scene,
  object,
  selection,
  mode,
  onEdit,
  onSelect,
  onIsolate,
  disabled,
  generate,
  active = true,
}: {
  scene: Scene;
  object?: SceneObject;
  /** Every selected object; more than one shows the multi-selection view. */
  selection?: SceneObject[];
  mode?: StudioMode;
  onEdit: (ops: SceneOp[]) => void;
  /** Replace the selection, e.g. narrow it to one object or clear it. */
  onSelect?: (ids: string[]) => void;
  /** Open the part view of one object (#23); keyboard route to isolation. */
  onIsolate?: (id: string) => void;
  disabled: boolean;
  /** Mode-specific section, e.g. Dress mode's Generate controls (#9). */
  generate?: ReactNode;
  /** The phone keeps a CAD draft mounted while viewing its canvas. */
  active?: boolean;
}) {
  const units = useDisplayUnits();
  const playingArea = object && envelopeStatus(scene, object, units);
  const history = useQuery<SceneLog[]>({
    queryKey: [`/api/scenes/${scene.id}/ops?since=0&objectId=${object?.id}`],
    enabled: !!object,
    staleTime: 0,
  });
  if (selection && selection.length > 1)
    return (
      <SelectionInspector
        scene={scene}
        objects={selection}
        onEdit={onEdit}
        onSelect={onSelect}
        disabled={disabled}
      />
    );
  if (!object)
    return mode === "Dress" ? (
      <aside className="p-4 space-y-2 text-xs font-mono" aria-label="Inspector">
        <h3 className="uppercase tracking-wider">Dress</h3>
        <p>Click a grey object to dress it.</p>
        <p className="text-muted-foreground">
          Its prompt starts from its Blockout role
          {dressSettings(scene).style
            ? ` plus the scene style, ${dressSettings(scene).style}`
            : " plus the scene style (none set yet)"}
          . The result keeps the primitive's position and box.
        </p>
      </aside>
    ) : (
      <SceneSummary scene={scene}>
        <CadRecipeEditor key={scene.id} sceneId={scene.id} revision={scene.revision}
          disabled={disabled || blockoutSettings(scene).structureLocked} onSelect={onSelect} />
        <PlanCalibration scene={scene} onEdit={onEdit} disabled={disabled} />
      </SceneSummary>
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
  const savedCad = object.kind === CAD_KIND ? savedCadParamsSchema.safeParse(object.params).data : undefined;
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
      {savedCad && <CadRecipeEditor key={object.id} sceneId={scene.id} revision={scene.revision} objectId={object.id} object={object} saved={savedCad}
        active={active} disabled={disabled || object.locked || blockoutSettings(scene).structureLocked} />}
      {savedCad && <FabricationFitCheck key={`fit-${object.id}`} sceneId={scene.id} objectId={object.id} name={object.name} revision={scene.revision} saved={savedCad} />}
      {onIsolate && (
        <Button size="sm" variant="outline" onClick={() => onIsolate(object.id)}>
          Isolate parts <kbd className="ml-2 text-[10px]">⏎</kbd>
        </Button>
      )}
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
        <span className="text-muted-foreground">Position fields accept m, cm, mm, ft and in.</span>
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
          disabled={disabled || object.locked || blockoutSettings(scene).structureLocked || (transform === "size" && !!savedCad)}
        >
          <legend className="text-xs capitalize mb-2">
            {transform} · {transform === "rotation" ? "degrees" : units === "imperial" ? "ft & in" : "metres"}
          </legend>
          <div className="grid grid-cols-3 gap-2">
            {Object.entries(object[transform]).map(([axis, value]) => (
              <label className="text-[11px]" key={axis}>
                {axis}
                {transform === "rotation" ? <Input
                  key={`${object.id}-${transform}-${axis}-${value}`}
                  aria-label={`${transform} ${axis}`} type="number" step="0.1" defaultValue={value}
                  onBlur={e => { const v=e.target.valueAsNumber; if(Number.isFinite(v) && v!==value) onEdit([{type:'rotate',id:object.id,rotation:{...object.rotation,[axis]:v}}]); }}
                /> : <LengthInput key={`${object.id}-${transform}-${axis}`} aria-label={`${transform} ${axis}`} value={value}
                  min={transform === 'size' ? Number.MIN_VALUE : undefined}
                  onCommit={v => onEdit([transform === 'position' ? {type:'move',id:object.id,position:{...object.position,[axis]:v}} : {type:'resize',id:object.id,size:{...object.size,[axis]:v}}])} />}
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
      {playingArea && <p className="text-xs text-muted-foreground" data-testid="playing-area-status">{playingArea}</p>}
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
        {history.error && <p role="alert">{serverReason(history.error.message)}</p>}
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

/** Status and provenance counts for a set of objects. */
function counts(objects: SceneObject[]) {
  return {
    blockout: objects.filter((o) => o.status === "blockout").length,
    draft: objects.filter((o) => o.status === "draft").length,
    final: objects.filter((o) => o.status === "final").length,
    exact: objects.filter((o) => o.provenance === "exact").length,
    visual: objects.filter((o) => o.provenance === "visual only").length,
  };
}

function StatusCounts({ objects }: { objects: SceneObject[] }) {
  const c = counts(objects);
  return (
    <>
      <p className="flex flex-wrap items-center gap-3" aria-label="Status counts">
        {(["blockout", "draft", "final"] as const).map((status) => (
          <span key={status} className="inline-flex items-center gap-1">
            <StatusDot status={status} /> {c[status]} {status}
          </span>
        ))}
      </p>
      <p className="flex flex-wrap items-center gap-2" aria-label="Provenance counts">
        {c.exact} <ProvenanceTag value="exact" /> · {c.visual}{" "}
        <ProvenanceTag value="visual only" />
      </p>
    </>
  );
}

/** Nothing selected: what the scene is, and its history newest first. */
export function SceneSummary({ scene, children }: { scene: Scene; children?: ReactNode }) {
  useDisplayUnits();
  const history = useQuery<SceneLog[]>({
    queryKey: [`/api/scenes/${scene.id}/ops?since=0`],
    staleTime: 0,
  });
  const name = (id: string) => scene.objects.find((o) => o.id === id)?.name;
  return (
    <aside tabIndex={0} className="p-4 space-y-3 overflow-auto h-full font-mono text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" aria-label="Scene summary">
      {/* The page heading already names the scene; this panel's heading is "Scene". */}
      <h3 className="uppercase tracking-wider">Scene</h3>
      <p className="font-serif text-xl">{scene.title}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">Discipline</dt>
        <dd>{scene.discipline}</dd>
        <dt className="text-muted-foreground">{scene.discipline === "stage" ? "Playing area" : "Bounds"}</dt>
        <dd>
          {formatLength(scene.bounds.width)} × {formatLength(scene.bounds.depth)} ×{" "}
          {formatLength(scene.bounds.height)}
        </dd>
        <dt className="text-muted-foreground">Frame</dt>
        <dd>Right handed, Y up · origin at footprint centre, floor</dd>
        <dt className="text-muted-foreground">Objects</dt>
        <dd>{scene.objects.length}</dd>
      </dl>
      <StatusCounts objects={scene.objects} />
      {children}
      <p className="text-muted-foreground">Select an object to inspect its transform and history.</p>
      <section className="border-t pt-3" aria-label="Scene history">
        <h3 className="mb-2">Scene history</h3>
        {history.isLoading && <p role="status">Loading history…</p>}
        {history.error && <p role="alert">History unavailable · {serverReason(history.error.message)}</p>}
        {history.data?.length === 0 && (
          <p className="text-muted-foreground">No accepted operations yet.</p>
        )}
        <ol className="space-y-2">
          {history.data
            ?.slice()
            .reverse()
            .slice(0, 50)
            .map((entry) => (
              <li key={entry.revision}>
                <time className="text-muted-foreground">
                  {new Date(entry.time).toLocaleTimeString()}
                </time>{" "}
                · r{entry.revision} · {entry.source}
                <p>
                  {entry.ops
                    .map((op) => {
                      const target = op.type === "add" ? op.object.name : "id" in op ? name(op.id) : undefined;
                      return target ? `${op.type} ${target}` : op.type;
                    })
                    .join(", ")}
                </p>
              </li>
            ))}
        </ol>
      </section>
    </aside>
  );
}

/** More than one object selected: combined bounds and batch edits. */
export function SelectionInspector({
  scene,
  objects,
  onEdit,
  onSelect,
  disabled,
}: {
  scene: Scene;
  objects: SceneObject[];
  onEdit: (ops: SceneOp[]) => void;
  onSelect?: (ids: string[]) => void;
  disabled: boolean;
}) {
  useDisplayUnits();
  const box = combinedBox(objects);
  const structureLocked = blockoutSettings(scene).structureLocked;
  return (
    <aside className="p-4 space-y-3 overflow-auto h-full font-mono text-xs" aria-label="Selection">
      <h3 className="uppercase tracking-wider">Selection · {objects.length} objects</h3>
      {box && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt className="text-muted-foreground">Bounds</dt>
          <dd>
            W {formatLength(box.max.x - box.min.x)} · D {formatLength(box.max.z - box.min.z)} · H{" "}
            {formatLength(box.max.y - box.min.y)}
          </dd>
          <dt className="text-muted-foreground">Centre</dt>
          <dd>
            {formatLength((box.max.x + box.min.x) / 2)}, {formatLength((box.max.z + box.min.z) / 2)}
          </dd>
        </dl>
      )}
      <StatusCounts objects={objects} />
      <label className="block">
        Set status for all
        <select
          aria-label="Set status for all"
          className="w-full border bg-background p-2"
          value=""
          disabled={disabled}
          onChange={(e) => {
            // Locks refuse moves, resizes and removals; status edits stay allowed.
            const status = e.target.value as SceneObject["status"];
            if (status)
              onEdit(objects.map((o) => ({ type: "set status", id: o.id, status })));
          }}
        >
          <option value="">Choose…</option>
          <option value="blockout">blockout</option>
          <option value="draft">draft</option>
          <option value="final">final</option>
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => onEdit(objects.map((o) => ({ type: "set visible", id: o.id, visible: false })))}
        >
          Hide all
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => onEdit(objects.map((o) => ({ type: "set locked", id: o.id, locked: true })))}
        >
          Lock all
        </Button>
        {onSelect && (
          <Button size="sm" variant="ghost" onClick={() => onSelect([])}>
            Clear selection
          </Button>
        )}
      </div>
      {structureLocked && (
        <p className="text-muted-foreground">Structure locked: position and size stay fixed.</p>
      )}
      <ul className="space-y-1 border-t pt-2" aria-label="Selected objects">
        {objects.map((o) => (
          <li key={o.id} className="flex items-center gap-2">
            <StatusDot status={o.status} />
            <span className="flex-1 truncate">{o.name}</span>
            <ProvenanceTag value={o.provenance} />
            {onSelect && (
              <button className="underline" aria-label={`Edit ${o.name}`} onClick={() => onSelect([o.id])}>
                Edit
              </button>
            )}
          </li>
        ))}
      </ul>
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
      {unit === 'm' ? <LengthInput aria-label={label} value={value} disabled={disabled || fixed} min={['Width','Depth','Height'].includes(label) ? Number.MIN_VALUE : undefined} onCommit={v => onEdit(apply(v))} /> : <Input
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
      />}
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
