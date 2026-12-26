/**
 * Grey true-scale meshes for the eight Blockout kinds (#7), registered in the
 * viewport's renderer registry. Each mesh is centred on the object's position,
 * like the base box, so the object's box and the mesh coincide.
 */
import * as THREE from "three";
import { FIGURE_HEIGHT, stairSteps, type SceneObject } from "@shared/scene";
import { objectRenderers } from "./renderers";

const grey = (color = 0x8a908d, opacity = 1) =>
  new THREE.MeshStandardMaterial({
    color,
    roughness: 0.9,
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity === 1,
  });
const box = (o: SceneObject, color?: number, opacity?: number) =>
  new THREE.Mesh(
    new THREE.BoxGeometry(o.size.width, o.size.height, o.size.depth),
    grey(color, opacity),
  );

function stair(o: SceneObject) {
  const { width, depth, height } = o.size;
  const p = o.params as { riser: number; going: number };
  const steps = stairSteps(height, p.riser),
    rise = height / steps,
    going = Math.min(p.going, depth / steps);
  const group = new THREE.Group(),
    material = grey(0x8a908d);
  for (let i = 0; i < steps; i++) {
    // Each step is a solid block from the floor; the top step meets the landing.
    const h = rise * (i + 1),
      d = i === steps - 1 ? depth - going * i : going;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, h, d), material);
    mesh.position.set(0, -height / 2 + h / 2, -depth / 2 + going * i + d / 2);
    group.add(mesh);
  }
  return group;
}

function ramp(o: SceneObject) {
  const { width, depth, height } = o.size;
  const shape = new THREE.Shape();
  shape.moveTo(-depth / 2, -height / 2);
  shape.lineTo(depth / 2, -height / 2);
  shape.lineTo(depth / 2, height / 2);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: false,
  });
  // Shape x → +z (rising toward the back), extrusion → x, centred.
  geometry.rotateY(-Math.PI / 2);
  geometry.translate(width / 2, 0, 0);
  return new THREE.Mesh(geometry, grey());
}

function opening(o: SceneObject) {
  const group = new THREE.Group();
  // An opening as deep as its wall shares the wall's faces: draw it in front of
  // them, or the two flicker through each other.
  const fill = box(o, 0x1c2321, 0.35);
  Object.assign(fill.material, { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  group.add(fill);
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(
      new THREE.BoxGeometry(o.size.width, o.size.height, o.size.depth),
    ),
    new THREE.LineBasicMaterial({ color: 0xd8dedb }),
  );
  group.add(edges);
  return group;
}

/** A 1.75 m human proxy scaled to the object's box. */
function figure(o: SceneObject) {
  const group = new THREE.Group(),
    material = grey(0xb6bcb9);
  const scale = o.size.height / FIGURE_HEIGHT;
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16, 0.13, 1.4, 10),
    material,
  );
  body.position.y = 0.7;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.175, 12, 12), material);
  head.position.y = 1.575;
  group.add(body, head);
  group.scale.setScalar(scale);
  group.position.y = -o.size.height / 2;
  return group;
}

export function registerPrimitiveRenderers() {
  const renderers: [string, (o: SceneObject) => THREE.Object3D][] = [
    ["wall", (o) => box(o, 0x9aa09d)],
    ["platform", (o) => box(o)],
    ["column", (o) => box(o, 0x9aa09d)],
    ["volume", (o) => box(o, 0x8a908d, 0.35)],
    ["stair", stair],
    ["ramp", ramp],
    ["opening", opening],
    ["figure", figure],
  ];
  for (const [kind, render] of renderers) objectRenderers.set(kind, render);
}
registerPrimitiveRenderers();
