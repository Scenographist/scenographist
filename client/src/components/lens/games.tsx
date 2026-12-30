import { formatLength, useDisplayUnits } from "@/lib/units";
import { formatArea } from "@shared/units";
import { useShortcut } from "@/lib/shortcuts";
// Games lens (#17): player metrics, walk mode and platform budgets, in Blockout.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { SceneObject } from "@shared/scene";
import { gamesSettings, platformBudgets, platformTargets, type GamesSettings, verifiedLodKeys } from "@shared/lens/games/schema";
import {
  areaSummary,
  coverClass,
  eyeLineOfSight,
  observerVisibility,
  routeSegments,
  isWalkable,
  jobTriangleCounts,
  objectBudgets,
  openingSize,
  kitPieces,
  lodTriangleCounts,
  pathTrace,
  playerMetrics,
  slopeAngle,
  snapPosition,
  walkableSurfaces,
} from "@shared/lens/games/metrics";
import { colliders } from "@shared/lens/games/collision";
import { aimedAt, type Player } from "@shared/lens/games/play";
import { walkerFor, walkSolids, walkStart } from "@shared/lens/games/walk";
import { eyesOf, startWalking, type WalkController } from "../studio/walk-controller";
import { WalkReach } from "@/components/studio/walk-reach";
import { WalkPads } from "../studio/walk-pads";
import { openingType, type Vec3 } from "@shared/lens/geometry";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import type { PanelProps } from "@/components/studio/mode-panels";
import { useViewportBridge, viewportBridge } from "@/components/studio/viewport-bridge";
import { Footprints, NumberField, PlanSvg, Section, assetUrl, pts, setSetting, useOverlay } from "./common";

import { useSceneJobs } from '@/components/studio/dress';
import { loadOwnedModel } from '@/components/studio/owned-model';
import { measureGeometry } from '@/lib/geometry-measure';
import { useLodTask, type LodTask } from './lod-task';

const CORAL = 0xf0806a;
// One analysis overlay at a time; metric issues are always outlined.
const overlays = {
  none: "None",
  walkable: "Walkable",
  steep: "Slope angle",
  colliders: "Collision",
  los: "Line of sight",
  cover: "Cover height",
} as const;
type OverlayKey = keyof typeof overlays;
// What each overlay's colours mean; the same colours the overlay draws.
const legends: Record<Exclude<OverlayKey, "none">, [string, string][]> = {
  walkable: [["#34d399", "Walkable surface (within the slope limit)"]],
  steep: [["#ef4444", "Slope over the limit"]],
  colliders: [
    ["#94a3b8", "Collider from exact geometry"],
    ["#a78bfa", "Collider from a generated object's box · visual only"],
  ],
  los: [
    ["#34d399", "Clear line of sight / visible cell"],
    ["#f0806a", "Blocked line of sight / hidden cell"],
  ],
  cover: [
    ["#fbbf24", "Low cover (half capsule height)"],
    ["#60a5fa", "High cover (capsule height)"],
  ],
};

function textSprite(text: string, color = "#f0806a") {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "rgba(15,23,42,0.85)";
    ctx.fillRect(0, 0, 256, 64);
    ctx.fillStyle = color;
    ctx.font = "bold 30px monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 128, 32);
  }
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false }));
  sprite.scale.set(1.2, 0.3, 1);
  return sprite;
}
const isDoorObject = (o: SceneObject) => (o.kind === "opening" ? openingType(o) === "door" : /\bdoor/i.test(o.role) || /\bdoor/i.test(o.name));
function boxEdges(o: Pick<SceneObject, "position" | "rotation" | "size">, color: number, grow = 0.02) {
  const m = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(o.size.width + grow, o.size.height + grow, o.size.depth + grow)),
    new THREE.LineBasicMaterial({ color }),
  );
  m.position.set(o.position.x, o.position.y, o.position.z);
  m.rotation.set(...([o.rotation.x, o.rotation.y, o.rotation.z].map(THREE.MathUtils.degToRad) as [number, number, number]), "ZYX");
  return m;
}
function topPlate(o: SceneObject, color: number) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(o.size.width, o.size.depth).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, depthWrite: false }),
  );
  m.position.set(o.position.x, o.position.y + o.size.height / 2 + 0.01, o.position.z);
  m.rotation.y = THREE.MathUtils.degToRad(o.rotation.y);
  return m;
}

