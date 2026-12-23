// SCENO-INT-14 (#594): visual comparison thresholds, pinned. They equal
// native/render/compare.ts DEFAULT_TOLERANCES (a test asserts this). A receipt
// whose comparison used any other value is refused: a threshold cannot be
// loosened after a run.
export const VISUAL_TOLERANCES = Object.freeze({ silhouetteIoU: 0.98, disagreementOutsideBand: 0.001, bandRadius: 1, materialMeanAbs: 2 });
export const METRICS = Object.freeze([
  { name: 'silhouette-iou', tolerance: 0.98, comparator: '>=' },
  { name: 'mask-disagreement-outside-edge-band', tolerance: 0.001, comparator: '<=' },
  { name: 'interior-material-mean-abs-levels', tolerance: 2, comparator: '<=' },
]);
/** Areas every receipt must list as not run, whatever it claims: no evidence in this version can clear one. */
export const REQUIRED_NOT_RUN = Object.freeze(['physical-gpu-execution', 'shader-validation', 'driver-compatibility', 'vram-and-timing', 'localised-error', 'device-attestation', 'envelope-binding']);
