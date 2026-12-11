/**
 * #417 local two-room fixture. Original, synthetic geometry built here, not
 * from a production scene: two 6 m rooms either side of wall "wall-ab" at
 * x = 0, one 1.0 × 2.1 m doorway "door-ab" centred on z = 0. Coefficients are
 * authored for the test with their basis; none is measured.
 */
import type { MaterialCoefficient, PortalInput } from "@shared/sound/portal";

export const ROOMS = {
  a: {
    id: "room-a",
    outline: [
      { x: -6, z: -3 },
      { x: 0, z: -3 },
      { x: 0, z: 3 },
      { x: -6, z: 3 },
    ],
  },
  b: {
    id: "room-b",
    outline: [
      { x: 0, z: -3 },
      { x: 6, z: -3 },
      { x: 6, z: 3 },
      { x: 0, z: 3 },
    ],
  },
};

export const SURFACES = {
  wall: "wall-ab",
  door: "door-ab",
  floorA: "floor-a",
  floorB: "floor-b",
} as const;

export const MATERIALS: Record<string, MaterialCoefficient> = {
  "mat-stud-wall": {
    id: "mat-stud-wall",
    transmissionLossDb: 45,
    units: "dB transmission loss",
    status: "authored",
    basis:
      "Designer's stated single-number value for a double stud wall; illustrative",
  },
  "mat-door-leaf": {
    id: "mat-door-leaf",
    transmissionLossDb: 20,
    units: "dB transmission loss",
    status: "authored",
    basis:
      "Designer's stated single-number value for a hollow-core leaf; illustrative",
  },
};

/** Source 3 m into room A, listener 3 m into room B, both 1.5 m up: the path crosses the doorway's centre. */
export function twoRoom(over: Partial<PortalInput> = {}): PortalInput {
  return {
    projectId: "proj_sound",
    geometryRevision: 12,
    wall: { id: SURFACES.wall, x: 0, materialId: "mat-stud-wall" },
    portal: {
      id: SURFACES.door,
      wallId: SURFACES.wall,
      z0: -0.5,
      z1: 0.5,
      y0: 0,
      y1: 2.1,
      open: true,
      leafMaterialId: "mat-door-leaf",
    },
    materials: { ...MATERIALS },
    source: { x: -3, y: 1.5, z: 0 },
    listener: { x: 3, y: 1.5, z: 0 },
    ...over,
  };
}

export const withPortal = (
  input: PortalInput,
  over: Partial<NonNullable<PortalInput["portal"]>>,
): PortalInput => ({
  ...input,
  portal: { ...input.portal!, ...over },
});
