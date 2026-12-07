# S01 provider-output compatibility check

Verified on 7 December 2026 using the production Studio viewport and its
`GLTFLoader`, without a provider key or paid generation.

## Source and identity

[Meshy's Text to 3D API documentation](https://docs.meshy.ai/en/api/v2/text-to-3d)
provides a public link labelled as the original GLB returned by the API,
separate from its web-optimised preview. The tested file is the
[original Meshy 7.5 textured output](https://cdn.meshy.ai/webapp-assets/doc/try-it/v2/text-to-3d/originals/meshy-7-5-tex-2k.4c6e27d06865.glb).

| Property | Observed value |
| --- | --- |
| Bytes | 40,099,584 |
| SHA-256 | `4c6e27d06865e6bf031955cb118018478bf225f90996e002db5d13cee085d3b9` |
| GLB version | 2 |
| Generator | `pygltflib@v1.16.5` |
| Meshes / primitives | 1 / 1 |
| Triangles | 1,231,332 |
| Images | 1 embedded image, no external image URI |
| Required / used extensions | none |

## Browser result

The original bytes were loaded through Studio's normal owned asset resolver in
Chromium with software WebGL. The model rendered with its texture, produced no
page errors or measured-box fallback, and needed no Draco, Meshopt or Basis
extension decoder. Selecting it, moving it to x = 2.0 m and reading the scene
back confirmed it remained individually editable with its assigned 2.0 m box.

This tests a real provider-produced file, not a locally authored cube or a
web-optimised substitute. It does not claim compatibility with every possible
provider output or verify a fresh paid generation request. Unsupported assets
still retain the measured-box fallback with an error message.

## Reproduce

Download the public original to a local file, then run:

```sh
PROVIDER_GLB_PATH=/absolute/path/to/meshy-original.glb npm run test:e2e -- --grep 'original Meshy'
```

Install Chromium first with `npx playwright install chromium`, or set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to an installed Chromium executable.
The test checks the SHA-256, parses the extension requirements and loads the
actual bytes in the viewport. It attaches its result to the JSON test report.

The fixture is not redistributed in Git. CI skips this one optional test when
`PROVIDER_GLB_PATH` is absent; the four offline browser regressions still run.
The sample exceeds the generic upload route's 25 MB limit, so the browser test
fulfils the owned asset URL from the downloaded file. It neither changes that
upload limit nor creates a provider job. Local queue/R2 round trips remain
covered by the separate scene/export and authored-GLB tests.
