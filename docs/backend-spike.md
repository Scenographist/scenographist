# Accelerated backend spike (#444)

Evidence for owner decision D5 in #439. This record recommends neither candidate. D5 counts only once the owner writes it in the register.

**All results come from a software device: a CPU program that behaves like a GPU. They show whether pixels are correct. They are not GPU evidence and say nothing about speed.**

## What ran

Both candidates are Rust programs in `scripts/backend-spike/` and run the same shader (`kernels.wgsl`).

- **A, `webgpu`:** WebGPU without a window, over Vulkan, through wgpu 31.0.1.
- **B, `vulkan`:** Vulkan 1.0 called directly through ash 0.38.0. naga 31.0.1 translates the shader to SPIR-V.

Device: SwiftShader, from the preinstalled Chrome for Testing 158.0.8127.88. Run on 23 December 2026 in a development container, **not in CI**.

The limits in `tolerances.json` were committed before either candidate was built. The comparison reads raw buffers and uses no ffmpeg or ffprobe.

## Results

| Kernel | Case | Limit | A | B |
| --- | --- | --- | --- | --- |
| coverage | square with a shared diagonal | 0 wrong pixels off an edge | 0 | 0 |
| coverage | sides exactly on pixel centres | 0 wrong pixels off an edge | 0 (7 on an edge) | 0 (7 on an edge) |
| depth-test | equal depth, both draw orders | 0 wrong ids | 0 | 0 |
| depth-test | nearer surface, both draw orders | 0 wrong ids | 0 | 0 |
| texture-nearest | four texels | 0 difference | 0 | 0 |
| all, as ids | reference still geometry, 320×180 | 0.5% of pixels, within 1 px of a boundary | 41 px (0.071%) | 34 px (0.059%) |

- Every case passed on both candidates.
- The still's scene became a compiled take in #445. On 29 December 2026 both candidates ran again with it, on another software device (llvmpipe, Mesa 25.2.8). Every case passed. The still had 0 wrong pixels of 57,600, and the 7 edge pixels were the same.
- The 7 edge pixels are the expected fill-rule difference. The CPU reference includes every edge; both candidates leave out some pixels whose centre lies exactly on one.
- The last row checks instance ids only. Lighting, proxy hatching, sample accumulation and display encoding are not covered; they belong to #446.
- The depth cases compare only pixels that both images cover (10 per case).

**Controls.** Changing A's depth rule to "greater or equal" failed both equal-depth cases. Removing B's y-axis correction failed the texture and still cases. `native/render/backend-spike.test.ts` also checks that the comparison rejects holes, extra pixels, blended texels, flipped images and empty images.

## All twelve kernels

On 25 December 2026 both candidates also ran all twelve kernels of [the kernel specification](render-kernels.md) as compute shaders, on the same software device. The limits were committed first. Both passed every case, with identical results.

| Kernel | Records | Scored | Largest difference, as a share of its limit |
| --- | --- | --- | --- |
| world-to-view | 512 | 512 | 34% |
| near-clip | 261 | 261 | 15% |
| perspective-project | 320 | 320 | 12% |
| coverage | 1,033 | 1,022 | below 1% |
| depth-test | 515 | 515 | exact |
| perspective-correct-interpolation | 256 | 256 | 8% |
| texture-nearest | 518 | 515 | exact |
| lambert-point-lights | 260 | 260 | 3% |
| proxy-hatch | 2,986 | 2,986 | 12% |
| sample-accumulate | 128 | 128 | exact |
| id-pass | 516 | 516 | exact |
| display-encode | 259 | 259 | exact |

Coverage includes 6 records that lie on a side shared by two triangles. They are checked in pairs, so they do not count as scored.

**Controls.** Five deliberate mistakes were put into the shader, one at a time. Four failed as they should: camera subtracted last, the later of two equal depths, a light at the point not skipped, and ids stored as floats. The fifth, a stripe without its remainder correction, still passed, because this device divides exactly on those values. The CPU test does reject that mistake.

**What this does not show.** These shaders compute coverage and depth themselves. The product's renderer would use the device's own rasteriser, which only the first table exercises. This device reports 4 bits of sub-pixel precision, below the 8 that the specification asks of a real GPU.

[The record](evidence/native-render/backend-kernels.json)

### A lamp's beam and texture wrap

