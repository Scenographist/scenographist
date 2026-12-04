/** #22 fixture: a layout result in the product's own shape (shared/image-layout.ts). */
export const layoutFixture = {
  scale: 2,
  objects: [
    {
      id: "sofa",
      label: "Sofa",
      centre: { x: -1, y: 0.25, z: 0 },
      size: { width: 1, depth: 0.45, height: 0.5 },
      rotation: { x: 0, y: 0, z: 0 },
      confidence: 0.92,
    },
    {
      id: "table",
      label: "Table",
      centre: { x: 1, y: 0.2, z: 0 },
      size: { width: 0.6, depth: 0.6, height: 0.4 },
      rotation: { x: 0, y: 0, z: 0 },
      confidence: 0.8,
    },
    {
      id: "lamp",
      centre: { x: 1.5, y: 0.5, z: 1 },
      size: { width: 0.2, depth: 0.2, height: 1 },
      rotation: { x: 0, y: 0, z: 0 },
    },
  ],
};
