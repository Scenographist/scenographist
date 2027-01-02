// Sound in Studio (#1148): the sound panel, and what the viewport draws of sources, listener and coverage.
import { useRef, useSyncExternalStore, type ComponentProps } from "react";
import * as THREE from "three";
import type { Scene, SceneOp } from "@shared/scene";
import { floorMap } from "@shared/equipment/coverage";
import { SOUND_KEY, emptySoundLayout, placeEmitters, soundLayoutOf, type SoundLayout } from "@shared/sound/layout";
import type { ViewportExtras } from "@/components/studio/viewport";
import { livePose } from "@/lib/live-pose";
import { SoundLibrary, referenceOf, useProjectSounds } from "./sound-library";
import { onDemand } from "@/components/on-demand";
import type { SoundPanel as SoundPanelPart } from "./sound-panel";

const SoundPanel = onDemand<ComponentProps<typeof SoundPanelPart>>({ part: "The sound controls", load: async () => (await import("./sound-panel")).SoundPanel });

export interface SoundView { sources: boolean; coverage: boolean }
export const COVERAGE_LABEL = "Geometric only, not acoustic prediction";
const CLEAR = 0xfbbf24, TWICE = 0xf97316, SHADED = 0x64748b;

/** Sources, listener and floor map; undefined when there is nothing to draw. */
const made = new WeakMap<Scene, Map<string, ViewportExtras | undefined>>();
export function soundExtras(scene: Scene, view: SoundView): ViewportExtras | undefined {
  const known = made.get(scene) ?? new Map<string, ViewportExtras | undefined>(), key = `${view.sources} ${view.coverage}`;
  made.set(scene, known);
  if (!known.has(key)) known.set(key, buildExtras(scene, view));
  return known.get(key);
}
function buildExtras(scene: Scene, view: SoundView): ViewportExtras | undefined {
  const layout = view.sources ? soundLayoutOf(scene) : null, emitters = layout?.state === "present" ? layout.layout.emitters : [];
  const placed = layout?.state === "present" ? placeEmitters(layout.layout, scene.objects).filter((p) => p.state === "placed") : [];
  const map = view.coverage ? floorMap(scene) : null;
  if (!placed.length && !map?.cells.length) return undefined;
  return ({ world, camera }) => {
    const group = new THREE.Group();
    group.name = "sound";
    const muted = new Set(emitters.filter((e) => e.muted).map((e) => e.id));
    for (const p of placed) {
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), new THREE.MeshBasicMaterial({ color: muted.has(p.emitterId) ? SHADED : 0x38bdf8 }));
      ball.position.set(p.position.x, p.position.y, p.position.z);
      ball.userData.emitterId = p.emitterId;
      group.add(ball);
    }
    if (map) for (const [color, wanted] of [[CLEAR, (c: number) => c === 1], [TWICE, (c: number) => c > 1], [SHADED, (c: number) => c === 0]] as const) {
      const cells = map.cells.filter((c) => wanted(c.clear));
      if (!cells.length) continue;
      const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(map.cell.width * 0.94, map.cell.depth * 0.94).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, depthWrite: false }), cells.length);
      cells.forEach((c, i) => mesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(c.x, 0.006, c.z)));
      group.add(mesh);
    }
    world.add(group);
    // In the 3D view the listener is the camera itself, so only Plan has something to show.
    if (!placed.length || !(camera instanceof THREE.OrthographicCamera)) return;
    const listener = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.6, 3).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    listener.name = "listener";
    group.add(listener);
    const follow = () => {
      const pose = livePose.get();
      listener.visible = !!pose;
      if (!pose) return;
      listener.position.set(pose.position.x, pose.position.y, pose.position.z);
      listener.rotation.y = Math.atan2(pose.position.x - pose.target.x, pose.position.z - pose.target.z);
    };
    follow();
    return livePose.subscribe(follow);
  };
}
/** Both of two additions. The same two give the same function, so a redraw of Studio does not rebuild the viewport. */
const joined = new WeakMap<ViewportExtras, WeakMap<ViewportExtras, ViewportExtras>>();
export function joinExtras(a: ViewportExtras | undefined, b: ViewportExtras | undefined): ViewportExtras | undefined {
  if (!a || !b) return a ?? b;
  const others = joined.get(a) ?? new WeakMap<ViewportExtras, ViewportExtras>();
  joined.set(a, others);
  let both = others.get(b);
  if (!both) others.set(b, (both = (context) => { const endA = a(context), endB = b(context); return () => { endA?.(); endB?.(); }; }));
  return both;
}

