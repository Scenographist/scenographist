import { formatLength } from "@/lib/units";
// Film lens (#15): Shoot mode with cameras, a shot list and an LED wall check.
import { useMemo, useState } from "react";
import { DndContext, closestCenter, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { SceneObject } from "@shared/scene";
import { aspectRatios, aspectValue, filmSettings, type CameraParams, type LedWallParams, type Shot } from "@shared/lens/film/schema";
import {
  cameraOptics,
  dollyPose,
  frustumCorners,
  ledWallCoverage,
  ledWallExtent,
  ledWallPoint,
  primeLenses,
  sensorFormats,
} from "@shared/lens/film/optics";
import { filmPlanPdf, shotListPdf } from "@shared/export/plans";
import { camerasUsda } from "@shared/export/usd";
import { Button } from "@/components/ui/button";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { useToast } from "@/hooks/use-toast";
import type { InspectorSectionProps, PanelProps } from "@/components/studio/mode-panels";
import { viewportBridge } from "@/components/studio/viewport-bridge";
import {
  Footprints,
  NumberField,
  PlanSvg,
  Section,
  addObject,
  assetUrl,
  dataUrlToBlob,
  download,
  newId,
  pts,
  setSetting,
  slug,
  uploadBlob,
  useOverlay,
  useView,
} from "./common";

const defaultCamera: CameraParams = {
  sensorFormat: sensorFormats[0].name,
  sensorWidth: sensorFormats[0].width,
  sensorHeight: sensorFormats[0].height,
  focalLength: 35,
  focusDistance: 4,
  aperture: 2.8,
  aspect: "2.39:1",
};
type Pose = Pick<SceneObject, "position" | "rotation">;
export function cameraView(cam: Pose, p: CameraParams, label: string) {
  return {
    position: cam.position,
    rotation: cam.rotation,
    fov: cameraOptics(p).vertical,
    aspect: aspectValue[p.aspect],
    label,
  };
}
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

export function FilmShootPanel({ scene, selected, onSelect, onEdit, disabled }: PanelProps) {
  const { toast } = useToast();
  const cameras = scene.objects.filter((o) => o.kind === "camera");
  const walls = scene.objects.filter((o) => o.kind === "led_wall");
  const shots = filmSettings(scene).shots;
  const active = cameras.find((c) => selected.includes(c.id)) ?? null;
  const [looking, setLooking] = useState(false);
  const [dolly, setDolly] = useState<{ shot: string; s: number } | null>(null);
  // Drawing a dolly in the plan: the first click is the start, the second the end.
  const [drawing, setDrawing] = useState<{ shot: string; start: { x: number; z: number } | null } | null>(null);
  const [busy, setBusy] = useState("");
  const dollyShot = dolly ? shots.find((s) => s.id === dolly.shot) : null;
  const dollyCam = dollyShot ? cameras.find((c) => c.id === dollyShot.cameraId) : null;
  useView(
    dollyShot?.dolly && dollyCam
      ? cameraView(dollyPose(dollyShot.dolly.start, dollyShot.dolly.end, dolly!.s), dollyCam.params as CameraParams, `Shot ${dollyShot.number} dolly ${Math.round(dolly!.s * 100)}%`)
      : looking && active
        ? cameraView(active, active.params as CameraParams, `${active.name} · ${(active.params as CameraParams).focalLength} mm · ${(active.params as CameraParams).aspect}`)
        : null,
  );
  const saveShots = (next: Shot[]) => onEdit([setSetting("lens-film", { shots: next.map((s, i) => ({ ...s, number: i + 1 })) })]);
  const patchShot = (id: string, patch: Partial<Shot>) => saveShots(shots.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const drawPoint = (p: { x: number; z: number }) => {
    if (!drawing) return;
    if (!drawing.start) return setDrawing({ ...drawing, start: p });
    const shot = shots.find((x) => x.id === drawing.shot);
    const cam = shot && cameras.find((c) => c.id === shot.cameraId);
    setDrawing(null);
    if (!shot || !cam) return;
    const at = (q: { x: number; z: number }) => ({ position: { x: q.x, y: cam.position.y, z: q.z }, rotation: cam.rotation });
    const start = at(drawing.start),
      end = at(p);
    patchShot(shot.id, { dolly: { start, end, path: Array.from({ length: 11 }, (_, i) => dollyPose(start, end, i / 10).position) } });
  };
  const coverage = useMemo(
    () =>
      active
        ? walls.map((w) => ({ wall: w, result: ledWallCoverage(active, active.params as CameraParams, w, w.params as LedWallParams) }))
        : [],
    [active, walls],
  );
  // Shade the part of each LED wall the selected camera sees (#15).
  useOverlay(
    "film-led-coverage",
    (THREE) => {
      const g = new THREE.Group();
      for (const { wall, result } of coverage) {
        const points = result.seen.map(([t, h]) => {
          const q = ledWallPoint(wall, wall.params as LedWallParams, t, h);
          return new THREE.Vector3(q.x, q.y, q.z);
        });
        if (!points.length) continue;
        g.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints(points), new THREE.PointsMaterial({ color: 0x6ee7b7, size: 0.12 })));
      }
      return g;
    },
    [coverage],
  );
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      toast({ title: `${label} failed`, description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally {
      setBusy("");
    }
  };
  const capture = (shot: Shot) =>
    run("Thumbnail", async () => {
      const cam = cameras.find((c) => c.id === shot.cameraId);
      if (!cam) throw new Error("The shot's camera no longer exists");
      viewportBridge.setView(cameraView(cam, cam.params as CameraParams, `Shot ${shot.number}`));
      await nextFrame();
      const url = viewportBridge.capture();
      if (!active || !looking) viewportBridge.setView(null);
      if (!url) throw new Error("No viewport to capture");
      patchShot(shot.id, { thumbnail: await uploadBlob(dataUrlToBlob(url), "image/png") });
    });
  const addCamera = () => {
    const z = scene.bounds.depth / 2 + 2;
    const op = addObject({
      kind: "camera",
      name: `Camera ${String.fromCharCode(65 + cameras.length)}`,
      group: "cameras",
      params: defaultCamera,
      position: { x: 0, y: 1.6, z },
      size: { width: 0.2, depth: 0.32, height: 0.18 },
    });
    onEdit([op]);
    if (op.type === "add") onSelect(op.object.id, false);
  };
  const addWall = () => {
    const p: LedWallParams = { radius: 6, height: 4, arc: 180 };
    const e = ledWallExtent(p);
    onEdit([
      addObject({
        kind: "led_wall",
        name: `LED volume ${walls.length + 1}`,
        params: p,
        // Place the centre of curvature at the stage centre.
        position: { x: 0, y: e.height / 2, z: (e.zMin + e.zMax) / 2 },
        size: { width: e.width, depth: e.depth, height: e.height },
      }),
    ]);
  };
  const addShot = () => {
    if (!active) return;
    const p = active.params as CameraParams;
    saveShots([
      ...shots,
      {
        id: newId("shot"),
        number: shots.length + 1,
        cameraId: active.id,
        size: p.focalLength >= 85 ? "CU" : p.focalLength >= 40 ? "MS" : "WS",
        lens: p.focalLength,
        cameraHeight: active.position.y,
        movement: "static",
        notes: "",
        thumbnail: null,
        dolly: null,
      },
    ]);
  };
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = shots.findIndex((s) => s.id === e.active.id),
      to = shots.findIndex((s) => s.id === e.over!.id);
    saveShots(arrayMove(shots, from, to));
  };
  const exportShotList = () =>
    run("Shot list PDF", async () => {
      const thumbs = await Promise.all(
        shots.map(async (s) => {
          if (!s.thumbnail) return null;
          const r = await fetch(assetUrl(s.thumbnail), { credentials: "include" });
          return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
        }),
      );
      download(await shotListPdf(scene, thumbs), `${slug(scene)}-shot-list.pdf`, "application/pdf");
    });
  return (
    <div className="space-y-2 text-foreground" data-testid="film-shoot-panel">
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="outline" disabled={disabled} onClick={addCamera}>Add camera</Button>
        <Button size="sm" variant="outline" disabled={disabled} onClick={addWall}>Add LED wall</Button>
        <Button size="sm" variant={looking ? "default" : "outline"} disabled={!active} onClick={() => setLooking((v) => !v)}>
          {looking ? "Leave camera view" : "Look through camera"}
        </Button>
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void exportShotList()}>Shot list PDF</Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!!busy}
          onClick={() => void run("Plan PDF", async () => download(await filmPlanPdf(scene, active?.id), `${slug(scene)}-camera-plan.pdf`, "application/pdf"))}
        >
          Plan PDF
        </Button>
        <Button size="sm" variant="ghost" disabled={!cameras.length} onClick={() => download(camerasUsda(scene), `${slug(scene)}-cameras.usda`, "text/plain")}>
          Cameras USD
        </Button>
      </div>
      {busy && <p role="status" className="text-xs text-muted-foreground">{busy}…</p>}
      {drawing && (
        <p role="status" className="text-xs text-emerald-300">
          {drawing.start ? "Click the dolly's end point on the plan." : "Click the dolly's start point on the plan."}{" "}
          <Button size="sm" variant="ghost" onClick={() => setDrawing(null)}>Cancel</Button>
        </p>
      )}
      <PlanSvg scene={scene} label="Camera plan" onClick={drawing ? drawPoint : undefined}>
        <Footprints objects={scene.objects} selected={selected} onSelect={onSelect} />
        {walls.map((w) => {
          const p = w.params as LedWallParams;
          const arc = Array.from({ length: 25 }, (_, i) => ledWallPoint(w, p, -p.arc / 2 + (i / 24) * p.arc, 0));
          const seen = coverage.find((c) => c.wall.id === w.id)?.result.seen ?? [];
          const angles = seen.map(([t]) => t);
          const lo = angles.length ? Math.min(...angles) : 0,
            hi = angles.length ? Math.max(...angles) : 0;
          const lit = angles.length ? Array.from({ length: 13 }, (_, i) => ledWallPoint(w, p, lo + ((hi - lo) * i) / 12, 0)) : [];
          return (
            <g key={w.id}>
              <polyline points={pts(arc)} fill="none" stroke="#60a5fa" strokeWidth={0.08} />
              {lit.length > 0 && <polyline points={pts(lit)} fill="none" stroke="#6ee7b7" strokeWidth={0.22} strokeOpacity={0.8} data-testid="led-seen" />}
            </g>
          );
        })}
        {shots
          .filter((s) => s.dolly)
          .map((s) => {
            const d = s.dolly!;
            return (
              <g key={`dolly-${s.id}`} data-testid={`dolly-path-${s.number}`}>
                <polyline points={pts(d.path.length ? d.path : [d.start.position, d.end.position])} fill="none" stroke="#fbbf24" strokeWidth={0.06} strokeDasharray="0.25 0.12" />
                <circle cx={d.start.position.x} cy={d.start.position.z} r={0.15} fill="#fbbf24" />
                <rect x={d.end.position.x - 0.15} y={d.end.position.z - 0.15} width={0.3} height={0.3} fill="#fbbf24" />
                <text x={d.start.position.x + 0.25} y={d.start.position.z - 0.2} fontSize={0.38} fill="#fbbf24">{`Shot ${s.number}`}</text>
              </g>
            );
          })}
        {drawing?.start && <circle cx={drawing.start.x} cy={drawing.start.z} r={0.15} fill="#fbbf24" />}
        {cameras.map((c) => {
          const p = c.params as CameraParams;
          const k = frustumCorners(c, p, Math.max(2, Math.min(p.focusDistance, 30)));
          const l = { x: (k[0].x + k[3].x) / 2, z: (k[0].z + k[3].z) / 2 },
            r = { x: (k[1].x + k[2].x) / 2, z: (k[1].z + k[2].z) / 2 };
          const on = selected.includes(c.id);
          return (
            <g key={c.id} onClick={(e) => (e.stopPropagation(), onSelect(c.id, e.shiftKey))} data-testid={`frustum-${c.id}`}>
              <polygon points={pts([c.position, l, r])} fill={on ? "#6ee7b733" : "#ffffff10"} stroke={on ? "#6ee7b7" : "currentColor"} strokeOpacity={on ? 1 : 0.5} strokeWidth={0.05} />
              <circle cx={c.position.x} cy={c.position.z} r={0.18} fill={on ? "#6ee7b7" : "currentColor"} />
              <text x={c.position.x + 0.3} y={c.position.z} fontSize={0.45} fill="currentColor">{c.name}</text>
            </g>
          );
        })}
      </PlanSvg>
      {active && coverage.length > 0 && (
        <Section title="LED wall check">
          {coverage.map(({ wall, result }) => (
            <p key={wall.id} className={result.leavesWall ? "text-amber-500" : "text-emerald-400"} data-testid="led-coverage">
              {wall.name}: {Math.round(result.frame * 100)}% of {active.name}'s frame lands on the wall; {Math.round(result.wall * 100)}% of the wall is in view.
              {result.leavesWall ? " The frame leaves the wall: the edges will show the stage." : " The frame stays on the wall."}
            </p>
          ))}
          <p className="text-[11px] text-muted-foreground">The seen region is shaded mint on the wall and in the plan. Set pieces in front of the wall are not counted as occluding it.</p>
        </Section>
      )}
      <Section
        title={`Shot list · ${shots.length}`}
        action={
          <Button size="sm" variant="outline" disabled={disabled || !active} onClick={addShot} title={active ? undefined : "Select a camera first"}>
            Add shot from {active?.name ?? "camera"}
          </Button>
        }
      >
        {!shots.length && <p className="text-xs text-muted-foreground">No shots yet. Select a camera and add a shot.</p>}
        <DndContext collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={shots.map((s) => s.id)} strategy={verticalListSortingStrategy}>
            <ol className="space-y-1">
              {shots.map((s) => (
                <ShotRow
                  key={s.id}
                  shot={s}
                  camera={cameras.find((c) => c.id === s.cameraId)}
                  current={active}
                  disabled={disabled || !!busy}
                  dolly={dolly?.shot === s.id ? dolly.s : null}
                  onDolly={(v) => setDolly(v === null ? null : { shot: s.id, s: v })}
                  onDrawDolly={() => setDrawing({ shot: s.id, start: null })}
                  onPatch={(patch) => patchShot(s.id, patch)}
                  onRemove={() => saveShots(shots.filter((x) => x.id !== s.id))}
                  onCapture={() => void capture(s)}
                  onView={() => {
                    onSelect(s.cameraId, false);
                    setLooking(true);
                  }}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      </Section>
    </div>
  );
}

function ShotRow({
  shot,
  camera,
  current,
  disabled,
  dolly,
  onDolly,
  onDrawDolly,
  onPatch,
  onRemove,
  onCapture,
  onView,
}: {
  shot: Shot;
  camera?: SceneObject;
  current: SceneObject | null;
  disabled: boolean;
  dolly: number | null;
  onDolly: (s: number | null) => void;
  onDrawDolly: () => void;
  onPatch: (p: Partial<Shot>) => void;
  onRemove: () => void;
  onCapture: () => void;
  onView: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: shot.id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className="border rounded-sm p-2 grid grid-cols-[auto_72px_1fr] gap-2 items-start bg-background"
      data-testid={`shot-${shot.number}`}
    >
      <button className="cursor-grab text-muted-foreground px-1" aria-label={`Reorder shot ${shot.number}`} {...attributes} {...listeners}>
        ⋮⋮
      </button>
      {shot.thumbnail ? (
        <img src={assetUrl(shot.thumbnail)} alt={`Shot ${shot.number} frame`} className="w-[72px] aspect-video object-cover rounded-sm" />
      ) : (
        <div className="w-[72px] aspect-video rounded-sm bg-muted" aria-label="No thumbnail" />
      )}
      <div className="space-y-1 min-w-0">
        <p className="text-xs">
          <strong>{shot.number}</strong> · {shot.size} · {shot.lens} mm · {formatLength(shot.cameraHeight, undefined, 2)} · {camera?.name ?? "missing camera"}
          {camera && <ProvenanceTag value={camera.provenance} />}
        </p>
        <div className="flex flex-wrap gap-1">
          <select aria-label="Shot size" className="border rounded-sm bg-background text-xs" value={shot.size} disabled={disabled} onChange={(e) => onPatch({ size: e.target.value as Shot["size"] })}>
            {["WS", "MS", "CU"].map((s) => <option key={s}>{s}</option>)}
          </select>
          <input aria-label="Movement" className="border rounded-sm bg-background text-xs px-1 w-24" defaultValue={shot.movement} disabled={disabled} onBlur={(e) => e.target.value !== shot.movement && onPatch({ movement: e.target.value })} />
          <input aria-label="Notes" className="border rounded-sm bg-background text-xs px-1 flex-1 min-w-24" defaultValue={shot.notes} disabled={disabled} onBlur={(e) => e.target.value !== shot.notes && onPatch({ notes: e.target.value })} />
        </div>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="ghost" onClick={onView} disabled={!camera}>View</Button>
          <Button size="sm" variant="ghost" onClick={onCapture} disabled={disabled || !camera}>Capture frame</Button>
          <Button size="sm" variant="ghost" onClick={onDrawDolly} disabled={disabled || !camera}>{shot.dolly ? "Redraw dolly" : "Draw dolly"}</Button>
          <Button size="sm" variant="ghost" onClick={onRemove} disabled={disabled}>Remove</Button>
        </div>
        {shot.dolly && (
          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            <Button size="sm" variant={dolly === 0 ? "default" : "ghost"} onClick={() => onDolly(0)}>Preview start</Button>
            <Button size="sm" variant={dolly === 1 ? "default" : "ghost"} onClick={() => onDolly(1)}>Preview end</Button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              aria-label={`Dolly preview shot ${shot.number}`}
              value={dolly ?? 0}
              onChange={(e) => onDolly(Number(e.target.value))}
            />
            {dolly !== null && <Button size="sm" variant="ghost" onClick={() => onDolly(null)}>Stop preview</Button>}
          </div>
        )}
      </div>
    </li>
  );
}

export function CameraInspector({ object, onEdit, disabled }: InspectorSectionProps) {
  const p = object.params as CameraParams;
  const optics = cameraOptics(p);
  const set = (patch: Partial<CameraParams>) => onEdit([{ type: "set params", id: object.id, params: { ...p, ...patch } }]);
  return (
    <div className="space-y-2 border-t pt-2" data-testid="camera-inspector">
      <p className="text-[11px] uppercase tracking-wider">Camera</p>
      <label className="block text-xs">
        Sensor
        <select
          aria-label="Sensor format"
          className="mt-1 w-full border rounded-sm bg-background px-1 py-1"
          value={p.sensorFormat}
          disabled={disabled}
          onChange={(e) => {
            const f = sensorFormats.find((s) => s.name === e.target.value);
            if (f) set({ sensorFormat: f.name, sensorWidth: f.width, sensorHeight: f.height });
          }}
        >
          {!sensorFormats.some((s) => s.name === p.sensorFormat) && <option>{p.sensorFormat}</option>}
          {sensorFormats.map((s) => (
            <option key={s.name} value={s.name}>{s.name} ({s.width} × {s.height} mm)</option>
          ))}
        </select>
      </label>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Prime lenses">
        {primeLenses.map((f) => (
          <Button key={f} size="sm" variant={p.focalLength === f ? "default" : "outline"} disabled={disabled} onClick={() => set({ focalLength: f })}>
            {f}
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <NumberField label="Focal length (mm)" value={p.focalLength} step={1} min={1} disabled={disabled} onCommit={(v) => set({ focalLength: v })} />
        <NumberField label="Aperture (f/)" value={p.aperture} step={0.1} min={0.7} disabled={disabled} onCommit={(v) => set({ aperture: v })} />
        <NumberField quantity="length" label="Height (m)" value={object.position.y} step={0.05} disabled={disabled} onCommit={(v) => onEdit([{ type: "move", id: object.id, position: { ...object.position, y: v } }])} />
        <NumberField label="Pan (°)" value={object.rotation.y} step={1} disabled={disabled} onCommit={(v) => onEdit([{ type: "rotate", id: object.id, rotation: { ...object.rotation, y: v } }])} />
        <NumberField label="Tilt (°)" value={object.rotation.x} step={1} min={-90} max={90} disabled={disabled} onCommit={(v) => onEdit([{ type: "rotate", id: object.id, rotation: { ...object.rotation, x: v } }])} />
        <NumberField label="Roll (°)" value={object.rotation.z} step={1} disabled={disabled} onCommit={(v) => onEdit([{ type: "rotate", id: object.id, rotation: { ...object.rotation, z: v } }])} />
        <NumberField quantity="length" label="Focus (m)" value={p.focusDistance} step={0.1} min={0.1} disabled={disabled} onCommit={(v) => set({ focusDistance: v })} />
        <label className="block text-xs">
          Aspect
          <select aria-label="Aspect ratio" className="mt-1 w-full border rounded-sm bg-background px-1 py-1" value={p.aspect} disabled={disabled} onChange={(e) => set({ aspect: e.target.value as CameraParams["aspect"] })}>
            {aspectRatios.map((a) => <option key={a}>{a}</option>)}
          </select>
        </label>
      </div>
      <p className="text-[11px] text-muted-foreground" data-testid="camera-fov">
        Field of view {optics.horizontal.toFixed(1)}° × {optics.vertical.toFixed(1)}° · gate {optics.gate.width.toFixed(2)} × {optics.gate.height.toFixed(2)} mm
      </p>
    </div>
  );
}
