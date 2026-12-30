import type { Discipline, Scene } from "@shared/scene";

export interface SceneTemplate { name: string; discipline: Discipline; size: Scene["bounds"] }
/** Usual rooms to start from. A template fills the size and the kind of scene, nothing else. */
export const TEMPLATES: SceneTemplate[] = [
  { name: "Gallery room", discipline: "interior", size: { width: 12, depth: 8, height: 4 } },
  { name: "Stage", discipline: "stage", size: { width: 12, depth: 8, height: 6 } },
  { name: "Fair stand", discipline: "interior", size: { width: 6, depth: 4, height: 3 } },
  { name: "Black box", discipline: "stage", size: { width: 10, depth: 10, height: 5 } },
];
