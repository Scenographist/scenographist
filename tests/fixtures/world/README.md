# Gaussian splat compatibility fixtures

Existing data from [SharedTestModels](https://github.com/raymondyfei/SharedTestModels)
at commit `92aec9410cd3cbc661d4c4e3c5e8c78157357988`, published under CC0 1.0.
The repository README and licence were read before reuse. `LICENSE-CC0` is the
original licence. These are test fixtures, not Scenographist provider outputs.

| Local file | Original path | Bytes | SHA-256 | Points |
| --- | --- | ---: | --- | ---: |
| sample.spz | sample_gaussians_1.spz | 90 | 8896b9fa0071d26c2e2db585491cf5df64dbd737451fabaa894e8e0da459118d | 10 |

`sample.spz` is unchanged. Its gzip-decoded NGSP v2 header records ten points.
Chromium loads it through the real local streamed upload, R2, scan registration
and Studio Spark renderer, alongside an editable mesh. No generation service is
called. This tiny compatibility test is not a large-world or phone GPU benchmark.

Additional compatibility files (same CC0 source commit):

| File | Origin | Bytes | SHA-256 | Points |
| --- | --- | ---: | --- | ---: |
| sample.ply | unchanged sample_gaussians_1.ply | 4072 | 025d0b56ffc1e76f68cf21755bb15c391b26116ef29b6de26b54afd4794bf851 | 10 |
| cat.spz | unchanged a_cute_cat_float32.spz | 1997316 | 857b6c32241b6d1ff476635b5d3fb7121a2bc45f2bfc7668fad048b453be2f6b | 105128 |
| sample.ksplat | sample.ply, GaussianSplats3D0.4.7, compression0/SH0 | 5560 | 625eaf8ab1a1674a8b87a8ade0868604bd4164a27afe6fb239e22c4c5561527f | 10 |
| sample.sog | sample.ply, PlayCanvas splat-transform3.13.1, CPU/SOGv2 | 12343 | 335c8111a601c9acdd4d7dfd5838199182932b105ba87a5e30504fe4fd4fc71e | 10 |
| sample.splat | sample.ply, GaussianSplats3D0.4.7 decoded positions/scales/RGBA/quaternion packed into32-byte records | 320 | ef0850e9b894429029f4e95d8e6552c5648ca8adfbc672905ea728b4b332f124 | 10 |

The derived files are compatibility conversions, not original provider exports.
SOG command: `splat-transform -g cpu --sog-version 2 sample.ply sample.sog`
using `@playcanvas/splat-transform@3.13.1` (MIT). KSPLAT uses
`PlyParser.parseToUncompressedSplatArray(bytes, 0)` then
`SplatBufferGenerator.getStandardGenerator(0, 0).generateFromUncompressedSplatArray`
from `@mkkellogg/gaussian-splats-3d@0.4.7` (MIT), writing `bufferData` unchanged.
SPLAT uses that decoded array: six little-endian float32 position/scale values,
four RGBA bytes, then four quaternion bytes clamped after `round(q * 128 + 128)`.
The conversions discard higher-order spherical harmonics where unsupported.

All five extensions load in the actual installed Spark2.4.0 Chromium renderer
through local R2. SOG evidence is **v2**; the newer v3 uses a different quaternion
encoding and is not accepted by this integration. Header validation checks
container metadata, not every decoded point/texture. Invalid bodies can still
produce a visible renderer failure; no file is certified safe or metrically
calibrated by these checks.
