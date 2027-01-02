// A small store that lets lens panels drive the Studio viewport without the
// viewport knowing about lenses: a camera view (shot camera, seat, walk mode),
// overlay objects, a translation snap, a sun light and a frame capture.
// The viewport reads it every frame; panels clear what they set on unmount.
import { useSyncExternalStore } from "react";
import type * as THREE from "three";
import type { GeometryMeasurement } from "@/lib/geometry-measure";
import type { ObjectCueState } from "@shared/playback/scene-state";

export interface Pose {
  position: { x: number; y: number; z: number };
  /** Scene rotation in degrees, applied X then Y then Z. */
  rotation: { x: number; y: number; z: number };
}
export interface ViewOverride extends Pose {
  /** Vertical field of view in degrees. */
  fov: number;
  /** Frame aspect ratio to draw with guides; omitted for no frame. */
  aspect?: number;
  label?: string;
  /** Go back to the camera from before this view when it ends (walking, #5). */
  restore?: boolean;
  /** With it the view opens over Plan and Front too. With a label as well, it has a button back to what was there. */
  leave?: () => void;
  /** What a panel had set before that view, and gets back after it. */
  before?: ViewOverride | null;
}
export interface SunLight {
  /** Unit vector towards the sun in scene coordinates. */
  direction: { x: number; y: number; z: number };
  /** Points of the day's sun path on a dome, for the arc. */
  arc: { x: number; y: number; z: number }[];
}
export interface ObjectStats {
  triangles: number;
  materials: number;
  textureBytes: number;
  drawCalls: number;
  measured: "browser";
  vertices?: number;
  geometryBytes?: number;
  /** Full active scene of this exact source file, separate from visible part roots. */
  asset?: GeometryMeasurement & {
    key: string;
    bytes: number;
    fetchMs: number;
    decodeMs: number;
    bounds: { min: number[]; max: number[] };
  };
}
type Overlay = (three: typeof THREE) => THREE.Object3D;
type ManagedOverlay = (
  three: typeof THREE,
  renderer: THREE.WebGLRenderer,
) => { object: THREE.Object3D; dispose: () => void };
const state = {
  view: null as ViewOverride | null,
  cues: null as ReadonlyMap<string, ObjectCueState> | null,
  overlays: new Map<string, Overlay>(),
  managedOverlays: new Map<string, ManagedOverlay>(),
  overlayVersion: 0,
  snap: null as number | null,
  sun: null as SunLight | null,
  stats: new Map<string, ObjectStats>(),
  version: 0,
};
type Orbit = Record<"position" | "target", { x: number; y: number; z: number }>;
let orbit: (() => Orbit) | null = null;
let capture: (() => string | null) | null = null;
const renderers = new Set<THREE.WebGLRenderer>();
const listeners = new Set<() => void>();
function publish() {
  state.version++;
  for (const fn of Array.from(listeners)) fn();
}
export const viewportBridge = {
  registerRenderer(renderer: THREE.WebGLRenderer) {
    renderers.add(renderer);
    return () => {
      renderers.delete(renderer);
    };
  },
  renderer: () => Array.from(renderers).at(-1),
  /** The 3D view on screen reports its orbit on request, so a view nobody has turned yet has one too. */
  registerOrbit(read: () => Orbit) {
    orbit = read;
    return () => {
      if (orbit === read) orbit = null;
    };
  },
  /** Null with no 3D view open, or while a panel holds the camera. */
  orbit: () => (state.view ? null : (orbit?.() ?? null)),
  get: () => state,
  version: () => state.version,
  setView(view: ViewOverride | null) {
    state.view = view;
    publish();
  },
  /** What cues do to the objects now (#1224). Read by the render loop only, so it is not a publish. Null puts the scene back. */
  setCues(cues: ReadonlyMap<string, ObjectCueState> | null) {
    state.cues = cues;
  },
  setOverlay(id: string, overlay: Overlay | null) {
    if (overlay) state.overlays.set(id, overlay);
    else state.overlays.delete(id);
    state.overlayVersion++;
    publish();
  },
  setManagedOverlay(id: string, make: ManagedOverlay | null) {
    if (make) state.managedOverlays.set(id, make);
    else state.managedOverlays.delete(id);
    state.overlayVersion++;
    publish();
  },
  setSnap(snap: number | null) {
    state.snap = snap;
    publish();
  },
  setSun(sun: SunLight | null) {
    state.sun = sun;
    state.overlayVersion++;
    publish();
  },
  /** Called by the viewport after models load; not a publish (render loop data). */
  setStats(stats: Map<string, ObjectStats>) {
    state.stats = stats;
    publish();
  },
  registerCapture(fn: (() => string | null) | null) {
    capture = fn;
  },
  /** PNG data URL of the current viewport frame, or null when no viewport is live. */
  capture: () => capture?.() ?? null,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
export function useViewportBridge() {
  useSyncExternalStore(viewportBridge.subscribe, viewportBridge.version);
  return viewportBridge.get();
}
