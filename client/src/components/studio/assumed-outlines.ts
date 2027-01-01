/** Dashed lines around what has an assumed size, drawn like a proposal's outlines and never saved. */
import * as THREE from "three";
import type { OpenPart } from "@shared/assumed-sizes";
import type { Scene, SceneObject } from "@shared/scene";
import type { ViewportExtras } from "./viewport";

export type Outlined = Pick<SceneObject, "position" | "size" | "rotation">;
const ZERO = { x: 0, y: 0, z: 0 };

/** The boxes to outline: the room, and each unit that is drawn. `only`: the objects on the canvas, when not all are. */
export function outlinedBoxes(scene: Pick<Scene, "objects" | "bounds">, parts: OpenPart[], only?: string[]): Outlined[] {
  const open = new Set(parts.flatMap((part) => part.units.map((unit) => unit.id)));
  return [
    ...(!only && parts.some((part) => part.part === "room") ? [{ position: { ...ZERO, y: scene.bounds.height / 2 }, size: scene.bounds, rotation: ZERO }] : []),
    ...scene.objects.filter((o) => o.visible && open.has(o.id) && (!only || only.includes(o.id))).map(({ position, size, rotation }) => ({ position, size, rotation })),
  ];
}

/** One line object for them all: a scene can have hundreds. */
export function assumedOutlines(boxes: Outlined[]): ViewportExtras | undefined {
  if (!boxes.length) return undefined;
  return ({ world }) => {
    const unit = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), corners = unit.getAttribute("position");
    const points = boxes.flatMap(({ position, size, rotation }) => {
      const turn = new THREE.Euler(...[rotation.x, rotation.y, rotation.z].map(THREE.MathUtils.degToRad) as [number, number, number]);
      // Just outside the shape, or its own faces would hide the line.
      const place = new THREE.Matrix4().compose(new THREE.Vector3(position.x, position.y, position.z), new THREE.Quaternion().setFromEuler(turn),
        new THREE.Vector3(size.width + 0.02, size.height + 0.02, size.depth + 0.02));
      return Array.from({ length: corners.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(corners, i).applyMatrix4(place));
    });
    const lines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineDashedMaterial({ color: 0xf0b35b, dashSize: 0.2, gapSize: 0.1 }));
    lines.computeLineDistances();
    lines.userData.assumed = boxes.length;
    world.add(lines);
    unit.dispose();
    return () => { world.remove(lines); lines.geometry.dispose(); lines.material.dispose(); };
  };
}
