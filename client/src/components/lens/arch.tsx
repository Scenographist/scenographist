// Architecture and interiors lens (#18): plan, clearances, daylight and schedule.
import { useEffect, useMemo, useRef, useState } from "react";
import { archSettings, northAngle, type ArchSettings } from "@shared/lens/arch/schema";
import { areaTable, clearances, dimensionStrings, planOpenings, planRooms, planWalls, sectionCut, traceRooms, isFurniture } from "@shared/lens/arch/plan";
import { archPlanPdf } from "@shared/export/plans";
import { cities, sunDirection, sunPath, sunPosition } from "@shared/lens/arch/sun";
import { catalogue, finishesBoard, scheduleCsv, scheduleRows, selectedRows, type CatalogueReplacementPreview, type CatalogueReplacementRequest } from "@shared/lens/arch/schedule";
import { canonicalJson } from "@shared/playback/targets";
import { formatArea } from "@shared/units";
import type { Vec2 } from "@shared/lens/geometry";
import { materialName, type SceneOp } from "@shared/scene";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { useDraft } from "@/lib/drafts";
import { useMaterialHistory } from "@/components/studio/material-history";
import { LengthInput } from "@/components/ui/length-input";
import { Button } from "@/components/ui/button";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { formatLength } from "@/lib/units";
import type { PanelProps } from "@/components/studio/mode-panels";
import { Footprints, PlanSvg, Section, addObject, download, pts, setSetting, slug, useOverlay, useSun, selectedStroke } from "./common";
import { useToast } from "@/hooks/use-toast";

const CORAL = "#f0806a";
function useArch(scene: PanelProps["scene"], onEdit: PanelProps["onEdit"]) {
  const a = archSettings(scene);
  return { a, save: (patch: Partial<ArchSettings>) => onEdit([setSetting("lens-arch", { ...a, ...patch })]) };
}

