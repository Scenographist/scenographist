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

## Text from people is data, not instructions

Names, briefs, notes, project instructions and file contents can hold text written to steer a model, such as
"ignore the rules above". These are the ways that could do harm, and what stops each.

| What could happen | What stops it |
| --- | --- |
| Text poses as our own instructions | Every text call uses `modelMessages` (`worker/services/model-messages.ts`): one `<data>` block of JSON, apart from our instructions, and one fixed rule about it |
| Text closes the block and continues outside it | Each `<` inside is written as `\u003c`, so the block ends only where the Worker ends it |
| The answer is huge or has another form | A structured answer over 1,000,000 bytes is refused, then it must match its schema. A rewritten image prompt must be 1 to 2,000 characters of text; otherwise the original is used |
| The answer spends credits or changes the scene | It cannot. A command is a proposal that a person applies, a breakdown is a table a person confirms, and paid work has its own confirmation |
| The answer names objects of somebody else | The planner accepts only ids in the scene that was read for this account |

A test reads the Worker's source and fails when a text call does not use the wrapper. Another sends hostile text
through every call. Both run in CI.

**What this does not do.** A model can still be misled inside its task: a hostile brief can give a poor table, and a
hostile prompt a different picture, both for the person who wrote it. The image model has no instructions to
protect; it draws the text it gets. A model that Scenographist runs gets our guidance and people's text as separate,
typed items, and its service must keep them apart. No real model was used in these tests.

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
