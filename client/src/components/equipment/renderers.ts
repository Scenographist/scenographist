// Viewport shapes for typed equipment (#1147), in the object's local frame. The front is +Z.
import * as THREE from "three";
import type { Scene, SceneObject } from "@shared/scene";
import { rotate, sub } from "@shared/lens/geometry";
import { patternDirection } from "@shared/equipment/coverage";
import { cabinetLayout, projectedImage } from "@shared/equipment/geometry";
import { paramsOf } from "@shared/equipment/schema";
import { cableRuns, hoistLines, trussTubes, tubeRadius } from "@shared/equipment/rigging";
import { deriveStanding } from "@shared/lens/stage/sightlines";
import { lattice } from "./lattice";
import { FLOOR, sceneThrows, type Patch } from "@shared/equipment/projection";
import { objectRenderers, sceneOverlays } from "@/components/studio/renderers";

const solid = (color: number, more: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...more });
const box = (w: number, h: number, d: number, material: THREE.Material) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
const lines = (points: THREE.Vector3[], color: number) => new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color }));
/** Length of the direction lines in the viewport. They show aim, not reach. */
const AIM = 2;

function loudspeaker(o: SceneObject) {
  const g = new THREE.Group(), { width: w, height: h, depth: d } = o.size, p = paramsOf(o, "loudspeaker");
  // A line array is a stack of boxes about 0.3 m high that fill its height.
  const elements = p?.type === "line array" ? Math.max(1, Math.round(h / 0.3)) : 1, pitch = h / elements;
  const cabinet = solid(0x1f2937), grille = solid(0x4b5563);
  for (let i = 0; i < elements; i++) {
    const y = -h / 2 + pitch * (i + 0.5), body = box(w, elements > 1 ? pitch * 0.92 : pitch, d * 0.95, cabinet), front = box(w * 0.9, pitch * 0.8, d * 0.05, grille);
    body.position.set(0, y, -d * 0.025);
    front.position.set(0, y, d * 0.475);
    g.add(body, front);
  }
  // The pattern as a net on part of a sphere, so it turns with the speaker; a plain line when it has none.
  const mouth = new THREE.Vector3(0, 0, d / 2), H = p?.horizontalAngle, V = p?.verticalAngle;
  if (!H || !V) { g.add(lines([mouth, new THREE.Vector3(0, 0, d / 2 + AIM / 2)], 0xfbbf24)); return g; }
  const at = (a: number, e: number) => { const q = patternDirection((a - 0.5) * H, (e - 0.5) * V); return new THREE.Vector3(q.x, q.y, q.z).multiplyScalar(AIM).add(mouth); };
  const net: THREE.Vector3[] = [], n = 12;
  for (const [a, e] of [[0, 0], [1, 0], [1, 1], [0, 1]]) net.push(mouth, at(a, e));
  for (let i = 0; i < n; i++) for (const k of [0, 0.5, 1]) net.push(at(i / n, k), at((i + 1) / n, k), at(k, i / n), at(k, (i + 1) / n));
  g.add(lines(net, 0xfbbf24));
  return g;
}
function projector(o: SceneObject) {
  const g = new THREE.Group(), { width: w, height: h, depth: d } = o.size, p = paramsOf(o, "projector");
  const body = box(w, h, d * 0.9, solid(0xe5e7eb)), radius = Math.min(w, h) * 0.3;
  body.position.z = -d * 0.05;
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, d * 0.1, 20).rotateX(Math.PI / 2), solid(0x111827, { roughness: 0.3 }));
  lens.position.z = d * 0.45;
  g.add(body, lens);
  if (p) {
    const from = new THREE.Vector3(0, 0, d / 2), c = projectedImage(p, AIM).corners.map((q) => new THREE.Vector3(-q.x, q.y, d / 2 + q.z));
    g.add(lines(c.flatMap((q, i) => [from, q, q, c[(i + 1) % 4]]), 0x93c5fd));
  }
  return g;
}
function projectionSurface(o: SceneObject) {
  const gauze = paramsOf(o, "projection_surface")?.type === "gauze";
  return box(o.size.width, o.size.height, o.size.depth, solid(0xf8fafc, { roughness: 1, transparent: gauze, opacity: gauze ? 0.35 : 1, depthWrite: !gauze }));
}
function ledScreen(o: SceneObject) {
  const g = new THREE.Group(), { width: w, height: h, depth: d } = o.size, p = paramsOf(o, "led_screen");
  g.add(box(w, h, d, solid(0x0b1220, { emissive: 0x1e3a8a, emissiveIntensity: 0.35 })));
  const layout = p && cabinetLayout(o.size, p);
  // Seams only where they are real, and never thousands of lines.
  if (layout?.whole && layout.count <= 2500) {
    const z = d / 2 + 0.002, at: THREE.Vector3[] = [];
    for (let i = 1; i < layout.columns; i++) { const x = -w / 2 + (i * w) / layout.columns; at.push(new THREE.Vector3(x, -h / 2, z), new THREE.Vector3(x, h / 2, z)); }
    for (let i = 1; i < layout.rows; i++) { const y = -h / 2 + (i * h) / layout.rows; at.push(new THREE.Vector3(-w / 2, y, z), new THREE.Vector3(w / 2, y, z)); }
    if (at.length) g.add(lines(at, 0x64748b));
  }
  return g;
}
function truss(o: SceneObject) {
  const p = paramsOf(o, "truss");
  return p ? lattice(trussTubes(o.size, p), tubeRadius(o.size)) : box(o.size.width, o.size.height, o.size.depth, solid(0x9ca3af));
}
const riggingPoint = (o: SceneObject) => new THREE.Mesh(new THREE.OctahedronGeometry(0.5).scale(o.size.width, o.size.height, o.size.depth), solid(0xf59e0b));
const hoist = (o: SceneObject) => box(o.size.width, o.size.height, o.size.depth, solid(0xb45309));
const distribution = (o: SceneObject) => box(o.size.width, o.size.height, o.size.depth, solid(paramsOf(o, "distribution")?.type.endsWith("console") ? 0x111827 : 0x374151));
const CABLE_COLOURS = { power: 0xef4444, data: 0x22c55e, audio: 0x3b82f6, video: 0xa855f7 };
/** The handle a cable is picked by. The run itself is an overlay, since it follows two other objects. */
const cable = (o: SceneObject) => new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8).scale(o.size.width, o.size.height, o.size.depth), solid(CABLE_COLOURS[paramsOf(o, "cable")?.type ?? "power"]));
/** Plain figures, two draws for the whole crowd. */
function standingArea(o: SceneObject) {
  const g = new THREE.Group(), people = deriveStanding({ ...o, position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }), p = paramsOf(o, "standing_area");
  if (!p) return g;
  const tall = p.eyeHeight - 0.13, body = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.2, 0.13, tall, 8), solid(0x64748b), people.length), head = new THREE.InstancedMesh(new THREE.SphereGeometry(0.12, 8, 8), solid(0x94a3b8), people.length), at = new THREE.Matrix4();
  people.forEach((s, i) => { body.setMatrixAt(i, at.makeTranslation(s.eye.x, s.floor + tall / 2, s.eye.z)); head.setMatrixAt(i, at.makeTranslation(s.eye.x, s.eye.y, s.eye.z)); });
  for (const m of [body, head]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingBox(); m.computeBoundingSphere(); g.add(m); }
  return g;
}
const shapes = { standing_area: standingArea, truss, rigging_point: riggingPoint, hoist, distribution, cable, loudspeaker, projector, projection_surface: projectionSurface, led_screen: ledScreen };
for (const [kind, shape] of Object.entries(shapes)) if (!objectRenderers.has(kind)) objectRenderers.set(kind, shape);

