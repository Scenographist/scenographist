import { formatLength } from "@/lib/units";
// Film lens (#15): Shoot mode with cameras, a shot list and an LED wall check.
import { useEffect, useMemo, useRef, useState } from "react";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Scene, SceneObject } from "@shared/scene";
import { aspectRatios, filmSettings, type CameraParams, type LedWallParams, type Shot } from "@shared/lens/film/schema";
import {
  cameraOptics,
  cameraView,
  dollyPose,
  frustumCorners,
  ledWallCentre,
  ledWallCentreColumns,
  ledWallCoverage,
  ledWallExtent,
  ledWallPoint,
  primeLenses,
  sensorFormats,
} from "@shared/lens/film/optics";
import { orbit, pathPose, pathReport, type Dolly, type OrbitResult, type PathReport } from "@shared/lens/film/path-preview";
import { filmPlanPdf, shotListPdf } from "@shared/export/plans";
import { camerasUsda } from "@shared/export/usd";
import { Button } from "@/components/ui/button";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { useToast } from "@/hooks/use-toast";
import { registerShortcut } from "@/lib/shortcuts";
import type { InspectorSectionProps, PanelProps } from "@/components/studio/mode-panels";
import { viewportBridge } from "@/components/studio/viewport-bridge";
import { PathPreview, type OrbitDraft } from "./film-path";
import { ShotReview } from "./film-review";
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
export { cameraView };
/** A new camera 2 m in front of the scene. */
export function cameraOp(scene: Scene) {
  const count = scene.objects.filter((o) => o.kind === "camera").length;
  return addObject({
    kind: "camera",
    name: `Camera ${count < 26 ? String.fromCharCode(65 + count) : count + 1}`,
    group: "cameras",
    params: defaultCamera,
    position: { x: 0, y: 1.6, z: scene.bounds.depth / 2 + 2 },
    size: { width: 0.2, depth: 0.32, height: 0.18 },
  });
}
/** A half-cylinder with its centre of curvature at the stage centre, 6 m in radius or as large as the scene holds. */
export function ledWallOp(scene: Scene) {
  const { width, depth, height } = scene.bounds;
  const p: LedWallParams = { radius: Math.min(6, width / 2, depth / 2), height: Math.min(4, height), arc: 180 };
  const e = ledWallExtent(p);
  return addObject({
    kind: "led_wall",
    name: `LED volume ${scene.objects.filter((o) => o.kind === "led_wall").length + 1}`,
    params: p,
    position: { x: 0, y: e.height / 2, z: (e.zMin + e.zMax) / 2 },
    size: { width: e.width, depth: e.depth, height: e.height },
  });
}
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

