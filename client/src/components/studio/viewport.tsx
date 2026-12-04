import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  combinedBox,
  distance,
  type Scene,
  type SceneObject,
  type SceneOp,
} from "@shared/scene";
import { formatLength } from "@/lib/units";
import {
  useViewportBridge,
  viewportBridge,
  type ObjectStats,
} from "./viewport-bridge";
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
interface Props {
  scene: Scene;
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
}: Props) {
  const host = useRef<HTMLDivElement>(null),
    latest = useRef({ onSelect, onEdit, assetUrl }),
    cameraState = useRef<{ position: THREE.Vector3; target: THREE.Vector3 }>();
  latest.current = { onSelect, onEdit, assetUrl };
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
    renderer.shadowMap.enabled = true;
    container.appendChild(renderer.domElement);
    const world = new THREE.Scene();
    world.background = new THREE.Color(0x111615);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 200000);
    camera.position.copy(
      cameraState.current?.position ??
        new THREE.Vector3(
          scene.bounds.width,
          scene.bounds.height * 1.3,
          scene.bounds.depth,
        ),
    );
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.target.copy(
      cameraState.current?.target ??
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
    const loader = new GLTFLoader();
    const abort = new AbortController();
    for (const object of scene.objects) {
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
      const shape = objectRenderers.get(object.kind)?.(object);
      shape?.traverse((m) => {
        if (!(m as THREE.Mesh).isMesh) return;
        m.castShadow = true;
        m.receiveShadow = true;
      });
      if (shape) root.add(shape);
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
            fit.traverse((m) => {
              m.castShadow = true;
              m.receiveShadow = true;
            });
            root.add(fit);
            publishStats();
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
    // Per-object mesh statistics for the games lens budget (#17), measured
    // here from what is loaded; nothing is stored.
    const publishStats = () => {
      const stats = new Map<string, ObjectStats>();
      for (const [id, root] of Array.from(roots.entries())) {
        let triangles = 0,
          drawCalls = 0,
          textureBytes = 0;
        const materials = new Set<THREE.Material>();
        root.traverse((node) => {
          const mesh = node as THREE.Mesh;
          if (!mesh.isMesh) return;
          drawCalls++;
          const g = mesh.geometry;
          triangles += (g.index ? g.index.count : (g.attributes.position?.count ?? 0)) / 3;
          for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            if (materials.has(m)) continue;
            materials.add(m);
            for (const value of Object.values(m)) {
              const image = (value as THREE.Texture | null)?.isTexture
                ? ((value as THREE.Texture).image as { width?: number; height?: number } | null)
                : null;
              if (image?.width && image?.height) textureBytes += image.width * image.height * 4;
            }
          }
        });
        stats.set(id, { triangles: Math.round(triangles), materials: materials.size, textureBytes, drawCalls, measured: "browser" });
      }
      viewportBridge.setStats(stats);
    };
    publishStats();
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
        readOnly ||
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
      if (node) latest.current.onSelect?.(node.userData.objectId, e.shiftKey);
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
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
    const syncBridge = () => {
      const b = viewportBridge.get();
      if (b.version === seenVersion) return;
      seenVersion = b.version;
      for (const child of overlayGroup.children.slice()) {
        overlayGroup.remove(child);
        disposeObject(child);
      }
      for (const make of Array.from(b.overlays.values())) overlayGroup.add(make(THREE));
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
    viewportBridge.registerCapture(() => {
      renderer.render(world, camera);
      return renderer.domElement.toDataURL("image/png");
    });
    const render = () => {
      if (disposed) return;
      frame = requestAnimationFrame(render);
      syncBridge();
      const view = viewportBridge.get().view;
      if (view) {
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
        if (!dragging) orbit.enabled = true;
        if (camera.fov !== 45) {
          camera.fov = 45;
          camera.updateProjectionMatrix();
        }
        orbit.update();
      }
      if (selectionHelper && controls?.object) selectionHelper.box.setFromObject(controls.object);
      renderer.render(world, camera);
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
    render();
    return () => {
      disposed = true;
      abort.abort();
      viewportBridge.registerCapture(null);
      if (!viewportBridge.get().view)
        cameraState.current = {
          position: camera.position.clone(),
          target: orbit.target.clone(),
        };
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls?.dispose();
      orbit.dispose();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      disposeObject(world);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [scene, selected.join(","), tool, readOnly, disabled]);
  const box = combinedBox(scene.objects.filter((o) => selected.includes(o.id)));
  const bridge = useViewportBridge();
  return (
    <div className="relative h-full min-h-[300px] overflow-hidden" aria-label="Scene viewport">
      <div ref={host} className="absolute inset-0" />
      {bridge.view?.aspect && <FrameGuides aspect={bridge.view.aspect} label={bridge.view.label} />}
      {bridge.view && !bridge.view.aspect && bridge.view.label && (
        <p className="absolute top-3 left-3 bg-background/80 px-2 py-1 text-xs font-mono" data-testid="view-label">{bridge.view.label}</p>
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
