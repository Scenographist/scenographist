import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import type { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneModel } from "three/addons/utils/SkeletonUtils.js";
import { restingHeight } from "@shared/resize";
import { partOwner, objectParts, partVisible } from "@shared/part-tree";
import { retainPart, hideAssignedParts } from "./part-mesh";
import { createModelCache, disposeObject } from "./model-cache";
import { createStudioGLTFLoader } from "./gltf-loader";
import { measureGeometry } from '@/lib/geometry-measure';
import {
  combinedBox,
  distance,
  type Scene,
  type SceneObject,
  type SceneOp,
} from "@shared/scene";
import { surfaceMaterial } from "@shared/materials";
import { geometryOf } from "./field-notes";
import { measureEnds, snapPick, type Measured, type MeasuredEnd } from "./measure-model";
import { freePlaces, nameAndSize, overlaps, shortName, type CanvasName, type Rect } from "./canvas-names";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { blockoutSettings } from "@shared/scene";
import { planEdges, snapCoordinate } from "@shared/blockout-geometry";
import { objectRenderers, sceneOverlays } from "./renderers";
import { lightCatcher, stageLights } from "@/components/lens/fixture-light";
import { lightLevels } from "@/lib/light-levels";
import { nativeCompositionMeshes } from "./native-starters";
import { layoutFor, mountWorld } from "./world-renderer";
import type { WorldLayout } from "@shared/world";
import "./primitives";
import { WorldGeneratingStatus } from "./world-status";
import { modelLoaded, stillWanted, useModelFailureNotice, withFailure, withoutFailure, type ModelFailure } from "./model-failures";
import { OutlinePlan } from "./outline-plan";
import { MAX_PLAN_ZOOM, MIN_PLAN_ZOOM, PlanZoomControls, fitZoom, planViews, usePlanZoom, zoomStep } from "./plan-zoom";
import { StatusLabel } from "@/components/ui/status-label";
import { Button } from "@/components/ui/button";
import { canonicalRotation, rotationAngle } from "@/lib/rotation";
import type { XrStage } from "@/lib/xr-present";
import { cueStage } from "./cue-stage";
import {
  useViewportBridge,
  viewportBridge,
  type ObjectStats,
  type ViewOverride,
} from "./viewport-bridge";
export type ViewportTool = "select" | "move" | "rotate" | "scale" | "measure";
export { objectRenderers };
export interface PlanDraw {
  kind: string;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}
/** Extra scene content a mode adds (progress rings, ghosts, tints, splats). */
export type ViewportExtras = (context: {
  world: THREE.Scene;
  roots: Map<string, THREE.Object3D>;
  camera: THREE.Camera;
  renderer: THREE.WebGLRenderer;
  orbit: OrbitControls;
}) => void | (() => void);
type Vec3 = { x: number; y: number; z: number };
export interface CameraPose {
  position: Vec3;
  target: Vec3;
  /** Vertical field of view in degrees; the default 45 when absent. */
  fov?: number | null;
}
/**
 * An overlay label drawn at a point in the scene (#19). With objectId the
 * position is in that object's local space (metres, before rotation about its
 * centre); without, it is a world position.
 */