const percent = (v: number) => `${Math.round(v * 100)}%`;
const useLivePose = () => useSyncExternalStore(livePose.subscribe, livePose.get);
/** Mounted only while the section is open, so camera moves do not redraw anything else. */
function OpenPanel({ scene, onEdit }: { scene: Scene; onEdit: (ops: SceneOp[]) => void }) {
  const top = useRef<HTMLDivElement>(null), pose = useLivePose(), sound = soundLayoutOf(scene), layout = sound.state === "present" ? sound.layout : emptySoundLayout();
  const at = (v?: { x: number; y: number; z: number }): [number, number, number] => (v ? [v.x, v.y, v.z] : [0, 1.6, 0]);
  const sounds = useProjectSounds(scene.projectId, layout), save = (next: SoundLayout) => onEdit([{ type: "set scene setting", key: SOUND_KEY, value: next }]);
  const recordings = sounds.stems?.filter((s) => s.state === "released" && s.available).map((s) => ({ name: s.version > 1 ? `${s.name}, version ${s.version}` : s.name, stem: referenceOf(s) }));
  if (sound.state === "invalid") return <p role="alert">The saved sound cannot be read, so it is not shown or changed.</p>;
  return <div ref={top} tabIndex={-1} role="group" aria-label="Sound of this scene" className="space-y-2">
    {!layout.emitters.length && <p>This scene has no sound source yet. Place one of the project's sounds below.</p>}
    {sounds.loading && layout.emitters.length > 0 && <p role="status">Loading the scene's sounds…</p>}
    {sounds.failed && <p role="alert">Some of the scene's sounds could not be loaded. <button type="button" onClick={() => { top.current?.focus(); sounds.retry(); }}>Try again</button></p>}
    <SoundPanel layout={layout} objects={scene.objects} stemFor={sounds.stemFor} confirm={sounds.confirm} recordings={recordings} onChange={save} onRemove={(id) => save({ ...layout, emitters: layout.emitters.filter((e) => e.id !== id) })}
      camera={{ position: at(pose?.position), target: pose ? at(pose.target) : [0, 1.6, -1] }} />
    <SoundLibrary projectId={scene.projectId} layout={layout} sounds={sounds} onAdd={(source) => save({ ...layout, emitters: [...layout.emitters, source] })} />
  </div>;
}
export function StudioSound({ scene, view, onView, open, onOpen, onEdit }: { scene: Scene; view: SoundView; onView: (v: SoundView) => void; open: boolean; onOpen: (open: boolean) => void; onEdit: (ops: SceneOp[]) => void }) {
  const map = open && view.coverage ? floorMap(scene) : null;
  return (
    <details className="text-xs" data-testid="studio-sound" open={open} onToggle={(e) => onOpen(e.currentTarget.open)}>
      {/* React answers `toggle` late: a quick second click closed the row, and the answer to the first opened it again. */}
      <summary className="min-h-9 cursor-pointer py-2 uppercase tracking-wider text-foreground" onClick={(e) => { e.preventDefault(); onOpen(!open); }}>Sound</summary>
      {open && <div className="space-y-2 [&_button]:min-h-9 [&_button]:border [&_button]:px-2 [&_input[type=number]]:ml-1 [&_input[type=number]]:w-20 [&_input[type=number]]:border [&_input[type=number]]:bg-background [&_input[type=number]]:p-1">
        <label className="flex min-h-9 items-center gap-2"><input type="checkbox" checked={view.sources} onChange={(e) => onView({ ...view, sources: e.target.checked })} />Show sound sources, and the listener in Plan</label>
        <label className="flex min-h-9 items-center gap-2"><input type="checkbox" checked={view.coverage} onChange={(e) => onView({ ...view, coverage: e.target.checked })} />Show loudspeaker coverage on the floor</label>
        {map && <div role="status" data-testid="coverage-legend">
          <p className="text-foreground">{COVERAGE_LABEL}</p>
          {map.speakers === 0 ? <p>No visible loudspeaker has a pattern yet.</p>
            : <p>Of the floor, {percent(map.reached)} is in the pattern of a loudspeaker with nothing in between (yellow), {percent(map.twice)} of two or more (orange). {percent(map.shaded)} is behind something (grey).</p>}
        </div>}
        <OpenPanel scene={scene} onEdit={onEdit} />
      </div>}
    </details>
  );
}
