/**
 * Two original projects for the manual-only journey (Scenographist/model#424).
 * Everything here is written down before the browser runs: metres, degrees,
 * Y up, positions at the centre of an object. Synthetic, no real venue.
 */
export interface Piece {
  /** How a person places it: a blockout tool or a button of the equipment palette. */
  tool: { blockout: 'volume' } | { equipment: 'Truss' | 'Hung light' | 'Camera' };
  kind: string;
  /** The name the Studio gives it, and the name the person types. */
  placedAs: string;
  name: string;
  position: { x: number; y: number; z: number };
  /** Only for objects whose size is typed here; the others keep their starting size. */
  size?: { width: number; depth: number; height: number };
  material?: string;
  lock?: boolean;
}
export interface ManualProject {
  id: 'gallery' | 'event';
  title: string;
  discipline: 'interior' | 'stage';
  preset: 'exhibition-event' | 'event';
  bounds: { width: number; depth: number; height: number };
  pieces: Piece[];
  zones: { name: string; outline: [number, number][] }[];
  route: { name: string; width: number; points: [number, number][] };
  /** Where the light fade waits for Go; null when the project has no light. */
  cueStop: number | null;
  /** The package a person picks, and the files it must hold. */
  pack: { kind: 'engine' | 'stage'; label: string; files: string[] };
  /** What is still open on purpose. The export has to say so. */
  gaps: { blockout: number; noMaterial: string[] };
}

export const gallery: ManualProject = {
  id: 'gallery', title: 'Pilot gallery', discipline: 'interior', preset: 'exhibition-event',
  bounds: { width: 12, depth: 8, height: 4 },
  pieces: [
    { tool: { blockout: 'volume' }, kind: 'volume', placedAs: 'Volume 1', name: 'Display wall', position: { x: 0, y: 1.3, z: -3 }, size: { width: 5, depth: 0.2, height: 2.6 }, material: 'Painted MDF' },
    // Known gap: the client has not chosen this finish yet.
    { tool: { blockout: 'volume' }, kind: 'volume', placedAs: 'Volume 1', name: 'Plinth', position: { x: -2.5, y: 0.55, z: 1 }, size: { width: 0.6, depth: 0.6, height: 1.1 } },
  ],
  zones: [
    { name: 'Entrance', outline: [[-5.5, 0], [-3.5, 0], [-3.5, 3.5], [-5.5, 3.5]] },
    { name: 'Main wall', outline: [[-1.5, -2.5], [2.5, -2.5], [2.5, 0], [-1.5, 0]] },
  ],
  route: { name: 'Visit', width: 1.2, points: [[-4.5, 1.8], [-1, 0.2], [0.5, -1.2]] },
  cueStop: null,
  pack: { kind: 'engine', label: 'Engine', files: [
    'engine/collision.glb', 'engine/manifest.json', 'engine/scene.glb', 'experience/graphics-schedule.csv', 'experience/plan.json',
    'experience/power-av-schedule.csv', 'experience/stand-drawing.pdf', 'experience/visitor-route.csv',
    // Both come with the first material: which object has which, and what no file carries.
    'materials.json', 'package-info.json',
  ] },
  gaps: { blockout: 2, noMaterial: ['Plinth'] },
};

export const event: ManualProject = {
  id: 'event', title: 'Pilot event', discipline: 'stage', preset: 'event',
  bounds: { width: 16, depth: 12, height: 8 },
  pieces: [
    { tool: { equipment: 'Truss' }, kind: 'lighting_position', placedAs: 'LX 1', name: 'Front truss', position: { x: 0, y: 5.5, z: 2 }, lock: true },
    { tool: { equipment: 'Hung light' }, kind: 'fixture', placedAs: 'profile 1', name: 'Key light', position: { x: -2, y: 5.25, z: 2 } },
    { tool: { equipment: 'Camera' }, kind: 'camera', placedAs: 'Camera A', name: 'Wide camera', position: { x: 3, y: 1.6, z: 5 } },
  ],
  zones: [
    { name: 'Doors', outline: [[-7, 3], [-4, 3], [-4, 5.5], [-7, 5.5]] },
    { name: 'Stage front', outline: [[-3, -1], [3, -1], [3, 1.5], [-3, 1.5]] },
  ],
  route: { name: 'Audience', width: 1.8, points: [[-5.5, 4], [-2, 2], [0, 0.5]] },
  cueStop: 2,
  pack: { kind: 'stage', label: 'Stage', files: [
    'experience/graphics-schedule.csv', 'experience/plan.json', 'experience/power-av-schedule.csv',
    'experience/stand-drawing.pdf', 'experience/visitor-route.csv', 'package-info.json',
    'stage/ground-plan.pdf', 'stage/layout.dxf', 'stage/rig.mvr', 'stage/section.pdf',
    'timing/cue-sheet.csv', 'timing/timing.json',
  ] },
  gaps: { blockout: 3, noMaterial: ['Front truss', 'Key light', 'Wide camera'] },
};
