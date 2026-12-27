// Inspector sections for typed equipment, and the offer to type a tagged box (#1147).
import type { SceneObject, SceneOp } from "@shared/scene";
import { type EquipmentFact, EQUIPMENT_NOTICE, TAG_EQUIPMENT, convertOps, equipmentFacts, offeredEquipment } from "@shared/equipment/catalogue";
import { aimAt, linkSourceOp, pointSources } from "@shared/equipment/coverage";
import { projectionFacts, surfaceFacts } from "@shared/equipment/projection-facts";
import type { TypedEquipmentKind } from "@shared/equipment/kinds";
import { loudspeakerTypes, paramsOf, surfaceTypes, type Figures, type TypedEquipmentParams } from "@shared/equipment/schema";
import { experienceOf, experienceOp, type SavedExperiencePlan } from "@shared/lens/experience/saved";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDisplayUnits } from "@/lib/units";
import type { DisplayUnits } from "@shared/units";
import type { InspectorSectionProps } from "@/components/studio/mode-panels";
import { NumberField, newId } from "@/components/lens/common";

function Choice<T extends string>({ label, value, options, disabled, onChange }: { label: string; value: T; options: readonly { value: T; label: string }[]; disabled?: boolean; onChange: (v: T) => void }) {
  return (
    <label className="block text-xs">
      {label}
      <select aria-label={label} value={value} disabled={disabled} className="w-full border bg-background p-2" onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}
const plain = <T extends string>(values: readonly T[]) => values.map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }));