export interface ViewportMarker {
  id: string;
  label: string;
  kind: "pin" | "presence";
  position: Vec3;
  objectId?: string | null;
  muted?: boolean;
  /** Review pins: mint = open, dashed amber = out of date, grey = resolved. */
  tone?: "open" | "out-of-date" | "resolved";
  onClick?: () => void;
}
interface Props {
  scene: Scene;
  /** #19 read-only surface picking (review pins): object id and local point. */
  onPick?: (hit: { objectId: string; local: Vec3; world: Vec3 }) => void;
  /** #19 controlled camera: a new `key` flies the orbit camera there. */
  goTo?: CameraPose & { key: string };
  /** #19 throttled camera pose reports (presence). */
  onCamera?: (pose: CameraPose) => void;
  markers?: ViewportMarker[];
  /** #23 part view: render only this object and its parts. */
  isolatedId?: string | null;
  /** Only these are drawn, on this screen alone: the scene's own hide and show are saved edits. Part view comes first. */
  focusIds?: string[];
  /** #23: highlight this object or part. */
  hoveredId?: string | null;
  /** #23: 0 to 1, moves an isolated object's parts away from its centre. */
  explode?: number;
  /** #23: double-click on an object (isolates it in Studio). */
  onDoubleSelect?: (id: string) => void;
  /** Force the world layer's point budget (#12), e.g. "phone" on a review phone layout. */
  worldLayout?: WorldLayout;
  assetUrl: (key: string) => string;
  readOnly?: boolean;
  selected?: string[];
  tool?: ViewportTool;
  onSelect?: (id: string, extend: boolean) => void;
  /** Selects the object named by the "model not loaded" notice; onSelect when
   * omitted. A view with neither (a take, a review) is apart from the open
   * scene and always shows its own notice. */
  onShowObject?: (id: string) => void;
  /** One side of a wipe: its notice stays on that side. */
  noticeSide?: "left" | "right";
  onEdit?: (ops: SceneOp[]) => void;
  disabled?: boolean;
  /** "plan" is a top-down orthographic view with plan overlays (#7). "front" is the same from the front, only to
   * look and select: no overlays, no handles, and its camera is never reported as the 3D one. */
  view?: "perspective" | "plan" | "front";
  /** Blockout tool: dragging in plan draws this kind's footprint. */
  drawKind?: string | null;
  onDraw?: (draw: PlanDraw) => void;
  /** Opt-in preset polygon/route authoring on the existing ground plane. */
  onPlanPoint?: (point: {x:number;z:number}) => void;
  /** Zone selection fallback on empty Plan ground; object picking and tools win. */
  onPlanSelect?: (point: {x:number;z:number}) => void;
  /** Structure locked: no transform gizmos. */
  transformLocked?: boolean;
  extras?: ViewportExtras;
  /** Fixed camera pose, e.g. the contact-sheet camera (#10). */
  cameraPose?: { position: [number, number, number]; target: [number, number, number]; up?: [number, number, number]; fov?: number };
  /** A take preview has its own camera and does not publish to the Studio viewport bridge. */
  isolatedPreview?: boolean;
  /** A camera local to this viewport. Null keeps the normal orbit. */
  viewOverride?: ViewOverride | null;
  /** Called once after the first frame with the canvas, for thumbnails. */
  onReady?: (canvas: HTMLCanvasElement) => void;
  /** A loaded model's measured triangles and native box (#9). */
  onMeasured?: (
    objectId: string,
    asset: string,
    measured: {
      triangleCount: number;
      bbox: { width: number; depth: number; height: number };
    },
  ) => void;
  /** A model of this scene could not be loaded, and why. */
  onModelFailed?: (message: string) => void;
  /** Field (#156): what two picks measured, on which objects; null while a new one is begun. The owner draws it. */
  onDistanceMeasured?: (measured: Measured | null) => void;
  /** Another value drops a first pick that has no second yet. */
  measureRound?: number;
  /** The owner's line about measuring, in place of this view's own. */
  measureReadout?: string;
  /** The canvas has no picture: its own alert (no WebGL, or a lost context) shows instead. */
  onUnavailable?: (unavailable: boolean) => void;
  /** Where editing continues while the 3D view is lost (#137, #5 Guided). */
  contextLostHint?: string;
  /** #137: where focus goes after Restart 3D view (Guided: the selected row in
   * its object list). Returns false to fall back to the viewport itself. */
  restartFocus?: () => boolean;
  /** The lost or unavailable alert, or the note that 3D is back, is on the canvas: the page keeps its own notes off it (#5). */
  onNotice?: (showing: boolean) => void;
  /** Guided (#5): no fps/tris or caption lines, and readouts sit clear of the
   * selection bar along the bottom edge. "scale" (Field, #156) keeps only the
   * scale bar: its strip already names the selection and its size. */
  minimalReadouts?: boolean | "scale";
  /** Names written on the canvas (#5, #543), in the order they are given a place. Already in the lists beside it, so not read out twice. */
  names?: CanvasName[];
  /** One line over the scale bar, such as the rooms, routes and stops in plan. */
  caption?: string;
  /** Where the "3D paused" notice goes, clear of what the page draws over the
   * canvas, as inset classes (#137). */
  noticeInset?: string;
  /** #156: Plan opens at the zoom and centre it was left at, with its keys.
   * "controls" also draws the zoom buttons, readout and Fit on the canvas. */
  planZoom?: "keys" | "controls";
  /** Cap the backing buffer without changing the CSS layout or picking coordinates. */
  maxPixelRatio?: number;
  /** Filled with the drawn scene, for a headset session to draw it too (#384). */
  xrStage?: MutableRefObject<XrStage | null>;
}
/** The scale and the selection's sizes lie on the drawing in Front, so they have the ground the canvas names have. */
const ON_DRAWING = "w-fit bg-[#0b0f0e]/80 px-1";
export function Viewport({
  scene,
  assetUrl,
  readOnly = false,
  selected = [],
  tool = "select",
  onSelect,
  onShowObject = onSelect && ((id) => onSelect(id, false)),
  noticeSide,
  onEdit,
  disabled,
  view: opened = "perspective",
  drawKind = null,
  onDraw,
  onPlanPoint,
  onPlanSelect,
  transformLocked = false,
  extras,
  cameraPose,
  isolatedPreview = false,
  viewOverride,
  onReady,
  onMeasured,
  onModelFailed,
  onDistanceMeasured,
  measureRound = 0,
  measureReadout,
  onUnavailable,
  onPick,
  goTo,
  onCamera,
  markers,
  isolatedId = null,
  focusIds,
  hoveredId = null,
  explode = 0,
  onDoubleSelect,
  worldLayout,
  contextLostHint = "The outliner and inspector still edit the scene. Your scene is safe.",
  restartFocus,
  onNotice,
  minimalReadouts = false,
  names,
  caption,
  noticeInset,
  planZoom,
  maxPixelRatio = 2,
  xrStage,
}: Props) {
  useDisplayUnits();
  const bridge = useViewportBridge(), frame = viewOverride === undefined ? bridge.view : viewOverride;
  // A view that can be left is looked at in 3D, whatever the person has open. That comes back with it.
  const view = frame?.leave && !isolatedPreview && !cameraPose ? "perspective" : opened;
  // Another view was picked, or this one is gone: nobody is in the seat any more.
  useEffect(() => { if (!isolatedPreview && !cameraPose) return () => { const look = viewportBridge.get().view; if (look?.leave) viewportBridge.setView(look.before ?? null); }; }, [opened]);
  const host = useRef<HTMLDivElement>(null),
    overlay = useRef<HTMLDivElement>(null),
    dimensions = useRef<HTMLDivElement>(null),
    nameLayer = useRef<HTMLDivElement>(null),
    nameRef = useRef<CanvasName[] | undefined>(names),
    rendererRef = useRef<THREE.WebGLRenderer>(),
    modelCache = useRef<ReturnType<typeof createModelCache>>(),
    live = useRef<{
      camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
      orbit: OrbitControls;
    }>(),
    markerRef = useRef<ViewportMarker[]>([]),
    baseFov = useRef(45),
    latest = useRef({ onSelect, onEdit, assetUrl, onDraw, onPlanPoint, onPlanSelect, onReady, onMeasured, onDistanceMeasured, onPick, onCamera, onDoubleSelect, viewOverride }),
    cameraState = useRef<{ position: THREE.Vector3; target: THREE.Vector3 }>();
  latest.current = { onSelect, onEdit, assetUrl, onDraw, onPlanPoint, onPlanSelect, onReady, onMeasured, onDistanceMeasured, onPick, onCamera: opened === "front" || view !== opened ? undefined : onCamera, onDoubleSelect, viewOverride };
  markerRef.current = markers ?? [];
  nameRef.current = names;
  const [error, setError] = useState(""),
    [stats, setStats] = useState(""),
    [measurement, setMeasurement] = useState<number | null>(null),
    [assetErrors, setAssetErrors] = useState<ModelFailure[]>([]),
    [worldNotes, setWorldNotes] = useState<string[]>([]),
    [drawing, setDrawing] = useState<{
      width: number;
      depth: number;
      left: number;
      top: number;
      snap: string;
    } | null>(null),
    [metrePixels, setMetrePixels] = useState(0),
    // A lost WebGL context (GPU reset, memory pressure, a backgrounded tab on a
    // phone) leaves the outliner and inspector working; restoring it, by the
    // browser or by the user, rebuilds the renderer (#137).
    [contextLost, setContextLost] = useState(false),
    // #137: after a restore, say once what was kept (polite, dismissible).
    [restored, setRestored] = useState(false),
    [rendererGeneration, setRendererGeneration] = useState(0),
    // The camera survives a renderer rebuild after a context loss; only a new
    // scene or view starts from the default pose (#137).
    cameraKey = useRef(""),
    // Where Plan or Front was while a view that can be left lies over it.
    underneath = useRef<{ key: string; state: typeof cameraState.current }>();
  const plan = view === "plan", front = view === "front", flat = plan || front;
  // The first measure pick (#156). It outlives a rebuild of this view, but
  // not the geometry it was taken on: that would give a wrong distance.
  const measureStart = useRef<{ key: string; point: MeasuredEnd }>(), measureMark = useRef<THREE.Points>();
  const measured = tool === "measure";
  const measureKey = useMemo(() => (measured ? JSON.stringify([scene.id, view, geometryOf(scene)]) : ""), [measured, scene.id, view, scene.objects]);
  useEffect(() => { measureStart.current = undefined; if (measureMark.current) measureMark.current.visible = false; }, [measured, measureRound]);
  const showsFailures = useModelFailureNotice(assetErrors, isolatedPreview || !onShowObject);
  useEffect(() => { if (assetErrors.length) onModelFailed?.(assetErrors[0].message); }, [assetErrors, onModelFailed]);
  const unavailable = !!error || contextLost;
  useEffect(() => onUnavailable?.(unavailable), [unavailable, onUnavailable]);
  // Keep the WebGL context and parsed models across selection, tool and
  // document updates. Only changing scene/view tears down this viewport.
  const sceneContent = JSON.stringify([scene.bounds, scene.settings, scene.objects]);
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: !!onReady });
    } catch {
      setError("WebGL is unavailable. Use the outliner and numeric inspector to edit this scene.");
      return;
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, maxPixelRatio));
    renderer.shadowMap.enabled = true;
    const onContextLost = (event: Event) => {
      // preventDefault lets the browser offer a restore.
      event.preventDefault();
      setContextLost(true);
    };
    const onContextRestored = () => {
      setContextLost(false);
      setRestored(true);
      setRendererGeneration((generation) => generation + 1);
    };
    renderer.domElement.addEventListener("webglcontextlost", onContextLost);
    renderer.domElement.addEventListener("webglcontextrestored", onContextRestored);
    setContextLost(false);
    // A walk is looked round by dragging the 3D view, not the plan beside it.
    renderer.domElement.dataset.view = view;
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;
    const unregisterRenderer = isolatedPreview ? undefined : viewportBridge.registerRenderer(renderer);
    if (cameraKey.current !== `${scene.id}|${view}`) {
      const before = { key: cameraKey.current, state: cameraState.current };
      cameraKey.current = `${scene.id}|${view}`;
      cameraState.current = underneath.current?.key === cameraKey.current ? underneath.current.state : undefined;
      underneath.current = view === opened ? undefined : before;
      baseFov.current = 45;
    }
    const cache = createModelCache(createStudioGLTFLoader(renderer));
    modelCache.current = cache;
    return () => {
      // Our own teardown below forces a context loss; that is not a fault.
      renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
      renderer.domElement.removeEventListener("webglcontextrestored", onContextRestored);
      unregisterRenderer?.();
      rendererRef.current = undefined;
      modelCache.current = undefined;
      cache.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [scene.id, view, !!onReady, maxPixelRatio, rendererGeneration, isolatedPreview]);
  useEffect(() => {
    const container = host.current;
    const renderer = rendererRef.current;
    const models = modelCache.current;
    if (!container || !renderer || !models) return;
    // Dress candidate swaps must not accumulate every previously seen model.
    models.retain(new Set(scene.objects.flatMap((object) => object.asset ? [latest.current.assetUrl(object.asset)] : [])));
    let disposed = false,
      frame = 0;
    setError("");
    setWorldNotes([]);
    const world = new THREE.Scene();
    world.background = new THREE.Color(0x111615);
    const span = Math.max(scene.bounds.width, scene.bounds.depth) * 0.65;
    const camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = flat
      ? new THREE.OrthographicCamera(-span, span, span, -span, 0.1, 100000)
      : new THREE.PerspectiveCamera(45, 1, 0.01, 200000);
    const savedPose = cameraPose
      ? {
          position: new THREE.Vector3(...cameraPose.position),
          target: new THREE.Vector3(...cameraPose.target),
        }
      : (cameraState.current ??
        (goTo
          ? {
              position: new THREE.Vector3(goTo.position.x, goTo.position.y, goTo.position.z),
              target: new THREE.Vector3(goTo.target.x, goTo.target.y, goTo.target.z),
            }
          : undefined));
    if (plan) {
      // North-up plan: +x right, -z up the screen.
      camera.up.set(0, 0, -1);
      camera.position.set(
        savedPose?.target.x ?? 0,
        scene.bounds.height + 1000,
        savedPose?.target.z ?? 0,
      );
    } else if (front)
      // From the audience's side: +x right, +y up.
      camera.position.set(cameraState.current?.target.x ?? 0, cameraState.current?.target.y ?? scene.bounds.height / 2, scene.bounds.depth / 2 + 1000);
    else
      camera.position.copy(
        savedPose?.position ??
          new THREE.Vector3(
            scene.bounds.width,
            scene.bounds.height * 1.3,
            scene.bounds.depth,
          ),
      );
    if (!flat && cameraPose?.up) camera.up.set(...cameraPose.up);
    const orbit = new OrbitControls(camera, renderer.domElement);
    if (flat) {
      orbit.enableRotate = false;
      orbit.screenSpacePanning = true;
      if (front) orbit.target.set(camera.position.x, camera.position.y, 0);
      else orbit.target.set(camera.position.x, 0, camera.position.z);
      if (cameraState.current && (camera as THREE.OrthographicCamera).isOrthographicCamera)
        camera.zoom = (cameraState.current as { zoom?: number }).zoom ?? 1;
    } else
      orbit.target.copy(
        savedPose?.target ?? new THREE.Vector3(0, scene.bounds.height / 4, 0),
      );
    const kept = plan && planZoom && !cameraState.current ? planViews.get(scene.id) : undefined;
    if (kept) {
      camera.position.set(kept.x, camera.position.y, kept.z);
      orbit.target.set(kept.x, 0, kept.z);
      camera.zoom = kept.zoom;
    }
    if (front || (plan && planZoom)) {
      orbit.minZoom = MIN_PLAN_ZOOM;
      orbit.maxZoom = MAX_PLAN_ZOOM;
    }
    if (plan && planZoom) {
      orbit.addEventListener("change", () => planViews.set(scene.id, { zoom: camera.zoom, x: orbit.target.x, z: orbit.target.z }));
    }
    if (cameraPose) orbit.enabled = false;
    camera.updateProjectionMatrix();
    orbit.update();
    world.add(new THREE.HemisphereLight(0xffffff, 0x292d30, 2));
    const light = new THREE.DirectionalLight(0xffffff, 2);
    light.position.set(10, 20, 10);
    world.add(light);
    // Even sizes keep grid lines on whole metres; majors every 5 m.
    const gridSize =
      Math.ceil(
        Math.min(200, Math.max(scene.bounds.width, scene.bounds.depth) + 2) / 10,
      ) * 10;
    world.add(new THREE.GridHelper(gridSize, gridSize, 0x3a4440, 0x2b3430));
    const major = new THREE.GridHelper(gridSize, gridSize / 5, 0x77837e, 0x5d6964);
    major.position.y = 0.002;
    world.add(major);
    if (plan) addPlanOverlays(world, scene);
    const footprint = new THREE.Box3Helper(
      new THREE.Box3(
        new THREE.Vector3(-scene.bounds.width / 2, 0, -scene.bounds.depth / 2),
        new THREE.Vector3(
          scene.bounds.width / 2,
          scene.bounds.height,
          scene.bounds.depth / 2,
        ),
      ),
      0x35483f,
    );
    world.add(footprint);
    // Viewport-only scale helper, deliberately outside the saved scene graph.
    const human = new THREE.Group(),
      humanMaterial = new THREE.MeshStandardMaterial({ color: 0xb6bcb9 });
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.13, 1.4, 8),
      humanMaterial,
    );
    body.position.y = 0.7;
    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.175, 10, 10),
      humanMaterial,
    );
    head.position.y = 1.575;
    human.add(body, head);
    human.position.set(-scene.bounds.width / 2 - 1, 0, 0);
    if (!plan) world.add(human);
    const roots = new Map<string, THREE.Object3D>(),
      pickables: THREE.Object3D[] = [];
    live.current = { camera, orbit };
    const orbitPose = () => ({
      position: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
      target: { x: orbit.target.x, y: orbit.target.y, z: orbit.target.z },
    });
    const unregisterOrbit = flat || isolatedPreview ? undefined : viewportBridge.registerOrbit(orbitPose);
    let lastPose = 0;
    // This view's own: by its teardown the props are the next view's, and Plan's
    // camera, 1 km up, must not become the 3D one.
    const lastReport = latest.current.onCamera;
    orbit.addEventListener("change", () => {
      const now = performance.now();
      if (!latest.current.onCamera || now - lastPose < 250) return;
      lastPose = now;
      latest.current.onCamera(orbitPose());
    });
    const isolatedParent = isolatedId
      ? scene.objects.find((o) => o.id === isolatedId)
      : undefined;
    let colliderLoader: Promise<GLTFLoader> | undefined;
    const loader: Pick<GLTFLoader, "parseAsync"> = {
      async parseAsync(data, path) {
        colliderLoader ??= import("three/addons/loaders/GLTFLoader.js").then(({ GLTFLoader }) => new GLTFLoader());
        return (await colliderLoader).parseAsync(data, path);
      },
    };
    const abort = new AbortController();
    const worldDisposers: (() => void)[] = [];
    const only = isolatedId || !focusIds ? undefined : new Set(focusIds);
    const native = isolatedId || only ? undefined : nativeCompositionMeshes(scene);
    if (native) world.add(native);
    if (!isolatedId) sceneOverlays.forEach((draw) => { const overlay = draw(scene); if (overlay) world.add(overlay); });
    const ownedPartMaterials = new Set<THREE.Material>();
    const wantedAssets = new Map<string, string>();
    for (const object of scene.objects) {
      const part =
        object.kind === "part"
          ? (object.params as { hidden?: boolean; materialId?: string | null; meshRef?: number | string | null })
          : null;
      const partParent = part ? partOwner(scene.objects, object) : undefined;
      const partAsset = !object.asset && part?.meshRef !== null && part?.meshRef !== undefined ? partParent?.asset : null;
      // #23 part view: only the isolated object and its parts are drawn.
      if (
        isolatedId &&
        object.id !== isolatedId &&
        !(part && partParent?.id === isolatedId)
      )
        continue;
      if (only && !only.has(object.id) && !(part && partParent && only.has(partParent.id))) continue;
      if (part && !partVisible(scene.objects, object)) continue;
      // Referenced parts render as their own editable mesh roots in every view.
      // Manual/unmatched boxes are only shown while isolated.
      if (part && !isolatedId && !partAsset) continue;
      const root = new THREE.Group();
      root.userData.objectId = object.id;
      root.visible = object.visible;
      root.position.set(
        object.position.x,
        object.position.y,
        object.position.z,
      );
      root.rotation.set(
        ...([object.rotation.x, object.rotation.y, object.rotation.z].map((v) =>
          THREE.MathUtils.degToRad(v),
        ) as [number, number, number]),
        "ZYX",
      );
      if (part && isolatedParent && explode > 0)
        root.position.add(
          new THREE.Vector3(
            object.position.x - isolatedParent.position.x,
            object.position.y - isolatedParent.position.y,
            object.position.z - isolatedParent.position.z,
          ).multiplyScalar(explode),
        );
      const partMaterial = surfaceMaterial(scene, object);
      const shape = part
        ? new THREE.Mesh(
            new THREE.BoxGeometry(object.size.width, object.size.height, object.size.depth),
            new THREE.MeshStandardMaterial({
              color: partMaterial?.color ?? 0x8a918e,
              roughness: partMaterial?.roughness ?? 0.85,
              metalness: partMaterial?.metalness ?? 0,
            }),
          )
        : object.kind === "world"
          ? // A world is drawn by its splat (mountWorld), never as its footprint box.
            undefined
          : (objectRenderers.get(object.kind) ?? objectRenderers.get("box"))?.(object);
      // New layout shapes are owned here; provider templates remain in cache.
      if (partMaterial && !part) shape?.traverse(node=>{
        if (!(node as THREE.Mesh).isMesh) return;
        const material=(node as THREE.Mesh).material;
        for(const m of Array.isArray(material)?material:[material]) if(m instanceof THREE.MeshStandardMaterial) {
          m.color.set(partMaterial.color);m.roughness=partMaterial.roughness;m.metalness=partMaterial.metalness;
        }
      });
      if (object.id === hoveredId)
        shape?.traverse((node) => {
          const m = (node as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
          if (m?.emissive) m.emissive.setHex(0x4a3a10);
        });
      shape?.traverse((m) => {
        if (!(m as THREE.Mesh).isMesh) return;
        m.castShadow = true;
        m.receiveShadow = true;
      });
      if (shape) root.add(shape);
      world.add(root);
      roots.set(object.id, root);
      if (object.kind === "world") {
        // Splat layer (#12); not pickable, so it never covers the set.
        if (!flat)
          worldDisposers.push(
            mountWorld(root, object, {
              world,
              renderer,
              assetUrl: latest.current.assetUrl,
              loader,
              layout: worldLayout ?? layoutFor(container.clientWidth),
              signal: abort.signal,
              note: (message) => {
                if (!disposed) setWorldNotes((notes) => [...notes, message]);
              },
            }),
          );
        continue;
      }
      if (object.visible) pickables.push(root);
      const renderedAsset = object.asset ?? partAsset;
      if (renderedAsset) {
        wantedAssets.set(object.id, renderedAsset);
        models.load(latest.current.assetUrl(renderedAsset))
          .then((template) => {
            if (disposed) return;
            const gltf = { scene: cloneModel(template.scene) };
            gltf.scene.traverse((node) => { node.userData.cachedAsset = true; });
            if (partAsset) {
              retainPart(gltf.scene, part!.meshRef!);
              if (partMaterial) {
                const material = new THREE.MeshStandardMaterial({ color: partMaterial.color, roughness: partMaterial.roughness, metalness: partMaterial.metalness });
                ownedPartMaterials.add(material);
                gltf.scene.traverse((node) => { if ((node as THREE.Mesh).isMesh) (node as THREE.Mesh).material = material; });
              }
            } else {
              // Referenced meshes render through their own editable part roots.
              const references = objectParts(scene.objects, object.id).map((candidate) => (candidate.params as { meshRef?: number | string | null }).meshRef ?? null);
              hideAssignedParts(gltf.scene, references);
            }
            const box = new THREE.Box3().setFromObject(partAsset ? gltf.scene : template.scene),
              size = box.getSize(new THREE.Vector3()),
              centre = box.getCenter(new THREE.Vector3());
            if (Math.min(size.x, size.y, size.z) <= 0)
              throw new Error("Asset has an empty bounding box");
            gltf.scene.position.sub(centre);
            // Uniform scale to fit the box, centred, resting on its base (#9).
            const fit = new THREE.Group();
            fit.add(gltf.scene);
            const scale = Math.min(
              object.size.width / size.x,
              object.size.height / size.y,
              object.size.depth / size.z,
            );
            fit.scale.setScalar(scale);
            fit.position.y = -object.size.height / 2 + (size.y * scale) / 2;
            const source=measureGeometry(template.scene);
            if(!partAsset) root.userData.sourceMeasurement={...source,key:renderedAsset,...template.loadMeasurement,bounds:{min:box.min.toArray(),max:box.max.toArray()}};
            if (!partAsset) latest.current.onMeasured?.(object.id, renderedAsset, {
              triangleCount: source.triangles,
              bbox: { width: size.x, depth: size.z, height: size.y },
            });
            if (shape) {
              root.remove(shape);
              disposeObject(shape);
            }
            fit.traverse((m) => {
              m.castShadow = true;
              m.receiveShadow = true;
            });
            root.add(fit);
            setAssetErrors((errors) => withoutFailure(errors, object.id));
            modelLoaded(object.id, renderedAsset);
            publishStats();
          })
          .catch((e) => {
            if (!disposed && e.name !== "AbortError")
              setAssetErrors((errors) => withFailure(errors, { id: object.id, name: object.name, asset: renderedAsset, message: e.message }));
          });
      }
    }
    // A selection change or an edit rebuilds the view and tries again: the
    // notice stays put until the model loads or is replaced.
    setAssetErrors((errors) => stillWanted(errors, wantedAssets));
    // Per-object mesh statistics for the games lens budget (#17), measured
    // here from what is loaded; nothing is stored.
    const publishStats = () => {
      const stats = new Map<string, ObjectStats>();
      for (const [id, root] of Array.from(roots.entries())) {
        const measured=measureGeometry(root,true);
        let textureBytes = 0;
        const materials = new Set<THREE.Material>();
        const textures = new Set<THREE.Texture>();
        root.traverse((node) => {
          const mesh = node as THREE.Mesh;
          if (!mesh.isMesh) return;
          for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            if (materials.has(m)) continue;
            materials.add(m);
            for (const value of Object.values(m)) {
              if((value as THREE.Texture | null)?.isTexture) {
                if(textures.has(value as THREE.Texture))continue;
                textures.add(value as THREE.Texture);
              }
              const image = (value as THREE.Texture | null)?.isTexture
                ? ((value as THREE.Texture).image as { width?: number; height?: number } | null)
                : null;
              if (image?.width && image?.height) textureBytes += image.width * image.height * 4;
            }
          }
        });
        stats.set(id, { triangles:measured.triangles,vertices:measured.vertices,geometryBytes:measured.geometryBytes,asset:root.userData.sourceMeasurement, materials: materials.size, textureBytes, drawCalls:measured.drawCalls, measured: "browser" });
      }
      if (!isolatedPreview) viewportBridge.setStats(stats);
    };
    publishStats();
    const stage = stageLights(world, renderer.capabilities.maxTextures);
    if (stage.spots.length) world.add(lightCatcher(gridSize, gridSize));
    const chosen = scene.objects.filter((o) => selected.includes(o.id) && roots.get(o.id)?.visible);
    let selectionHelper: THREE.Box3Helper | undefined;
    const box = combinedBox(chosen);
    if (box) {
      const helper = new THREE.Box3Helper(
        new THREE.Box3(
          new THREE.Vector3(box.min.x, box.min.y, box.min.z),
          new THREE.Vector3(box.max.x, box.max.y, box.max.z),
        ),
        0x88e9bd,
      );
      selectionHelper = helper;
      world.add(helper);
    }
    let controls: TransformControls | undefined;
    let dragging = false,
      cancelled = false;
    // TransformControls ends a drag only on pointerup. A cancelled pointer
    // (an OS gesture, a palm, a lost capture) sends none, which left the drag
    // live: the object followed the hover and the next click committed it.
    // Put the object back and end the drag without an edit.
    const cancelDrag = () => {
      if (!controls?.dragging) return;
      controls.reset();
      cancelled = true;
      controls.pointerUp(null);
      cancelled = false;
      controls.disconnect();
      controls.connect(renderer.domElement);
    };
    if (
      !readOnly &&
      !disabled &&
      !transformLocked &&
      !front &&
      !drawKind &&
      chosen.length &&
      !chosen.some((o) => o.locked) &&
      ["select", "move", "rotate", "scale"].includes(tool)
    ) {
      const group = new THREE.Group();
      if (box)
        group.position.set(
          (box.min.x + box.max.x) / 2,
          (box.min.y + box.max.y) / 2,
          (box.min.z + box.max.z) / 2,
        );
      // Single-object scaling follows its local axes. Non-uniform world
      // scaling of a rotated object introduces shear that our scene transform
      // schema cannot represent. Multiple objects scale uniformly as a group.
      if (tool === "scale" && chosen.length === 1)
        group.rotation.copy(roots.get(chosen[0].id)!.rotation);
      world.add(group);
      world.updateMatrixWorld(true);
      for (const object of chosen) group.attach(roots.get(object.id)!);
      controls = new TransformControls(camera, renderer.domElement);
      controls.setMode(
        tool === "move" || tool === "select" ? "translate" : (tool as "rotate" | "scale"),
      );
      controls.setSpace(tool === "scale" ? "local" : "world");
      controls.addEventListener("objectChange", () => {
        if (tool !== "scale") return;
        if (chosen.length > 1) {
          const scale = [group.scale.x, group.scale.y, group.scale.z]
            .sort((a, b) => Math.abs(b - 1) - Math.abs(a - 1))[0];
          group.scale.setScalar(Math.max(0.001, scale));
        } else {
          group.scale.clampScalar(0.001, Infinity);
          // The base stays where it is, as in the panels (#5).
          const { size } = chosen[0];
          group.position.y = restingHeight(chosen[0], { width: size.width * group.scale.x, height: size.height * group.scale.y, depth: size.depth * group.scale.z });
        }
      });
      // Lens snapping (the games kit grid, #17) on top of free movement.
      if (tool === "move" && viewportBridge.get().snap)
        controls.setTranslationSnap(viewportBridge.get().snap);
      controls.attach(group);
      world.add(controls.getHelper());
      controls.addEventListener("dragging-changed", (event) => {
        dragging = Boolean(event.value);
        orbit.enabled = !dragging;
      });
      controls.addEventListener("mouseUp", () => {
        if (cancelled) return;
        group.updateMatrixWorld(true);
        const ops: SceneOp[] = [];
        for (const object of chosen) {
          const root = roots.get(object.id)!,
            position = new THREE.Vector3(),
            quaternion = new THREE.Quaternion(),
            scale = new THREE.Vector3();
          root.matrixWorld.decompose(position, quaternion, scale);
          if (tool === "move" || tool === "select")
            ops.push({
              type: "move",
              id: object.id,
              position: { x: position.x, y: position.y, z: position.z },
            });
          if (tool === "rotate") {
            const e = new THREE.Euler().setFromQuaternion(quaternion, "ZYX");
            ops.push(
              {
                type: "move",
                id: object.id,
                position: { x: position.x, y: position.y, z: position.z },
              },
              {
                type: "rotate",
                id: object.id,
                rotation: canonicalRotation(
                  {
                    x: THREE.MathUtils.radToDeg(e.x),
                    y: THREE.MathUtils.radToDeg(e.y),
                    z: THREE.MathUtils.radToDeg(e.z),
                  },
                  object.rotation,
                ),
              },
            );
          }
          if (tool === "scale")
            ops.push(
              {
                type: "move",
                id: object.id,
                position: { x: position.x, y: position.y, z: position.z },
              },
              {
                type: "resize",
                id: object.id,
                size: {
                  width: Math.abs(scale.x) * object.size.width,
                  height: Math.abs(scale.y) * object.size.height,
                  depth: Math.abs(scale.z) * object.size.depth,
                },
              },
            );
        }
        // A press and release on a handle without moving it changes nothing:
        // don't send it, or it becomes a revision and a History entry.
        const same = (a: object, b: object) =>
          Object.entries(a).every(([k, v]) => Math.abs(v - (b as Record<string, number>)[k]) < 1e-6);
        const changed = ops.filter((op) => {
          const object = chosen.find((o) => o.id === (op as { id: string }).id)!;
          if (op.type === "move") return !same(op.position, object.position);
          // Compare orientations: the same rotation can be written two ways.
          if (op.type === "rotate") return rotationAngle(op.rotation, object.rotation) > 1e-6;
          if (op.type === "resize") return !same(op.size, object.size);
          return true;
        });
        if (changed.length) latest.current.onEdit?.(changed);
      });
    }
    const ray = new THREE.Raycaster(),
      pointer = new THREE.Vector2();
    let down: { x: number; y: number } | undefined;
    if (measureStart.current?.key !== measureKey) measureStart.current = undefined;
    const begun = measureStart.current?.point;
    // Where Field's first pick landed, so a snap can be seen before the second.
    const firstMark = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]), new THREE.PointsMaterial({ color: 0xe9c97c, size: 9, sizeAttenuation: false, depthTest: false }));
    firstMark.renderOrder = 12;
    firstMark.visible = !!begun && !!latest.current.onDistanceMeasured;
    if (begun) firstMark.position.set(begun.x, begun.y, begun.z);
    measureMark.current = firstMark;
    world.add(firstMark);
    const ground = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        (-(e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      ray.setFromCamera(pointer, camera);
      return ray.ray.intersectPlane(
        new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
        new THREE.Vector3(),
      );
    };
    const edges = planEdges(scene.objects);
    const snapPoint = (p: THREE.Vector3) => {
      const x = snapCoordinate(p.x, edges.x),
        z = snapCoordinate(p.z, edges.z);
      return {
        x: x.value,
        z: z.value,
        snap: x.snap === "edge" || z.snap === "edge" ? "edge" : "grid",
      };
    };
    let start: { x: number; z: number; pointerId: number } | undefined;
    const preview = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 0.01, 1)),
      new THREE.LineBasicMaterial({ color: 0x88e9bd }),
    );
    const indicator = new THREE.Mesh(
      new THREE.RingGeometry(0.12, 0.2, 20).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xe9c97c, side: THREE.DoubleSide }),
    );
    preview.visible = indicator.visible = false;
    world.add(preview, indicator);
    const canDraw = plan && !!drawKind && !readOnly && !disabled;
    const canPlan = plan && !!onPlanPoint && !readOnly && !disabled;
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
      if (canPlan && e.button === 0) {orbit.enabled=false;return;}
      if (!canDraw || e.button !== 0) return;
      const p = ground(e);
      if (!p) return;
      start = { ...snapPoint(p), pointerId: e.pointerId };
      orbit.enabled = false;
    };
    const onMove = (e: PointerEvent) => {
      if (!canDraw) return;
      const p = ground(e);
      if (!p) return;
      const end = snapPoint(p);
      indicator.visible = true;
      indicator.position.set(end.x, 0.01, end.z);
      (indicator.material as THREE.MeshBasicMaterial).color.set(
        end.snap === "edge" ? 0xe9c97c : 0x88a39a,
      );
      if (!start) return;
      const width = Math.abs(end.x - start.x),
        depth = Math.abs(end.z - start.z);
      preview.visible = width > 0 && depth > 0;
      preview.scale.set(Math.max(width, 0.001), 1, Math.max(depth, 0.001));
      preview.position.set((start.x + end.x) / 2, 0.02, (start.z + end.z) / 2);
      const rect = renderer.domElement.getBoundingClientRect();
      setDrawing({
        width,
        depth,
        left: e.clientX - rect.left + 14,
        top: e.clientY - rect.top + 14,
        snap: end.snap,
      });
    };
    const onUp = (e: PointerEvent) => {
      if(canPlan) {
        orbit.enabled=!cameraPose;
        if(e.button===0&&down&&Math.hypot(e.clientX-down.x,e.clientY-down.y)<=4) {
          const p=ground(e);if(p){const end=snapPoint(p);latest.current.onPlanPoint?.({x:end.x,z:end.z});}
        }
        down=undefined;return;
      }
      // Only the release of the pointer that started the outline ends it.
      if (canDraw && start && e.pointerId === start.pointerId && e.button === 0) {
        const p = ground(e);
        const from = start;
        start = undefined;
        preview.visible = false;
        orbit.enabled = !cameraPose;
        setDrawing(null);
        if (!p) return;
        const end = snapPoint(p);
        if (drawKind === "figure" || (end.x !== from.x && end.z !== from.z))
          latest.current.onDraw?.({
            kind: drawKind!,
            x0: from.x,
            z0: from.z,
            x1: end.x,
            z1: end.z,
          });
        return;
      }
      if (
        (readOnly && !latest.current.onPick) ||
        dragging ||
        controls?.axis ||
        !down ||
        Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4
      )
        return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        (-(e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      ray.setFromCamera(pointer, camera);
      const hit = ray.intersectObjects(pickables, true)[0];
      if (tool === "measure") {
        const point =
          hit?.point ??
          ray.ray.intersectPlane(
            new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
            new THREE.Vector3(),
          );
        if (!point) return;
        const report = latest.current.onDistanceMeasured;
        let end: MeasuredEnd = { x: point.x, y: point.y, z: point.z };
        if (report) {
          let on: THREE.Object3D | null | undefined = hit?.object;
          while (on && !on.userData.objectId) on = on.parent;
          // A finger is wider than a mouse pointer.
          const pixel = camera instanceof THREE.OrthographicCamera ? (camera.top - camera.bottom) / camera.zoom / rect.height
            : (2 * camera.position.distanceTo(point) * Math.tan((camera.fov * Math.PI) / 360)) / rect.height;
          end = snapPick(scene, end, on?.userData.objectId, pixel * (e.pointerType === "touch" ? 24 : 12), plan);
        }
        const from = measureStart.current?.point;
        measureStart.current = from ? undefined : { key: measureKey, point: end };
        if (report) {
          firstMark.visible = !from;
          firstMark.position.set(end.x, end.y, end.z);
          report(from ? measureEnds(from, end, plan) : null);
        } else if (!from) {
          setMeasurement(null);
        } else {
          setMeasurement(distance(from, end));
          world.add(new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([from, end].map((p) => new THREE.Vector3(p.x, p.y, p.z))),
            new THREE.LineBasicMaterial({ color: 0xe9c97c }),
          ));
        }
        return;
      }
      let node: THREE.Object3D | undefined = hit?.object;
      while (node && !node.userData.objectId) node = node.parent ?? undefined;
      if (readOnly) {
        // #19 review pins: the object under the cursor and the point in its
        // local space, so the pin stays attached when the object moves.
        if (node && hit) {
          const root = roots.get(node.userData.objectId)!;
          root.updateMatrixWorld(true);
          const local = root.worldToLocal(hit.point.clone());
          latest.current.onPick?.({
            objectId: node.userData.objectId,
            local: { x: local.x, y: local.y, z: local.z },
            world: { x: hit.point.x, y: hit.point.y, z: hit.point.z },
          });
        }
        return;
      }
      if (node) latest.current.onSelect?.(node.userData.objectId, e.shiftKey);
      else if (plan && tool === 'select' && !disabled) {
        const p = ground(e);
        if (p) latest.current.onPlanSelect?.({ x: p.x, z: p.z });
      }
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    // A cancelled pointer (a touch the browser took for a gesture, a lost
    // capture) sends no pointerup. Drop an unfinished plan outline with it, so
    // a later release cannot complete it, and give navigation back.
    const onCancel = (e: PointerEvent) => {
      cancelDrag();
      if (start && e.pointerId !== start.pointerId) return;
      if (!start && !(canPlan && down)) return;
      start = undefined;
      down = undefined;
      preview.visible = false;
      orbit.enabled = !cameraPose;
      setDrawing(null);
      // OrbitControls ends a pointer on pointercancel. A lost capture does not,
      // and the pointer it still tracks makes the next pan or orbit press ignored.
      if (e.type === "lostpointercapture") {
        orbit.disconnect();
        orbit.connect(renderer.domElement);
      }
    };
    renderer.domElement.addEventListener("pointercancel", onCancel);
    renderer.domElement.addEventListener("lostpointercapture", onCancel);
    const onDouble = (e: MouseEvent) => {
      if(canPlan)return;
      if (!latest.current.onDoubleSelect) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        (-(e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      ray.setFromCamera(pointer, camera);
      let node: THREE.Object3D | undefined = ray.intersectObjects(pickables, true)[0]?.object;
      while (node && !node.userData.objectId) node = node.parent ?? undefined;
      if (node) latest.current.onDoubleSelect(node.userData.objectId);
    };
    renderer.domElement.addEventListener("dblclick", onDouble);
    renderer.domElement.addEventListener("pointermove", onMove);
    const resize = () => {
      const width = container.clientWidth,
        // Drawn at the height it shows, or a low view loses its middle; 200 only while it has none.
        height = container.clientHeight || 200;
      renderer.setSize(width, height);
      if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
        const ortho = camera as THREE.OrthographicCamera,
          aspect = width / height,
          // The front fills the view it has, whichever way that is longer, with the scale figure beside it.
          half = front ? Math.max(scene.bounds.height * 0.65, (scene.bounds.width / 2 + 1.5) / aspect) : span;
        ortho.left = -half * aspect;
        ortho.right = half * aspect;
        ortho.top = half;
        ortho.bottom = -half;
      } else (camera as THREE.PerspectiveCamera).aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const cleanupExtras = extras?.({ world, roots, camera, renderer, orbit });
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    // The canvas can't be resized in VR; catch up with the window on the way out.
    renderer.xr.addEventListener("sessionend", resize);
    resize();
    const started = performance.now();
    let last = started,
      frames = 0;
    // Lens overlays, view override and sun from the bridge.
    const overlayGroup = new THREE.Group();
    world.add(overlayGroup);
    const sun = new THREE.DirectionalLight(0xfff4e0, 3);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const extent = Math.max(scene.bounds.width, scene.bounds.depth);
    Object.assign(sun.shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent, near: 0.5, far: extent * 6 });
    world.add(sun, sun.target);
    let seenVersion = -1;
    const overlayDisposers=new Map<THREE.Object3D,()=>void>();
    const clearOverlays=()=>{
      for(const child of overlayGroup.children.slice()) {
        overlayGroup.remove(child);
        const release=overlayDisposers.get(child);
        if(release)release();else disposeObject(child);
      }
      overlayDisposers.clear();
    };
    const syncBridge = () => {
      if (isolatedPreview) return;
      const b = viewportBridge.get();
      if (b.overlayVersion === seenVersion) return;
      seenVersion = b.overlayVersion;
      clearOverlays();
      for (const make of cameraPose ? [] : Array.from(b.overlays.values())) overlayGroup.add(make(THREE));
      for(const make of cameraPose ? [] : Array.from(b.managedOverlays.values())) {
        const mounted=make(THREE,renderer);
        overlayGroup.add(mounted.object);overlayDisposers.set(mounted.object,mounted.dispose);
      }
      sun.visible = !!b.sun;
      light.visible = !b.sun;
      if (b.sun) {
        const d = b.sun.direction;
        sun.position.set(d.x * extent * 2, d.y * extent * 2, d.z * extent * 2);
        sun.intensity = d.y > 0 ? 3 : 0;
        const arc = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(b.sun.arc.map((p) => new THREE.Vector3(p.x * extent, p.y * extent, p.z * extent))),
          new THREE.LineBasicMaterial({ color: 0xe9c97c }),
        );
        const marker = new THREE.Mesh(new THREE.SphereGeometry(extent * 0.03), new THREE.MeshBasicMaterial({ color: 0xffd27a }));
        marker.position.set(d.x * extent, d.y * extent, d.z * extent);
        overlayGroup.add(arc, marker);
      }
    };
    if (!isolatedPreview) viewportBridge.registerCapture(() => {
      renderer.render(world, camera);
      return renderer.domElement.toDataURL("image/png");
    });
    if (xrStage) xrStage.current = { renderer, world };
    const showCues = cueStage(roots, scene.objects);
    // Where the camera was before a view that gives it back.
    let before: { position: THREE.Vector3; quaternion: THREE.Quaternion } | null = null;
    const render = () => {
      if (disposed) return;
      frame = requestAnimationFrame(render);
      // The headset's own frames draw the scene while someone is in VR.
      if (renderer.xr.isPresenting) return;
      if (!isolatedPreview) syncBridge();
      // A picture from its own camera (take thumbnails, Compare) is of the take, not of what Studio is showing.
      const view = isolatedPreview || cameraPose ? null : activeView();
      showCues(isolatedPreview || cameraPose || isolatedId || plan ? null : viewportBridge.get().cues);
      // Lens view overrides are perspective shots. The plan camera stays orthographic.
      if (view && camera instanceof THREE.PerspectiveCamera) {
        if (view.restore) before ??= { position: camera.position.clone(), quaternion: camera.quaternion.clone() };
        orbit.enabled = false;
        camera.position.set(view.position.x, view.position.y, view.position.z);
        camera.rotation.set(
          THREE.MathUtils.degToRad(view.rotation.x),
          THREE.MathUtils.degToRad(view.rotation.y),
          THREE.MathUtils.degToRad(view.rotation.z),
          "ZYX",
        );
        if (camera.fov !== view.fov) {
          camera.fov = view.fov;
          camera.updateProjectionMatrix();
        }
      } else {
        if (before) {
          camera.position.copy(before.position);
          camera.quaternion.copy(before.quaternion);
          before = null;
        }
        if (!dragging) orbit.enabled = !cameraPose;
        const fov = cameraPose?.fov ?? baseFov.current;
        if (camera instanceof THREE.PerspectiveCamera && camera.fov !== fov) {
          camera.fov = fov;
          camera.updateProjectionMatrix();
        }
        orbit.update();
      }
      if (selectionHelper && controls?.object) {
        // Measure the assigned boxes, including generated meshes that fit
        // inside them. The visible mesh alone can be smaller than its box.
        controls.object.updateMatrixWorld(true);
        selectionHelper.box.makeEmpty();
        for (const object of chosen) {
          const half = new THREE.Vector3(object.size.width, object.size.height, object.size.depth).multiplyScalar(0.5);
          selectionHelper.box.union(new THREE.Box3(half.clone().negate(), half).applyMatrix4(roots.get(object.id)!.matrixWorld));
        }
      }
      // A picture of a take shows its saved levels, never the cue being rehearsed.
      stage.update(camera.position, isolatedPreview || cameraPose ? null : lightLevels.get(), performance.now());
      const casting = String(stage.spots.filter((s) => s.castShadow).length), box = container.parentElement;
      if (box && box.dataset.shadowLights !== casting) box.dataset.shadowLights = casting;
      renderer.render(world, camera);
      placeMarkers();
      placeDimensions();
      placeNames();
      if (frames === 0 && last === started) latest.current.onReady?.(renderer.domElement);
      frames++;
      const now = performance.now();
      if (now - last > 750) {
        const angle = (orbit.getAzimuthalAngle() * 180) / Math.PI;
        setStats(
          plan
            ? `${Math.round((frames * 1000) / (now - last))} fps · plan`
            : `${Math.round((frames * 1000) / (now - last))} fps · ${renderer.info.render.triangles.toLocaleString()} tris · orbit ${angle.toFixed(0)}°`,
        );
        if (flat) {
          const ortho = camera as THREE.OrthographicCamera;
          setMetrePixels(
            renderer.domElement.clientHeight /
              ((ortho.top - ortho.bottom) / ortho.zoom),
          );
        }
        frames = 0;
        last = now;
      }
    };
    function activeView() {
      return latest.current.viewOverride === undefined ? viewportBridge.get().view : latest.current.viewOverride;
    }
    const projected = new THREE.Vector3();
    function placeMarkers() {
      const layer = overlay.current;
      if (!layer || !markerRef.current.length) return;
      const width = renderer!.domElement.clientWidth,
        height = renderer!.domElement.clientHeight;
      for (const marker of markerRef.current) {
        const el = layer.querySelector<HTMLElement>(`[data-marker="${CSS.escape(marker.id)}"]`);
        if (!el) continue;
        projected.set(marker.position.x, marker.position.y, marker.position.z);
        if (marker.objectId) {
          const root = roots.get(marker.objectId);
          if (!root) {
            el.style.display = "none";
            continue;
          }
          root.localToWorld(projected);
        }
        projected.project(camera);
        el.style.display = projected.z > -1 && projected.z < 1 ? "" : "none";
        el.style.transform = `translate(${((projected.x + 1) / 2) * width}px, ${((1 - projected.y) / 2) * height}px) translate(-50%, -100%)`;
      }
    }
    function placeDimensions() {
      const layer = dimensions.current;
      if (!layer) return;
      const box = selectionHelper?.box;
      for (const axis of ["width", "depth", "height"] as const) {
        const element = layer.querySelector<HTMLElement>(`[data-dimension="${axis}"]`);
        if (!element) continue;
        // Seen from the front, the depth has no length to stand beside.
        if (!box || box.isEmpty() || (front && axis === "depth")) { element.style.display = "none"; continue; }
        const { min, max } = box;
        projected.set(
          axis === "width" ? (min.x + max.x) / 2 : max.x,
          axis === "height" ? (min.y + max.y) / 2 : min.y,
          axis === "depth" ? (min.z + max.z) / 2 : min.z,
        ).project(camera);
        element.style.display = projected.z > -1 && projected.z < 1 ? "" : "none";
        element.style.transform = `translate(${((projected.x + 1) / 2) * renderer!.domElement.clientWidth}px, ${((1 - projected.y) / 2) * renderer!.domElement.clientHeight}px) translate(-50%, -100%)`;
        const size = axis === "width" ? max.x - min.x : axis === "depth" ? max.z - min.z : max.y - min.y;
        element.textContent = formatLength(size);
      }
    }
    // Placed again only when the view, the names or the selected object moved.
    let placed = "", textSize = "", placedNames: CanvasName[] | undefined;
    const widths = new Map<string, { w: number; h: number }>(), live3 = new THREE.Box3();
    const sideLabels = () => Array.from(dimensions.current?.querySelectorAll<HTMLElement>("[data-dimension]") ?? []);
    // What an earlier selection, or names now switched off, had hidden.
    for (const el of sideLabels()) el.style.visibility = "";
    function placeNames() {
      const layer = nameLayer.current, list = nameRef.current;
      if (!layer || !list) {
        if (placedNames) { for (const el of sideLabels()) el.style.visibility = ""; placedNames = undefined; placed = ""; }
        return;
      }
      const width = renderer!.domElement.clientWidth, height = renderer!.domElement.clientHeight, box = selectionHelper?.box;
      // The reader enlarged the text: measured widths are of the old size.
      const size = getComputedStyle(layer).fontSize;
      if (size !== textSize) { textSize = size; widths.clear(); placed = ""; }
      const look = [...camera.matrixWorldInverse.elements, ...camera.projectionMatrix.elements, width, height, ...(box && !box.isEmpty() ? [...box.min.toArray(), ...box.max.toArray()] : [])].map((n) => n.toPrecision(8)).join();
      if (look === placed && list === placedNames) return;
      const elements = new Map(Array.from(layer.children, (el) => [(el as HTMLElement).dataset.name, el as HTMLElement]));
      if (list.some((name) => !elements.has(name.id))) return; // React has not drawn them yet.
      placed = look; placedNames = list;
      const onScreen = (p: { x: number; y: number; z: number }) => {
        projected.set(p.x, p.y, p.z).project(camera);
        return projected.z > -1 && projected.z < 1 ? { x: ((projected.x + 1) / 2) * width, y: ((1 - projected.y) / 2) * height } : null;
      };
      const measure = (el: HTMLElement, text: string) => {
        if (el.textContent !== text) el.textContent = text;
        const key = `${el.dataset.kind} ${text}`;
        let size = widths.get(key);
        if (!size) { el.style.display = ""; widths.set(key, size = { w: el.offsetWidth, h: el.offsetHeight }); }
        return size;
      };
      const places = (name: CanvasName, { w, h }: { w: number; h: number }): Rect[] => {
        const at = onScreen(name.at), low = name.below && onScreen(name.below);
        if (name.kind === "measure") return at ? [[0, -h - 6], [0, 6], [w / 2 + 8, -h / 2], [-w / 2 - 8, -h / 2], [0, -h * 2 - 12]].map(([dx, dy]) => ({ x: at.x - w / 2 + dx, y: at.y + dy, w, h })) : [];
        if (name.kind === "stop") return at ? [0, 1, -1].map((side) => ({ x: at.x - w / 2 + side * (w + 4), y: at.y - h / 2, w, h })) : [];
        if (name.kind === "room") {
          const far = name.far && onScreen(name.far);
          if (!at || !low || !far) return [];
          // Its corner out of view, it is named at the edge only while there is that much of the room there.
          const x = at.x >= 0 ? at.x + 4 : 4, y = at.y >= 0 ? at.y + 4 : 4;
          if ((at.x < 0 && far.x < x + w) || (at.y < 0 && far.y < y + h)) return [];
          return [{ x, y, w, h }, { x, y: y + h + 4, w, h }, { x: low.x >= 0 ? low.x + 4 : 4, y: Math.min(height, low.y) - h - 4, w, h }];
        }
        if (name.kind === "route") return at ? [{ x: at.x - w / 2, y: at.y + 4, w, h }, { x: at.x - w / 2, y: at.y - h - 4, w, h }] : [];
        // Moved in from the side when the object itself is in view.
        const slide = (x: number) => (x >= 0 && x <= width ? Math.max(0, Math.min(width - w, x - w / 2)) : x - w / 2);
        const above = at && { x: slide(at.x), y: at.y - h - 4, w, h }, under = low && { x: slide(low.x), y: low.y + 4, w, h };
        return (plan ? [under, above] : [above, under]).filter((p): p is Rect => !!p);
      };
      const show = (el: HTMLElement, place: Rect | null) => {
        el.style.display = place ? "" : "none";
        if (place) el.style.transform = `translate(${place.x}px, ${place.y}px)`;
      };
      const taken: Rect[] = [], rest = list.filter((n) => n.kind !== "selected" && n.kind !== "measure");
      // What was measured is written before any name.
      for (const name of list.filter((n) => n.kind === "measure")) {
        const el = elements.get(name.id)!, place = freePlaces([places(name, measure(el, name.text))], width, height, taken)[0];
        show(el, place);
        if (place) taken.push(place);
      }
      const chosen = list.filter((n) => n.kind === "selected").map((name): CanvasName => {
        // Where it is now, also in the middle of a drag.
        const root = name.objectId && roots.get(name.objectId), object = root && scene.objects.find((o) => o.id === name.objectId);
        if (!root || !object) return name;
        const half = new THREE.Vector3(object.size.width, object.size.height, object.size.depth).multiplyScalar(0.5);
        live3.set(half.clone().negate(), half).applyMatrix4(root.matrixWorld);
        const x = (live3.min.x + live3.max.x) / 2, z = (live3.min.z + live3.max.z) / 2;
        return { ...name, at: { x, y: live3.max.y, z }, below: { x, y: live3.min.y, z: live3.max.z } };
      });
      const held = [...taken];
      for (const name of chosen) {
        const el = elements.get(name.id)!, place = freePlaces([places(name, measure(el, shortName(name.text)))], width, height, taken)[0];
        show(el, place);
        if (place) taken.push(place);
      }
      // The three measurements, when they can be read apart from each other and the name; otherwise in one line with it.
      const sides = sideLabels().filter((el) => el.style.display !== "none"), origin = layer.getBoundingClientRect();
      for (const el of sides) el.style.visibility = "";
      const inView = (r: Rect) => r.x < width && r.y < height && r.x + r.w > 0 && r.y + r.h > 0;
      const rects = sides.map((el): Rect => { const r = el.getBoundingClientRect(); return { x: r.x - origin.x, y: r.y - origin.y, w: r.width, h: r.height }; });
      const seen = rects.filter(inView), clash = seen.some((r, i) => [...taken, ...seen.slice(i + 1)].some((other) => overlaps(r, other)));
      let joined = false;
      if (clash && chosen.length === 1 && selected.length === 1 && sides.length === (front ? 2 : 3)) {
        const name = chosen[0], el = elements.get(name.id)!, place = freePlaces([places(name, measure(el, nameAndSize(name.text, sides.map((side) => side.textContent).join(" × "))))], width, height, held)[0];
        if (place) { show(el, place); taken.splice(0, taken.length, ...held, place); joined = true; }
        else measure(el, shortName(name.text));
      }
      // No line for them all: as many as can be read.
      rects.forEach((r, i) => {
        const hide = joined || (clash && inView(r) && taken.some((other) => overlaps(r, other)));
        sides[i].style.visibility = hide ? "hidden" : "";
        if (!hide && inView(r)) taken.push(r);
      });
      freePlaces(rest.map((name) => places(name, measure(elements.get(name.id)!, name.text))), width, height, taken).forEach((place, i) => show(elements.get(rest[i].id)!, place));
    }
    render();
    return () => {
      disposed = true;
      if (xrStage) xrStage.current = null;
      live.current = undefined;
      abort.abort();
      worldDisposers.forEach((d) => d());
      ownedPartMaterials.forEach((material) => material.dispose());
      if (!isolatedPreview) viewportBridge.registerCapture(null);
      unregisterOrbit?.();
      if (before) camera.position.copy(before.position);
      // A lens view override is temporary; keep the orbit the user left.
      if (before || flat || isolatedPreview || !activeView()) {
        cameraState.current = {
          position: camera.position.clone(),
          target: orbit.target.clone(),
          ...(flat ? { zoom: camera.zoom } : {}),
        } as typeof cameraState.current;
        // The throttled reports can miss the last orbit step; a layout switch
        // (Guided and Advanced, #5) restores the camera from this final pose.
        lastReport?.(orbitPose());
      }
      if (typeof cleanupExtras === "function") cleanupExtras();
      cancelAnimationFrame(frame);
      observer.disconnect();
      renderer.xr.removeEventListener("sessionend", resize);
      controls?.dispose();
      orbit.dispose();
      clearOverlays();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("pointercancel", onCancel);
      renderer.domElement.removeEventListener("lostpointercapture", onCancel);
      // A tool switch or a scene refresh mid-outline ends it: clear its readout.
      setDrawing(null);
      renderer.domElement.removeEventListener("pointermove", onMove);
      renderer.domElement.removeEventListener("dblclick", onDouble);
      stage.dispose();
      disposeObject(world, true);
    };
  }, [
    rendererGeneration,
    maxPixelRatio,
    scene.id,
    sceneContent,
    !!onReady,
    selected.join(","),
    tool,
    readOnly,
    disabled,
    view,
    drawKind,
    !!onPlanPoint,
    transformLocked,
    extras,
    cameraPose ? JSON.stringify(cameraPose) : "",
    isolatedPreview,
    worldLayout,
    isolatedId,
    focusIds?.join(","),
    hoveredId,
    explode,
  ]);
  useEffect(() => {
    const three = live.current;
    if (!goTo || !three) return;
    three.camera.position.set(goTo.position.x, goTo.position.y, goTo.position.z);
    // The render loop holds this field of view until the next stop.
    baseFov.current = goTo.fov ?? 45;
    three.orbit.target.set(goTo.target.x, goTo.target.y, goTo.target.z);
    three.orbit.update();
  }, [goTo?.key]);
  const zoomPercent = usePlanZoom(scene.id);
  /** Zoom the Plan about its centre; `fit` also brings the scene back to it. */
  const zoomPlan = (zoom: (current: number, camera: THREE.OrthographicCamera) => number, fit = false) => {
    const three = live.current;
    if (!three || !(three.camera instanceof THREE.OrthographicCamera)) return;
    const { camera, orbit } = three;
    camera.zoom = zoom(camera.zoom, camera);
    if (fit) {
      camera.position.set(0, camera.position.y, 0);
      orbit.target.set(0, 0, 0);
    }
    camera.updateProjectionMatrix();
    orbit.update();
    planViews.set(scene.id, { zoom: camera.zoom, x: orbit.target.x, z: orbit.target.z });
  };
  const settings = blockoutSettings(scene);
  const bar = metrePixels > 0 ? scaleBarLength(metrePixels) : 0;
  const box = combinedBox(scene.objects.filter((o) => selected.includes(o.id)));
  useEffect(() => onNotice?.(unavailable || restored), [unavailable, restored, onNotice]);
  return (
    <div className="relative h-full min-h-[160px] overflow-hidden" role="group" aria-label="Scene viewport" tabIndex={-1} data-render-stats={stats || undefined}>
      {/* A canvas without its context is painted white by some browsers. */}
      <div ref={host} className={`absolute inset-0 ${contextLost ? "invisible" : ""}`} />
      <div ref={dimensions} className={`absolute inset-0 pointer-events-none overflow-hidden ${unavailable ? "invisible" : ""}`}>
        {(["width", "depth", "height"] as const).map((axis) => (
          <span key={axis} data-dimension={axis} role="group" aria-label={`Selection ${axis}`}
            className="absolute left-0 top-0 bg-background/80 px-1 text-[11px] font-mono text-emerald-200"
            style={{ display: "none" }} />
        ))}
      </div>
      {names && (
        <div ref={nameLayer} aria-hidden data-testid="canvas-names" className={`absolute inset-0 pointer-events-none overflow-hidden font-mono text-[11px] leading-4 ${unavailable ? "invisible" : ""}`}>
          {names.map((name) => (
            <span key={name.id} dir="auto" data-name={name.id} data-kind={name.kind} style={{ display: "none" }}
              // The canvas is dark in both themes, so these are too.
              className={`absolute left-0 top-0 ${name.kind === "selected" ? "whitespace-nowrap bg-[#0b0f0e]/80 px-1 text-[#53f7cc]" : name.kind === "measure" ? "whitespace-nowrap border border-[#e9c97c] bg-[#0b0f0e]/90 px-1 text-[#e6e9ec]" : name.kind === "stop" ? "min-w-[1.25rem] rounded-full border border-[#e9c97c] bg-[#0b0f0e] px-1 text-center text-[#e6e9ec]" : name.kind === "object" ? "max-w-[14rem] truncate bg-[#0b0f0e]/70 px-1 text-[#a4abb3]" : "max-w-[14rem] truncate bg-[#0b0f0e]/70 px-1 text-[#e6e9ec]"}`}>
              {name.text}
            </span>
          ))}
        </div>
      )}
      {markers && markers.length > 0 && (
        <div ref={overlay} className="absolute inset-0 pointer-events-none overflow-hidden">
          {markers.map((m) => (
            <button
              key={m.id}
              type="button"
              data-marker={m.id}
              data-tone={m.tone}
              onClick={m.onClick}
              className={`absolute left-0 top-0 pointer-events-auto whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[11px] font-mono shadow ${
                m.kind === "pin"
                  ? m.tone === "open"
                    ? "bg-primary text-primary-foreground border-primary"
                    : m.tone === "out-of-date"
                      ? "bg-background/80 border-dashed border-amber-700 text-amber-700 dark:border-[#c2a97f] dark:text-[#c2a97f]"
                      : m.tone === "resolved"
                        ? "bg-background/80 text-muted-foreground border-muted-foreground/40"
                        : m.muted
                          ? "bg-background/80 text-muted-foreground border-dashed"
                          : "bg-amber-400 text-black border-amber-600"
                  : "bg-sky-500/90 text-white border-sky-700"
              }`}
              aria-label={m.kind === "pin" ? `Pin ${m.label}` : `${m.label} is looking here`}
            >
              {m.kind === "presence" ? `◉ ${m.label}` : m.label}
            </button>
          ))}
        </div>
      )}
      {!isolatedPreview && frame?.aspect && <FrameGuides aspect={frame.aspect} label={frame.label} />}
      {!isolatedPreview && frame?.leave && frame.label && (
        <div className="absolute bottom-3 right-3 z-20 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-2 border bg-background/95 px-2 py-1 font-mono text-xs" data-testid="seat-look">
          <p>{frame.label}</p>
          <Button size="sm" type="button" variant="outline" className="touch:min-h-11" onClick={frame.leave}>Back to your view</Button>
        </div>
      )}
      {!isolatedPreview && frame && !frame.aspect && !frame.leave && frame.label && (
        <p className="absolute top-3 left-3 bg-background/80 px-2 py-1 text-xs font-mono" data-testid="view-label">{frame.label}</p>
      )}
      {error && (
        <p
          role="alert"
          className={`absolute bg-background p-4 border ${noticeInset ? `h-fit max-h-full overflow-y-auto ${noticeInset}` : "top-4 left-4 right-4"}`}
        >
          {error}
        </p>
      )}
      {contextLost && !error && (
        <div
          role="alert"
          className={`absolute z-10 space-y-2 overflow-y-auto bg-background p-2 border text-xs sm:p-4 sm:text-sm ${noticeInset ?? "inset-1 sm:inset-4"}`}
          data-testid="viewport-context-lost"
        >
          <div className="flex flex-wrap items-center gap-2">
            <StatusLabel intent="warning"><span aria-hidden>⏸</span>3D paused</StatusLabel>
            {/* In the first row, so a sheet over the lower half leaves it in reach (#137). */}
            <button
              type="button"
              className="inline-flex min-h-9 max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11 max-w-full items-center justify-center rounded-sm border px-2 py-1 text-xs font-medium hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring"
              onClick={(event) => {
                // The recovery control disappears on restart; keep a stable focus
                // destination so Tab continues through this viewport's controls.
                if (!restartFocus?.()) event.currentTarget.closest<HTMLElement>('[aria-label="Scene viewport"]')?.focus({ preventScroll: true });
                setContextLost(false);
                setRestored(true);
                setRendererGeneration((generation) => generation + 1);
              }}
              data-testid="button-restart-viewport"
            >
              Restart 3D view
            </button>
          </div>
          <p><span className="text-muted-foreground">Graphics context lost.</span> The 3D view stopped after a graphics reset.</p>
          <p>{contextLostHint}</p>
          <p className="text-muted-foreground">Or wait: 3D returns by itself when the browser allows.</p>
          <OutlinePlan scene={scene} selected={selected} />
        </div>
      )}
      {restored && !contextLost && !error && (
        <RestoredNotice revision={scene.revision} selection={scene.objects.filter((o) => selected.includes(o.id)).map((o) => o.name)}
          below={!!noticeInset} onDismiss={() => setRestored(false)} />
      )}
      <div className={`absolute ${minimalReadouts === true ? "bottom-[64px]" : "bottom-3"} left-3 pointer-events-none text-[11px] font-mono text-gray-300 space-y-1`}>
        {caption && !unavailable && <p data-testid="canvas-caption">{caption}</p>}
        {/* The zoom is on the shorter line: on the longer one it wraps in a narrow pane, up into the first-step card. */}
        {!minimalReadouts && <p>{stats}{plan && planZoom && stats ? ` · ${zoomPercent}%` : ""}</p>}
        {!minimalReadouts && <p>
          {plan
            ? "Plan · 1 m grid, 5 m majors"
            : `Y up · grid spacing ${formatLength(1)} · scale figure ${formatLength(1.75)}`}
        </p>}
        {flat && bar > 0 && !unavailable && (
          // In the left stack so it cannot collide with the caption when the
          // plan pane is narrow (blockout split view).
          <div role="group" aria-label="Scale bar" className={front ? ON_DRAWING : undefined}>
            <div
              className="h-1.5 border border-gray-300 border-t-0"
              style={{ width: bar * metrePixels }}
            />
            <span>{formatLength(bar)}</span>
          </div>
        )}
        {box && minimalReadouts !== "scale" && (
          // At large text it would cover a phone's scene; the size panel says the same. Front, on a screen this low, has
          // its objects there, with their sizes written on them.
          <p className={`large-text:max-md:hidden ${front ? `${ON_DRAWING} [@media(max-height:500px)]:hidden` : ""}`}>
            Selection · W {formatLength(box.max.x - box.min.x)} · D{" "}
            {formatLength(box.max.z - box.min.z)} · H{" "}
            {formatLength(box.max.y - box.min.y)}
          </p>
        )}
        {tool === "scale" && selected.length > 1 && <p>Uniform group scale</p>}
        {tool === "measure" && (!onDistanceMeasured || measureReadout) && (
          <p>
            {measureReadout ? measureReadout : measurement === null
              ? "Measure · pick two points"
              : `Distance · ${formatLength(measurement)}`}
          </p>
        )}
      </div>
      {plan && planZoom && !unavailable && (
        <PlanZoomControls sceneId={scene.id} hidden={planZoom === "keys"} className="absolute bottom-2 right-2"
          onStep={(direction) => zoomPlan((zoom) => zoomStep(zoom, direction))}
          onFit={() => zoomPlan((_, camera) => fitZoom(scene.bounds, { width: camera.right - camera.left, height: camera.top - camera.bottom }), true)} />
      )}

      {plan && scene.discipline === "architecture" && (
        <div
          role="img"
          className="absolute top-3 right-3 pointer-events-none text-[11px] font-mono text-gray-200 flex flex-col items-center"
          aria-label={`North arrow, ${settings.northAngle.toFixed(0)} degrees`}
        >
          <svg
            width="28"
            height="28"
            viewBox="-14 -14 28 28"
            style={{ transform: `rotate(${settings.northAngle}deg)` }}
          >
            <path d="M0 -12 L6 8 L0 4 L-6 8 Z" fill="currentColor" />
          </svg>
          N
        </div>
      )}
      {drawing && (
        <div
          role="status"
          className="absolute pointer-events-none bg-background/90 border px-2 py-1 text-[11px] font-mono"
          style={{ left: drawing.left, top: drawing.top }}
        >
          {formatLength(drawing.width)} × {formatLength(drawing.depth)}
          <span className="ml-2 text-amber-400">
            {drawing.snap === "edge" ? "◆ edge" : "◇ grid"}
          </span>
        </div>
      )}
      {!flat && <WorldGeneratingStatus objects={scene.objects} />}
      {scene.objects.some((o) => o.kind === "world" && o.visible) && !flat && (
        <div
          role="group"
          aria-label="Viewport legend"
          className="absolute bottom-16 right-3 bg-background/90 border px-2 py-1 text-[11px] font-mono space-y-0.5 pointer-events-none"
        >
          <p>
            <span className="inline-block w-2 h-2 rounded-full bg-sky-300 mr-2" />
            Splat · {scene.objects.filter((o) => o.kind === "world" && o.visible).map((o) => o.name).join(", ")}
          </p>
          <p>
            <span className="inline-block w-2 h-2 bg-zinc-400 mr-2" />
            Mesh · {scene.objects.filter((o) => o.kind !== "world").length} objects
          </p>
          {worldNotes.map((n, i) => (
            <p key={i} className="text-amber-400">
              {n}
            </p>
          ))}
        </div>
      )}
      {assetErrors.length > 0 && showsFailures && (
        // Below the controls that Guided and Field keep along the top edge.
        <div
          role="alert"
          data-testid="model-failures"
          className={`absolute ${minimalReadouts || (readOnly && onShowObject) ? "top-14" : "top-3"} ${noticeSide === "left" ? "left-3" : "right-3"} ${noticeSide ? "max-w-[45%]" : "max-w-xs"} z-10 max-h-32 md:max-h-[50%] overflow-y-auto bg-background/95 text-xs p-2 border space-y-1`}
        >
          {assetErrors.map((e) => (
            <div key={e.id} className="flex items-center gap-2 md:block">
              <p className="min-w-0 flex-1">{e.name}: {e.message}. Box retained.</p>
              {onShowObject && (
                <Button size="sm" variant="outline" type="button" className="min-h-11 shrink-0 md:mt-1 md:min-h-8 md:max-w-full" aria-label={`Select ${e.name}`}
                  aria-pressed={selected.length === 1 && selected[0] === e.id} onClick={() => onShowObject(e.id)}>
                  <span className="truncate">Select<span className="hidden md:inline"> {e.name}</span></span>
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
/** The longest round length (1, 2, 5 × 10ⁿ m) that fits in about 120 px. */
export function scaleBarLength(pixelsPerMetre: number) {
  const target = 120 / pixelsPerMetre;
  const power = 10 ** Math.floor(Math.log10(target));
  for (const step of [5, 2, 1]) if (step * power <= target) return step * power;
  return power;
}
/** Dash-dot line along a segment: 0.6 m dash, 0.15 m gap, 0.05 m dot. */
function dashDot(from: THREE.Vector3, to: THREE.Vector3, color: number) {
  const points: THREE.Vector3[] = [],
    length = from.distanceTo(to),
    dir = to.clone().sub(from).normalize();
  const pattern = [0.6, 0.15, 0.05, 0.15];
  for (let t = 0, i = 0; t < length; t += pattern[i % 4], i++)
    if (i % 2 === 0)
      points.push(
        from.clone().addScaledVector(dir, t),
        from.clone().addScaledVector(dir, Math.min(length, t + pattern[i % 4])),
      );
  return new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({ color }),
  );
}
function label(text: string, color = "#e9c97c") {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 64;
  const context = canvas.getContext("2d");
  if (context) {
    context.font = "bold 40px monospace";
    context.fillStyle = color;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(text, 64, 32);
  }
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false }),
  );
  sprite.scale.set(1.6, 0.8, 1);
  return sprite;
}
/** Stage scenes draw CL and SL as labelled dash-dot lines (#7). */
function addPlanOverlays(world: THREE.Scene, scene: Scene) {
  if (scene.discipline !== "stage") return;
  const settings = blockoutSettings(scene),
    w = scene.bounds.width / 2,
    d = scene.bounds.depth / 2,
    y = 0.01;
  const cl = dashDot(
    new THREE.Vector3(settings.centreLine, y, -d),
    new THREE.Vector3(settings.centreLine, y, d),
    0xe9c97c,
  );
  const sl = dashDot(
    new THREE.Vector3(-w, y, settings.settingLine),
    new THREE.Vector3(w, y, settings.settingLine),
    0xe9c97c,
  );
  const clLabel = label("CL");
  clLabel.position.set(settings.centreLine, y, -d - 0.8);
  const slLabel = label("SL");
  slLabel.position.set(w + 1, y, settings.settingLine);
  world.add(cl, sl, clLabel, slLabel);
}
/**
 * The camera frame at the shot's aspect ratio, letterboxed in the viewport,
 * with centre guides and safe areas. Safe areas are drawn at 93% (action) and
 * 90% (title), this build's choice pending the open question on #15.
 */
function FrameGuides({ aspect, label }: { aspect: number; label?: string }) {
  return (
    <div className="absolute inset-0 pointer-events-none flex items-center justify-center" data-testid="frame-guides">
      <div className="relative w-full max-h-full border border-emerald-300/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]" style={{ aspectRatio: String(aspect) }}>
        <div className="absolute inset-[3.5%] border border-dashed border-white/40" title="Action safe 93%" />
        <div className="absolute inset-[5%] border border-dotted border-white/30" title="Title safe 90%" />
        <div className="absolute left-1/2 top-0 bottom-0 border-l border-white/20" />
        <div className="absolute top-1/2 left-0 right-0 border-t border-white/20" />
        {label && <p className="absolute top-1 left-2 text-[11px] font-mono text-white/90">{label}</p>}
      </div>
    </div>
  );
}

/** #137: after the 3D view comes back, say once (politely) what was kept. */
function RestoredNotice({ revision, selection, below, onDismiss }: { revision: number; selection: string[]; below: boolean; onDismiss: () => void }) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    const timer = setTimeout(() => dismiss.current(), 12_000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div role="status" data-testid="viewport-restored"
      className={`absolute right-3 ${below ? "top-14" : "top-3"} z-10 max-w-[calc(100%-1.5rem)] space-y-1 rounded-sm border bg-background/95 p-2 text-xs`}>
      <p><span aria-hidden>✓ </span>3D restored. Nothing lost.</p>
      <p className="text-muted-foreground">
        Kept: revision {revision}{selection.length ? ` · selection ${selection.join(", ")}` : ""} · camera · focus
      </p>
      <button type="button" className="min-h-6 underline max-lg:min-h-11 max-lg:min-w-11 [@media(pointer:coarse)]:min-h-11" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}