export function GamesBlockoutPanel({ scene, selected, onSelect, onEdit, disabled }: PanelProps) {
  const m = gamesSettings(scene);
  const lodTask = useLodTask(scene);
  const save = (patch: Partial<GamesSettings>) => onEdit([setSetting("lens-games", { ...m, ...patch })]);
  const units = useDisplayUnits();
  const violations = useMemo(() => playerMetrics(scene.objects, m, units), [scene.objects, m, units]);
  const flagged = new Set(violations.flatMap((v) => v.objectIds));
  const [overlay, setOverlay] = useState<OverlayKey>("none");
  const [losPoints, setLosPoints] = useState<{ x: number; z: number }[]>([]);
  const [losMode, setLosMode] = useState<"points" | "observer">("points");
  const [observer, setObserver] = useState<{ x: number; z: number } | null>(null);
  const seen = useMemo(
    () => (observer ? observerVisibility(observer, scene.objects.filter((o) => o.visible), m, scene.bounds) : null),
    [observer, scene.objects, m, scene.bounds],
  );
  const areas = useMemo(() => areaSummary(scene.objects, m, violations), [scene.objects, m, violations]);
  const los = useMemo(
    () => (losPoints.length === 2 ? eyeLineOfSight(losPoints[0], losPoints[1], scene.objects.filter((o) => o.visible), m.eyeHeight) : null),
    [losPoints, scene.objects, m.eyeHeight],
  );
  const names = new Map(scene.objects.map((o) => [o.id, o.name]));
  useOverlay(
    "games-overlays",
    () => {
      const g = new THREE.Group();
      const objects = scene.objects.filter((o) => o.visible);
      for (const o of objects.filter((o) => flagged.has(o.id))) {
        g.add(boxEdges(o, CORAL, 0.06));
        if (isDoorObject(o)) {
          const size = openingSize(o);
          const label = textSprite(`${formatLength(size.width, undefined, 2)} × ${formatLength(size.height, undefined, 2)}`);
          label.position.set(o.position.x, o.position.y + o.size.height / 2 + 0.3, o.position.z);
          label.name = `door-size-${o.id}`;
          g.add(label);
        }
      }
      const shown = new Set([overlay]);
      if (shown.has("los") && los) {
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(los.from.x, los.from.y, los.from.z), new THREE.Vector3(los.to.x, los.to.y, los.to.z)]),
          new THREE.LineBasicMaterial({ color: los.clear ? 0x34d399 : CORAL }),
        );
        g.add(line);
        for (const id of los.blockers) {
          const o = objects.find((x) => x.id === id);
          if (o) g.add(boxEdges(o, CORAL, 0.08));
        }
      }
      if (shown.has("walkable")) for (const o of walkableSurfaces(objects).filter((o) => isWalkable(o, m))) g.add(topPlate(o, 0x34d399));
      if (shown.has("steep")) for (const o of objects.filter((o) => slopeAngle(o) > m.slopeLimit)) g.add(boxEdges(o, 0xef4444, 0.04));
      if (shown.has("cover"))
        for (const o of objects.filter((o) => !["floor", "platform"].includes(o.kind) && o.group !== "lights")) {
          const c = coverClass(o, m);
          if (c !== "none") g.add(boxEdges(o, c === "high" ? 0x60a5fa : 0xfbbf24, 0.03));
        }
      if (shown.has("colliders"))
        for (const c of colliders(objects)) g.add(boxEdges({ position: c.position, rotation: c.rotation, size: c.size }, c.visualOnly ? 0xa78bfa : 0x94a3b8, 0.01));
      return g;
    },
    [scene.objects, overlay, m, los],
  );
  // Kit snapping drives the viewport's translation snap.
  useEffect(() => {
    viewportBridge.setSnap(m.kitSnap ? m.kitGrid : null);
    return () => viewportBridge.setSnap(null);
  }, [m.kitSnap, m.kitGrid]);
  return (
    <div className="space-y-2 text-foreground" data-testid="games-blockout-panel">
      <div className="flex flex-wrap items-center gap-1">
        <Popover>
          <PopoverTrigger asChild>
            <Button size="sm" variant="outline">Player metrics</Button>
          </PopoverTrigger>
          <PopoverContent className="w-80 grid grid-cols-2 gap-2 font-mono">
            {(
              [
                ["capsuleHeight", "Capsule height (m)"],
                ["capsuleRadius", "Capsule radius (m)"],
                ["stepHeight", "Step height (m)"],
                ["jumpHeight", "Jump height (m)"],
                ["jumpDistance", "Jump distance (m)"],
                ["minDoorWidth", "Door width (m)"],
                ["minDoorHeight", "Door height (m)"],
                ["eyeHeight", "Eye height (m)"],
                ["runSpeed", "Run speed (m/s)"],
                ["slopeLimit", "Slope limit (°)"],
              ] as const
            ).map(([k, label]) => (
              <NumberField key={k} quantity={k === "runSpeed" || k === "slopeLimit" ? undefined : "length"} label={label} value={m[k]} disabled={disabled} onCommit={(v) => save({ [k]: v })} />
            ))}
          </PopoverContent>
        </Popover>
        <select aria-label="Platform target" className="border rounded-sm bg-background text-xs px-1 h-8" value={m.target} disabled={disabled} onChange={(e) => save({ target: e.target.value as GamesSettings["target"] })}>
          {platformTargets.map((t) => <option key={t}>{t}</option>)}
        </select>
      </div>
      <div role="radiogroup" aria-label="Overlay" className="flex flex-wrap gap-1">
        {(Object.keys(overlays) as OverlayKey[]).map((k) => (
          <Button
            key={k}
            size="sm"
            role="radio"
            variant={overlay === k ? "default" : "ghost"}
            aria-checked={overlay === k}
            onClick={() => {
              setOverlay(k);
              setLosPoints([]);
              setObserver(null);
            }}
          >
            {overlays[k]}
          </Button>
        ))}
      </div>
      {overlay !== "none" && (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[11px]" aria-label="Overlay legend" data-testid="overlay-legend">
          {legends[overlay].map(([colour, label]) => (
            <li key={label} className="flex items-center gap-1">
              <span aria-hidden className="inline-block h-2 w-3 rounded-sm" style={{ background: colour }} />
              {label}
            </li>
          ))}
        </ul>
      )}
      {overlay === "los" && (
        <div className="space-y-1" data-testid="line-of-sight">
          <div role="group" aria-label="Line of sight check" className="flex gap-1">
            {(["points", "observer"] as const).map((k) => (
              <Button
                key={k}
                size="sm"
                aria-pressed={losMode === k}
                variant={losMode === k ? "default" : "ghost"}
                onClick={() => {
                  setLosMode(k);
                  setLosPoints([]);
                  setObserver(null);
                }}
              >
                {k === "points" ? "Two points" : "Observer"}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {losMode === "points"
              ? `Click two points on the plan. Both eyes stand ${formatLength(m.eyeHeight, undefined, 2)} above the surface under them.`
              : `Click where an observer stands. Their eye is ${formatLength(m.eyeHeight, undefined, 2)} above the surface; every reachable cell is checked at the same eye height.`}
          </p>
          <PlanSvg scene={scene} label="Line of sight plan" className="w-full h-40 border rounded-sm" onClick={(p) => {
              // Keep picked points on the stage; the plan has margins.
              const { width, depth } = scene.bounds;
              const q = { x: Math.max(-width / 2, Math.min(width / 2, p.x)), z: Math.max(-depth / 2, Math.min(depth / 2, p.z)) };
              if (losMode === "observer") setObserver(q);
              else setLosPoints((l) => (l.length >= 2 ? [q] : [...l, q]));
            }}>
            {seen?.cells.map((c, i) => (
              <rect
                key={i}
                x={c.x - seen.step / 2}
                y={c.z - seen.step / 2}
                width={seen.step}
                height={seen.step}
                fill={c.visible ? "#34d399" : "#f0806a"}
                fillOpacity={c.visible ? 0.25 : 0.12}
                data-visible={c.visible}
              />
            ))}
            <Footprints objects={scene.objects} highlight={new Set(los?.blockers ?? [])} />
            {losPoints.map((p, i) => (
              <circle key={i} cx={p.x} cy={p.z} r={0.15} fill="#6ee7b7" />
            ))}
            {observer && <circle cx={observer.x} cy={observer.z} r={0.2} fill="#6ee7b7" stroke="#000" strokeWidth={0.04} data-testid="observer" />}
            {los && <line x1={los.from.x} y1={los.from.z} x2={los.to.x} y2={los.to.z} stroke={los.clear ? "#34d399" : "#f0806a"} strokeWidth={0.06} />}
          </PlanSvg>
          {los && (
            <p className={los.clear ? "text-xs text-emerald-300" : "text-xs text-[#f0806a]"} data-testid="los-result">
              {los.clear ? "Clear" : `Blocked by ${los.blockers.map((id) => names.get(id) ?? id).join(", ")}`} · {formatLength(Math.hypot(los.to.x - los.from.x, los.to.z - los.from.z), undefined, 2)}
            </p>
          )}
          {seen && (
            <div className="text-xs space-y-0.5" data-testid="observer-summary">
              <p>{seen.visible} of {seen.total} reachable cells visible from the observer (cells {formatLength(seen.step, undefined, 1)} across).</p>
              {seen.cover.length ? (
                <ul aria-label="Cover hiding cells">
                  {seen.cover.map((c) => (
                    <li key={c.id} className="flex items-center gap-1">
                      {c.name} · {c.cover} cover · hides {c.cells} cell{c.cells === 1 ? "" : "s"}
                      {c.visualOnly && <ProvenanceTag value="visual only" />}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">No cover hides any cell from this observer.</p>
              )}
              <p className="text-[11px] text-muted-foreground">Geometric estimate from object boxes, not an engine visibility result.</p>
            </div>
          )}
        </div>
      )}
      <Section title="Areas">
        <p className="text-xs" data-testid="walkable-area">
          Walkable {formatArea(areas.walkableArea, units)} across {areas.walkableCount} surface{areas.walkableCount === 1 ? "" : "s"}
        </p>
        {areas.failing.length > 0 ? (
          <ul className="text-xs space-y-0.5" aria-label="Surfaces failing the metrics">
            {areas.failing.map((f) => (
              <li key={f.id}>
                <button className="text-left text-[#f0806a] hover:underline" onClick={() => onSelect(f.id, false)}>
                  {f.name} · {f.reason === "steep" ? `steeper than ${m.slopeLimit}°` : "fails a jump or gap metric"}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">No surface fails the slope, jump or gap metrics.</p>
        )}
        <p className="text-[11px] text-muted-foreground">Box top areas from the scene; a geometric estimate, not a navmesh.</p>
      </Section>
      <BudgetStrip target={m.target} />
      <ObjectBudgetList scene={scene} m={m} onSelect={onSelect} disabled={disabled} task={lodTask} />
      <Section title={violations.length ? `${violations.length} metric issue${violations.length > 1 ? "s" : ""}` : "Player metrics"}>
        {violations.length ? (
          <ul className="space-y-1" data-testid="metric-violations">
            {violations.map((v, i) => (
              <li key={i}>
                <button className="text-left text-xs text-[#f0806a] hover:underline" onClick={() => onSelect(v.objectIds[0], false)}>
                  {v.message}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">Doors, gaps and heights fit the player capsule.</p>
        )}
      </Section>
      <WalkMode scene={scene} m={m} onSelect={onSelect} onEdit={onEdit} disabled={disabled} />
      <LodTools scene={scene} selected={selected} m={m} disabled={disabled} task={lodTask} />
      <LodProgress task={lodTask} scene={scene} />
      <Section
        title="Kit"
        action={
          <label className="flex items-center gap-1 text-xs">
            <input type="checkbox" aria-label="Snap to kit grid" checked={m.kitSnap} disabled={disabled} onChange={(e) => save({ kitSnap: e.target.checked })} />
            Snap to {m.kitGrid} m grid
          </label>
        }
      >
        <div className="flex gap-2 items-end">
          <NumberField quantity="length" label="Grid (m)" value={m.kitGrid} step={0.25} min={0.25} disabled={disabled} onCommit={(v) => save({ kitGrid: v })} />
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || !selected.length}
            onClick={() =>
              onEdit(
                scene.objects
                  .filter((o) => selected.includes(o.id))
                  .map((o) => ({ type: "move" as const, id: o.id, position: snapPosition(o.position, m.kitGrid) })),
              )
            }
          >
            Snap selected
          </Button>
        </div>
        <ul className="text-xs space-y-0.5" aria-label="Kit pieces">
          {kitPieces(scene.objects, units).map((k) => (
            <li key={k.key} className="flex items-center gap-2">
              <button className="hover:underline text-left" onClick={() => k.objectIds.forEach((id, i) => onSelect(id, i > 0))}>
                {k.count} × {k.label}
              </button>
              <ProvenanceTag value={k.provenance.includes("visual only") ? "visual only" : "exact"} />
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

export function BudgetStrip({ target }: { target: GamesSettings["target"] }) {
  const { stats } = useViewportBridge();
  const totals = Array.from(stats.values()).reduce(
    (t, s) => ({ triangles: t.triangles + s.triangles, materials: t.materials + s.materials, textureMB: t.textureMB + s.textureBytes / 1048576, drawCalls: t.drawCalls + s.drawCalls }),
    { triangles: 0, materials: 0, textureMB: 0, drawCalls: 0 },
  );
  const budget = platformBudgets[target];
  const cells = [
    ["Triangles", totals.triangles, budget.triangles],
    ["Materials", totals.materials, budget.materials],
    ["Texture MB (est.)", Math.round(totals.textureMB), budget.textureMB],
    ["Draw calls", totals.drawCalls, budget.drawCalls],
  ] as const;
  return (
    <div className="grid grid-cols-4 gap-1" aria-label={`Budget for ${target}`} data-testid="budget-strip">
      {cells.map(([label, used, limit]) => {
        const ratio = used / limit;
        return (
          <div key={label} className="border rounded-sm p-1">
            <p className="text-[10px] text-muted-foreground">{label}</p>
            <p className={ratio > 1 ? "text-[#f0806a] text-xs" : "text-xs"}>
              {used.toLocaleString()} / {limit.toLocaleString()}
            </p>
            <div className="h-1 bg-muted rounded-sm">
              <div className={ratio > 1 ? "h-1 bg-[#f0806a]" : "h-1 bg-emerald-300"} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
            </div>
          </div>
        );
      })}
      <p className="col-span-4 text-[10px] text-muted-foreground">Measured in this browser from loaded geometry; budgets are working defaults, not platform limits. Texture bytes estimate RGBA pixels per object; shared textures, mipmaps and compression can change actual GPU memory.</p>
    </div>
  );
}

/** This lens always walks as the game's player. */
const gamePlayer = (scene: PanelProps["scene"]) => walkerFor({ discipline: "game", settings: scene.settings });
// R drops a route waypoint at the player; the other keys are the walk controller's.
function WalkMode({ scene, m, onSelect, onEdit, disabled }: Pick<PanelProps, "scene" | "onSelect" | "onEdit" | "disabled"> & { m: GamesSettings }) {
  const [walking, setWalking] = useState(false);
  const beginWalk = useCallback(() => setWalking(true), []);
  const walkEnabled = useCallback(() => !walking, [walking]);
  useShortcut({id:"games-walk",key:"",label:"Game: walk the current scene",run:beginWalk,enabled:walkEnabled});
  const [trace, setTrace] = useState<Vec3[]>([]);
  const [pos, setPos] = useState<Vec3 & { yaw: number }>({ x: 0, y: 0, z: 0, yaw: 0 });
  const [waypoints, setWaypoints] = useState<{ x: number; z: number }[]>([]);
  const route = useMemo(() => routeSegments(waypoints, scene.objects.filter((o) => o.visible), m), [waypoints, scene.objects, m]);
  const dropAtPlayer = () => setWaypoints((w) => (walker.current ? [...w, { x: walker.current.at().x, z: walker.current.at().z }] : w));
  const solids = useMemo(() => walkSolids(scene), [scene.objects, scene.settings]);
  const walker = useRef<WalkController | null>(null);
  const [note, setNote] = useState("");
  const live = useRef({ scene, m, solids, onSelect });
  live.current = { scene, m, solids, onSelect };
  const seeAhead = () => {
    if (!walker.current) return;
    const seen = aimedAt(walker.current.at(), m.eyeHeight, scene.objects);
    setNote(seen ? `Ahead: ${seen.object.name}, ${formatLength(seen.distance)} away. It is selected.` : "Nothing is within reach ahead.");
    if (seen) onSelect(seen.object.id, false);
  };
  const look = useRef(seeAhead);
  look.current = seeAhead;
  useEffect(() => {
    if (!walking) return;
    const start = walkStart(live.current.scene, live.current.solids, gamePlayer(live.current.scene));
    let lastTrace: Vec3 = start ?? { x: 0, y: 0, z: 0 };
    setNote(start ? "" : "There is no free place to stand in this scene.");
    setTrace(start ? [start] : []);
    const show = (at: Player) => {
      if (Math.hypot(at.x - lastTrace.x, at.z - lastTrace.z) > 0.25) {
        lastTrace = { x: at.x, y: at.y, z: at.z };
        setTrace((t) => [...t.slice(-999), lastTrace]);
      }
      viewportBridge.setView({ ...eyesOf(at, live.current.m.eyeHeight), label: "Walk · WASD move, Q/E turn, drag to look, Shift run, J jump, F select, Esc exit" });
      setPos({ x: at.x, y: at.y, z: at.z, yaw: at.yaw });
    };
    const walk = startWalking(start, {
      world: () => ({ who: gamePlayer(live.current.scene), solids: live.current.solids, bounds: live.current.scene.bounds }),
      moved: show, stop: () => setWalking(false), interact: () => look.current(),
      key: (key, event) => {
        if (key !== "r" || !start) return false;
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) setWaypoints((w) => [...w, { x: walk.at().x, z: walk.at().z }]);
        return true;
      },
    });
    walker.current = walk;
    if (start) show(walk.at());
    return () => {
      walk.end();
      walker.current = null;
      viewportBridge.setView(null);
    };
  }, [walking, scene.id]);
  const t = pathTrace(trace, m);
  return (
    <Section
      title="Walk mode"
      action={
        <Button size="sm" variant={walking ? "default" : "outline"} onClick={() => setWalking((w) => !w)}>
          {walking ? "Stop walking" : "Walk"}
        </Button>
      }
    >
      {walking && (
        <>
          <PlanSvg scene={scene} label="Minimap" className="w-full h-40 bg-muted/30 rounded-sm" onClick={(p) => setWaypoints((w) => [...w, p])}>
            <Footprints objects={scene.objects} />
            <polyline points={pts(trace)} fill="none" stroke="#6ee7b7" strokeWidth={0.08} />
            {route.segments.map((sg, i) => (
              <line key={`seg-${i}`} x1={sg.from.x} y1={sg.from.z} x2={sg.to.x} y2={sg.to.z} stroke={sg.blockers.length ? "#f0806a" : "#fbbf24"} strokeWidth={0.07} strokeDasharray="0.25 0.12" />
            ))}
            {waypoints.map((p, i) => (
              <g key={`wp-${i}`}>
                <circle cx={p.x} cy={p.z} r={0.18} fill="#fbbf24" />
                <text x={p.x + 0.25} y={p.z - 0.2} fontSize={0.4} fill="#fbbf24">{i + 1}</text>
              </g>
            ))}
            <circle cx={pos.x} cy={pos.z} r={m.capsuleRadius} fill="#6ee7b7" />
            <line
              x1={pos.x}
              y1={pos.z}
              x2={pos.x - Math.sin((pos.yaw * Math.PI) / 180)}
              y2={pos.z - Math.cos((pos.yaw * Math.PI) / 180)}
              stroke="#6ee7b7"
              strokeWidth={0.08}
            />
          </PlanSvg>
          <p className="text-xs" data-testid="path-trace">
            Path {formatLength(t.length)} · {t.seconds.toFixed(1)} s at {m.runSpeed} m/s
            <Button size="sm" variant="ghost" onClick={() => setTrace(trace.slice(-1))}>Reset trace</Button>
          </p>
          <div className="flex flex-wrap items-center gap-1">
            <WalkPads press={(way, on) => walker.current?.press(way, on)} />
            <Button size="sm" variant="outline" aria-keyshortcuts="J" onClick={() => walker.current?.jump()}>Jump</Button>
            <Button size="sm" variant="outline" aria-keyshortcuts="F" onClick={seeAhead}>Select what is ahead</Button>
          </div>
          <p className="text-xs" role="status">{note}</p>
          <div className="text-xs"><WalkReach scene={{ ...scene, discipline: "game" }} mobile={false} disabled={disabled} onEdit={onEdit} announce={setNote} at={() => walker.current?.at() ?? null} quiet /></div>
          <div className="space-y-1" data-testid="route">
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[11px] uppercase tracking-wider">Route · {waypoints.length} waypoint{waypoints.length === 1 ? "" : "s"}</span>
              <Button size="sm" variant="outline" onClick={dropAtPlayer}>Waypoint at player <kbd className="ml-1">R</kbd></Button>
              <Button size="sm" variant="ghost" disabled={!waypoints.length} onClick={() => setWaypoints([])}>Clear route</Button>
            </div>
            {waypoints.length < 2 ? (
              <p className="text-xs text-muted-foreground" data-testid="route-empty">
                No route yet. Walk with W A S D and press R to drop waypoints, or click the minimap. Two or more waypoints give a length and run time.
              </p>
            ) : (
              <>
                <p className="text-xs" data-testid="route-summary">
                  Route {formatLength(route.length)} · {route.runSeconds.toFixed(1)} s at run speed ({m.runSpeed} m/s) · {route.walkSeconds.toFixed(1)} s walking ({m.runSpeed * 0.5} m/s)
                </p>
                <ol className="text-xs space-y-0.5" aria-label="Route segments">
                  {route.segments.map((sg, i) => (
                    <li key={i} className={sg.blockers.length ? "text-[#f0806a]" : undefined}>
                      {i + 1} → {i + 2} · {formatLength(sg.length)}
                      {sg.blockers.length > 0 &&
                        ` · blocked: ${sg.blockers.map((b) => `${b.name} rises ${formatLength(b.rise, undefined, 2)}, above the ${formatLength(m.stepHeight, undefined, 2)} step${b.visualOnly ? " (visual only box)" : ""}`).join("; ")}`}
                    </li>
                  ))}
                </ol>
              </>
            )}
            <p className="text-[11px] text-muted-foreground">Straight segments checked against collider boxes: a geometric estimate, not a navmesh path.</p>
          </div>
        </>
      )}
    </Section>
  );
}

/** Counts for exact current files, independent of mounted placeholders/parts. */
export function ObjectBudgetList({
  scene,
  m,
  onSelect,
  disabled,
  task,
}: {
  scene: PanelProps["scene"];
  m: GamesSettings;
  onSelect: PanelProps["onSelect"];
  disabled: boolean;
  task: LodTask;
}) {
  const { stats } = useViewportBridge();
  const jobs = useSceneJobs(scene.id);
  const rows = useMemo(
    () =>
      objectBudgets(
        scene.objects,
        platformBudgets[m.target].triangles,
        jobTriangleCounts(
          (jobs.data?.jobs ?? [])
            .filter((j) =>
              scene.objects.some(
                (o) => o.id === j.objectId && o.asset === j.assetKey,
              ),
            )
            .map((j) => ({ ...j, superseded: !!j.supersededBy })),
        ),
        new Map(
          scene.objects.flatMap((o) => {
            const a = stats.get(o.id)?.asset;
            return a && a.key === o.asset
              ? [[o.id, a.triangles] as [string, number]]
              : [];
          }),
        ),
      ),
    [scene.objects, m.target, jobs.data, stats],
  );
  if (!rows.length) return null;
  return (
    <Section title="Per-object budget">
      <ul className="text-xs space-y-1" data-testid="object-budgets">
        {rows.map((r) => (
          <li
            key={r.objectId}
            className="flex items-center gap-2"
            data-over={r.over}
          >
            <button
              className="hover:underline text-left flex-1 truncate"
              onClick={() => onSelect(r.objectId, false)}
            >
              {r.name}
            </button>
            <span
              className={r.over ? "text-[#f0806a] font-mono" : "font-mono"}
              title={
                r.source === "job"
                  ? "Stored by dress"
                  : r.source === "browser"
                    ? "Measured in this browser"
                    : undefined
              }
            >
              {r.triangles === null
                ? "not yet measured"
                : `${r.triangles.toLocaleString()} / ${r.share.toLocaleString()}`}
            </span>
            <ProvenanceTag value={r.provenance} />
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled || task.busy !== null}
              onClick={() => {
                const o = scene.objects.find((x) => x.id === r.objectId);
                if (o) void task.start(o);
              }}
            >
              {task.busy === r.objectId ? "Making…" : "Make LODs"}
            </Button>
          </li>
        ))}
      </ul>
      <p className="text-[10px] text-muted-foreground">
        Each object's share is the {m.target} triangle budget split evenly
        across generated objects.
      </p>
    </Section>
  );
}

/** Measured triangles at a level, with the halving target beside it. */
export function LodCount({
  level,
  lod0,
  measured,
}: {
  level: number;
  lod0: number;
  measured: number | undefined;
}) {
  if (!lod0) return null;
  const target = lodTriangleCounts(lod0)[level];
  return (
    <span data-testid="lod-count">
      {measured === undefined
        ? "measuring…"
        : `${measured.toLocaleString()} triangles`}
      {level > 0 && (
        <span className="text-muted-foreground">
          {" "}
          · target {target.toLocaleString()}
        </span>
      )}
    </span>
  );
}

function LodTools({
  scene,
  selected,
  m,
  disabled,
  task,
}: {
  scene: PanelProps["scene"];
  selected: string[];
  m: GamesSettings;
  disabled: boolean;
  task: LodTask;
}) {
  const { stats } = useViewportBridge();
  const object = scene.objects.find((o) => selected.includes(o.id) && o.asset);
  const lods = object ? verifiedLodKeys(m, object) : [];
  const [level, setLevel] = useState(0),
    [error, setError] = useState("");
  const [measured, setMeasured] = useState<Record<string, number>>({});
  const asset = object ? stats.get(object.id)?.asset : undefined;
  const source = asset?.key === object?.asset ? asset : undefined;
  const lod0 = source?.triangles ?? 0,
    key = level > 0 ? lods[level - 1] : undefined;
  useEffect(() => {
    setLevel(0);
    setError("");
  }, [scene.id, object?.id, object?.asset]);
  // Each live viewport owns its preview, decoders and materials. Fit with the
  // ORIGINAL bounds so simplification cannot conceal shrinkage by rescaling.
  useEffect(() => {
    setError("");
    if (!object || !key || !source) return;
    viewportBridge.setManagedOverlay("games-lod", (_, renderer) => {
      const group = new THREE.Group(),
        controller = new AbortController();
      let release: (() => void) | undefined;
      group.position.set(
        object.position.x + object.size.width + 0.5,
        object.position.y,
        object.position.z,
      );
      group.rotation.set(
        THREE.MathUtils.degToRad(object.rotation.x),
        THREE.MathUtils.degToRad(object.rotation.y),
        THREE.MathUtils.degToRad(object.rotation.z),
        "ZYX",
      );
      void loadOwnedModel(assetUrl(key), renderer, controller.signal)
        .then((model) => {
          release = model.release;
          if (controller.signal.aborted) {
            release();
            return;
          }
          const box = new THREE.Box3(
            new THREE.Vector3().fromArray(source.bounds.min),
            new THREE.Vector3().fromArray(source.bounds.max),
          );
          const size = box.getSize(new THREE.Vector3()),
            centre = box.getCenter(new THREE.Vector3());
          const scale = Math.min(
            object.size.width / size.x,
            object.size.height / size.y,
            object.size.depth / size.z,
          );
          model.gltf.scene.position.sub(centre);
          const fit = new THREE.Group();
          fit.scale.setScalar(scale);
          fit.position.y = -object.size.height / 2 + (size.y * scale) / 2;
          fit.add(model.gltf.scene);
          group.add(fit);
          const triangles = measureGeometry(model.gltf.scene).triangles;
          setMeasured((previous) => ({ ...previous, [key]: triangles }));
        })
        .catch((e) => {
          if (!controller.signal.aborted)
            setError(e instanceof Error ? e.message : "LOD preview failed");
        });
      return {
        object: group,
        dispose: () => {
          controller.abort();
          group.clear();
          release?.();
        },
      };
    });
    return () => viewportBridge.setManagedOverlay("games-lod", null);
  }, [scene.id, object, key, source]);
  if (!object)
    return (
      <Section title="LODs">
        <p className="text-xs text-muted-foreground">
          Select an object with a stored model to make and preview LODs.
        </p>
      </Section>
    );
  return (
    <Section
      title={`LODs · ${object.name}`}
      action={
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || task.busy !== null}
          onClick={() => void task.start(object)}
        >
          {task.busy === object.id
            ? "Making LODs…"
            : lods.length
              ? "Remake LODs"
              : "Make LODs"}
        </Button>
      }
    >
      <label className="flex items-center gap-2 text-xs">
        LOD {level}
        <input
          type="range"
          aria-label="LOD level"
          min={0}
          max={lods.length}
          step={1}
          value={Math.min(level, lods.length)}
          disabled={!lods.length}
          onChange={(e) => setLevel(Number(e.target.value))}
        />
        <LodCount
          level={level}
          lod0={lod0}
          measured={level > 0 ? measured[key ?? ""] : lod0}
        />
      </label>
      {!!m.lods[object.id]?.length && !lods.length && (
        <p role="status" className="text-xs">
          Saved LOD source is unverified or changed. Remake LODs before preview
          or export.
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs">
          {error}
        </p>
      )}
      <p className="text-[11px] text-muted-foreground">
        Static Meshopt simplification preserves supported vertex streams and
        material boundaries. Each file is decoded and measured before saving.
        Fidelity bounds may prevent the halving target. Preview uses the
        original model's scale.
      </p>
    </Section>
  );
}

function LodProgress({
  task,
  scene,
}: {
  task: LodTask;
  scene: PanelProps["scene"];
}) {
  const report =
    task.report &&
    scene.objects.some(
      (o) =>
        o.id === task.report!.objectId && o.asset === task.report!.sourceAsset,
    )
      ? task.report
      : null;
  return (
    <div className="text-xs space-y-1" data-testid="lod-progress">
      {task.progress && <p role="status">{task.progress}</p>}
      {task.error && <p role="alert">{task.error}</p>}
      {task.canCancel && (
        <Button size="sm" variant="outline" onClick={task.cancel}>
          Cancel LODs
        </Button>
      )}
      {report && (
        <div data-testid="lod-report">
          <p>
            Source: {report.source.triangles.toLocaleString()} triangles ·{" "}
            {report.source.vertices.toLocaleString()} attribute vertices ·{" "}
            {report.sourceBytes.toLocaleString()} file bytes ·{" "}
            {report.source.geometryBytes.toLocaleString()} geometry bytes ·
            fetch {report.fetchMs.toFixed(0)} ms · decode{" "}
            {report.decodeMs.toFixed(0)} ms
          </p>
          {report.levels.map((l) => (
            <p key={l.level}>
              LOD {l.level}: {l.measured.triangles.toLocaleString()} triangles
              (target {l.target.toLocaleString()}) ·{" "}
              {l.measured.vertices.toLocaleString()} attribute vertices ·{" "}
              {l.fileBytes.toLocaleString()} file bytes ·{" "}
              {l.measured.geometryBytes.toLocaleString()} geometry bytes ·
              simplify {l.simplifyMs.toFixed(0)} ms · verify{" "}
              {l.verifyMs.toFixed(0)} ms · approximate relative error{" "}
              {(l.error * 100).toFixed(3)}%
            </p>
          ))}
          <p>
            Geometry bytes count unique typed-array ranges, excluding textures,
            JS heap, WASM and GPU allocations. Attribute vertices include
            instances; draw calls exclude camera and shadow passes. Error is an
            approximation, not an engineering accuracy guarantee.
          </p>
        </div>
      )}
    </div>
  );
}