/** Where the figures come from. Supplied or measured needs a reference, so the reference is typed first. */
function FiguresFields({ value, disabled, onChange }: { value: Figures; disabled?: boolean; onChange: (f: Figures) => void }) {
  const named = value.reference.length > 0;
  return (
    <div className="space-y-2">
      <label className="block text-xs">
        Source of these figures
        <Input key={value.reference} aria-label="Source of these figures" placeholder="Data sheet, page or measurement" maxLength={300} defaultValue={value.reference} disabled={disabled}
          onBlur={(e) => { const reference = e.target.value.trim(); if (reference !== value.reference) onChange({ basis: reference ? value.basis : "generic", reference }); }} />
      </label>
      <Choice label="Figures are" value={value.basis} disabled={disabled || !named} onChange={(basis) => onChange({ ...value, basis })}
        options={[{ value: "generic", label: "Generic placeholders" }, { value: "supplied", label: "Supplied by the source" }, { value: "measured", label: "Measured" }]} />
    </div>
  );
}
function EquipmentSection<K extends TypedEquipmentKind>({ object, onEdit, disabled, kind, more, children }: InspectorSectionProps & {
  /** Read-outs that need the rest of the scene. */
  more?: (units: DisplayUnits) => EquipmentFact[];
  kind: K; children: (p: TypedEquipmentParams[K], set: (patch: Partial<TypedEquipmentParams[K]>) => void, off: boolean) => React.ReactNode;
}) {
  const units = useDisplayUnits(), p = paramsOf(object, kind), off = disabled || object.locked;
  if (!p) return null;
  const set = (patch: Partial<TypedEquipmentParams[K]>) => onEdit([{ type: "set params", id: object.id, params: { ...p, ...patch } as Record<string, unknown> }]);
  return (
    <div className="space-y-2 border-t pt-2" data-testid={`${kind}-inspector`}>
      {children(p, set, off)}
      <dl className="text-xs">
        {[...equipmentFacts(object, units), ...(more?.(units) ?? [])].map((f) => <div key={`${f.label} ${f.text}`} className="flex flex-wrap justify-between gap-x-2"><dt>{f.label}</dt><dd>{f.text}</dd></div>)}
      </dl>
      {"figures" in p && <FiguresFields value={p.figures} disabled={off} onChange={(figures) => set({ figures } as unknown as Partial<TypedEquipmentParams[K]>)} />}
      <p className="text-xs text-muted-foreground">{EQUIPMENT_NOTICE[kind]}</p>
    </div>
  );
}
/** Turn the front towards another object's centre. */
function AimAt({ scene, object, onEdit, disabled }: InspectorSectionProps) {
  const aim = (id: string) => {
    const target = scene.objects.find((o) => o.id === id), rotation = target && aimAt(object, target.position);
    if (rotation) onEdit([{ type: "rotate", id: object.id, rotation }]);
  };
  return <Choice label="Aim at" value="" disabled={disabled} onChange={aim}
    options={[{ value: "", label: "Choose an object" }, ...scene.objects.filter((o) => o.id !== object.id && o.kind !== "part" && o.kind !== "world").map((o) => ({ value: o.id, label: o.name }))]} />;
}
/** The scene's sound source that plays from this speaker, if any. */
function SourceLink({ scene, object, onEdit, disabled }: InspectorSectionProps) {
  const sources = pointSources(scene), linked = sources.filter((e) => e.anchorObjectId === object.id);
  if (!sources.length) return <p className="text-xs">No sound source in this scene to link.</p>;
  return <>
    {linked.map((e) => <p key={e.id} className="flex items-center justify-between gap-2 text-xs"><span>{e.name} plays from here</span>
      <Button size="sm" variant="outline" disabled={disabled} aria-label={`Unlink ${e.name}`} onClick={() => onEdit([linkSourceOp(scene, e.id, null)])}>Unlink</Button></p>)}
    {linked.length < sources.length && <Choice label="Link a sound source" value="" disabled={disabled} onChange={(id) => id && onEdit([linkSourceOp(scene, id, object as SceneObject)])}
      options={[{ value: "", label: "Choose a source" }, ...sources.filter((e) => e.anchorObjectId !== object.id).map((e) => ({ value: e.id, label: e.name }))]} />}
  </>;
}
export const LoudspeakerInspector = (props: InspectorSectionProps) => (
  <EquipmentSection {...props} kind="loudspeaker">{(p, set, off) => <>
    <AimAt {...props} disabled={off} />
    <SourceLink {...props} disabled={off} />
    <Choice label="Loudspeaker type" value={p.type} options={plain(loudspeakerTypes)} disabled={off} onChange={(type) => set({ type })} />
    {p.horizontalAngle !== null && p.verticalAngle !== null
      ? <div className="grid grid-cols-2 gap-2">
          <NumberField label="Across (°)" value={p.horizontalAngle} step={5} min={1} max={360} disabled={off} onCommit={(v) => set({ horizontalAngle: v })} />
          <NumberField label="Up and down (°)" value={p.verticalAngle} step={5} min={1} max={180} disabled={off} onCommit={(v) => set({ verticalAngle: v })} />
        </div>
      : <Button size="sm" variant="outline" disabled={off} onClick={() => set({ horizontalAngle: 90, verticalAngle: 60 })}>Give it a pattern</Button>}
  </>}</EquipmentSection>
);
export const ProjectorInspector = (props: InspectorSectionProps) => (
  <EquipmentSection {...props} kind="projector" more={(units) => projectionFacts(props.scene, props.object, units)}>{(p, set, off) => <>
    <AimAt {...props} disabled={off} />
    <div className="grid grid-cols-3 gap-2">
      <NumberField label="Shortest throw" value={p.throwMin} min={0.05} max={p.throwMax} disabled={off} onCommit={(throwMin) => set({ throwMin, throwRatio: Math.max(p.throwRatio, throwMin) })} />
      <NumberField label="Throw ratio" value={p.throwRatio} min={p.throwMin} max={p.throwMax} disabled={off} onCommit={(v) => set({ throwRatio: v })} />
      <NumberField label="Longest throw" value={p.throwMax} min={p.throwMin} max={100} disabled={off} onCommit={(throwMax) => set({ throwMax, throwRatio: Math.min(p.throwRatio, throwMax) })} />
      <NumberField label="Shift right (%)" value={Number((p.shiftX * 100).toFixed(3))} step={5} min={-200} max={200} disabled={off} onCommit={(v) => set({ shiftX: v / 100 })} />
      <NumberField label="Shift up (%)" value={Number((p.shiftY * 100).toFixed(3))} step={5} min={-200} max={200} disabled={off} onCommit={(v) => set({ shiftY: v / 100 })} />
      <NumberField label="Lumens (0 if unknown)" value={p.lumens ?? 0} step={500} min={0} max={1000000} disabled={off} onCommit={(v) => set({ lumens: v > 0 ? v : null })} />
      <NumberField label="Pixels wide" value={p.pixelsWide} step={1} min={1} max={100000} disabled={off} onCommit={(v) => set({ pixelsWide: Math.round(v) })} />
      <NumberField label="Pixels high" value={p.pixelsHigh} step={1} min={1} max={100000} disabled={off} onCommit={(v) => set({ pixelsHigh: Math.round(v) })} />
    </div>
  </>}</EquipmentSection>
);
export const ProjectionSurfaceInspector = (props: InspectorSectionProps) => (
  <EquipmentSection {...props} kind="projection_surface" more={() => surfaceFacts(props.scene, props.object)}>{(p, set, off) => <>
    <Choice label="Surface" value={p.type} options={plain(surfaceTypes)} disabled={off} onChange={(type) => set({ type })} />
    <Choice label="Projected from" value={p.projection} disabled={off} onChange={(projection) => set({ projection })}
      options={[{ value: "front", label: "The front" }, { value: "rear", label: "Behind" }, { value: "both", label: "Either side" }]} />
  </>}</EquipmentSection>
);
export const LedScreenInspector = (props: InspectorSectionProps) => (
  <EquipmentSection {...props} kind="led_screen">{(p, set, off) => {
    // One count typed for an unknown cabinet starts both, since the schema takes neither or both.
    const count = (v: number) => Math.round(v);
    return <div className="grid grid-cols-2 gap-2">
      <NumberField quantity="length" label="Cabinet width (m)" value={p.cabinetWidth} min={0.001} max={1000} disabled={off} onCommit={(v) => set({ cabinetWidth: v })} />
      <NumberField quantity="length" label="Cabinet height (m)" value={p.cabinetHeight} min={0.001} max={1000} disabled={off} onCommit={(v) => set({ cabinetHeight: v })} />
      <NumberField label="Cabinet pixels wide" value={p.pixelsWide ?? 0} step={1} min={0} max={100000} disabled={off} onCommit={(v) => set(v > 0 ? { pixelsWide: count(v), pixelsHigh: p.pixelsHigh ?? count(v) } : { pixelsWide: null, pixelsHigh: null })} />
      <NumberField label="Cabinet pixels high" value={p.pixelsHigh ?? 0} step={1} min={0} max={100000} disabled={off} onCommit={(v) => set(v > 0 ? { pixelsHigh: count(v), pixelsWide: p.pixelsWide ?? count(v) } : { pixelsWide: null, pixelsHigh: null })} />
    </div>;
  }}</EquipmentSection>
);

