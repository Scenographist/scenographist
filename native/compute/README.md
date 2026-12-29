# CPU reference recipes

Every recipe here runs on the CPU and says `"evidence": "cpu-reference"` in its result. None uses a GPU, a model, trained weights or a network.

| Recipe | Input | Result | Checked against | Limits |
|---|---|---|---|---|
| `geometry.measure@1` | a frozen take | bounds, face area and volume of each object | authored box and frame sizes, as scene objects, native parts and an uploaded model | Volume is `null` if the surface has a gap. A group is not listed; its parts are. Overlapping parts of one mesh count twice, and area includes hidden inner faces. |
| `light.direct@1` | a frozen take and up to 1,024 points | lux at each point, with shadows | inverse-square and cosine laws, and the strength of a beam at its beam and field angles | Point sources with the renderer's beam. No reflections, gobos or measured fixture data. A planning estimate, not a lighting or safety calculation. |
| `audio.ambience@1` | none | a seamless mono 48 kHz WAV and its record | length, peak, seam and band limits of #393's two-second fixture | Sine waves, not a synthesis model. Nobody has listened to it for #393. |
| `native-calibrated-box-fit@1` | binary masks from one calibrated photo | an editable box per mask | authored boxes, within 6 cm | The method and its limits are in `shared/reconstruction/fit.ts`. Masks in the tests are drawn, not photographed. |

The first two list in `notShown` what the take holds that they leave out or simplify, such as a lamp without a known output, or a chair that is measured as a box.

`render.still@1` and `render.frame@1` in `native/render/` are CPU references too.

## Not here, and why

| Work | Blocked by |
|---|---|
| Any GPU recipe | D5 (backend), then hardware under #415 |
| Training or running a model, even a toy one | D25 (framework) for the recipes, D6 for weights and data |
| Video encoding | the FFmpeg exception in #442 |

## Evidence classes

A job names the device class it needs, and the service records the class in the result:

| Device class | Evidence | Meaning |
|---|---|---|
| `cpu` | `cpu-reference` | Ran on a CPU, whatever else is in the machine. |
| `gpu-simulated` | `simulated-gpu` | A GPU API on software such as llvmpipe or SwiftShader. |
| `gpu` | `unqualified-gpu-report` | The node reported a GPU. Nothing has checked that. |

No class means "measured on a GPU". That needs the run in the acceptance runbook. `shared/device-class.ts` holds the names that mean software. A virtual adapter hides its real device, so its slot takes CPU work only.
