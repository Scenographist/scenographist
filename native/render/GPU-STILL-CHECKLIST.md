# Owned-GPU still proof: offline operator checklist (#391)

**Status: not run.** No owned GPU was available to Session 07. The CPU
fixture results in `README.md` do not satisfy any item below.

Run this checklist only on an owner-operated machine. The owner enrolls the node; Session 07 does not. It does not need a hosted generation service, a third-party compute key or an inbound port.

## Before
- [ ] Record the date, operator, machine name and the network position (behind NAT: yes or no).
- [ ] Record the GPU model, driver and runtime versions: `nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv`.
- [ ] Record the agent version (`--version`) and the installed digest (`--probe`).
- [ ] Confirm the recipe's engine digest matches the one in the CPU reference metadata, or record both if the GPU backend differs.
- [ ] Use the frozen fixture take A (`testing/fixture.ts`). Record its manifest digest.

## Run
- [ ] Render the preview: `profile: preview`, 320×180, camera `cam-1` revision 3, seed 7.
- [ ] Render the final: `profile: final`, 1280×720, same camera and seed.
- [ ] For each: record wall time, peak VRAM (e.g. `nvidia-smi --query-gpu=memory.used --format=csv -lms 100` during the run), the output byte count and SHA-256.
- [ ] Drop the completion reply once (pull the network after upload, before completion), then reconnect. Confirm exactly one accepted artifact set.

## Compare
- [ ] Decode each image independently and confirm its dimensions.
- [ ] Run `compareStills` (`compare.ts`) on the preview and final pairs and attach both records. A `blocked` record means the pair was wrong (take, camera, profile or digest). Fix the inputs; do not re-score.
- [ ] Attach `outputBackendRecord` for each output: `deviceExecution` must be `true` for GPU evidence. A `fallback` record is CPU evidence, even on a GPU VM (#415).
- [ ] Compare the GPU final with the CPU reference final using the README tolerances: landmarks, occlusion, framing, rail angle, patches.
- [ ] Record any pixel differences beyond tolerance with crops. Do not adjust tolerances after looking.
- [ ] Open the released image from take A, and confirm take B cannot resolve it.

## Record
- [ ] Attach the outputs and metadata to the #391 thread, labelled "owned GPU", separately from "CPU fixture".
- [ ] List anything not done, and why.
