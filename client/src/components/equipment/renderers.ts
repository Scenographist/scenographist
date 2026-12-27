// Viewport shapes for typed equipment (#1147), in the object's local frame. The front is +Z.
import * as THREE from "three";
import type { SceneObject } from "@shared/scene";
import { cabinetLayout, projectedImage } from "@shared/equipment/geometry";
import { paramsOf } from "@shared/equipment/schema";
import { objectRenderers } from "@/components/studio/renderers";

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
  g.add(lines([new THREE.Vector3(0, 0, d / 2), new THREE.Vector3(0, 0, d / 2 + AIM / 2)], 0xfbbf24));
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
const shapes = { loudspeaker, projector, projection_surface: projectionSurface, led_screen: ledScreen };
for (const [kind, shape] of Object.entries(shapes)) if (!objectRenderers.has(kind)) objectRenderers.set(kind, shape);