On 29 December 2026 two kernels were added, `beam-shape` and `texture-wrap`. Their limits were committed first. Both candidates then ran all fourteen kernels on another software device (llvmpipe, Mesa 25.2.8), and every case passed at the first run.

| Kernel | Records | Scored | Largest difference, as a share of its limit |
| --- | --- | --- | --- |
| beam-shape | 1,792 | 1,792 | 29% |
| texture-wrap | 672 | 672 | 50% |

**Controls.** Three mistakes failed as they should: the angle from `acos`, a linear fall-off, and a remainder that keeps the sign. The fourth, a power that may overflow, still passed, because this device handles infinity. WGSL does not promise that, so the specification still forbids it, and no test here catches it.

[The receipt](evidence/native-render/kernel-receipt-software-2026-12-29.json)

## What each candidate brings

| Item | A | B | Origin | Stated licence |
| --- | --- | --- | --- | --- |
| Crates on Linux x86-64 | 64 | 35 | Built from source, pinned by checksum in `Cargo.lock` | See below |
| Vulkan loader, `libvulkan.so.1` | yes | yes | Prebuilt, source revision **unverified** | Apache-2.0, **unverified** |
| SwiftShader, `libvk_swiftshader.so` | test only | test only | Prebuilt, source revision **unverified** | Apache-2.0, **unverified** |
| Rust 1.97.0 | build only | build only | Prebuilt | MIT OR Apache-2.0, **unverified** |
| NVIDIA driver on a rented node | yes | yes | Prebuilt, proprietary | Decision D24 |

SHA-256 of the prebuilt files used:

```text
df8a67373ad2d0afbef58ae10896796deb11419e7538cd1d32885eb41d0733b2  libvk_swiftshader.so
620dc6e30d842e4e62b00a01b38a3b084d2b24a41d45b77af42a9b89db9b04cc  libvulkan.so.1
```

- Of the crates, 35 serve both candidates. A adds 29 more, mainly wgpu's own layers and a memory allocator.
- The crates state MIT, Apache-2.0, ISC, Zlib, BSD-2-Clause or Unlicense, alone or as alternatives. The exception is `unicode-ident`, which adds Unicode-3.0. It is used only while building, and Unicode-3.0 is **not on the approved list**. These are the licences stated in package metadata; the licence texts were not read.
- B could translate its shaders at build time and leave naga out of the bundle. That was not tried.

**Worker bundle.** Either candidate would add one compiled renderer and the Vulkan loader. Under #447 each must be built from pinned source or mirrored by digest. SwiftShader and the Rust toolchain would not enter it.

**Driver.** A Vulkan path and a CUDA path both depend on NVIDIA's proprietary driver on NVIDIA hardware. No CUDA code was written.

## Differences seen while writing them

- A checks API use and handles memory, image layouts and synchronisation itself. B does each of these by hand, and no Vulkan validation layer was available to check it.
- B is about twice as much code as A for the same drawing.
- A is limited to what WebGPU exposes. B can use any Vulkan feature the driver offers.

## Still open in #444

- **CI.** #444 needs both candidates to run in CI and every binary to be registered first. The register now lists them as `unverified`, so no CI job is added here. It needs the licences and prebuilt files above accepted in #441, or SwiftShader and the loader built from pinned source.
- **D5** is the owner's decision. This result does not favour either candidate. The product's own kernels (#446) start after D5.

## Run it

Needs Rust and a folder holding SwiftShader and a Vulkan loader. Cargo downloads the pinned crates from crates.io.

```bash
cargo build --locked --manifest-path scripts/backend-spike/Cargo.toml --target-dir /tmp/backend-spike
```

```bash
DEVICE=<folder with libvk_swiftshader.so and vk_swiftshader_icd.json>
for c in webgpu vulkan; do
  LD_LIBRARY_PATH=$DEVICE VK_DRIVER_FILES=$DEVICE/vk_swiftshader_icd.json \
    node --import tsx scripts/backend-spike/compare.ts /tmp/backend-spike/debug/backend-spike $c
  LD_LIBRARY_PATH=$DEVICE VK_DRIVER_FILES=$DEVICE/vk_swiftshader_icd.json \
    node --import tsx scripts/backend-spike/conformance.ts /tmp/backend-spike/debug/backend-spike $c
done
```
