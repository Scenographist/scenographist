// The production equipment palette (#1147): the same list in every scene type and mode.
import type { SceneObject, SceneOp } from "@shared/scene";
import type { LightingPositionParams } from "@shared/lens/stage/schema";
import { EQUIPMENT, placeCable, placeEquipment, placeHoist } from "@shared/equipment/catalogue";
import { Button } from "@/components/ui/button";
import type { PanelProps } from "@/components/studio/mode-panels";
import { newId } from "@/components/lens/common";
import { cameraOp, ledWallOp } from "@/components/lens/film";
import { barOp, hangNext, seatingOp } from "@/components/lens/stage";

type Item = { label: string; ops: (props: Pick<PanelProps, "scene" | "selected">) => SceneOp[] };
/** A light on the selected bar, else the first; a scene without one gets a bar too. */
function hungLight({ scene, selected }: Pick<PanelProps, "scene" | "selected">): SceneOp[] {
  const bars = scene.objects.filter((o) => o.kind === "lighting_position"), bar = bars.find((o) => selected.includes(o.id)) ?? bars[0];
  if (bar) return [hangNext(scene, bar, "profile")];
  const added = barOp(scene);
  return added.type === "add" ? [added, hangNext(scene, { ...added.object, provenance: "exact" } as SceneObject, "profile")] : [];
}
const truss = (props: Pick<PanelProps, "scene" | "selected">): SceneOp[] => {
  const op = barOp(props.scene);
  if (op.type !== "add") return [];
  const size = { ...op.object.size, depth: 0.3, height: 0.3 }, y = Math.max(0.15, op.object.position.y - 0.1);
  return [{ ...op, object: { ...op.object, size, position: { ...op.object.position, y }, params: { ...(op.object.params as LightingPositionParams), type: "truss", height: y } } }];
};
const typed = (category: string): Item[] => EQUIPMENT.filter((e) => e.category === category)
  .map((e) => ({ label: e.label, ops: ({ scene, selected }) => (
    e.kind === "hoist" ? placeHoist(scene, selected[0] ?? null, newId(e.key), newId("rigging-point"))
    : [e.kind === "cable" ? placeCable(scene, e.key, newId(e.key), selected) : placeEquipment(scene, e.key, newId(e.key))]
  ).map((object) => ({ type: "add", object })) }));
const GROUPS: { title: string; items: Item[] }[] = [
  { title: "Sound", items: typed("Sound") },
  { title: "Projection", items: typed("Projection") },
  { title: "Screens", items: [...typed("Screens"), { label: "LED wall (curved)", ops: ({ scene }) => [ledWallOp(scene)] }] },
  { title: "Lighting", items: [{ label: "Lighting bar", ops: ({ scene }) => [barOp(scene)] }, { label: "Truss", ops: truss }, { label: "Hung light", ops: hungLight }] },
  { title: "Rigging", items: typed("Rigging") },
  { title: "Power and control", items: typed("Power and control") },
  { title: "Cables", items: typed("Cables") },
  { title: "Camera and audience", items: [{ label: "Camera", ops: ({ scene }) => [cameraOp(scene)] }, { label: "Seating block", ops: ({ scene }) => [seatingOp(scene)] }, ...typed("Audience")] },
];
export function EquipmentPalette({ scene, selected, onSelect, onEdit, disabled }: Omit<PanelProps, "onSelect"> & { onSelect: (id: string, extend: boolean) => void }) {
  const add = (item: Item) => {
    const ops = item.ops({ scene, selected }), last = ops[ops.length - 1];
    if (!last) return;
    onEdit(ops);
    if (last.type === "add") onSelect(last.object.id, false);
  };
  return (
    <details className="text-xs" data-testid="equipment-palette">
      <summary className="min-h-9 cursor-pointer py-2 uppercase tracking-wider text-foreground">Production equipment</summary>
      <div className="space-y-2">
        {GROUPS.map((g) => (
          <div key={g.title} role="group" aria-label={g.title}>
            <p>{g.title}</p>
            <div className="flex flex-wrap gap-1">
              {g.items.map((item) => (
                <Button key={item.label} size="sm" variant="outline" disabled={disabled} aria-label={`Add ${item.label}`} onClick={() => add(item)}>{item.label}</Button>
              ))}
            </div>
          </div>
        ))}
        <p>Shapes and starting sizes are generic, not a maker's product. Set the real figures in the Inspector. A hoist goes over the selected object, and a cable joins the first two selected.</p>
      </div>
    </details>
  );
}
