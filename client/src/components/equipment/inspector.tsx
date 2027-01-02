// Inspector sections for typed equipment, and the offer to type a tagged box (#1147).
import type { SceneObject, SceneOp } from "@shared/scene";
import { type EquipmentFact, EQUIPMENT_NOTICE, TAG_EQUIPMENT, convertOps, equipmentFacts, offeredEquipment } from "@shared/equipment/catalogue";
import { aimAt, linkSourceOp, pointSources } from "@shared/equipment/coverage";
import { projectionFacts, surfaceFacts } from "@shared/equipment/projection-facts";
import type { TypedEquipmentKind } from "@shared/equipment/kinds";
import { standingLayout } from "@shared/lens/stage/sightlines";
import { cableRuns, cableTotals, hoistLines } from "@shared/equipment/rigging";
import { cableTypes, distributionTypes, hoistTypes, loudspeakerTypes, paramsOf, surfaceTypes, trussSections, trussTypes, type Figures, type TypedEquipmentParams } from "@shared/equipment/schema";
import { experienceOf, experienceOp, type SavedExperiencePlan } from "@shared/lens/experience/saved";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDisplayUnits } from "@/lib/units";
import { formatLengthIn, type DisplayUnits } from "@shared/units";
import type { InspectorSectionProps } from "@/components/studio/mode-panels";
import { NumberField, newId } from "@/components/lens/common";