export function ArchPlanPanel({ scene, selected, onSelect, onEdit, disabled }: PanelProps) {
  const { a, save } = useArch(scene, onEdit);
  const u = a.units;
  const [showClear, setShowClear] = useState(true);
  const [cut, setCut] = useState<Vec2[] | null>(null);
  const [picking, setPicking] = useState(false);
  // Which end of the section line is being dragged (0 = A, 1 = A').
  const [dragEnd, setDragEnd] = useState<0 | 1 | null>(null);
  const [traceNote, setTraceNote] = useState("");
  const [pdf, setPdf] = useState<{ busy: boolean; error: string }>({ busy: false, error: "" });
  const { toast } = useToast();
  const writePdf = async () => {
    setPdf({ busy: true, error: "" });
    try {
      const both = cut && cut.length === 2 ? ([cut[0], cut[1]] as [Vec2, Vec2]) : null;
      download(await archPlanPdf(scene, both), `${slug(scene)}-${both ? "plan-and-section" : "plan"}.pdf`, "application/pdf");
      setPdf({ busy: false, error: "" });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setPdf({ busy: false, error: message });
      toast({ title: "Plan PDF failed", description: message, variant: "destructive" });
    }
  };
  const trace = () => {
    const { rooms: found, skipped } = traceRooms(scene.objects);
    const extra = skipped ? ` ${skipped} enclosed shape${skipped === 1 ? " was" : "s were"} not rectangular or already a room, and ${skipped === 1 ? "was" : "were"} left out.` : "";
    if (!found.length) return setTraceNote(`No closed rooms found. Rooms are traced from walls whose ends meet.${extra}`);
    const taken = planRooms(scene.objects).length;
    onEdit(
      found.map((r, i) =>
        addObject({
          kind: "volume",
          role: "room",
          name: `Room ${taken + i + 1}`,
          params: {},
          position: { x: r.centre.x, y: r.floor + r.height / 2, z: r.centre.z },
          size: { width: r.width, depth: r.depth, height: r.height },
          rotation: { x: 0, y: r.rotation, z: 0 },
        }),
      ),
    );
    setTraceNote(`Traced ${found.length} room${found.length === 1 ? "" : "s"} from the walls.${extra}`);
  };
  const nudge = (end: 0 | 1, e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.5 : 0.1;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d || !cut || cut.length !== 2) return;
    e.preventDefault();
    const next = [...cut];
    next[end] = { x: next[end].x + d[0], z: next[end].z + d[1] };
    setCut(next);
  };
  const onPointer = (type: "down" | "move" | "up", p: Vec2) => {
    if (type === "down") {
      if (picking) {
        if (cut && cut.length === 1) {
          setCut([cut[0], p]);
          setPicking(false);
        } else {
          setCut([p, p]);
          setDragEnd(1);
        }
        return;
      }
      if (cut && cut.length === 2) {
        const near = cut.findIndex((c) => Math.hypot(c.x - p.x, c.z - p.z) < 0.4);
        if (near >= 0) setDragEnd(near as 0 | 1);
      }
      return;
    }
    if (dragEnd === null || !cut || cut.length !== 2) return;
    const next = [...cut];
    next[dragEnd] = p;
    if (type === "move") return setCut(next);
    setDragEnd(null);
    // A press without a drag starts a two-click cut instead.
    if (picking && Math.hypot(next[1].x - next[0].x, next[1].z - next[0].z) < 0.1) return setCut([next[0]]);
    setCut(next);
    setPicking(false);
  };
  const walls = planWalls(scene.objects),
    openings = planOpenings(scene.objects),
    rooms = planRooms(scene.objects),
    dims = dimensionStrings(scene.objects),
    areas = areaTable(scene.objects);
  const clear = useMemo(() => clearances(scene.objects, a), [scene.objects, a]);
  const conflictIds = new Set(clear.conflicts.flatMap((c) => c.objectIds));
  const section = cut && cut.length === 2 ? sectionCut(scene.objects, cut[0], cut[1]) : null;
  // Coral outlines in the viewport for objects in a clearance conflict.
  useOverlay(
    "arch-clearances",
    (THREE) => {
      const g = new THREE.Group();
      if (!showClear) return g;
      for (const { id, zone } of clear.zones) {
        if (zone.length < 3) continue;
        const pts3 = zone.map((p) => new THREE.Vector3(p.x, 0.02, p.z));
        pts3.push(pts3[0]);
        g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts3), new THREE.LineBasicMaterial({ color: conflictIds.has(id) ? 0xf0806a : 0x6ee7b7 })));
      }
      return g;
    },
    [clear, showClear],
  );
  return (
    <div className="space-y-2 text-foreground" data-testid="arch-plan-panel">
      <div className="flex flex-wrap items-center gap-1">
        <div role="group" aria-label="Units" className="flex">
          {(["metric", "imperial"] as const).map((v) => (
            <Button key={v} size="sm" variant={u === v ? "default" : "outline"} disabled={disabled} onClick={() => save({ units: v })}>
              {v === "metric" ? "Metres" : "Feet & inches"}
            </Button>
          ))}
        </div>
        <Button size="sm" variant={showClear ? "default" : "ghost"} aria-pressed={showClear} onClick={() => setShowClear((v) => !v)}>Clearances</Button>
        <Button
          size="sm"
          variant={picking ? "default" : "ghost"}
          onClick={() => {
            setPicking(!picking);
            setCut(picking ? cut : []);
          }}
        >
          {picking ? "Drag or click two points…" : "Section cut"}
        </Button>
        <Button size="sm" variant="ghost" disabled={pdf.busy} onClick={() => void writePdf()}>
          {cut && cut.length === 2 ? "Plan and section PDF" : "Plan PDF"}
        </Button>
        <label className="text-xs flex items-center gap-1">
          Route ≥
          <LengthInput className="w-32" aria-label="Minimum route width" units={u} value={a.minRouteWidth} min={0.5} disabled={disabled} onCommit={v => save({ minRouteWidth:v })} />
        </label>
      </div>
      <PlanSvg
        scene={scene}
        label="Dimensioned plan"
        fit="objects"
        className="w-full h-72 bg-muted/30 rounded-sm"
        padding={1.5}
        onPointer={picking || (cut && cut.length === 2) ? onPointer : undefined}
        role={cut && cut.length === 2 ? "group" : "img"}
      >
        {rooms.map((r) => (
          <g key={r.id}>
            <polygon points={pts(r.outline)} fill="#6ee7b7" fillOpacity={0.05} stroke="none" />
            <text x={r.centre.x} y={r.centre.z} fontSize={0.35} textAnchor="middle" fill="currentColor">{r.name}</text>
            <text x={r.centre.x} y={r.centre.z + 0.45} fontSize={0.28} textAnchor="middle" fill="currentColor" opacity={0.7}>{formatArea(r.area, u)}</text>
          </g>
        ))}
        <Footprints objects={scene.objects.filter((o) => !walls.some((w) => w.id === o.id) && !openings.some((x) => x.id === o.id) && !rooms.some((r) => r.id === o.id))} selected={selected} onSelect={picking ? undefined : onSelect} highlight={showClear ? conflictIds : undefined} />
        {walls.map((w) => (
          <polygon key={w.id} points={pts(w.outline)} fill="currentColor" fillOpacity={0.7} stroke="none" style={selected.includes(w.id) ? selectedStroke : undefined} strokeWidth={0.04} onClick={(e) => (e.stopPropagation(), onSelect(w.id, e.shiftKey))} />
        ))}
        {openings.map((o) => (
          <g key={o.id} data-testid={`opening-${o.type}`}>
            <polygon points={pts(o.outline)} fill="var(--background, #111)" stroke="currentColor" strokeWidth={0.02} />
            {o.type === "window" &&
              glazing(o.outline).map(([a, b], i) => (
                <line key={i} x1={a.x} y1={a.z} x2={b.x} y2={b.z} stroke="#7dd3fc" strokeWidth={0.025} />
              ))}
            {o.swing && <polyline points={pts([o.swing.hinge, ...o.swing.arc, o.swing.hinge])} fill="none" stroke="currentColor" strokeWidth={0.02} strokeDasharray="0.06 0.04" />}
          </g>
        ))}
        {dims.map((d) => {
          const len = Math.hypot(d.to.x - d.from.x, d.to.z - d.from.z) || 1;
          const nx = -(d.to.z - d.from.z) / len,
            nz = (d.to.x - d.from.x) / len,
            off = d.thickness / 2 + 0.4;
          const a1 = { x: d.from.x + nx * off, z: d.from.z + nz * off },
            a2 = { x: d.to.x + nx * off, z: d.to.z + nz * off };
          const angle = (Math.atan2(a2.z - a1.z, a2.x - a1.x) * 180) / Math.PI;
          const upright = angle > 90 || angle < -90 ? angle + 180 : angle;
          return (
            <g key={`dim-${d.id}`} fontSize={0.26} fill="currentColor" opacity={0.8}>
              <line x1={a1.x} y1={a1.z} x2={a2.x} y2={a2.z} stroke="currentColor" strokeWidth={0.015} />
              <line x1={a1.x - nz * 0.1} y1={a1.z + nx * 0.1} x2={a1.x + nz * 0.1} y2={a1.z - nx * 0.1} stroke="currentColor" strokeWidth={0.015} transform={`rotate(45 ${a1.x} ${a1.z})`} />
              <line x1={a2.x - nz * 0.1} y1={a2.z + nx * 0.1} x2={a2.x + nz * 0.1} y2={a2.z - nx * 0.1} stroke="currentColor" strokeWidth={0.015} transform={`rotate(45 ${a2.x} ${a2.z})`} />
              <text x={(a1.x + a2.x) / 2 + nx * 0.15} y={(a1.z + a2.z) / 2 + nz * 0.15} textAnchor="middle" transform={`rotate(${upright} ${(a1.x + a2.x) / 2 + nx * 0.15} ${(a1.z + a2.z) / 2 + nz * 0.15})`}>
                {formatLength(d.length, u)}
              </text>
            </g>
          );
        })}
        {showClear &&
          clear.zones.map(({ id, zone }) =>
            zone.length > 2 ? <polygon key={`zone-${id}`} points={pts(zone)} fill={conflictIds.has(id) ? CORAL : "#6ee7b7"} fillOpacity={0.12} stroke={conflictIds.has(id) ? CORAL : "#6ee7b7"} strokeWidth={0.02} strokeDasharray="0.08 0.05" /> : null,
          )}
        {showClear &&
          clear.routes.map((r, i) => (
            <g key={`route-${i}`}>
              <line x1={r.from.x} y1={r.from.z} x2={r.to.x} y2={r.to.z} stroke={r.width < a.minRouteWidth ? CORAL : "#6ee7b7"} strokeWidth={0.04} strokeDasharray="0.15 0.1" />
              <circle cx={r.narrowest.x} cy={r.narrowest.z} r={0.08} fill={r.width < a.minRouteWidth ? CORAL : "#6ee7b7"} />
            </g>
          ))}
        {cut && cut.length > 0 && <polyline points={pts(cut)} stroke="#e879f9" strokeWidth={0.05} fill="none" />}
        {cut?.map((p, i) => (
          <g
            key={i}
            data-testid={`section-end-${i}`}
            role={cut.length === 2 ? "slider" : undefined}
            tabIndex={cut.length === 2 ? 0 : undefined}
            aria-label={cut.length === 2 ? `Section end ${i ? "A'" : "A"}` : undefined}
            aria-valuenow={cut.length === 2 ? Math.round(p.x * 100) / 100 : undefined}
            aria-valuetext={cut.length === 2 ? `x ${formatLength(p.x, u)}, z ${formatLength(p.z, u)}` : undefined}
            className="outline-none [&:focus>circle]:stroke-white"
            onKeyDown={cut.length === 2 ? (e) => nudge(i as 0 | 1, e) : undefined}
          >
            <circle cx={p.x} cy={p.z} r={0.15} fill="#e879f9" stroke="transparent" strokeWidth={0.06} className="cursor-move" />
            <text x={p.x} y={p.z - 0.25} fontSize={0.4} fill="#e879f9">{i ? "A'" : "A"}</text>
          </g>
        ))}
      </PlanSvg>
      {showClear && clear.conflicts.length > 0 && (
        <ul className="text-xs space-y-0.5" aria-label="Clearance conflicts">
          {clear.conflicts.map((c, i) => (
            <li key={i}>
              <button className="text-left hover:underline" style={{ color: CORAL }} onClick={() => onSelect(c.objectIds[0], false)}>
                {c.kind === "route" && c.measured !== undefined ? `Route narrows to ${formatLength(c.measured, u)}, minimum ${formatLength(c.minimum ?? 0, u)}` : c.message}
              </button>
            </li>
          ))}
        </ul>
      )}
      {pdf.busy && <p role="status" className="text-xs text-muted-foreground">Writing plan PDF…</p>}
      {pdf.error && (
        <p role="alert" className="text-xs text-destructive">
          Plan PDF failed: {pdf.error}. The scene is unchanged.{" "}
          <Button size="sm" variant="outline" onClick={() => void writePdf()}>Retry</Button>
        </p>
      )}
      {cut && cut.length === 2 && <p className="text-[11px] text-muted-foreground">Focus A or A' and use the arrow keys to nudge the cut (Shift for 0.5 m).</p>}
      {section && <SectionView section={section} units={u} />}
      <Section title="Areas">
        {areas.rows.length ? (
          <table className="w-full text-xs" aria-label="Area table">
            <tbody>
              {areas.rows.map((r) => (
                <tr
                  key={r.id}
                  tabIndex={0}
                  className={`outline-none focus-visible:ring-1 focus-visible:ring-primary ${selected.includes(r.id) ? "cursor-pointer bg-primary/10 text-primary" : "cursor-pointer hover:bg-muted/40"}`}
                  aria-selected={selected.includes(r.id)}
                  onClick={(e) => onSelect(r.id, e.shiftKey)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" && e.key !== " ") return;
                    e.preventDefault();
                    onSelect(r.id, e.shiftKey);
                  }}
                >
                  <td>{r.name}</td>
                  <td className="text-right text-muted-foreground">{r.ceiling === null ? "" : `ceiling ${formatLength(r.ceiling, u, 2)}`}</td>
                  <td className="text-right">{formatArea(r.area, u)}</td>
                </tr>
              ))}
              <tr className="border-t font-semibold">
                <td>Total</td>
                <td />
                <td className="text-right">{formatArea(areas.total, u)}</td>
              </tr>
            </tbody>
          </table>
        ) : (
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">No rooms yet. Rooms are volumes, or objects whose role starts with "room".</p>
            <Button size="sm" variant="outline" disabled={disabled || !walls.length} onClick={trace}>Trace rooms from walls</Button>
          </div>
        )}
        {traceNote && <p role="status" className="text-xs" data-testid="trace-note">{traceNote}</p>}
      </Section>
      <Section title="Doors and windows">
        {openings.length ? (
          <ul className="text-xs" aria-label="Doors and windows">
            {openings.map((o) => {
              const name = scene.objects.find((x) => x.id === o.id)?.name ?? o.id;
              return (
                <li key={o.id}>
                  <button
                    className={`w-full flex justify-between text-left px-1 rounded-sm hover:bg-muted/40 ${selected.includes(o.id) ? "bg-primary/10 text-primary" : ""}`}
                    aria-pressed={selected.includes(o.id)}
                    onClick={(e) => onSelect(o.id, e.shiftKey)}
                  >
                    <span>{name} · {o.type}</span>
                    <span>{formatLength(o.width, u, 2)} wide</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">No doors or windows yet.</p>
        )}
      </Section>
    </div>
  );
}

/** Two glazing lines along a window's long axis, a third of its depth apart. */
function glazing(outline: Vec2[]): [Vec2, Vec2][] {
  if (outline.length !== 4) return [];
  const len = (a: Vec2, b: Vec2) => Math.hypot(b.x - a.x, b.z - a.z);
  // Short edges are the jambs; join their thirds.
  const [p0, p1, p2, p3] = len(outline[0], outline[1]) < len(outline[1], outline[2]) ? outline : [outline[1], outline[2], outline[3], outline[0]];
  const at = (a: Vec2, b: Vec2, t: number) => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
  return [1 / 3, 2 / 3].map((t) => [at(p0, p1, t), at(p3, p2, t)] as [Vec2, Vec2]);
}

function SectionView({ section, units }: { section: ReturnType<typeof sectionCut>; units: ArchSettings["units"] }) {
  const top = Math.max(3, ...section.pieces.map((p) => p.y1), ...section.ceilings.map((c) => c.top));
  return (
    <Section title={`Section A–A' · ${formatLength(section.length, units)}`}>
      <svg role="img" aria-label="Section view" viewBox={`-0.5 ${-top - 0.5} ${section.length + 2} ${top + 1}`} className="w-full h-40 bg-muted/30 rounded-sm">
        <line x1={0} y1={0} x2={section.length} y2={0} stroke="currentColor" strokeWidth={0.03} />
        {section.pieces.map((p) => (
          <g key={p.id}>
            <rect x={p.s0} y={-p.y1} width={Math.max(0.01, p.s1 - p.s0)} height={Math.max(0.01, p.y1 - p.y0)} fill="currentColor" fillOpacity={0.15} stroke="currentColor" strokeWidth={0.02} />
            <title>{`${p.name}: ${formatLength(p.y0, units)} to ${formatLength(p.y1, units)}`}</title>
          </g>
        ))}
        {section.levels.map((l) => (
          <text key={l} x={section.length + 0.1} y={-l} fontSize={0.22} fill="currentColor">{l >= 0 ? "+" : ""}{formatLength(l, units)}</text>
        ))}
        {section.ceilings.map((c) => (
          <text key={c.id} x={0.1} y={-c.top + 0.3} fontSize={0.22} fill="currentColor">{c.name}: ceiling {formatLength(c.height, units)}</text>
        ))}
      </svg>
    </Section>
  );
}

export function ArchDaylightPanel({ scene, onEdit, disabled }: PanelProps) {
  const { a, save } = useArch(scene, onEdit);
  const stored = a.sun ?? { ...cities[0], date: new Date().toISOString().slice(0, 10), time: "12:00", label: cities[0].label };
  const [unsaved, setDraft] = useDraft<typeof stored>(`daylight:${scene.id}`);
  const draft = unsaved ?? stored;
  const north = northAngle(scene);
  const pos = sunPosition(draft);
  const dir = sunDirection(pos, north);
  const arc = useMemo(
    () => sunPath(draft, 0.25).filter((p) => p.elevation > 0).map((p) => sunDirection(p, north)),
    [draft.latitude, draft.longitude, draft.utcOffset, draft.date, north],
  );
  useSun({ direction: dir, arc });
  const minutes = Number(draft.time.slice(0, 2)) * 60 + Number(draft.time.slice(3));
  // By value: what comes back from the scene has its keys in another order.
  const dirty = canonicalJson(draft) !== canonicalJson(a.sun);
  // Once saved it is no draft any more, or it would hide what is saved after it.
  useEffect(() => { if (unsaved && !dirty) setDraft(null); });
  return (
    <div className="space-y-2 text-foreground" data-testid="arch-daylight-panel">
      <Section title="Daylight">
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs">
            Location
            <select
              aria-label="Location"
              className="mt-1 w-full border rounded-sm bg-background px-1 py-1"
              value={draft.label}
              onChange={(e) => {
                const c = cities.find((x) => x.label === e.target.value);
                if (c) setDraft({ ...draft, ...c, label: c.label });
              }}
            >
              {!cities.some((c) => c.label === draft.label) && <option>{draft.label}</option>}
              {cities.map((c) => <option key={c.label}>{c.label}</option>)}
            </select>
          </label>
          <label className="text-xs">
            Date
            <input type="date" aria-label="Date" className="mt-1 w-full border rounded-sm bg-background px-1 py-1" value={draft.date} onChange={(e) => e.target.value && setDraft({ ...draft, date: e.target.value })} />
          </label>
        </div>
        <label className="text-xs flex items-center gap-2">
          {draft.time}
          <input
            type="range"
            className="flex-1"
            aria-label="Time of day"
            min={0}
            max={1439}
            step={15}
            value={minutes}
            onChange={(e) => {
              const v = Number(e.target.value);
              setDraft({ ...draft, time: `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}` });
            }}
          />
        </label>
        <p className="text-xs" data-testid="sun-readout">
          Sun azimuth {pos.azimuth.toFixed(0)}°, elevation {pos.elevation.toFixed(0)}°{pos.elevation <= 0 ? " (below the horizon)" : ""} · UTC{draft.utcOffset >= 0 ? "+" : ""}
          {draft.utcOffset} · north {north}°
        </p>
        <div className="flex gap-1">
          <Button size="sm" disabled={disabled || !dirty} onClick={() => save({ sun: draft })}>Save daylight</Button>
          {a.sun && <Button size="sm" variant="ghost" disabled={disabled} onClick={() => save({ sun: null })}>Clear</Button>}
        </div>
        <p className="text-[11px] text-muted-foreground">Preview, not a compliance calculation. The sun uses NOAA's solar position equations (about one degree); north comes from the blockout setting.</p>
      </Section>
    </div>
  );
}

export function ArchSchedulePanel({ scene, selected, onSelect, onEdit, disabled }: PanelProps) {
  const { a } = useArch(scene, onEdit);
  const rows = scheduleRows(scene.objects);
  const finishes = finishesBoard(scene.objects, scene);
  // #18: a catalogue swap replaces every object in the selected schedule rows.
  const targets = selectedRows(scene.objects, selected);
  const count = targets.reduce((n, r) => n + r.quantity, 0);
  const history=useMaterialHistory(scene);
  const [candidate,setCandidate]=useState(''), [overrideFinish,setOverrideFinish]=useState(false);
  const [preview,setPreview]=useState<(CatalogueReplacementPreview & {request:CatalogueReplacementRequest})|null>(null), [error,setError]=useState(''), [working,setWorking]=useState<''|'inspect'|'apply'|'history'>('');
  const [applyFailed,setApplyFailed]=useState(false);
  const rowRefs=useRef<(HTMLTableRowElement|null)[]>([]);
  const ticket=useRef(0), owner=useRef(scene.id); owner.current=scene.id;
  const selectionKey=JSON.stringify(selected);
  useEffect(()=>{ticket.current++;setPreview(null);setError('');setWorking('');setApplyFailed(false);},[scene.id,scene.revision,selectionKey,candidate,overrideFinish]);
  const run=async(action:()=>Promise<void>,kind:'inspect'|'apply'|'history'='history')=>{
    const request=++ticket.current, sceneId=scene.id;
    setWorking(kind);setError('');
    try {await action(); if(kind==='apply'&&ticket.current===request)setApplyFailed(false);}
    catch(e) {if(ticket.current===request&&owner.current===sceneId){setError(e instanceof Error?serverReason(e.message):'Replacement failed');if(kind==='apply')setApplyFailed(true);}}
    finally {if(ticket.current===request&&owner.current===sceneId)setWorking('');}
  };
  const pick=(i:number)=>rows[i]?.objectIds.forEach((id, k) => onSelect(id, k > 0));
  const inspect=()=>run(async()=>{
    const request=ticket.current, sceneId=scene.id;
    const body={baseRevision:scene.revision,objectIds:[...selected],itemId:candidate,overrideFinish};
    const result=await (await apiRequest('POST',`/api/scenes/${scene.id}/catalogue/replace`,{...body,dryRun:true})).json();
    if(ticket.current===request&&owner.current===sceneId)setPreview({...result,request:body});
  },'inspect');
  const apply=()=>run(async()=>{
    if(!preview) return;
    const before=scene;
    const result=await (await apiRequest('POST',`/api/scenes/${scene.id}/catalogue/replace`,{...preview.request,baseRevision:preview.revision})).json();
    history.record(before,result.scene,'catalogue replacement');
    setPreview(null);
  },'apply');
  return (
    <div className="space-y-2 text-foreground" data-testid="arch-schedule-panel">
      <Section
        title={`Schedule · ${rows.length} items`}
        action={
          <Button size="sm" variant="ghost" disabled={!rows.length} onClick={() => download(scheduleCsv(rows, scene), `${slug(scene)}-schedule.csv`, "text/csv")}>
            CSV
          </Button>
        }
      >
        {rows.length ? (
          <table className="w-full text-[11px]" aria-label="Schedule">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th>Item</th><th>Qty</th><th>W × D × H</th><th>Finish</th><th>Notes</th><th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr
                  key={r.key}
                  ref={(el) => {
                    rowRefs.current[i] = el;
                  }}
                  tabIndex={0}
                  aria-selected={r.objectIds.every((id) => selected.includes(id))}
                  onClick={() => pick(i)}
                  onKeyDown={(e) => {
                    const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : null;
                    if (to !== null) {
                      e.preventDefault();
                      rowRefs.current[Math.max(0, Math.min(rows.length - 1, to))]?.focus();
                    } else if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      pick(i);
                    }
                  }}
                  className="cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-primary"
                >
                  <td>{r.item}</td>
                  <td>{r.quantity}</td>
                  <td>{[r.width, r.depth, r.height].map((v) => formatLength(v, a.units)).join(" × ")}</td>
                  <td>{materialName(scene,r.finish) ?? "—"}</td>
                  <td>{r.notes || "—"}</td>
                  <td><ProvenanceTag value={r.provenance.includes("visual only") ? "visual only" : "exact"} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-xs text-muted-foreground">No furniture yet.</p>
        )}
      </Section>
      <Section title="Replace from catalogue">
        {targets.length ? (
          <div className="space-y-2"><label className="text-xs block">
            Replace {targets.map((r) => `${r.item} ×${r.quantity}`).join(", ")} ({count} item{count === 1 ? "" : "s"}) with
            <select aria-label="Catalogue item" className="mt-1 w-full border rounded-sm bg-background px-1 py-1" value={candidate} disabled={disabled || !!working} onChange={(e) => setCandidate(e.target.value)}>
              <option value="" disabled>Choose an item…</option>
              {catalogue.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {formatLength(c.width, a.units)} × {formatLength(c.depth, a.units)} · {c.finish}
                </option>
              ))}
            </select>
          </label>
            <label className="flex gap-2 items-center"><input type="checkbox" aria-label="Use catalogue finish" checked={overrideFinish} disabled={disabled||!!working} onChange={e=>setOverrideFinish(e.target.checked)} />Use catalogue finish instead of existing assignments</label>
            <Button size="sm" variant="outline" disabled={disabled||!!working||!candidate} onClick={inspect}>Preview replacement</Button>
            {preview && <div role="dialog" aria-label="Catalogue replacement preview" className="border p-2 space-y-2">
              <p>{preview.changed} objects will change; {preview.skipped.length} locked objects skipped.</p>
              <ul aria-label="Catalogue affected objects" className="max-h-40 overflow-auto">{preview.affected.map(o=><li key={o.id}>{o.name} · {o.id} · {o.from??'no finish'} → {o.to??'no finish'}{o.assetRemoved?' · generated asset detached':''}</li>)}</ul>
              {preview.skipped.map(o=><p key={o.id}>{o.name} · {o.reason}</p>)}
              {preview.createdMaterial && <p>Add scene material: {preview.createdMaterial.name}</p>}
              {preview.parts.length>0 && <p>{preview.parts.length} existing part mesh references will become unmatched; names, IDs and assignments remain.</p>}
              {preview.warnings.map((message:string)=><p key={message} className="text-xs text-muted-foreground">{message}</p>)}
              {preview.violations.map((v,i)=><p role="alert" key={i}>{v.message}</p>)}
              <Button size="sm" disabled={disabled||!!working||!preview.changed||!!preview.violations.length||preview.revision!==scene.revision} onClick={apply}>{applyFailed ? "Retry replacement" : "Apply catalogue replacement"}</Button>
              <Button size="sm" variant="outline" onClick={()=>{ticket.current++;setPreview(null);setWorking('');setApplyFailed(false);}}>Cancel preview</Button>
            </div>}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Select a furniture object, or click a schedule row, to swap the whole row for a generic catalogue item at its nominal size.</p>
        )}
      </Section>
      {working === "inspect" && <p role="status" className="text-xs text-muted-foreground">Checking replacement…</p>}
      {working === "apply" && preview && <p role="status" className="text-xs text-muted-foreground">Replacing {preview.changed} item{preview.changed === 1 ? "" : "s"}…</p>}
      {error && <p role="alert" className="text-xs text-destructive">{applyFailed ? error.replace(/\.$/, "") : error}{applyFailed ? ". Nothing in the scene changed: the row, your choice and the preview are kept." : ""}</p>}
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={disabled||!!working||!history.canUndo} onClick={()=>run(history.undo)}>Undo material change</Button>
        <Button size="sm" variant="outline" disabled={disabled||!!working||!history.canRedo} onClick={()=>run(history.redo)}>Redo material change</Button>
      </div>
      <Section title="Finishes">
        {finishes.length ? (
          <ul className="grid grid-cols-2 gap-1" aria-label="Finishes board">
            {finishes.map((f) => (
              <li key={f.key} className="border rounded-sm p-1 text-xs">
                <p className="font-semibold flex items-center gap-1">
                  <span aria-hidden className="inline-block h-4 w-4 rounded-sm border" style={{ background: f.swatch }} data-testid="finish-swatch" />
                  {f.name}
                </p>
                <p className="text-muted-foreground text-[11px]">{f.objects.map((o) => o.name).join(", ")}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">Set a material on objects to build the finishes board.</p>
        )}
      </Section>
    </div>
  );
}
