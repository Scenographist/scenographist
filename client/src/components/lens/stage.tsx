import { placeEquipment } from "@shared/equipment/catalogue";
import { LIGHT_NOTICE, centreLux } from "@shared/lens/stage/light";
import { formatLength, useDisplayUnits } from "@/lib/units";
// Stage lens (#16): sightlines and a light plot, in Light mode.
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ComponentProps } from "react";
import type { Scene, SceneObject } from "@shared/scene";
import {
  PATCH_LIMITS,
  fixtureTypes,
  gobos,
  type Gobo,
  stageSettings,
  type FixtureParams,
  type LightingPositionParams,
  type MaskingParams,
  type SeatingBlockParams,
  type StageSettings,
} from "@shared/lens/stage/schema";
import {
  beamPool,
  fixtureOnBar,
  patchTable,
  poolDiameter,
  seatingBlockSize,
  sightlines,
  isAudience,
  isScreen,
  seatName,
  summaryLine,
  wingsLine,
  type SeatResult,
  type SightlineResult,
} from "@shared/lens/stage/sightlines";
import { defaultBar, envelopeExceptions, exceptionList, playingAreaText } from "@shared/lens/stage/envelope";
import { modeChannels, occupiedPatch, patchProblems, rigMvr } from "@shared/export/mvr";
import { stagePlanPdf, stageSectionPdf } from "@shared/export/plans";
import { Button } from "@/components/ui/button";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { HANG_DROP, mountProblems, rehangOps } from "@shared/lens/stage/mounting";
import type { InspectorSectionProps, PanelProps } from "@/components/studio/mode-panels";
import { newId, Footprints, NumberField, PlanSvg, Section, addObject, download, pts, setSetting, slug, useOverlay, useView, selectedStroke } from "./common";

const fixtureDefaults: Record<FixtureParams["type"], { beamAngle: number; colour: string; mode: string }> = {
  profile: { beamAngle: 26, colour: "#fff1d6", mode: "1ch" },
  fresnel: { beamAngle: 40, colour: "#ffe4b5", mode: "1ch" },
  wash: { beamAngle: 50, colour: "#ffffff", mode: "1ch" },
  "moving head": { beamAngle: 18, colour: "#e0f2fe", mode: "3ch" },
};
/** Next free DMX address after every slot in use, with room for `footprint` channels in one universe. */
export function nextPatch(fixtures: FixtureParams[], footprint = 1) {
  let end = 0;
  for (const f of fixtures) for (const s of occupiedPatch(f)) end = Math.max(end, (s.universe - 1) * 512 + s.slot);
  const room = 512 - (end % 512);
  const next = end + 1 + (room < footprint ? room : 0);
  return {
    channel: fixtures.reduce((m, f) => Math.max(m, f.channel), 0) + 1,
    universe: Math.floor((next - 1) / 512) + 1,
    address: ((next - 1) % 512) + 1,
  };
}
export function hangFixture(bar: SceneObject, offset: number, type: FixtureParams["type"], existing: FixtureParams[], index: number) {
  const at = fixtureOnBar(bar, offset);
  const d = fixtureDefaults[type];
  const params: FixtureParams = {
    type,
    mode: d.mode,
    ...nextPatch(existing, modeChannels(type).length),
    colour: d.colour,
    purpose: "",
    positionId: bar.id,
    offset,
    focus: { x: at.x, y: 0, z: 0 },
    beamAngle: d.beamAngle,
  };
  return addObject({
    kind: "fixture",
    group: "lights",
    name: `${type} ${index}`,
    params,
    position: { x: at.x, y: at.y - HANG_DROP, z: at.z },
    size: { width: 0.3, depth: 0.3, height: 0.4 },
  });
}

/** A light at the next free place along a bar, or at `offset`, with the next free patch. */
export function hangNext(scene: Pick<Scene, "objects">, bar: SceneObject, type: FixtureParams["type"], offset?: number) {
  const fixtures = scene.objects.filter((o) => o.kind === "fixture"), params = fixtures.map((f) => f.params as FixtureParams);
  const { length } = bar.params as LightingPositionParams, onBar = params.filter((f) => f.positionId === bar.id).length;
  return hangFixture(bar, offset ?? Math.max(0, Math.min(length - 0.15, 0.5 + onBar * 0.75)), type, params, fixtures.length + 1);
}
export function barOp(scene: Scene) {
  const count = scene.objects.filter((o) => o.kind === "lighting_position").length, { width, height, z } = defaultBar(scene, count);
  return addObject({
    kind: "lighting_position",
    group: "lights",
    name: `LX ${count + 1}`,
    params: { type: "bar", label: `LX${count + 1}`, length: width, height } satisfies LightingPositionParams,
    position: { x: 0, y: height, z },
    size: { width, depth: 0.1, height: 0.1 },
  });
}
export function seatingOp(scene: Scene) {
  const count = scene.objects.filter((o) => o.kind === "seating_block").length;
  const p: SeatingBlockParams = {
    section: count < 26 ? String.fromCharCode(65 + count) : String(count + 1),
    rows: 8,
    seatsPerRow: 12,
    rowSpacing: 0.9,
    seatSpacing: 0.55,
    floorLevel: 0,
    risePerRow: 0.2,
    eyeHeight: 1.15,
    firstRow: "A",
    firstSeat: 1,
  };
  const size = seatingBlockSize(p);
  return addObject({
    kind: "seating_block",
    group: "set",
    name: `Seating ${p.section}`,
    params: p,
    position: { x: 0, y: size.height / 2, z: scene.bounds.depth / 2 + 1 + size.depth / 2 },
    size,
  });
}

type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