export function Choice<T extends string>({ label, value, options, disabled, onChange }: { label: string; value: T; options: readonly { value: T; label: string }[]; disabled?: boolean; onChange: (v: T) => void }) {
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
/** What a speaker, projector or light can be aimed at. */
export const aimTargets = (scene: InspectorSectionProps["scene"], object: InspectorSectionProps["object"]) => scene.objects.filter((o) => o.id !== object.id && o.kind !== "part" && o.kind !== "world");
/** Turn the front towards another object's centre. */
function AimAt({ scene, object, onEdit, disabled }: InspectorSectionProps) {
  const aim = (id: string) => {
    const target = scene.objects.find((o) => o.id === id), rotation = target && aimAt(object, target.position);
    if (rotation) onEdit([{ type: "rotate", id: object.id, rotation }]);
  };
  return <Choice label="Aim at" value="" disabled={disabled} onChange={aim}
    options={[{ value: "", label: "Choose an object" }, ...aimTargets(scene, object).map((o) => ({ value: o.id, label: o.name }))]} />;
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

const TrussInspector = (props: InspectorSectionProps) => (
  <EquipmentSection {...props} kind="truss">{(p, set, off) => <>
    <Choice label="Truss piece" value={p.type} options={plain(trussTypes)} disabled={off} onChange={(type) => set({ type })} />
    {p.type === "tower" && <Choice label="Section" value={p.section} options={plain(trussSections)} disabled={off} onChange={(section) => set({ section })} />}
  </>}</EquipmentSection>
);
const RiggingPointInspector = (props: InspectorSectionProps) => <EquipmentSection {...props} kind="rigging_point">{() => null}</EquipmentSection>;
const named = (scene: InspectorSectionProps["scene"], keep: (o: SceneObject) => boolean) => scene.objects.filter((o) => keep(o as SceneObject)).map((o) => ({ value: o.id, label: o.name }));
/** An ID whose object is gone stays in the list, so the field does not silently show another choice. */
const withMissing = (options: { value: string; label: string }[], id: string | null) => (id === null || options.some((o) => o.value === id) ? options : [...options, { value: id, label: "Missing object" }]);
function hoistFacts(scene: InspectorSectionProps["scene"], object: InspectorSectionProps["object"], units: DisplayUnits): EquipmentFact[] {
  const h = hoistLines(scene, object as SceneObject), len = (v: number) => formatLengthIn(v, units, 2);
  if (!h) return [];
  const name = (id: string) => scene.objects.find((o) => o.id === id)?.name ?? "Missing object";
  return [
    ...h.legs.map((l) => ({ label: `Up to ${name(l.pointId)}`, text: `${len(l.length)}, ${l.lean.toFixed(1)}° from upright` })),
    ...(h.spread === null ? [] : [{ label: "Angle between legs", text: `${h.spread.toFixed(1)}°` }]),
    ...(h.load ? [{ label: `Down to ${name(h.load.objectId)}`, text: h.load.aside > 0.01 ? `${len(h.load.length)}, ${len(h.load.aside)} to one side` : len(h.load.length) }] : []),
    ...(h.missing.length ? [{ label: "Missing", text: `${h.missing.length} object${h.missing.length === 1 ? "" : "s"} it names` }] : []),
  ];
}
const HoistInspector = (props: InspectorSectionProps) => (
  <EquipmentSection {...props} kind="hoist" more={(units) => hoistFacts(props.scene, props.object, units)}>{(p, set, off) => {
    const points = named(props.scene, (o) => o.kind === "rigging_point"), free = points.filter((o) => !p.pointIds.includes(o.value));
    return <>
      <Choice label="Hoist type" value={p.type} options={plain(hoistTypes)} disabled={off} onChange={(type) => set({ type })} />
      {p.pointIds.map((id) => { const name = points.find((o) => o.value === id)?.label ?? "Missing object"; return (
        <p key={id} className="flex items-center justify-between gap-2 text-xs"><span>Hangs from {name}</span>
          <Button size="sm" variant="outline" disabled={off} aria-label={`Unhook ${name}`} onClick={() => set({ pointIds: p.pointIds.filter((q) => q !== id) })}>Unhook</Button></p>
      ); })}
      {p.pointIds.length < 4 && (free.length > 0
        ? <Choice label={p.pointIds.length ? "Add a bridle leg to" : "Hang from"} value="" disabled={off} options={[{ value: "", label: "Choose a point" }, ...free]} onChange={(id) => id && set({ pointIds: [...p.pointIds, id] })} />
        : !p.pointIds.length && <p className="text-xs">Add a rigging point to hang this from.</p>)}
      <Choice label="Lifts" value={p.loadId ?? ""} disabled={off} onChange={(id) => set({ loadId: id || null })}
        options={[{ value: "", label: "Nothing" }, ...withMissing(named(props.scene, (o) => o.id !== props.object.id && !["part", "world", "cable", "hoist", "rigging_point", "camera"].includes(o.kind)), p.loadId)]} />
    </>;
  }}</EquipmentSection>
);
const DistributionInspector = (props: InspectorSectionProps) => (
  <EquipmentSection {...props} kind="distribution" more={() => {
    const joined = cableRuns(props.scene).filter((r) => r.fromId === props.object.id || r.toId === props.object.id);
    return [{ label: "Cables here", text: `${joined.filter((r) => r.fromId === props.object.id).length} out, ${joined.filter((r) => r.toId === props.object.id).length} in` }];
  }}>{(p, set, off) => <>
    <Choice label="Unit type" value={p.type} options={plain(distributionTypes)} disabled={off} onChange={(type) => set({ type })} />
    <NumberField label="Power outlets (0 if unknown)" value={p.outlets ?? 0} step={1} min={0} max={1000} disabled={off} onCommit={(v) => set({ outlets: v >= 1 ? Math.round(v) : null })} />
  </>}</EquipmentSection>
);
function cableFacts(scene: InspectorSectionProps["scene"], object: InspectorSectionProps["object"], units: DisplayUnits): EquipmentFact[] {
  const runs = cableRuns(scene), run = runs.find((r) => r.id === object.id), len = (v: number) => formatLengthIn(v, units, 2);
  if (!run) return [];
  const all = cableTotals(runs).find((t) => t.type === run.type)!;
  return [
    ...(run.length === null ? [] : [{ label: "Length", text: `${len(run.length)} (${len(run.drawn!)} drawn)` }]),
    ...run.problems.map((text) => ({ label: "Check", text })),
    { label: `All ${run.type} cables`, text: `${all.count}, ${len(all.length)}${all.unmeasured ? `, ${all.unmeasured} not measured` : ""}` },
  ];
}
const CableInspector = (props: InspectorSectionProps) => (
  <EquipmentSection {...props} kind="cable" more={(units) => cableFacts(props.scene, props.object, units)}>{(p, set, off) => {
    const ends = named(props.scene, (o) => !["part", "world", "cable"].includes(o.kind)), open = { value: "", label: "Not connected" };
    return <>
      <Choice label="Cable type" value={p.type} options={plain(cableTypes)} disabled={off} onChange={(type) => set({ type })} />
      <Choice label="From" value={p.fromId ?? ""} disabled={off} options={[open, ...withMissing(ends, p.fromId)]} onChange={(id) => set({ fromId: id || null })} />
      <Choice label="To" value={p.toId ?? ""} disabled={off} options={[open, ...withMissing(ends, p.toId)]} onChange={(id) => set({ toId: id || null })} />
      <Choice label="Route" value={p.level === null ? "straight" : "level"} disabled={off} options={[{ value: "level", label: "Along one height" }, { value: "straight", label: "Straight" }]} onChange={(v) => set({ level: v === "level" ? 0 : null })} />
      <div className="grid grid-cols-2 gap-2">
        {p.level !== null && <NumberField quantity="length" label="Route height (m)" value={p.level} min={-50} max={200} disabled={off} onCommit={(level) => set({ level })} />}
        <NumberField quantity="length" label="Allowance (m)" value={p.allowance} min={0} max={1000} disabled={off} onCommit={(allowance) => set({ allowance })} />
      </div>
      <label className="flex min-h-9 items-center gap-2 text-xs"><input type="checkbox" checked={p.bend} disabled={off} onChange={(e) => set({ bend: e.target.checked })} /> Pass through the cable's own position</label>
    </>;
  }}</EquipmentSection>
);
const StandingAreaInspector = (props: InspectorSectionProps) => (
  <EquipmentSection {...props} kind="standing_area" more={() => {
    const l = standingLayout(props.object);
    return l ? [{ label: "People drawn", text: `${l.count}${l.count < l.asked ? `, thinned from ${l.asked}` : ""}` }] : [];
  }}>{(p, set, off) => (
    <div className="grid grid-cols-2 gap-2">
      <NumberField label="People a square metre" value={p.density} step={0.1} min={0.05} max={6} disabled={off} onCommit={(density) => set({ density })} />
      <NumberField quantity="length" label="Eye height (m)" value={p.eyeHeight} step={0.05} min={0.5} max={2.2} disabled={off} onCommit={(eyeHeight) => set({ eyeHeight })} />
      <label className="col-span-2 block text-xs">Section<Input key={p.section} aria-label="Section" maxLength={20} defaultValue={p.section} disabled={off} onBlur={(e) => { const section = e.target.value.trim(); if (section && section !== p.section) set({ section }); }} /></label>
    </div>
  )}</EquipmentSection>
);
export const RIGGING_INSPECTORS = { standing_area: StandingAreaInspector, truss: TrussInspector, rigging_point: RiggingPointInspector, hoist: HoistInspector, distribution: DistributionInspector, cable: CableInspector };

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
