/**
 * #31 fixture: what gpu/sam3d returns for a two-object photo (contract 2).
 * Poses are in camera space (x right, y down, z forward), estimated units.
 * Synthetic contract fixture, not a recorded GPU reconstruction. GLB local
 * axes are Y-up; the upright camera-space rotation is a half-turn about X.
 * - "chair-1": upright, 2 m in front of the camera, 0.5 m right, its base
 *   1.2 m below the camera (centre 0.75 m below: y = +0.75).
 * - "table-1": turned 90° about the camera's y axis, 3 m away.
 */
export const hostFixture = {
  version: 2,
  frame: "opencv",
  objects: [
    {
      id: "chair-1",
      label: "Chair",
      confidence: 0.88,
      glb: "chair-1.glb",
      ply: "chair-1.ply",
      rotation_wxyz: [0, 1, 0, 0],
      translation: [0.5, 0.75, 2],
      extent: [0.5, 0.9, 0.5],
    },
    {
      id: "table-1",
      label: "Table",
      confidence: 0.7,
      glb: "table-1.glb",
      rotation_wxyz: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
      translation: [-0.5, 0.825, 3],
      extent: [1.2, 0.75, 0.6],
    },
  ],
};
