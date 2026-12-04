import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  combinedBox,
  distance,
  paletteOf,
  type Scene,
  type SceneObject,
  type SceneOp,
} from "@shared/scene";
import { formatLength } from "@/lib/units";
export type ViewportTool = "select" | "move" | "rotate" | "scale" | "measure";
export const objectRenderers = new Map<
  string,
  (object: SceneObject) => THREE.Object3D
>([
  [
    "box",
    (o) =>
      new THREE.Mesh(
        new THREE.BoxGeometry(o.size.width, o.size.height, o.size.depth),
        new THREE.MeshStandardMaterial({ color: 0x717875, roughness: 0.85 }),
      ),
  ],
]);
type Vec3 = { x: number; y: number; z: number };
export interface CameraPose {
  position: Vec3;
  target: Vec3;
}
/**
 * An overlay label drawn at a point in the scene. With objectId the position is
 * in that object's local space (metres, before rotation about its centre);
 * without, it is a world position.
 */
export interface ViewportMarker {
  id: string;
  label: string;
  kind: "pin" | "presence";
  position: Vec3;
  objectId?: string | null;
  muted?: boolean;
  onClick?: () => void;
}
interface Props {
  scene: Scene;
  /** Read-only surface picking (review pins): object id and local point. */
  onPick?: (hit: { objectId: string; local: Vec3; world: Vec3 }) => void;
  /** Controlled camera: moving to a new `key` flies the camera there. */
  view?: CameraPose & { key: string };
  /** Throttled camera pose reports (presence). */
  onCamera?: (pose: CameraPose) => void;
  markers?: ViewportMarker[];
  /** #23 part view: render only this object and its parts. */
  isolatedId?: string | null;
  /** #23: highlight this object or part. */
  hoveredId?: string | null;
  /** #23: 0 to 1, moves an isolated object's parts away from its centre. */
  explode?: number;
  /** #23: double-click on an object (isolates it in Studio). */
  onDoubleSelect?: (id: string) => void;
  assetUrl: (key: string) => string;
  readOnly?: boolean;
  selected?: string[];
  tool?: ViewportTool;
  onSelect?: (id: string, extend: boolean) => void;
  onEdit?: (ops: SceneOp[]) => void;
  disabled?: boolean;
}
export function Viewport({
  scene,
  assetUrl,
  readOnly = false,
  selected = [],
  tool = "select",
  onSelect,
  onEdit,
  disabled,
  onPick,
  view,
  onCamera,
  markers,
  isolatedId = null,
  hoveredId = null,
  explode = 0,
  onDoubleSelect,
}: Props) {
  const host = useRef<HTMLDivElement>(null),
    overlay = useRef<HTMLDivElement>(null),
    live = useRef<{
      camera: THREE.PerspectiveCamera;
      orbit: OrbitControls;
      roots: Map<string, THREE.Object3D>;
    }>(),
    markerRef = useRef<ViewportMarker[]>([]),
    latest = useRef({ onSelect, onEdit, assetUrl, onPick, onCamera, onDoubleSelect }),
    cameraState = useRef<{ position: THREE.Vector3; target: THREE.Vector3 }>();
  latest.current = { onSelect, onEdit, assetUrl, onPick, onCamera, onDoubleSelect };
  markerRef.current = markers ?? [];
  const [error, setError] = useState(""),
    [stats, setStats] = useState(""),
    [measurement, setMeasurement] = useState<number | null>(null),
    [assetErrors, setAssetErrors] = useState<string[]>([]);
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setError(
        "WebGL is unavailable. Use the outliner and numeric inspector to edit this scene.",
      );
      return;
    }
    let disposed = false,
      frame = 0;
    setError("");
    setAssetErrors([]);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    container.appendChild(renderer.domElement);
    const world = new THREE.Scene();
    world.background = new THREE.Color(0x111615);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 200000);
    camera.position.copy(
      cameraState.current?.position ??
        (view ? new THREE.Vector3(view.position.x, view.position.y, view.position.z) : undefined) ??
        new THREE.Vector3(
          scene.bounds.width,
          scene.bounds.height * 1.3,
          scene.bounds.depth,
        ),
    );
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.target.copy(
      cameraState.current?.target ??
        (view ? new THREE.Vector3(view.target.x, view.target.y, view.target.z) : undefined) ??
        new THREE.Vector3(0, scene.bounds.height / 4, 0),
    );
    orbit.update();
    world.add(new THREE.HemisphereLight(0xffffff, 0x292d30, 2));
    const light = new THREE.DirectionalLight(0xffffff, 2);
    light.position.set(10, 20, 10);
    world.add(light);
    const gridSize = Math.min(
      200,
      Math.ceil(Math.max(scene.bounds.width, scene.bounds.depth)),
    );
    world.add(new THREE.GridHelper(gridSize, gridSize, 0x77837e, 0x2b3430));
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
    world.add(human);
    const roots = new Map<string, THREE.Object3D>(),
      pickables: THREE.Object3D[] = [];
    live.current = { camera, orbit, roots };
    let lastPose = 0;
    orbit.addEventListener("change", () => {
      const now = performance.now();
      if (!latest.current.onCamera || now - lastPose < 250) return;
      lastPose = now;
      latest.current.onCamera({
        position: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
        target: { x: orbit.target.x, y: orbit.target.y, z: orbit.target.z },
      });
    });
    const loader = new GLTFLoader();
    const abort = new AbortController();
    const palette = paletteOf(scene);
    const isolatedParent = isolatedId
      ? scene.objects.find((o) => o.id === isolatedId)
      : undefined;
    for (const object of scene.objects) {
      const part =
        object.kind === "part"
          ? (object.params as { hidden?: boolean; materialId?: string | null })
          : null;
      // Part view: only the isolated object and its parts are drawn.
      if (
        isolatedId &&
        object.id !== isolatedId &&
        !(part && object.parentId === isolatedId)
      )
        continue;
      if (part?.hidden) continue;
      // Outside part view, parts are drawn by their parent's mesh.
      if (part && !isolatedId) continue;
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
      const material = part?.materialId
        ? palette?.materials.find((m) => m.id === part.materialId)
        : undefined;
      const shape = part
        ? new THREE.Mesh(
            new THREE.BoxGeometry(
              object.size.width,
              object.size.height,
              object.size.depth,
            ),
            new THREE.MeshStandardMaterial({
              color: material?.color ?? 0x8a918e,
              roughness: material?.roughness ?? 0.85,
              metalness: material?.metalness ?? 0,
            }),
          )
        : // Kinds without their own renderer (platform, stair and
          // stepped_platform until #7 adds shapes) draw as their measured box.
          (objectRenderers.get(object.kind) ?? objectRenderers.get("box")!)(
            object,
          );
      if (shape) root.add(shape);
      if (object.id === hoveredId)
        shape?.traverse((node) => {
          const mesh = node as THREE.Mesh;
          const m = mesh.material as THREE.MeshStandardMaterial | undefined;
          if (m?.emissive) m.emissive.setHex(0x4a3a10);
        });
      world.add(root);
      roots.set(object.id, root);
      if (object.visible) pickables.push(root);
      if (object.asset) {
        fetch(latest.current.assetUrl(object.asset), {
          credentials: "include",
          signal: abort.signal,
        })
          .then(async (response) => {
            if (!response.ok) throw new Error(`Asset HTTP ${response.status}`);
            const data = await response.arrayBuffer();
            if (new DataView(data).getUint32(0, true) !== 0x46546c67)
              throw new Error(
                "Stored asset is not GLB; showing its measured box",
              );
            const gltf = await loader.parseAsync(data, "");
            if (disposed) {
              disposeObject(gltf.scene);
              return;
            }
            const box = new THREE.Box3().setFromObject(gltf.scene),
              size = box.getSize(new THREE.Vector3()),
              centre = box.getCenter(new THREE.Vector3());
            if (Math.min(size.x, size.y, size.z) <= 0)
              throw new Error("Asset has an empty bounding box");
            gltf.scene.position.sub(centre);
            const fit = new THREE.Group();
            fit.add(gltf.scene);
            fit.scale.set(
              object.size.width / size.x,
              object.size.height / size.y,
              object.size.depth / size.z,
            );
            if (shape) root.remove(shape);
            root.add(fit);
          })
          .catch((e) => {
            if (!disposed && e.name !== "AbortError")
              setAssetErrors((errors) => [
                ...errors,
                `${object.name}: ${e.message}. Box retained; compressed GLB may need a decoder.`,
              ]);
          });
      }
    }
    const chosen = scene.objects.filter((o) => selected.includes(o.id));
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
    let dragging = false;
    if (
      !readOnly &&
      !disabled &&
      chosen.length &&
      !chosen.some((o) => o.locked) &&
      ["move", "rotate", "scale"].includes(tool)
    ) {
      const group = new THREE.Group();
      if (box)
        group.position.set(
          (box.min.x + box.max.x) / 2,
          (box.min.y + box.max.y) / 2,
          (box.min.z + box.max.z) / 2,
        );
      world.add(group);
      world.updateMatrixWorld(true);
      for (const object of chosen) group.attach(roots.get(object.id)!);
      controls = new TransformControls(camera, renderer.domElement);
      controls.setMode(
        tool === "move" ? "translate" : (tool as "rotate" | "scale"),
      );
      controls.setSpace("world");
      controls.attach(group);
      world.add(controls.getHelper());
      controls.addEventListener("dragging-changed", (event) => {
        dragging = Boolean(event.value);
        orbit.enabled = !dragging;
      });
      controls.addEventListener("mouseUp", () => {
        group.updateMatrixWorld(true);
        const ops: SceneOp[] = [];
        for (const object of chosen) {
          const root = roots.get(object.id)!,
            position = new THREE.Vector3(),
            quaternion = new THREE.Quaternion(),
            scale = new THREE.Vector3();
          root.matrixWorld.decompose(position, quaternion, scale);
          if (tool === "move")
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
                rotation: {
                  x: THREE.MathUtils.radToDeg(e.x),
                  y: THREE.MathUtils.radToDeg(e.y),
                  z: THREE.MathUtils.radToDeg(e.z),
                },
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
        latest.current.onEdit?.(ops);
      });
    }
    const ray = new THREE.Raycaster(),
      pointer = new THREE.Vector2();
    let down: { x: number; y: number } | undefined,
      first: THREE.Vector3 | undefined;
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e: PointerEvent) => {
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
        if (!first) {
          first = point.clone();
          setMeasurement(null);
        } else {
          setMeasurement(distance(first, point));
          const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([first, point]),
            new THREE.LineBasicMaterial({ color: 0xe9c97c }),
          );
          world.add(line);
          first = undefined;
        }
        return;
      }
      let node: THREE.Object3D | undefined = hit?.object;
      while (node && !node.userData.objectId) node = node.parent ?? undefined;
      if (readOnly) {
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
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    const onDouble = (e: MouseEvent) => {
      if (!latest.current.onDoubleSelect) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        (-(e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      ray.setFromCamera(pointer, camera);
      let node: THREE.Object3D | undefined = ray.intersectObjects(
        pickables,
        true,
      )[0]?.object;
      while (node && !node.userData.objectId) node = node.parent ?? undefined;
      if (node) latest.current.onDoubleSelect(node.userData.objectId);
    };
    renderer.domElement.addEventListener("dblclick", onDouble);
    const resize = () => {
      const width = container.clientWidth,
        height = Math.max(container.clientHeight, 200);
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    let last = performance.now(),
      frames = 0;
    const render = () => {
      if (disposed) return;
      frame = requestAnimationFrame(render);
      orbit.update();
      if (selectionHelper && controls?.object) selectionHelper.box.setFromObject(controls.object);
      renderer.render(world, camera);
      placeMarkers();
      frames++;
      const now = performance.now();
      if (now - last > 750) {
        const angle = (orbit.getAzimuthalAngle() * 180) / Math.PI;
        setStats(
          `${Math.round((frames * 1000) / (now - last))} fps · ${renderer.info.render.triangles.toLocaleString()} tris · orbit ${angle.toFixed(0)}°`,
        );
        frames = 0;
        last = now;
      }
    };
    const projected = new THREE.Vector3();
    function placeMarkers() {
      const layer = overlay.current;
      if (!layer || !markerRef.current.length) return;
      const width = renderer.domElement.clientWidth,
        height = renderer.domElement.clientHeight;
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
        const visible = projected.z > -1 && projected.z < 1;
        el.style.display = visible ? "" : "none";
        el.style.transform = `translate(${((projected.x + 1) / 2) * width}px, ${((1 - projected.y) / 2) * height}px) translate(-50%, -100%)`;
      }
    }
    render();
    return () => {
      disposed = true;
      abort.abort();
      cameraState.current = {
        position: camera.position.clone(),
        target: orbit.target.clone(),
      };
      cancelAnimationFrame(frame);
      live.current = undefined;
      observer.disconnect();
      controls?.dispose();
      orbit.dispose();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("dblclick", onDouble);
      disposeObject(world);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [
    scene,
    selected.join(","),
    tool,
    readOnly,
    disabled,
    isolatedId,
    hoveredId,
    explode,
  ]);
  useEffect(() => {
    const three = live.current;
    if (!view || !three) return;
    three.camera.position.set(view.position.x, view.position.y, view.position.z);
    three.orbit.target.set(view.target.x, view.target.y, view.target.z);
    three.orbit.update();
  }, [view?.key]);
  const box = combinedBox(scene.objects.filter((o) => selected.includes(o.id)));
  return (
    <div className="relative h-full min-h-[300px]" aria-label="Scene viewport">
      <div ref={host} className="absolute inset-0" />
      {markers && markers.length > 0 && (
        <div ref={overlay} className="absolute inset-0 pointer-events-none overflow-hidden">
          {markers.map((m) => (
            <button
              key={m.id}
              type="button"
              data-marker={m.id}
              onClick={m.onClick}
              className={`absolute left-0 top-0 pointer-events-auto whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[11px] font-mono shadow ${
                m.kind === "pin"
                  ? m.muted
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
      {error && (
        <p
          role="alert"
          className="absolute top-4 left-4 right-4 bg-background p-4 border"
        >
          {error}
        </p>
      )}
      <div className="absolute bottom-3 left-3 pointer-events-none text-[11px] font-mono text-gray-300 space-y-1">
        <p>{stats}</p>
        <p>Y up · metre grid · scale figure 1.75 m</p>
        {box && (
          <p>
            Selection · W {formatLength(box.max.x - box.min.x)} · D{" "}
            {formatLength(box.max.z - box.min.z)} · H{" "}
            {formatLength(box.max.y - box.min.y)}
          </p>
        )}
        {tool === "measure" && (
          <p>
            {measurement === null
              ? "Measure · pick two points"
              : `Distance · ${formatLength(measurement)}`}
          </p>
        )}
      </div>
      {assetErrors.length > 0 && (
        <div
          role="alert"
          className="absolute top-3 right-3 max-w-xs bg-background/90 text-xs p-2 border"
        >
          {assetErrors.map((e, i) => (
            <p key={i}>{e}</p>
          ))}
        </div>
      )}
    </div>
  );
}
function disposeObject(root: THREE.Object3D) {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose();
    const materials = Array.isArray(mesh.material)
      ? mesh.material
      : [mesh.material];
    for (const material of materials) material?.dispose();
  });
}