/** "universe.address" as typed in the patch, against the ranges the scene accepts. */
export function parsePatchAddress(text: string): Parsed<{ universe: number; address: number }> {
  const m = /^(\d+)\.(\d+)$/.exec(text.trim());
  if (!m) return { ok: false, reason: "use universe.address, for example 1.001" };
  const universe = Number(m[1]), address = Number(m[2]);
  if (universe < 1 || universe > PATCH_LIMITS.universe) return { ok: false, reason: `universes run from 1 to ${PATCH_LIMITS.universe}` };
  if (address < 1 || address > PATCH_LIMITS.address) return { ok: false, reason: `addresses run from 1 to ${PATCH_LIMITS.address}` };
  if (m[2].length > 3) return { ok: false, reason: "use universe.address, for example 1.001" };
  return { ok: true, value: { universe, address } };
}
/** One whole number of the patch: a channel, a universe or an address. */
export function parsePatchNumber(text: string, what: keyof typeof PATCH_LIMITS): Parsed<number> {
  const value = Number(text);
  if (/^\d+$/.test(text.trim()) && value >= 1 && value <= PATCH_LIMITS[what]) return { ok: true, value };
  return { ok: false, reason: `use a whole number from 1 to ${PATCH_LIMITS[what]}` };
}

/** What was typed and why it was refused; the saved value is read when the message is shown. */
interface Refusal { typed: string; reason: string }
const refusalText = (r: Refusal, saved: string | number) =>
  `${r.typed.trim() ? `“${r.typed.trim()}”` : "An empty value"} was not saved: ${r.reason}. Still ${saved}.`;

/**
 * A patch input that never keeps showing a value the scene does not hold. Blur
 * or Enter commits what was typed; a refused value goes back to the saved one
 * and reports why, so exports and the patch on screen always agree (#848).
 */
function PatchInput<T>({ value, parse, onCommit, onRefusal, ...input }: {
  value: string | number;
  parse: (text: string) => Parsed<T>;
  onCommit: (value: T) => void;
  onRefusal: (refusal: Refusal | null) => void;
} & Omit<ComponentProps<"input">, "value" | "onChange" | "onBlur" | "onKeyDown">) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    if (draft === String(value)) return;
    const parsed = parse(draft);
    if (parsed.ok) onCommit(parsed.value);
    else onRefusal({ typed: draft, reason: parsed.reason });
  };
  return (
    <input {...input} value={draft ?? value}
      onChange={(e) => { setDraft(e.target.value); onRefusal(null); }}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
  );
}