/** A line-up pattern made here: a 16 × 9 grid with a frame, and a different colour in each quarter so a turned image shows. */
function testPattern() {
  const w = 640, h = 360, data = new Uint8Array(w * h * 4), quarters = [[70, 130, 255], [255, 190, 60], [80, 220, 140], [240, 90, 120]];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const edge = x < 4 || y < 4 || x >= w - 4 || y >= h - 4, grid = x % 40 < 2 || y % 40 < 2, cross = Math.abs(x - w / 2) < 2 || Math.abs(y - h / 2) < 2;
    const c = edge || cross ? [255, 255, 255] : quarters[(x < w / 2 ? 0 : 1) + (y < h / 2 ? 0 : 2)], k = edge || cross ? 1 : grid ? 0.8 : 0.35;
    data.set([c[0] * k, c[1] * k, c[2] * k, 255], (y * w + x) * 4);
  }
  const texture = new THREE.DataTexture(data, w, h);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
/** Just clear of the face it lands on, towards the lens. */
const LIFT = 0.004;
export function projectedLight(scene: Scene) {
  const throws = sceneThrows(scene), byId = new Map(scene.objects.map((o) => [o.id, o])), group = new THREE.Group();
  let map: THREE.DataTexture | undefined;
  throws.forEach(({ projectorId, lens, patches }) => {
    if (!patches.length) return;
    const position: number[] = [], uv: number[] = [], index: number[] = [];
    const quad = (p: Patch, along: (distance: number) => number) => {
      const base = position.length / 3, [u0, v0, u1, v1] = p.uv;
      for (const q of p.at) {
        const k = along(Math.hypot(q.x - lens.x, q.y - lens.y, q.z - lens.z));
        position.push(lens.x + (q.x - lens.x) * k, lens.y + (q.y - lens.y) * k, lens.z + (q.z - lens.z) * k);
      }
      uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
      index.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };
    for (const p of patches) {
      quad(p, (d) => 1 - LIFT / d);
      // A rear or two-sided surface also shows the image on its far face.
      const surface = p.id === FLOOR ? undefined : byId.get(p.id), s = surface && paramsOf(surface, "projection_surface");
      if (s && s.projection !== "front" && (p.face === "+z" || p.face === "-z")) {
        const n = rotate({ x: 0, y: 0, z: 1 }, surface.rotation), to = sub(lens, surface.position), near = Math.abs(n.x * to.x + n.y * to.y + n.z * to.z) - surface.size.depth / 2;
        quad(p, () => (near + surface.size.depth + LIFT) / near);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geometry.setIndex(index);
    map ??= testPattern();
    // Light adds up, so where two images overlap the surface is brighter.
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    mesh.userData.projectorId = projectorId;
    mesh.renderOrder = 2;
    // Studio's own light would wash the image out, so every lit patch is dimmed first, as with the house lights down.
    const dim = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide }));
    dim.renderOrder = 1;
    mesh.add(dim);
    group.add(mesh);
  });
  return group.children.length ? group : null;
}
if (!sceneOverlays.has("projected-light")) sceneOverlays.set("projected-light", projectedLight);

/** Hoist lines and cable runs, in scene space. */
export function riggingLines(scene: Scene) {
  const group = new THREE.Group(), at = (p: { x: number; y: number; z: number }) => new THREE.Vector3(p.x, p.y, p.z), hung: THREE.Vector3[] = [];
  for (const o of scene.objects) {
    const h = o.kind === "hoist" && o.visible ? hoistLines(scene, o) : null;
    if (!h) continue;
    for (const leg of h.legs) hung.push(at(h.hook), at(leg.top));
    if (h.load) hung.push(at(h.hook), at(h.load.at));
  }
  if (hung.length) group.add(lines(hung, 0xfbbf24));
  for (const run of cableRuns(scene)) if (run.path) {
    const line = lines(run.path.slice(1).flatMap((p, i) => [at(run.path![i]), at(p)]), CABLE_COLOURS[run.type]);
    line.userData.cableId = run.id;
    group.add(line);
  }
  return group.children.length ? group : null;
}
if (!sceneOverlays.has("rigging-lines")) sceneOverlays.set("rigging-lines", riggingLines);
