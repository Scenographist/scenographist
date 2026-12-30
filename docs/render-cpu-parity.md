# CPU render and backend-decision evidence

This work prepares the reference for #391, #392, #444 and #446. The renderer remains CPU-only. The shipped GPU registry is empty. The software-device lane awaits the #441 binary register. D5 remains open in the [owner decision register](https://github.com/Scenographist/scenographist/issues/439).

## Three decision vectors

The CPU corpus exercises the existing rasterizer and records these thresholds before any software-device run.

| Kernel | Fixture | Candidate tolerance to apply before scoring |
| --- | --- | --- |
| Coverage | Two triangles share the diagonal of a 4 × 4 pixel square in an 8 × 8 buffer. | Exact 16-pixel occupancy with no hole or pixels outside the square. Triangle ownership along the internal shared edge is unscored. |
| Depth test | Two overlapping draws at inverse depth 1/25, then a nearer draw. Draw order is also reversed. | Exact integer object IDs at the nominated interior sample. Equal stored depth keeps the earlier draw. Nearer stored depth wins. |
| Nearest texture sampling | Four distinct linear RGB texels. Each sampled position is inside its texel and the traced geometry. | Exact RGB in the fixture's representable binary fractions. The vector uses nearest sampling without color conversion or blending. |

The equal-depth case originally replaced the earlier drawable when the stored float32 inverse depth rounded down. The CPU now compares at stored precision. The existing preview and final decoded RGB hashes are unchanged relative to main on the tested runtime.

| Candidate | Observed runs | Inputs needed before comparison |
| --- | --- | --- |
| Headless WebGPU over software Vulkan | Pending | Exact implementation, loader, shader toolchain, Vulkan device, hashes, build provenance and approved #441 entries. |
| Raw headless Vulkan over the same software device | Pending | Exact loader, shader compiler, software device, hashes, build provenance and approved #441 entries. |

The reviewer must record the licence evidence for the chosen binaries before a CI job uses them. Software-device runs can report parity evidence. Physical timing, memory and driver acceptance belong to a separately approved hardware test. Twelve accelerated kernels and any driver redistribution remain gated by D5 and D24.

## Image readback and recovery

The spec-rgb8.png fixture was assembled with literal scanline bytes and Python's standard chunk and deflate routines, independently of the repository writer. Its 2 × 5 truecolor raster uses PNG filters 0 through 4. The spec-half-rgb.exr fixture was assembled from literal little-endian header fields and half-word sample values. It has RGB pixels [1, 0.5, 2] and [-2, 0.25, 4]. The comparison contract covers bounded RGB8 PNG and flat uncompressed RGB HALF EXR. [PNG specification](https://www.w3.org/TR/png-3/) · [OpenEXR layout](https://openexr.com/en/latest/OpenEXRFileLayout.html)

The off-node still comparison requires the released candidate digest separately from the node's metadata and scores no pixels on a mismatch. Thresholds remain silhouette IoU ≥ 0.98, disagreement outside the one-pixel edge band ≤ 0.1% and interior mean difference ≤ 2 display levels. The portable fixture pins decoded RGB. Compressed PNG hashes are pinned for one recorded Linux runtime. Both pins were made again when the fixture became a compiled take (#445). They have not been checked on macOS since. Repeated rendering on the same runtime must produce identical bytes.

The ImageIO receipt below was made with the earlier fixture, before #445. It invokes Apple sips 316 to decode both stills and all 24 EXR frames to PNG, then checks each decoded size. The 24/1 manifest covers one second. A simulated interruption truncates frame 12, only that frame is repaired, and the other 23 digests are unchanged. A film application's timeline import and color transform, actual controlled GPU execution, and the authorized release path remain outstanding.

Run the portable verification:

    node --import tsx --test native/render/backend-compare.test.ts native/render/image-fixtures.test.ts native/render/kernel-corpus.test.ts

Regenerate the optional ImageIO evidence on macOS:

    node --import tsx scripts/native-render/fixture-receipt.ts <new-receipt.json>

[Measured ImageIO receipt](evidence/native-render/imageio-receipt.json)