export function FilmShootPanel({ scene, selected, onSelect, onEdit, disabled }: PanelProps) {
  const { toast } = useToast();
  const cameras = scene.objects.filter((o) => o.kind === "camera");
  const walls = scene.objects.filter((o) => o.kind === "led_wall");
  const shots = filmSettings(scene).shots;
  const active = cameras.find((c) => selected.includes(c.id)) ?? null;
  const [looking, setLooking] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [dolly, setDolly] = useState<{ shot: string; s: number } | null>(null);
  // Drawing a dolly in the plan: the first click is the start, the second the end.
  const [drawing, setDrawing] = useState<{ shot: string; start: { x: number; z: number } | null } | null>(null);
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState<{ label: string; message: string; retry: () => void } | null>(null);
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  // An orbit being tried (#578). Only the inputs are kept, so a scene change is reflected and nothing is written until Save.
  const [draft, setDraft] = useState<OrbitDraft | null>(null);
  // Studio's Undo covers objects, not shots, so a saved orbit can be put back here while the shot still holds it.
  const [savedOrbit, setSavedOrbit] = useState<{ shot: string; before: Dolly | null; after: string } | null>(null);
  const draftShot = draft ? shots.find((s) => s.id === draft.shot) : undefined;
  const draftStart = draftShot && (draftShot.dolly?.start ?? cameras.find((c) => c.id === draftShot.cameraId));
  const pivot = draft ? scene.objects.find((o) => o.id === draft.pivot) : undefined;
  const tried: OrbitResult | null = draft && draftStart && pivot
    ? orbit({ position: draftStart.position, rotation: draftStart.rotation }, pivot.position, draft.sweep) : null;
  const pathOf = (s: Shot): Dolly | null => (draft?.shot === s.id && tried?.ok ? tried.dolly : s.dolly);
  const dollyShot = dolly ? shots.find((s) => s.id === dolly.shot) : null;
  const dollyCam = dollyShot ? cameras.find((c) => c.id === dollyShot.cameraId) : null;
  useView(
    dollyShot && pathOf(dollyShot) && dollyCam
      ? cameraView(pathPose(pathOf(dollyShot)!, dolly!.s), dollyCam.params as CameraParams, `Shot ${dollyShot.number} dolly ${Math.round(dolly!.s * 100)}%`)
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
  // LED wall coverage for every camera; the selected camera's is shaded (#15).
  const allCoverage = useMemo(
    () =>
      cameras.flatMap((c) =>
        walls.map((w) => ({ camera: c, wall: w, result: ledWallCoverage(c, c.params as CameraParams, w, w.params as LedWallParams) })),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(cameras), JSON.stringify(walls)],
  );
  const coverage = useMemo(() => (active ? allCoverage.filter((c) => c.camera.id === active.id) : []), [allCoverage, active]);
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
  const run = async (label: string, fn: () => Promise<void> | void, exporting = false) => {
    setBusy(label);
    try {
      await fn();
      if (exporting) setFailed((f) => (f?.label === label ? null : f));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // An export failure stays in the panel with a Retry until it succeeds.
      if (exporting) setFailed({ label, message, retry: () => void run(label, fn, true) });
      toast({ title: `${label} failed`, description: message, variant: "destructive" });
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
    const op = cameraOp(scene);
    onEdit([op]);
    if (op.type === "add") onSelect(op.object.id, false);
  };
  const addWall = () => onEdit([ledWallOp(scene)]);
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
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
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
    }, true);
  const exportPlan = () => run("Plan PDF", async () => download(await filmPlanPdf(scene, active?.id), `${slug(scene)}-camera-plan.pdf`, "application/pdf"), true);
  const exportUsd = () => run("Cameras USD", () => download(camerasUsda(scene), `${slug(scene)}-cameras.usda`, "text/plain"), true);
  const moveShot = (id: string, by: -1 | 1) => {
    const from = shots.findIndex((s) => s.id === id),
      to = from + by;
    if (from < 0 || to < 0 || to >= shots.length) return;
    saveShots(arrayMove(shots, from, to));
  };
  // Shoot keys (#15), scoped to this panel. They avoid the Studio's keys
  // (c, q/w/e/r/m, o/i/v, 1-4, t, n, `) and never fire while typing.
  const keys = useRef({ active, cameras, disabled, shots: shots.length, setParams: (_p: Partial<CameraParams>) => {} });
  keys.current = {
    active,
    cameras,
    disabled,
    shots: shots.length,
    setParams: (patch) => active && onEdit([{ type: "set params", id: active.id, params: { ...(active.params as CameraParams), ...patch } }]),
  };
  useEffect(() => {
    const lens = (by: -1 | 1) => () => {
      const { active: cam, setParams } = keys.current;
      if (!cam) return;
      const f = (cam.params as CameraParams).focalLength;
      const next = by > 0 ? primeLenses.find((x) => x > f) : [...primeLenses].reverse().find((x) => x < f);
      if (next !== undefined) setParams({ focalLength: next });
    };
    const cycleAspect = () => {
      const { active: cam, setParams } = keys.current;
      if (!cam) return;
      const i = aspectRatios.indexOf((cam.params as CameraParams).aspect);
      setParams({ aspect: aspectRatios[(i + 1) % aspectRatios.length] });
    };
    const step = (by: -1 | 1) => () => {
      const { active: cam, cameras: list } = keys.current;
      if (!list.length) return;
      const i = cam ? list.findIndex((c) => c.id === cam.id) : by > 0 ? -1 : 0;
      onSelectRef.current(list[(i + by + list.length) % list.length].id, false);
    };
    const editable = () => !!keys.current.active && !keys.current.disabled;
    const off = [
      registerShortcut({ id: "film-lens-shorter", label: "Film: shorter prime lens", key: "[", run: lens(-1), enabled: editable }),
      registerShortcut({ id: "film-lens-longer", label: "Film: longer prime lens", key: "]", run: lens(1), enabled: editable }),
      registerShortcut({ id: "film-aspect", label: "Film: cycle aspect ratio", key: "shift+a", run: cycleAspect, enabled: editable }),
      registerShortcut({ id: "film-camera-previous", label: "Film: previous camera", key: "arrowleft", run: step(-1), enabled: () => keys.current.cameras.length > 0 }),
      registerShortcut({ id: "film-camera-next", label: "Film: next camera", key: "arrowright", run: step(1), enabled: () => keys.current.cameras.length > 0 }),
      registerShortcut({ id: "film-review", label: "Film: review two shots", key: "shift+y", run: () => setReviewing(true), enabled: () => keys.current.shots > 0 }),
    ];
    return () => off.forEach((fn) => fn());
  }, []);
  return (
    <div className="space-y-2 text-foreground" data-testid="film-shoot-panel">
      <div className="flex flex-wrap gap-1">
        {cameras.length > 0 && <Button size="sm" variant="outline" disabled={disabled} onClick={addCamera}>Add camera</Button>}
        <Button size="sm" variant="outline" disabled={disabled} onClick={addWall}>Add LED wall</Button>
        <Button size="sm" variant={looking ? "default" : "outline"} disabled={!active} onClick={() => setLooking((v) => !v)}>
          {looking ? "Leave camera view" : "Look through camera"}
        </Button>
        <Button size="sm" variant="outline" disabled={!shots.length} title={shots.length ? "Shift+Y" : "Add a shot first"} onClick={() => setReviewing(true)}>Review shots</Button>
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void exportShotList()}>Shot list PDF</Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!!busy}
          onClick={() => void exportPlan()}
        >
          Plan PDF
        </Button>
        <Button size="sm" variant="ghost" disabled={!!busy || !cameras.length} onClick={() => void exportUsd()}>
          Cameras USD
        </Button>
      </div>
      <ShotReview scene={scene} open={reviewing} onOpenChange={setReviewing} onEdit={onEdit} disabled={disabled || !!busy} />
      {busy && <p role="status" className="text-xs text-muted-foreground">{busy}…</p>}
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          {failed.label} failed: {failed.message}. Cameras, shots and the LED wall are unchanged.{" "}
          <Button size="sm" variant="outline" disabled={!!busy} onClick={failed.retry}>Retry</Button>
        </p>
      )}
      {drawing && (
        <p role="status" className="text-xs text-emerald-300">
          {drawing.start ? "Click the dolly's end point on the plan." : "Click the dolly's start point on the plan."}{" "}
          <Button size="sm" variant="ghost" onClick={() => setDrawing(null)}>Cancel</Button>
        </p>
      )}
      {!cameras.length ? (
        <div className="rounded-sm border border-dashed p-4 text-center space-y-2" data-testid="no-cameras">
          <p className="text-sm">No cameras</p>
          <p className="text-xs text-muted-foreground">Add a camera to see its view, frustum and shots.</p>
          <Button size="sm" disabled={disabled} onClick={addCamera}>Add camera</Button>
        </div>
      ) : (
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
          .filter((s) => pathOf(s))
          .map((s) => {
            const d = pathOf(s)!;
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
      )}
      {allCoverage.length > 0 && (
        <Section title="LED wall check">
          {allCoverage.map(({ camera, wall, result }) => (
            <p
              key={`${camera.id}-${wall.id}`}
              className={`${result.leavesWall ? "text-amber-500" : "text-emerald-400"}${active?.id === camera.id ? " font-semibold border-l-2 border-primary pl-1" : ""}`}
              aria-current={active?.id === camera.id || undefined}
              data-testid="led-coverage"
            >
              {camera.name} · {wall.name}: {Math.round(result.frame * 100)}% of the frame lands on the wall; {Math.round(result.wall * 100)}% of the wall is in view.
              {result.leavesWall ? " The frame leaves the wall: the edges will show the stage." : " The frame stays on the wall."}
            </p>
          ))}
          <p className="text-[11px] text-muted-foreground">Geometric estimates from the scene, not a calibration. The selected camera's seen region is shaded mint on the wall and in the plan. Set pieces in front of the wall are not counted as occluding it.</p>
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
        {shots.length > 1 && <p className="text-[11px] text-muted-foreground">Alt+↑ / Alt+↓ on a shot moves it earlier or later.</p>}
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={shots.map((s) => s.id)} strategy={verticalListSortingStrategy}>
            <ol className="space-y-1">
              {shots.map((s) => (
                <ShotRow
                  key={s.id}
                  shot={s}
                  camera={cameras.find((c) => c.id === s.cameraId)}
                  scene={scene}
                  path={pathOf(s)}
                  draft={draft?.shot === s.id ? draft : null}
                  orbit={draft?.shot === s.id ? tried : null}
                  report={draft?.shot === s.id && tried?.ok ? pathReport(scene, s.id, tried.dolly) : null}
                  onDraft={(next) => {
                    setDraft(next);
                    setDolly(next ? { shot: s.id, s: 0 } : null);
                  }}
                  onUndoOrbit={savedOrbit?.shot === s.id && JSON.stringify(s.dolly) === savedOrbit.after ? () => {
                    patchShot(s.id, { dolly: savedOrbit.before });
                    setSavedOrbit(null);
                    setDolly(null);
                  } : null}
                  onSaveDraft={() => {
                    if (!tried?.ok) return;
                    setSavedOrbit({ shot: s.id, before: s.dolly, after: JSON.stringify(tried.dolly) });
                    patchShot(s.id, { dolly: tried.dolly });
                    setDraft(null);
                  }}
                  current={active}
                  disabled={disabled || !!busy}
                  dolly={dolly?.shot === s.id ? dolly.s : null}
                  onDolly={(v) => setDolly(v === null ? null : { shot: s.id, s: v })}
                  onDrawDolly={() => setDrawing({ shot: s.id, start: null })}
                  onPatch={(patch) => patchShot(s.id, patch)}
                  onRemove={() => saveShots(shots.filter((x) => x.id !== s.id))}
                  onMove={(by) => moveShot(s.id, by)}
                  first={s.number === 1}
                  last={s.number === shots.length}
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
  scene,
  path,
  draft,
  orbit,
  report,
  onDraft,
  onSaveDraft,
  onUndoOrbit,
  current,
  disabled,
  dolly,
  onDolly,
  onDrawDolly,
  onPatch,
  onRemove,
  onCapture,
  onView,
  onMove,
  first,
  last,
}: {
  onMove: (by: -1 | 1) => void;
  first: boolean;
  last: boolean;
  shot: Shot;
  camera?: SceneObject;
  scene: Scene;
  path: Dolly | null;
  draft: OrbitDraft | null;
  orbit: OrbitResult | null;
  report: PathReport | null;
  onDraft: (draft: OrbitDraft | null) => void;
  onSaveDraft: () => void;
  onUndoOrbit: (() => void) | null;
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
      onKeyDown={(e) => {
        if (!e.altKey || disabled || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
        const target = e.target as HTMLElement;
        if (target.closest("input,select,textarea")) return;
        e.preventDefault();
        onMove(e.key === "ArrowUp" ? -1 : 1);
      }}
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
          <Button size="sm" variant="ghost" onClick={() => onMove(-1)} disabled={disabled || first} aria-label={`Move shot ${shot.number} earlier`} title="Alt+↑">↑</Button>
          <Button size="sm" variant="ghost" onClick={() => onMove(1)} disabled={disabled || last} aria-label={`Move shot ${shot.number} later`} title="Alt+↓">↓</Button>
          <Button size="sm" variant="ghost" onClick={onRemove} disabled={disabled}>Remove</Button>
        </div>
        <ContinuityFields shot={shot} camera={camera} objects={scene.objects} disabled={disabled} onPatch={onPatch} />
        {camera && <PathPreview scene={scene} shotId={shot.id} number={shot.number} draft={draft} orbit={orbit} report={report} disabled={disabled} onDraft={onDraft} onSave={onSaveDraft} onUndo={onUndoOrbit} />}
        {path && (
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

type Continuity = NonNullable<Shot["continuity"]>;

function ContinuityFields({ shot, camera, objects, disabled, onPatch }: {
  shot: Shot; camera?: SceneObject; objects: SceneObject[]; disabled: boolean; onPatch: (patch: Partial<Shot>) => void;
}) {
  const [open, setOpen] = useState(false);
  const data: Continuity = shot.continuity ?? { marks: [], ledWallId: null, range: null, focusOverride_m: null, framingNotes: "" };
  const update = (patch: Partial<Continuity>) => onPatch({ continuity: { ...data, ...patch } });
  const selectedWall = objects.find(o => o.kind === "led_wall" && o.id === data.ledWallId);
  const coverage = open && camera && selectedWall ? ledWallCentreColumns(camera, {
    ...(camera.params as CameraParams), focalLength: shot.lens,
  }, selectedWall, selectedWall.params as LedWallParams) : null;
  const marks = objects.filter(o => o.visible && o.kind !== "led_wall" && o.kind !== "camera");
  const cap = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)));
  const field = "mt-1 w-full min-h-9 border rounded-sm bg-background p-1";
  return (
    <details className="text-xs" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="min-h-9 cursor-pointer py-2">Continuity</summary>
      {open && <div className="space-y-2">
        {(["performer", "prop", "eyeline"] as const).map(role => {
          const current = data.marks.find(m => m.role === role)?.objectId ?? "";
          return <label key={role} className="block capitalize">{role} mark
            <select className={field} value={current} disabled={disabled} onChange={e => {
              const objectId = e.target.value;
              update({ marks: [...data.marks.filter(m => m.role !== role), ...(objectId ? [{ role, objectId }] : [])] });
            }}>
              <option value="">Choose a mark</option>
              {current && !marks.some(o => o.id === current) && <option value={current}>Missing mark</option>}
              {marks.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </label>;
        })}
        <label className="block">LED wall
          <select className={field} value={data.ledWallId ?? ""} disabled={disabled}
            onChange={e => update({ ledWallId: e.target.value || null })}>
            <option value="">Choose a wall</option>
            {data.ledWallId && !selectedWall && <option value={data.ledWallId}>Missing wall</option>}
            {objects.filter(o => o.kind === "led_wall").map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
        {coverage && <p>Centre line · {coverage.missed} of {coverage.count} columns miss the wall</p>}
        <label className="block">Framing notes
          <input className={field} defaultValue={data.framingNotes} maxLength={500} disabled={disabled}
            onBlur={e => { if (e.target.value !== data.framingNotes) update({ framingNotes: e.target.value }); }} />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <NumberField quantity="length" label="Shot focus (m)" value={data.focusOverride_m ?? Number(camera?.params.focusDistance ?? 1)}
            min={0.001} max={10000} step={0.1} disabled={disabled} onCommit={focusOverride_m => update({ focusOverride_m })} />
          {data.focusOverride_m !== null &&
            <Button size="sm" variant="ghost" disabled={disabled} onClick={() => update({ focusOverride_m: null })}>Use camera focus</Button>}
        </div>
        {!data.range ? <Button size="sm" variant="ghost" disabled={disabled}
          onClick={() => update({ range: { firstFrame: 0, frameCount: 1, rate: { num: 24, den: 1 } } })}>Add frame range</Button>
          : <fieldset className="grid grid-cols-2 gap-2">
            <legend>Frame range</legend>
            <NumberField label="First frame" value={data.range.firstFrame} min={0} step={1} disabled={disabled}
              onCommit={value => update({ range: { ...data.range!, firstFrame: cap(value, 0, 1_000_000_000) } })} />
            <NumberField label="Frame count" value={data.range.frameCount} min={1} step={1} disabled={disabled}
              onCommit={value => update({ range: { ...data.range!, frameCount: cap(value, 1, 1_000_000) } })} />
            <NumberField label="Rate numerator" value={data.range.rate.num} min={1} step={1} disabled={disabled}
              onCommit={value => update({ range: { ...data.range!, rate: { ...data.range!.rate, num: cap(value, 1, 100_000) } } })} />
            <NumberField label="Rate denominator" value={data.range.rate.den} min={1} step={1} disabled={disabled}
              onCommit={value => update({ range: { ...data.range!, rate: { ...data.range!.rate, den: cap(value, 1, 100_000) } } })} />
          </fieldset>}
      </div>}
    </details>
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

/** Radius, height and arc of a curved LED wall; its box and curvature centre follow (#15). */
export function LedWallInspector({ object, onEdit, disabled }: InspectorSectionProps) {
  const p = object.params as LedWallParams;
  const set = (patch: Partial<LedWallParams>) => {
    const next = { ...p, ...patch };
    const centre = ledWallCentre(object, p);
    const e = ledWallExtent(next);
    const yaw = (object.rotation.y * Math.PI) / 180;
    const dz = (e.zMin + e.zMax) / 2;
    onEdit([
      { type: "set params", id: object.id, params: next },
      { type: "resize", id: object.id, size: { width: e.width, depth: e.depth, height: e.height } },
      // Keep the centre of curvature where it was: the box centre sits dz along the wall's local Z.
      { type: "move", id: object.id, position: { x: centre.x + dz * Math.sin(yaw), y: centre.y + e.height / 2, z: centre.z + dz * Math.cos(yaw) } },
    ]);
  };
  return (
    <div className="space-y-2 border-t pt-2" data-testid="led-wall-inspector">
      <p className="text-[11px] uppercase tracking-wider">LED wall</p>
      <div className="grid grid-cols-3 gap-2">
        <NumberField quantity="length" label="Radius (m)" value={p.radius} min={0.5} max={100} disabled={disabled} onCommit={(v) => set({ radius: v })} />
        <NumberField quantity="length" label="Height (m)" value={p.height} min={0.5} max={50} disabled={disabled} onCommit={(v) => set({ height: v })} />
        <NumberField label="Arc (°)" value={p.arc} step={5} min={5} max={360} disabled={disabled} onCommit={(v) => set({ arc: v })} />
      </div>
    </div>
  );
}
