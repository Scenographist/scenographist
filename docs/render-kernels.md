# The render kernels: specification and conformance

What each step of the renderer must do, on any backend, for [#446](https://github.com/Scenographist/scenographist/issues/446) and [#444](https://github.com/Scenographist/scenographist/issues/444). **No GPU renderer exists in the product, and this page does not choose a backend.** That is owner decision D5 in [#439](https://github.com/Scenographist/scenographist/issues/439).

| File | Purpose |
| --- | --- |
| `native/render/kernels/spec.json` | The numbers. This page repeats them, and a test compares the two. |
| `native/render/kernels/reference.ts` | Each kernel on the CPU in float64 |
| `native/render/kernels/conformance.ts` | Fixed test cases and the pass rules |
| `native/render/kernels/input-rules.ts` | What the host refuses, and how it splits work |
| `native/render/kernels/qualify.ts` | Runs a candidate within limits and writes the receipt |
| `scripts/backend-spike/` | The two candidates, for comparison only |

The CPU kernels, run in order, give the same image as the renderer, bit for bit, on a compiled take with lamp beams and with repeated and mirrored textures.

The first twelve kernels are from 25 December 2026, and their limits, cases and pinned digests have not changed. `beam-shape` and `texture-wrap` were added on 29 December, because every lamp in a real take has a beam. A GPU receipt of #594 lists the first twelve only, so it says nothing about the two new ones. [Results for both candidates](backend-spike.md#all-twelve-kernels).

## Common rules

- **Precision.** Inputs and outputs are float32 or int32. `u` is 2⁻²³, the largest relative error of one correctly rounded WGSL operation: WGSL lets a device round either way. Each limit counts the operations it covers.
- **Input outside its range.** The host refuses it before any dispatch, with a reason. `input-rules.ts` holds one rule for each valid range below, and a test feeds each kernel wrong input.
- **Workgroups.** One record is one invocation, and invocations share nothing, so the workgroup size cannot change a result. A dispatch stays within what every conforming device accepts: at most 128 invocations in a workgroup, 65,535 workgroups, and 128 MiB in one storage binding. The host splits larger work.
- **Where those three come from.** Read again on 25 December 2026 from the WebGPU specification, the same bytes as pinned in `spec.json`. 65,535 and 134,217,728 bytes are its defaults. For invocations it says 256, or 128 in compatibility mode, and Vulkan 1.0 guarantees 128, so 128 holds everywhere. They stay a proposal of this page until the owner accepts the backend's requirements in #446.
- **Fixtures.** They come from seed 446, and those of the two added kernels from seed 447. `spec.json` pins a SHA-256 of all inputs and of all expected outputs, so a changed case or reference fails a test.
- **Not-a-number and infinity.** The host refuses them before any dispatch. WGSL lets a device assume they never occur, so a check in the shader proves nothing.
- **Order.** WGSL lets a device reorder and fuse arithmetic. Where that matters, the kernel says so.
- **Unscored records.** A sample closer to a decision boundary than the stated band may go either way. The report counts these records.
- **Refused devices.** Vulkan guarantees 4 bits of sub-pixel precision, and the 1/256 px edge band needs 8. A device offered as GPU evidence must report `subPixelPrecisionBits` of 8 or more. The software test device reports 4.
- **Failure.** A kernel outside its limit fails the backend. Record the kernel and the number, and never loosen the limit after a run.

In the shapes, `f:` is float32, `i:` is int32, and `[3]` is three values.

## Qualifying a device

`native/render/kernels/qualify.ts` runs the kernels in a separate program and writes a receipt. The program is not trusted:

- Input is checked, split and counted before it starts. Too many records or bytes are refused.
- At the time limit the program and everything it started are killed. The receipt then says `not-finished`.
- The results are judged on the host against the float64 reference. Everything runs twice, and a device that changes between the runs counts against it.
- The receipt names the device, driver, vendor and device numbers and limits, and the digests of the program, the specification and the fixtures.
- `evidence` is never "GPU" for a software or virtual device, whatever it calls itself, nor when a number is missing or sub-pixel precision is below 8 bits. The best value is `gpu-reported`: the driver says so. It becomes evidence only with the operator's record of the machine (#391, #415).

**No GPU has been qualified.** On a software device all fourteen kernels pass, and the receipt says `software-or-unknown-device`: [receipt of 29 December](evidence/native-render/kernel-receipt-software-2026-12-29.json), and [the earlier one](evidence/native-render/kernel-receipt-software.json) for the first twelve.

On an authorised machine with a GPU, a Vulkan driver and Rust, use the comparison program from #444. It downloads its pinned crates from crates.io, so build it before the machine is cut off:

```bash
cargo build --locked --manifest-path scripts/backend-spike/Cargo.toml --target-dir /tmp/backend-spike
```

```bash
node --import tsx scripts/backend-spike/conformance.ts /tmp/backend-spike/debug/backend-spike webgpu kernel-receipt.json --hardware
```

It ends with exit code 0 only if every kernel passes and the driver reports a real GPU. Without a GPU it refuses and does not fall back. Keep the receipt with the output of `nvidia-smi`, the provider's own record of the machine and the name of the operator.

This qualifies the arithmetic. The rasteriser, a whole still and speed are separate steps in #446 and #391.

## Kernels

### world-to-view

- **Parameters:** camera position, right, up, forward (metres; unit vectors)
- **In:** f:world[3]
- **Out:** f:view[3] = right, up, depth
- **Valid range:** coordinates within 1000 m of the origin
- **Limit:** 4u · Σ|d·axis|, d = world − camera
- **Failure behaviour:** Subtract the camera before the dot product. Otherwise a scene far from the origin loses the digits that place it.

### near-clip

- **Parameters:** near (0.001 to 100 m)
- **In:** f:3 × (view[3], world[3], uv[2])
- **Out:** i:count, f:4 × (view[3], world[3], uv[2]), unused vertices 0
- **Valid range:** coordinates within 1000 m
- **Limit:** count exact; each value 8u · (|a| + |b|) of the edge's two ends
- **Failure behaviour:** Depth equal to near is kept. A triangle wholly in front of the plane gives count 0, never a stale vertex.

### perspective-project

- **Parameters:** tan(fov/2), aspect, width, height
- **In:** f:view[3]
- **Out:** f:x, y (pixels), 1/depth
- **Valid range:** depth from 0.001 to 2000 m
- **Limit:** x: 8u · (|sx| + 1) · width; y the same with height; 1/depth: 4u relative. At 4096 px that is 1/256 px inside the frame
- **Failure behaviour:** Runs only after near-clip, so depth is never 0. Results beyond 32,768 px must be clipped to a guard band before coverage.

### coverage

- **Parameters:** none
- **In:** f:3 × (x, y), sample x, y
- **Out:** i:covered, f:barycentric[3], 0 when not covered
- **Valid range:** pixels within ±32,768; either winding
- **Limit:** decision exact when the sample is more than 1/256 px from every edge; barycentrics (1/256 px) · Σ 1/height
- **Failure behaviour:** A triangle without area covers nothing. A sample on an edge shared by two triangles must be covered by at least one of them. The CPU covers it with both, and Vulkan requires exactly one.

### depth-test

- **Parameters:** none
- **In:** 4 × (f:1/depth, i:id), in draw order, 1/depth 0 = no fragment
- **Out:** f:stored 1/depth, i:id, -1 = nothing
- **Valid range:** 1/depth from 0 to 1000
- **Limit:** exact, bit for bit
- **Failure behaviour:** Compare at float32. Equal depth keeps the earlier draw. A 24-bit or 16-bit depth target fails.

### perspective-correct-interpolation

- **Parameters:** none
- **In:** f:barycentric[3], 1/depth[3], 3 × uv[2], 3 × world[3]
- **Out:** f:uv[2], world[3]
- **Valid range:** barycentrics 0 to 1, 1/depth above 0
- **Limit:** 16u · largest |value| at the three corners
- **Failure behaviour:** Linear interpolation in screen space fails.

### texture-nearest

- **Parameters:** width, height, linear RGB texels
- **In:** f:u, v
- **Out:** f:rgb
- **Valid range:** any finite u, v; 1 to 4096 texels a side
- **Limit:** exact, when u and v are more than 1/256 texel from a texel boundary
- **Failure behaviour:** Clamp at the edge, no wrap, no blending, no mipmaps, no second sRGB decode. u = 1 reads the last texel.

### lambert-point-lights

- **Parameters:** camera position, ambient, exposure, lights × (position, linear colour, candela)
- **In:** f:albedo[3], world[3], unit normal[3], i:unlit
- **Out:** f:rgb
- **Valid range:** 0 to 64 lights, 0 or more candela, light at least 1 mm away or exactly at the point
- **Limit:** exposure · (4u · ambient · albedo + 32u · Σ albedo · colour · cd / (π d²)); unlit exact
- **Failure behaviour:** A light exactly at the point adds nothing: the device must not divide by zero, because WGSL does not define the result. A light behind the surface adds nothing. Unlit ignores ambient and exposure.

### proxy-hatch

- **Parameters:** none
- **In:** f:rgb, sample x, y, i:proxy
- **Out:** f:rgb
- **Valid range:** sample positions 0 to 8192
- **Limit:** which stripe: exact; colour 2u · (|value| + 1); not a proxy: exact
- **Failure behaviour:** Pixel centres fall exactly on stripe edges (x + y = 6k), and WGSL division may be 2.5 units off. After the division, correct the stripe with the exact remainder.

### sample-accumulate

- **Parameters:** sample count n (1, 4, 9, … 64)
- **In:** f:64 × rgb, unused samples 0
- **Out:** f:rgb
- **Valid range:** 0 to 65,504 (the half-float limit)
- **Limit:** (n + 3)u · mean
- **Failure behaviour:** The host supplies the sample offsets (sampleOffsets in raster.ts). The device never generates them. Average in linear light, before display-encode.

### id-pass

- **Parameters:** none
- **In:** i:pixel x, y, 2 × (f:3 × (x, y, 1/depth), i:id)
- **Out:** i:id, -1 = background
- **Valid range:** as coverage; ids 0 to 2^31 − 1
- **Limit:** exact, when the centre is more than 1/256 px from every edge and the two depths differ by more than 32u or the triangles are identical
- **Failure behaviour:** Always samples the pixel centre, whatever the colour pass's offsets. A float target fails: it cannot hold 16,777,217.

### display-encode

- **Parameters:** none
- **In:** f:rgb
- **Out:** i:rgb, 0 to 255
- **Valid range:** any finite value
- **Limit:** exact, except 1 code when the exact value lies within 1/512 code of a rounding boundary
- **Failure behaviour:** Clamp to 0–1 before the curve, encode once, after accumulation. An sRGB render target that encodes again fails.

### beam-shape

- **Parameters:** light position, axis (unit), half beam angle (radians), exponent n (0 = an even cone)
- **In:** f:world[3]
- **Out:** f:share of the light's candela, 1 on the axis
- **Valid range:** beam 1° to 120°, n 0 or 0.2 to 1300, coordinates within 1000 m, point at least 1 mm from the light
- **Limit:** what an angle error of 24u rad changes, plus s · u · (5q(n|log2 r| + n + 1) + 2q + 3) + 2^-60, with r = angle / half, q = ln 2 · r^n, s = e^-q; an even cone is exact more than 24u rad from its edge
- **Failure behaviour:** WGSL lets acos and atan2 be 4096 units off. Take the angle from |axis × L| and axis · L with an arctangent made of basic operations. Keep n · log2 r at or below 7: past that the power overflows, and WGSL does not define infinity. Multiply the candela of lambert-point-lights by the result, once per light.

### texture-wrap

- **Parameters:** wrap across, wrap down: 0 clamp, 1 repeat, 2 mirror
- **In:** f:u, v
- **Out:** f:u, v for texture-nearest
- **Valid range:** u, v within ±1,000,000
- **Limit:** clamp exact, repeat 1u, mirror 4u; below the 1/256 texel band of texture-nearest at 4096 texels
- **Failure behaviour:** Use floor. A remainder that keeps the sign breaks every position below 0. Runs before texture-nearest, which still clamps.
