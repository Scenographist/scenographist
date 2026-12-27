// Viewport shapes for the lens object kinds. Each returns geometry in the
// object's local frame (the viewport places and rotates the root).
import { trussTubes, tubeRadius } from "@shared/equipment/rigging";
import { lattice } from "@/components/equipment/lattice";
import * as THREE from "three";
import type { SceneObject } from "@shared/scene";
import type { CameraParams, LedWallParams } from "@shared/lens/film/schema";
import type { FixtureParams, LightingPositionParams, SeatingBlockParams } from "@shared/lens/stage/schema";
import { cameraOptics, ledWallPoint } from "@shared/lens/film/optics";
import { deriveSeats } from "@shared/lens/stage/sightlines";
import { unrotate } from "@shared/lens/geometry";
import { objectRenderers } from "@/components/studio/viewport";

const line = (points: THREE.Vector3[], color: number) =>
  new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color }));
const solid = (color: number, opts: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...opts });

/** Camera body plus a 2 m frustum wireframe at the shot's gate. */
function camera(o: SceneObject) {
  const p = o.params as CameraParams;
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.18, 0.32), solid(0x2c3e50)));
  const { horizontal, vertical } = cameraOptics(p);
  const d = 2,
    w = d * Math.tan(THREE.MathUtils.degToRad(horizontal / 2)),
    h = d * Math.tan(THREE.MathUtils.degToRad(vertical / 2));
  const o0 = new THREE.Vector3();
  const c = [
    new THREE.Vector3(-w, -h, -d),
    new THREE.Vector3(w, -h, -d),
    new THREE.Vector3(w, h, -d),
    new THREE.Vector3(-w, h, -d),
  ];
  g.add(line([o0, c[0], o0, c[1], o0, c[2], o0, c[3], c[0], c[1], c[1], c[2], c[2], c[3], c[3], c[0]], 0x6ee7b7));
  return g;
}
function ledWall(o: SceneObject) {
  const p = o.params as LedWallParams;
  const local = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: o.size };
  const cols = 48,
    positions: number[] = [],
    index: number[] = [];
  for (let i = 0; i <= cols; i++) {
    const t = -p.arc / 2 + (i / cols) * p.arc;
    for (const hh of [0, p.height]) {
      const q = ledWallPoint(local, p, t, hh);
      positions.push(q.x, q.y, q.z);
    }
  }
  for (let i = 0; i < cols; i++) {
    const a = i * 2;
    index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, solid(0x1d4ed8, { emissive: 0x1e3a8a, emissiveIntensity: 0.6, side: THREE.DoubleSide }));
}
function seatingBlock(o: SceneObject) {
  const p = o.params as SeatingBlockParams;
  const g = new THREE.Group();
  const seat = new THREE.BoxGeometry(p.seatSpacing * 0.8, 0.45, p.rowSpacing * 0.5);
  const mat = solid(0x7f1d1d);
  const zero = { ...o, position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } };
  for (const s of deriveSeats(zero)) {
    const m = new THREE.Mesh(seat, mat);
    m.position.set(s.eye.x, s.eye.y - p.eyeHeight + 0.225 - o.position.y, s.eye.z);
    g.add(m);
  }
  return g;
}
function lightingPosition(o: SceneObject) {
  const p = o.params as LightingPositionParams;
  if (p.type === "truss") return lattice(trussTubes(o.size, { type: "straight", section: "square" }), tubeRadius(o.size));
  return new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, p.length, 8).rotateZ(Math.PI / 2), solid(0x9ca3af));
}
/** Fixture body with a spot light aimed at its focus point. */
function fixture(o: SceneObject) {
  const p = o.params as FixtureParams;
  const g = new THREE.Group();
  const focus = unrotate(
    { x: p.focus.x - o.position.x, y: p.focus.y - o.position.y, z: p.focus.z - o.position.z },
    o.rotation,
  );
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.35, 12), solid(0x111827));
  body.lookAt(new THREE.Vector3(focus.x, focus.y, focus.z));
  body.rotateX(Math.PI / 2);
  g.add(body);
  const spot = new THREE.SpotLight(new THREE.Color(p.colour), 40, 0, THREE.MathUtils.degToRad(p.beamAngle / 2), 0.3, 1.5);
  spot.target.position.set(focus.x, focus.y, focus.z);
  g.add(spot, spot.target);
  return g;
}
function masking(o: SceneObject) {
  return new THREE.Mesh(new THREE.BoxGeometry(o.size.width, o.size.height, Math.max(o.size.depth, 0.02)), solid(0x0a0a0a, { roughness: 1 }));
}
const lensRenderers: [string, (o: SceneObject) => THREE.Object3D][] = [
  ["camera", camera],
  ["led_wall", ledWall],
  ["seating_block", seatingBlock],
  ["lighting_position", lightingPosition],
  ["fixture", fixture],
  ["masking", masking],
];
for (const [kind, fn] of lensRenderers) if (!objectRenderers.has(kind)) objectRenderers.set(kind, fn);