type StageExport = "ground plan" | "section" | "rig MVR" | "flat rig MVR";
export function StageLightPanel(props: PanelProps) {
  const { scene } = props;
  const { toast } = useToast();
  const [busy, setBusy] = useState<StageExport | null>(null);
  const [failed, setFailed] = useState<{ name: StageExport; message: string } | null>(null);
  const problems = useMemo(() => patchProblems(scene.objects), [scene.objects]);
  const writers: Record<StageExport, () => Promise<void> | void> = {
    "ground plan": async () => download(await stagePlanPdf(scene), `${slug(scene)}-ground-plan.pdf`, "application/pdf"),
    section: async () => download(await stageSectionPdf(scene), `${slug(scene)}-section.pdf`, "application/pdf"),
    "rig MVR": () => download(rigMvr(scene), `${slug(scene)}-rig.mvr`, "application/zip"),
    // Same poses without group nesting, for receivers such as BlenderDMX.
    "flat rig MVR": () => download(rigMvr(scene, { hierarchy: "flat" }), `${slug(scene)}-rig-flat.mvr`, "application/zip"),
  };
  const run = async (name: StageExport) => {
    if (busy) return;
    setBusy(name);
    try {
      await writers[name]();
      setFailed((f) => (f?.name === name ? null : f));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setFailed({ name, message });
      toast({ title: `Writing ${name} failed`, description: message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };
  const hasFixtures = scene.objects.some((o) => o.kind === "fixture" && o.visible);
  const problemFixtures = new Set(problems.map((p) => p.id)).size;
  const mvrBlocked = !hasFixtures
    ? "No fixtures in the scene: hang a fixture to write the rig."
    : problems.length
      ? `${problems.length} patch problem${problems.length === 1 ? "" : "s"} on ${problemFixtures} fixture${problemFixtures === 1 ? "" : "s"}: fix the patch before writing MVR.`
      : "";
  return (
    <div className="text-foreground space-y-2" data-testid="stage-light-panel">
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void run("ground plan")}>
          Ground plan PDF
        </Button>
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void run("section")}>
          Section PDF
        </Button>
        <Button size="sm" variant="ghost" disabled={!!busy || !!mvrBlocked} onClick={() => void run("rig MVR")}>
          Rig MVR
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!!busy || !!mvrBlocked}
          title="Same rig without group nesting, for receivers that do not compose nested groups (BlenderDMX)"
          onClick={() => void run("flat rig MVR")}
        >
          Rig MVR (flat)
        </Button>
      </div>
      {busy && <p role="status" className="text-xs text-muted-foreground">Writing {busy}…</p>}
      {mvrBlocked && <p className="text-xs text-muted-foreground" data-testid="mvr-blocked">{mvrBlocked}</p>}
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          Writing {failed.name} failed: {failed.message}. The scene is unchanged.{" "}
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void run(failed.name)}>Retry</Button>
        </p>
      )}
      <p className="text-xs text-muted-foreground">MVR uses generic GDTF profiles for visual reference. Match manufacturer modes and verify the patch in the receiving lighting application before use.</p>
      <Tabs defaultValue="plot">
        <TabsList>
          <TabsTrigger value="plot">Light plot</TabsTrigger>
          <TabsTrigger value="sightlines">Sightlines</TabsTrigger>
        </TabsList>
        <TabsContent value="plot">
          <LightPlot {...props} />
        </TabsContent>
        <TabsContent value="sightlines">
          <Sightlines {...props} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** What the dashed outline on the plan is, and which objects of these kinds sit outside it (#849). */
function PlayingAreaNote({ scene, kinds }: { scene: PanelProps["scene"]; kinds: string[] }) {
  const units = useDisplayUnits();
  const outside = envelopeExceptions(scene, kinds);
  return (
    <p className="text-[11px] text-muted-foreground" data-testid="playing-area">
      Dashed outline: the playing area, {playingAreaText(scene, units)}, not the whole venue.
      {outside.length > 0 && <span className="text-foreground"> Outside it: {exceptionList(outside, units)}.</span>}
    </p>
  );
}

function LightPlot({ scene, selected, onSelect, onEdit, disabled }: PanelProps) {
  const bars = scene.objects.filter((o) => o.kind === "lighting_position");
  const fixtures = scene.objects.filter((o) => o.kind === "fixture");
  const params = fixtures.map((f) => f.params as FixtureParams);
  const patch = patchTable(scene.objects);
  const [refusals, setRefusals] = useState<Record<string, Refusal | null>>({});
  const problems = patchProblems(scene.objects);
  const selectedBar = bars.find((b) => selected.includes(b.id)) ?? bars[0];
  // Beam cones in the viewport for the selected fixtures (pools on the floor).
  useOverlay(
    "stage-beams",
    (THREE) => {
      const g = new THREE.Group();
      for (const f of fixtures.filter((x) => selected.includes(x.id))) {
        const p = f.params as FixtureParams;
        const pool = beamPool(f.position, p.focus, p.beamAngle, 0);
        if (pool.length < 3) continue;
        const points: InstanceType<typeof THREE.Vector3>[] = [];
        for (let i = 0; i < pool.length; i++) {
          const a = pool[i],
            b = pool[(i + 1) % pool.length];
          points.push(new THREE.Vector3(a.x, 0.01, a.z), new THREE.Vector3(b.x, 0.01, b.z));
          if (i % 8 === 0) points.push(new THREE.Vector3(f.position.x, f.position.y, f.position.z), new THREE.Vector3(a.x, 0.01, a.z));
        }
        g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: p.colour })));
      }
      return g;
    },
    [fixtures, selected],
  );
  const addBar = () => onEdit([barOp(scene)]);
  const hang = (bar: SceneObject, type: FixtureParams["type"], offset?: number) => onEdit([hangNext(scene, bar, type, offset)]);
  const dropOnBar = (bar: SceneObject, e: React.DragEvent<SVGElement>) => {
    const type = e.dataTransfer.getData("application/x-fixture-type") as FixtureParams["type"];
    if (!fixtureTypes.includes(type)) return;
    e.preventDefault();
    const svg = (e.currentTarget as SVGElement).ownerSVGElement!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    const length = (bar.params as LightingPositionParams).length;
    const yaw = (bar.rotation.y * Math.PI) / 180;
    const along = (p.x - bar.position.x) * Math.cos(yaw) - (p.y - bar.position.z) * Math.sin(yaw);
    hang(bar, type, Math.max(0, Math.min(length, along + length / 2)));
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1" aria-label="Fixture tray">
        <Button size="sm" variant="outline" disabled={disabled} onClick={addBar}>Add bar</Button>
        <span className="text-[11px] text-muted-foreground ml-2">Drag onto a bar, or click to hang on {selectedBar?.name ?? "a bar"}:</span>
        {fixtureTypes.map((t) => (
          <Button
            key={t}
            size="sm"
            variant="ghost"
            draggable
            disabled={disabled || !selectedBar}
            onDragStart={(e) => e.dataTransfer.setData("application/x-fixture-type", t)}
            onClick={() => selectedBar && hang(selectedBar, t)}
          >
            {t}
          </Button>
        ))}
      </div>
      <PlayingAreaNote scene={scene} kinds={["lighting_position", "fixture"]} />
      <PlanSvg scene={scene} label="Light plot">
        <Footprints objects={scene.objects.filter((o) => o.kind !== "lighting_position")} selected={selected} onSelect={onSelect} />
        {fixtures.map((f) => {
          const p = f.params as FixtureParams;
          const pool = beamPool(f.position, p.focus, p.beamAngle, 0);
          return pool.length > 2 ? <polygon key={`pool-${f.id}`} points={pts(pool)} fill={p.colour} fillOpacity={0.12} stroke={p.colour} strokeOpacity={0.5} strokeWidth={0.03} /> : null;
        })}
        {bars.map((b) => {
          const length = (b.params as LightingPositionParams).length;
          const a = fixtureOnBar(b, 0),
            z = fixtureOnBar(b, length);
          return (
            <g key={b.id} onDragOver={(e) => e.preventDefault()} onDrop={(e) => dropOnBar(b, e)} onClick={(e) => (e.stopPropagation(), onSelect(b.id, e.shiftKey))}>
              <line x1={a.x} y1={a.z} x2={z.x} y2={z.z} stroke="transparent" strokeWidth={0.6} />
              <line x1={a.x} y1={a.z} x2={z.x} y2={z.z} stroke="currentColor" style={selected.includes(b.id) ? selectedStroke : undefined} strokeWidth={0.08} />
              <text x={a.x - 0.2} y={a.z - 0.2} fontSize={0.4} fill="currentColor" textAnchor="end">{(b.params as LightingPositionParams).label}</text>
            </g>
          );
        })}
        {fixtures.map((f) => {
          const p = f.params as FixtureParams;
          return (
            <g key={f.id} onClick={(e) => (e.stopPropagation(), onSelect(f.id, e.shiftKey))}>
              <circle cx={f.position.x} cy={f.position.z} r={0.2} fill={p.colour} stroke="#000" style={selected.includes(f.id) ? selectedStroke : undefined} strokeWidth={0.05} />
              <text x={f.position.x} y={f.position.z + 0.55} fontSize={0.32} textAnchor="middle" fill="currentColor">{p.channel}</text>
            </g>
          );
        })}
      </PlanSvg>
      <Section title={`Patch · ${patch.length} fixtures`}>
        {problems.length > 0 && (
          <p className="text-xs text-destructive" data-testid="patch-problems">
            {problems.length} patch problem{problems.length === 1 ? "" : "s"}. MVR export waits until they are fixed.
          </p>
        )}
        {patch.length ? (
          <table className="w-full text-[11px]" aria-label="Patch table">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th>Ch</th><th>Fixture</th><th>Type</th><th>Position</th><th>DMX</th><th>Colour</th><th>Purpose</th><th />
              </tr>
            </thead>
            <tbody>
              {patch.map((r) => {
                const f = fixtures.find((x) => x.id === r.id)!;
                const fp = f.params as FixtureParams;
                const set = (patchParams: Partial<FixtureParams>) => onEdit([{ type: "set params", id: f.id, params: { ...fp, ...patchParams } }]);
                const cell = "w-full bg-transparent border-b border-transparent focus:border-border px-0.5";
                const rowProblems = problems.filter((x) => x.id === r.id);
                const bad = (field: "channel" | "address") => rowProblems.some((x) => x.field === field);
                const messageId = `patch-problem-${r.id}`;
                const refusal = (field: "channel" | "address") => refusals[`${r.id}:${field}`];
                const refuse = (field: "channel" | "address") => (value: Refusal | null) => setRefusals((all) => ({ ...all, [`${r.id}:${field}`]: value }));
                const refusalId = (field: "channel" | "address") => `patch-refusal-${field}-${r.id}`;
                const describedBy = (field: "channel" | "address") =>
                  [refusal(field) && refusalId(field), bad(field) && messageId].filter(Boolean).join(" ") || undefined;
                return (
                  <Fragment key={r.id}>
                  <tr className={selected.includes(r.id) ? "bg-primary/10 text-primary" : ""} onClick={() => onSelect(r.id, false)}>
                    <td>
                      <PatchInput aria-label={`Channel of ${r.fixture}`} aria-invalid={bad("channel") || undefined} aria-describedby={describedBy("channel")} className={`${cell} w-10${bad("channel") ? " text-destructive border-destructive" : ""}`} value={r.channel} disabled={disabled}
                        parse={(text) => parsePatchNumber(text, "channel")} onRefusal={refuse("channel")}
                        onCommit={(channel) => { if (channel !== fp.channel) set({ channel }); }} />
                    </td>
                    <td>{r.fixture}</td><td>{r.type}</td><td>{r.position}</td>
                    <td>
                      <PatchInput aria-label={`DMX address of ${r.fixture}`} aria-invalid={bad("address") || undefined} aria-describedby={describedBy("address")} className={`${cell} w-14${bad("address") ? " text-destructive border-destructive" : ""}`} value={r.address} disabled={disabled}
                        parse={parsePatchAddress} onRefusal={refuse("address")}
                        onCommit={(next) => { if (next.universe !== fp.universe || next.address !== fp.address) set(next); }} />
                    </td>
                    <td>
                      <input key={r.colour} type="color" aria-label={`Colour of ${r.fixture}`} className="w-5 h-4 align-middle" defaultValue={r.colour} disabled={disabled}
                        onBlur={(e) => e.target.value !== fp.colour && set({ colour: e.target.value })} /> {r.colour}
                    </td>
                    <td>
                      <input key={r.purpose} aria-label={`Purpose of ${r.fixture}`} className={cell} defaultValue={r.purpose} disabled={disabled}
                        onBlur={(e) => e.target.value !== fp.purpose && set({ purpose: e.target.value })} />
                    </td>
                    <td><ProvenanceTag value={r.provenance} /></td>
                  </tr>
                  {(["channel", "address"] as const).map((field) => refusal(field) && (
                    <tr key={field}>
                      <td colSpan={8} id={refusalId(field)} role="alert" className="text-destructive pb-1" data-testid="patch-refusal">
                        {field === "channel" ? "Channel" : "DMX"} {refusalText(refusal(field)!, r[field])}
                      </td>
                    </tr>
                  ))}
                  {rowProblems.length > 0 && (
                    <tr>
                      <td colSpan={8} id={messageId} className="text-destructive pb-1" data-testid="patch-problem">
                        {rowProblems.map((x) => x.message).join(" · ")}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="text-xs text-muted-foreground">Add a bar, then hang fixtures on it.</p>
        )}
        {scene.objects.some((o) => o.kind === "world") && (
          <p className="text-[11px] text-amber-500" data-testid="baked-lighting-note">
            This scene has a world layer. Its lighting is baked into the capture: fixtures light the scene's objects, not the world.
          </p>
        )}
        <p className="text-[11px] text-muted-foreground">
          Fixtures and bars are scene objects: they appear in the outliner and viewport, and every change here is a scene edit with undo and history.
        </p>
      </Section>
    </div>
  );
}

/** What the check looks at, and what else may stand in the way. */
export interface SightlineView { targetId: string | null; rig: boolean; audience: boolean }
type Progress = { done: number; total: number } | null;
function runSightlines(objects: SceneObject[], settings: StageSettings, spacing: number, view: SightlineView, onProgress: (p: Progress) => void): { promise: Promise<SightlineResult>; cancel: () => void } {
  if (typeof Worker === "undefined") {
    return { promise: Promise.resolve(sightlines(objects, settings, { spacing, ...view })), cancel: () => {} };
  }
  const worker = new Worker(new URL("./sightlines.worker.ts", import.meta.url), { type: "module" });
  const promise = new Promise<SightlineResult>((resolve, reject) => {
    worker.onmessage = (e) => {
      if (e.data.type === "progress") onProgress({ done: e.data.done, total: e.data.total });
      else {
        resolve(e.data.result);
        worker.terminate();
      }
    };
    worker.onerror = (e) => {
      reject(new Error(e.message || "Sightline worker failed"));
      worker.terminate();
    };
  });
  worker.postMessage({ objects, settings, spacing, view });
  return { promise, cancel: () => worker.terminate() };
}
const heat = (v: number) => (v >= 0.999 ? "#34d399" : v >= 0.75 ? "#a3e635" : v >= 0.5 ? "#fbbf24" : v >= 0.25 ? "#fb923c" : "#f87171");
export function seatView(seat: SeatResult["seat"], target: { x: number; y: number; z: number }) {
  const dx = target.x - seat.eye.x,
    dy = target.y - seat.eye.y,
    dz = target.z - seat.eye.z;
  return {
    position: seat.eye,
    rotation: {
      x: (Math.atan2(dy, Math.hypot(dx, dz)) * 180) / Math.PI,
      y: (Math.atan2(-dx, -dz) * 180) / Math.PI,
      z: 0,
    },
    fov: 50,
    label: `${seatName(seat).replace("row", "Row")} · eye ${formatLength(seat.eye.y, undefined, 2)}`,
  };
}

function Sightlines({ scene, selected, onSelect, onEdit, disabled }: PanelProps) {
  const settings = stageSettings(scene);
  const [result, setResult] = useState<SightlineResult | null>(null);
  const [progress, setProgress] = useState<Progress>(null);
  const [error, setError] = useState("");
  const [seat, setSeat] = useState<SeatResult | null>(null);
  const [drawing, setDrawing] = useState<{ x: number; z: number }[] | null>(null);
  const [metric, setMetric] = useState<"acting" | "wings">("acting");
  const [focusSeat, setFocusSeat] = useState(0);
  const [ringed, setRinged] = useState<number | null>(null);
  const seatRefs = useRef<(SVGCircleElement | null)[]>([]);
  const cancel = useRef<() => void>();
  const blocks = scene.objects.filter(isAudience), screens = scene.objects.filter((o) => isScreen(o as SceneObject));
  const [targetId, setTargetId] = useState(""), [rig, setRig] = useState(false), [audience, setAudience] = useState(false);
  const screen = screens.find((o) => o.id === targetId), looksAt = screen ? screen.name : "the acting area";
  const who = blocks.some((o) => o.kind === "standing_area") ? "people" : "seats";
  const centre = useMemo(() => {
    if (screen) return screen.position;
    const a = settings.actingArea;
    return { x: a.reduce((s, p) => s + p.x, 0) / a.length, y: settings.targetHeight, z: a.reduce((s, p) => s + p.z, 0) / a.length };
  }, [settings, screen]);
  useView(seat ? seatView(seat.seat, centre) : null);
  // Recompute when the scene changes; stale results are cleared, not shown.
  useEffect(() => {
    setResult(null);
    setSeat(null);
    if (!blocks.length) return;
    setError("");
    setProgress({ done: 0, total: 1 });
    const job = runSightlines(scene.objects, settings, 1, { targetId: screen?.id ?? null, rig, audience }, setProgress);
    cancel.current = job.cancel;
    job.promise.then(
      (r) => {
        setResult(r);
        setProgress(null);
      },
      (e) => {
        setError(e instanceof Error ? e.message : String(e));
        setProgress(null);
      },
    );
    return () => job.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene.revision, screen?.id, rig, audience]);
  const addBlock = () => onEdit([seatingOp(scene)]);
  const addStanding = () => onEdit([{ type: "add", object: placeEquipment(scene, "standing-area", newId("standing-area")) }]);
  const addMasking = (type: MaskingParams["type"]) => {
    const p: MaskingParams = type === "border" ? { type, width: scene.bounds.width, height: Math.min(1.5, scene.bounds.height) } : { type, width: Math.min(1.5, scene.bounds.width), height: Math.min(scene.bounds.height, 6) };
    onEdit([
      addObject({
        kind: "masking",
        group: "set",
        name: type === "border" ? "Border" : "Leg",
        params: p,
        position: type === "border" ? { x: 0, y: scene.bounds.height - p.height / 2, z: 0 } : { x: -scene.bounds.width / 2 + p.width / 2, y: p.height / 2, z: 0 },
        size: { width: p.width, depth: 0.05, height: p.height },
      }),
    ]);
  };
  const lostIds = new Set(seat?.blockers ?? []);
  // A selected set piece highlights the seats it blocks.
  const pieces = scene.objects.filter((o) => selected.includes(o.id) && !isAudience(o));
  const blockedBy = new Set(pieces.map((o) => o.id));
  const blockedSeats = result ? result.seats.filter((r) => r.blockers.some((id) => blockedBy.has(id))) : [];
  const value = (r: SeatResult) => (metric === "acting" ? r.visible : 1 - r.wings);
  const seatLabel = (r: SeatResult) =>
    `${r.seat.section} ${r.seat.row}${r.seat.number}: ${
      metric === "acting" ? `${Math.round(r.visible * 100)}% of ${looksAt}` : `sees ${Math.round(r.wings * 100)}% of the wings`
    }`;
  // Seats in rows, for arrow-key movement: Left/Right along a row, Up/Down between rows.
  const rows = useMemo(() => {
    const out: number[][] = [];
    const at = new Map<string, number>();
    result?.seats.forEach((r, i) => {
      const k = `${r.seat.blockId}|${r.seat.row}`;
      if (!at.has(k)) at.set(k, out.push([]) - 1);
      out[at.get(k)!].push(i);
    });
    return out;
  }, [result]);
  const moveFocus = (to: number) => {
    setFocusSeat(to);
    seatRefs.current[to]?.focus();
  };
  const onSeatKey = (e: React.KeyboardEvent, i: number) => {
    if (!result) return;
    const row = rows.findIndex((r) => r.includes(i));
    const col = rows[row].indexOf(i);
    let to: number | null = null;
    if (e.key === "ArrowLeft") to = rows[row][Math.max(0, col - 1)];
    else if (e.key === "ArrowRight") to = rows[row][Math.min(rows[row].length - 1, col + 1)];
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const next = rows[row + (e.key === "ArrowUp" ? -1 : 1)];
      if (next) {
        const x = result.seats[i].seat.eye.x;
        to = next.reduce((best, j) => (Math.abs(result.seats[j].seat.eye.x - x) < Math.abs(result.seats[best].seat.eye.x - x) ? j : best), next[0]);
      } else to = i;
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setSeat(result.seats[i]);
      return;
    } else if (e.key === "Escape" && seat) {
      e.preventDefault();
      setSeat(null);
      return;
    }
    if (to === null) return;
    e.preventDefault();
    moveFocus(to);
  };
  const tabSeat = result ? Math.min(focusSeat, result.seats.length - 1) : 0;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="outline" disabled={disabled} onClick={addBlock}>Add seating block</Button>
        <Button size="sm" variant="outline" disabled={disabled} onClick={addStanding}>Add standing area</Button>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => addMasking("border")}>Add border</Button>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => addMasking("leg")}>Add leg</Button>
        <Button size="sm" variant={drawing ? "default" : "ghost"} disabled={disabled} onClick={() => setDrawing(drawing ? null : [])}>
          {drawing ? "Cancel acting area" : "Draw acting area"}
        </Button>
        {drawing && drawing.length >= 3 && (
          <Button
            size="sm"
            onClick={() => {
              onEdit([setSetting("lens-stage", { ...settings, actingArea: drawing })]);
              setDrawing(null);
            }}
          >
            Save area ({drawing.length} points)
          </Button>
        )}
        {seat && <Button size="sm" variant="ghost" onClick={() => setSeat(null)}>Leave seat view</Button>}
      </div>
      <NumberField
        quantity="length"
        label="Target height (m)"
        value={settings.targetHeight}
        step={0.1}
        min={0}
        max={5}
        disabled={disabled}
        onCommit={(v) => onEdit([setSetting("lens-stage", { ...settings, targetHeight: v })])}
      />
      <div className="flex flex-wrap items-end gap-3 text-xs">
        <label>
          Look at
          <select aria-label="Look at" className="mt-1 block border bg-background p-2" value={screen?.id ?? ""} onChange={(e) => setTargetId(e.target.value)}>
            <option value="">Acting area</option>
            {screens.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
        <label className="flex min-h-9 items-center gap-2"><input type="checkbox" checked={audience} onChange={(e) => setAudience(e.target.checked)} />People block the view</label>
        <label className="flex min-h-9 items-center gap-2"><input type="checkbox" checked={rig} onChange={(e) => setRig(e.target.checked)} />Rig blocks the view</label>
      </div>
      {progress && (
        <p role="status" className="text-xs">
          Checking sightlines… {progress.done}/{progress.total} {who}{" "}
          <Button size="sm" variant="ghost" onClick={() => (cancel.current?.(), setProgress(null))}>Stop</Button>
        </p>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {result && <p className="text-xs" data-testid="sightline-summary">{summaryLine(result, screen ? `all of ${screen.name}` : undefined, who)}</p>}
      <PlayingAreaNote scene={scene} kinds={["seating_block", "standing_area"]} />
      {!blocks.length && <p className="text-xs text-muted-foreground">Add a seating block or a standing area to check sightlines.</p>}
      {result && (
        <div className="flex items-center gap-1" role="radiogroup" aria-label="Heat map">
          {(["acting", "wings"] as const).map((m) => (
            <Button key={m} size="sm" role="radio" aria-checked={metric === m} variant={metric === m ? "default" : "ghost"} onClick={() => setMetric(m)}>
              {m === "acting" ? (screen?.name ?? "Acting area") : "Sees wings"}
            </Button>
          ))}
        </div>
      )}
      {result && metric === "wings" && <p className="text-xs" data-testid="wings-summary">{wingsLine(result)}</p>}
      <PlanSvg scene={scene} label="Seating plan" role={result?.seats.length ? "group" : "img"} onClick={drawing ? (p) => setDrawing([...drawing, p]) : undefined}>
        <Footprints objects={scene.objects.filter((o) => !isAudience(o))} selected={selected} onSelect={drawing ? undefined : onSelect} highlight={lostIds} />
        <polygon points={pts(drawing ?? settings.actingArea)} fill="#6ee7b7" fillOpacity={0.08} stroke="#6ee7b7" strokeDasharray="0.2 0.1" strokeWidth={0.04} />
        {result?.seats.map((r, i) => (
          <g key={i}>
            {ringed === i && <circle cx={r.seat.eye.x} cy={r.seat.eye.z} r={0.3} fill="none" style={selectedStroke} strokeWidth={0.06} data-testid="seat-focus" />}
            <circle
              ref={(el) => {
                seatRefs.current[i] = el;
              }}
              cx={r.seat.eye.x}
              cy={r.seat.eye.z}
              r={0.18}
              role="button"
              tabIndex={i === tabSeat ? 0 : -1}
              aria-label={seatLabel(r)}
              aria-pressed={seat === r}
              className="outline-none"
              fill={heat(value(r))}
              stroke={seat === r ? "#fff" : blockedSeats.includes(r) ? "#f0806a" : "none"}
              strokeWidth={seat === r ? 0.06 : 0.1}
              onFocus={() => (setFocusSeat(i), setRinged(i))}
              onBlur={() => setRinged(null)}
              onKeyDown={(e) => onSeatKey(e, i)}
              onClick={(e) => (e.stopPropagation(), setFocusSeat(i), setSeat(r))}
            >
              <title>{seatLabel(r)}</title>
            </circle>
          </g>
        ))}
      </PlanSvg>
      {result && (
        <div className="flex items-center gap-1 text-[10px]" aria-label="Heatmap legend" data-testid="heat-legend">
          <span>{metric === "acting" ? "0%" : "100%"}</span>
          {[0, 0.25, 0.5, 0.75, 1].map((v) => (
            <span key={v} className="inline-block h-2 w-8" style={{ background: heat(v) }} title={`${Math.round((metric === "acting" ? v : 1 - v) * 100)}%`} />
          ))}
          <span>{metric === "acting" ? `100% of ${looksAt} seen` : "0% of the wings seen"}</span>
        </div>
      )}
      {pieces.length > 0 && result && (
        <p className="text-xs text-[#f0806a]" data-testid="blocked-seats">
          {pieces.map((o) => o.name).join(", ")} {pieces.length > 1 ? "block" : "blocks"} part of the view from {blockedSeats.length} {who === "people" ? (blockedSeats.length === 1 ? "person" : "people") : blockedSeats.length === 1 ? "seat" : "seats"}.
        </p>
      )}
      {seat && (
        <p className="text-xs" data-testid="seat-detail">
          Section {seat.seat.section}, {seatName(seat.seat)} · eye height {formatLength(seat.seat.eye.y, undefined, 2)} · sees{" "}
          {Math.round(seat.visible * 100)}% of {looksAt} · {Math.round(seat.wings * 100)}% of the wings · to {screen ? "its centre" : "stage centre"}{" "}
          {formatLength(Math.hypot(centre.x - seat.seat.eye.x, centre.y - seat.seat.eye.y, centre.z - seat.seat.eye.z))} (geometric estimate).
          {seat.blockers.length > 0 && ` Blocked by ${seat.blockers.map((id) => scene.objects.find((o) => o.id === id)?.name ?? id).join(", ")}.`}
          {seat.people && " Someone in the audience is in the way of part of it."}
        </p>
      )}
      <p className="text-[11px] text-muted-foreground">Click a seat or use the arrow keys, then Enter to sit there; Esc leaves the seat view. Geometric estimates from the scene, not a sightline or accessibility certification. Occlusion uses each object's box, the rig's too; people are upright cylinders 0.4 m wide. A result involving a generated object is visual only.</p>
    </div>
  );
}

/** A patch number in the fixture inspector, with the same rules as the patch table. */
function PatchField({ label, value, disabled, onCommit }: { label: "Channel" | "Universe" | "Address"; value: number; disabled?: boolean; onCommit: (value: number) => void }) {
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const id = useId();
  return (
    <div className="text-xs">
      <label className="block">
        {label}
        <PatchInput aria-label={label} inputMode="numeric" aria-describedby={refusal ? id : undefined} className="mt-1 w-full rounded-sm border bg-background px-2 py-1"
          value={value} disabled={disabled} parse={(text) => parsePatchNumber(text, label.toLowerCase() as keyof typeof PATCH_LIMITS)}
          onRefusal={setRefusal} onCommit={(next) => { if (next !== value) onCommit(next); }} />
      </label>
      {refusal && <p id={id} role="alert" className="text-destructive mt-1">{refusalText(refusal, value)}</p>}
    </div>
  );
}

/** What a bar carries, and a way to repair one whose fixtures were left behind. */
export function LightingPositionInspector({ scene, object, onEdit, disabled }: InspectorSectionProps) {
  const { hung, away, stale } = mountProblems(scene, object);
  const n = hung.length, names = away.slice(0, 5).map((f) => f.name).join(", ");
  return (
    <div className="space-y-2 border-t pt-2 text-xs" data-testid="lighting-position-inspector">
      <p className="text-[11px] uppercase tracking-wider">Lighting position</p>
      <p>{n ? `Carries ${n} fixture${n === 1 ? "" : "s"}. ${n === 1 ? "It moves and turns" : "They move and turn"} with this bar; focus points stay where they are.` : "No fixtures hang here."}</p>
      {(away.length > 0 || stale) && (
        <div role="status" className="space-y-1 text-destructive">
          {away.length > 0 && <p>{away.length} not where this bar holds {away.length === 1 ? "it" : "them"}: {names}{away.length > 5 ? ", …" : ""}</p>}
          {stale && <p>The saved height or length disagrees with where the bar is drawn.</p>}
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => onEdit(rehangOps(scene, object))}>
            {away.length ? "Put back on the bar" : "Correct the saved size"}
          </Button>
        </div>
      )}
    </div>
  );
}
export function FixtureInspector({ scene, object, onEdit, disabled }: InspectorSectionProps) {
  const p = object.params as FixtureParams;
  const bars = scene.objects.filter((o) => o.kind === "lighting_position");
  // An emptied setting is left out, so the fixture reads as one that never had it.
  const set = (patch: Partial<FixtureParams>) => onEdit([{ type: "set params", id: object.id, params: Object.fromEntries(Object.entries({ ...p, ...patch }).filter(([, v]) => v !== undefined)) }]);
  const throwDistance = Math.hypot(p.focus.x - object.position.x, p.focus.y - object.position.y, p.focus.z - object.position.z), lux = centreLux(p, throwDistance);
  return (
    <div className="space-y-2 border-t pt-2" data-testid="fixture-inspector">
      <p className="text-[11px] uppercase tracking-wider">Fixture</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-xs">
          Type
          <select aria-label="Fixture type" className="mt-1 w-full border rounded-sm bg-background px-1 py-1" value={p.type} disabled={disabled} onChange={(e) => set({ type: e.target.value as FixtureParams["type"] })}>
            {fixtureTypes.map((t) => <option key={t}>{t}</option>)}
          </select>
        </label>
        <label className="block text-xs">
          Position
          <select
            aria-label="Hung on"
            className="mt-1 w-full border rounded-sm bg-background px-1 py-1"
            value={p.positionId ?? ""}
            disabled={disabled}
            onChange={(e) => {
              const bar = bars.find((b) => b.id === e.target.value);
              if (!bar) return set({ positionId: null });
              const at = fixtureOnBar(bar, Math.min(p.offset, (bar.params as LightingPositionParams).length));
              onEdit([
                { type: "set params", id: object.id, params: { ...p, positionId: bar.id } },
                { type: "move", id: object.id, position: { x: at.x, y: at.y - HANG_DROP, z: at.z } },
              ]);
            }}
          >
            <option value="">Floor / free</option>
            {bars.map((b) => <option key={b.id} value={b.id}>{(b.params as LightingPositionParams).label}</option>)}
          </select>
        </label>
        <PatchField label="Channel" value={p.channel} disabled={disabled} onCommit={(channel) => set({ channel })} />
        <PatchField label="Universe" value={p.universe} disabled={disabled} onCommit={(universe) => set({ universe })} />
        <PatchField label="Address" value={p.address} disabled={disabled} onCommit={(address) => set({ address })} />
        <NumberField label="Beam angle (°)" value={p.beamAngle} step={1} min={p.zoomMin ?? 1} max={p.zoomMax ?? 120} disabled={disabled} onCommit={(v) => set({ beamAngle: v, fieldAngle: p.fieldAngle === undefined ? undefined : Math.max(p.fieldAngle, v) })} />
        <NumberField label="Field angle (0 if unknown)" value={p.fieldAngle ?? 0} step={1} min={0} max={170} disabled={disabled} onCommit={(v) => set({ fieldAngle: v > 0 ? Math.max(v, p.beamAngle) : undefined })} />
        <NumberField label="Narrowest zoom (0 if none)" value={p.zoomMin ?? 0} step={1} min={0} max={p.beamAngle} disabled={disabled} onCommit={(v) => set(v >= 1 ? { zoomMin: v, zoomMax: p.zoomMax ?? p.beamAngle } : { zoomMin: undefined, zoomMax: undefined })} />
        <NumberField label="Widest zoom (0 if none)" value={p.zoomMax ?? 0} step={1} min={0} max={120} disabled={disabled} onCommit={(v) => set(v >= 1 ? { zoomMax: Math.max(v, p.beamAngle), zoomMin: p.zoomMin ?? p.beamAngle } : { zoomMin: undefined, zoomMax: undefined })} />
        <NumberField label="Level (%)" value={Number(((p.level ?? 1) * 100).toFixed(3))} step={5} min={0} max={100} disabled={disabled} onCommit={(v) => set({ level: v >= 100 ? undefined : v / 100 })} />
        <NumberField label="Lumens (0 if unknown)" value={p.lumens ?? 0} step={500} min={0} max={1000000} disabled={disabled} onCommit={(v) => set({ lumens: v > 0 ? v : undefined })} />
        <NumberField label="Kelvin (0 if unknown)" value={p.colourTemperature ?? 0} step={100} min={0} max={20000} disabled={disabled} onCommit={(v) => set({ colourTemperature: v > 0 ? Math.max(1700, v) : undefined })} />
        <label className="block text-xs">
          Gobo
          <select aria-label="Gobo" className="mt-1 w-full border rounded-sm bg-background px-1 py-1" value={p.gobo ?? ""} disabled={disabled} onChange={(e) => set(e.target.value ? { gobo: e.target.value as Gobo } : { gobo: undefined, goboTurn: undefined })}>
            <option value="">None</option>
            {gobos.map((g) => <option key={g} value={g}>{g[0].toUpperCase() + g.slice(1)}</option>)}
          </select>
        </label>
        {p.gobo && <NumberField label="Gobo turn (°)" value={p.goboTurn ?? 0} step={5} min={-360} max={360} disabled={disabled} onCommit={(v) => set({ goboTurn: v })} />}
        <label className="block text-xs">
          Colour
          <input type="color" aria-label="Colour" className="mt-1 w-full h-7" defaultValue={p.colour} disabled={disabled} onBlur={(e) => e.target.value !== p.colour && set({ colour: e.target.value })} />
        </label>
        <label className="block text-xs">
          Mode
          <input aria-label="Mode" className="mt-1 w-full border rounded-sm bg-background px-1 py-1" defaultValue={p.mode} disabled={disabled} onBlur={(e) => e.target.value && e.target.value !== p.mode && set({ mode: e.target.value })} />
        </label>
      </div>
      <label className="block text-xs">
        Purpose
        <input aria-label="Purpose" className="mt-1 w-full border rounded-sm bg-background px-1 py-1" defaultValue={p.purpose} disabled={disabled} onBlur={(e) => e.target.value !== p.purpose && set({ purpose: e.target.value })} />
      </label>
      <div className="grid grid-cols-3 gap-2">
        {(["x", "y", "z"] as const).map((k) => (
          <NumberField key={k} quantity="length" label={`Focus ${k}`} value={p.focus[k]} disabled={disabled} onCommit={(v) => set({ focus: { ...p.focus, [k]: v } })} />
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground" data-testid="pool-size">
        Throw {formatLength(throwDistance, undefined, 2)} · pool ⌀ {formatLength(poolDiameter(throwDistance, p.beamAngle), undefined, 2)} · {modeChannels(p.type).length} DMX channel{modeChannels(p.type).length > 1 ? "s" : ""}
      </p>
      {lux !== null && <p className="text-[11px] text-muted-foreground" data-testid="light-estimate">About {Math.round(lux).toLocaleString("en")} lux at the focus, facing the light. {LIGHT_NOTICE}</p>}
    </div>
  );
}
