# What a model call may be sent

One call sends at most 48,000 bytes: instructions, request, scene and answer format together
(`MODEL_INPUT_BYTES` in `worker/services/model-input.ts`). The check runs before the call, so a refusal starts
nothing and costs nothing. Refusals are 422 with `details.reason: "input_too_large"` and say what to do.

## The command rail

| The scene | What is sent |
| --- | --- |
| Fits whole | Every object in full, as before |
| Too large | Objects picked with "@" in full, and the others by role, each with its id and name |
| Even the names do not fit | Only the picked objects, and how many are not shown. With none picked, refused |

The model can ask for up to 20 of the named objects in full. The Worker then asks once more with them included.
The same happens if the model tries to change an object it saw only by name, or to put something on or beside it,
because its answer would be a guess about position and size. If the second answer still does so, the request is refused. One request is therefore at
most two calls.

## Brief breakdown

The brief, fixed dimensions, instructions and answer format count together. Reference images have their own limits.
An ordinary 20,000-character brief fits. One in a script that needs three bytes a character may not.

## A model that Scenographist runs

The limit covers every text the model is given: request, guidance, scene, tools and answer format. It does not
cover the envelope around them (ids, digests and JSON escaping), which the service checks and does not show to the
model. Nor does it cover what the service adds when the model asks one of its up to eight questions about the
scene. The product answers from the scene as sent, so the questions are offered only when all of it was sent.

## What is not settled

- **The number.** Bytes are an estimate. At 3 bytes a token this is 16,000 tokens. Cloudflare's pages found on
  26 December 2026 list 32,000 tokens for the `-fp8` variant of the configured text model, but not for the exact
  model id in the code. Confirm its limit before switching a model on. #1379 will count real tokens.
- **Room for more tools.** Each tool's input is described twice, in the tools and in the answer format: about 6,000
  bytes each. A scene of 500 objects with short names fits with less than 500 bytes left, so the next tool can push
  the names out, and the test in `worker/test/model-input.test.ts` then fails. Sending one copy would make room, but
  nobody has checked with a real model that it still reads the inputs from the answer format alone.
- **Limits per plan** are an owner decision (#1411).
- **Selected objects** in the Studio are not sent by the rail yet. Only "@" picks are.
