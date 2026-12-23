# Calibrated layout baseline

> **Historical notice (22 December 2026, #440).** "Owned GPU worker" below means a GPU
> that Scenographist operates, including a rented machine.

The owner-only scene API accepts a same-project image and authored floor-corner marks. It does not infer marks from image pixels. Supply image dimensions, camera intrinsics, a right/down/forward orthonormal basis, a metric anchor, and four clockwise floor corners per footprint. Object height is supplied independently. Coordinates in the resulting plan use metres and Y-up.

POST the input to `/api/scenes/:id/calibrated-layout/preview`. Invalid calibration or missing metric scale refuses the proposal. Ambiguous, occluded, duplicate and inconsistent footprints are held individually. Apply via `/api/scenes/:id/calibrated-layout/apply` with the same input, the preview digest and selected mask IDs. The current scene revision and same-project asset must still match. Applied footprints are individually editable and marked visual-only. The original photo is retained.

The CPU fixture uses an authored PNG and analytically projected corners. It measures only footprint pose, dimensions and reprojection residual against known geometry. This does not qualify real-image segmentation, camera estimation or reconstruction throughput. Those require approved assets, weights and an owned GPU worker under issue #31.