type Tag = SavedExperiencePlan["equipment"][number]["kind"];
const TAG_NAMES: Record<Tag, string> = { graphics: "Graphics", projection: "Projection", "led-screen": "LED screen", audio: "Audio", av: "Audio and video", installation: "Installation" };
/** A box can carry a planning tag. The tag offers the typed kinds it may stand for, and stays when none is chosen. */
export function EquipmentOffer({ scene, object, onEdit, disabled }: InspectorSectionProps) {
  const plan = object.kind === "box" ? experienceOf(scene) : null;
  if (!plan) return null;
  const entry = plan.equipment.find((e) => e.objectId === object.id), offered = offeredEquipment(scene, object, entry?.kind);
  const save = (equipment: SavedExperiencePlan["equipment"]) => onEdit([experienceOp({ ...plan, equipment })] as SceneOp[]);
  const tag = (kind: Tag | "") => save(kind === "" ? plan.equipment.filter((e) => e !== entry)
    : entry ? plan.equipment.map((e) => (e === entry ? { ...e, kind } : e))
    : [...plan.equipment, { id: newId("equipment"), objectId: object.id, zoneId: null, kind, ratedWatts: null, powerSource: "unknown", notes: "" }]);
  return (
    <div className="space-y-2 border-t pt-2" data-testid="equipment-offer">
      <Choice<Tag | ""> label="Equipment tag" value={entry?.kind ?? ""} disabled={disabled} onChange={tag}
        options={[{ value: "", label: "Not equipment" }, ...(Object.keys(TAG_EQUIPMENT) as Tag[]).map((value) => ({ value, label: TAG_NAMES[value] }))]} />
      {offered.length > 0 && <>
        <p className="text-xs">Make this box a typed piece of equipment. It keeps its size, place and tag.</p>
        <div className="flex flex-wrap gap-1">
          {offered.map((e) => <Button key={e.key} size="sm" variant="outline" disabled={disabled} onClick={() => onEdit(convertOps(object as SceneObject, e.key))}>{e.label.startsWith("LED") ? `Make it an ${e.label}` : `Make it a ${e.label.toLowerCase()}`}</Button>)}
        </div>
      </>}
    </div>
  );
}
