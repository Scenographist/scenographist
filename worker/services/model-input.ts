/** What a model call may be sent (#1378): bounded, and refused by name before any call. docs/model-input.md. */
import { ApiError } from "../lib/errors";
import { sceneListing } from "../../shared/scene-tools";
import type { SceneObject } from "../../shared/scene";

/**
 * The most one call sends, as UTF-8 bytes of JSON. Bytes are an estimate, not
 * a token count: at 3 bytes a token this is 16,000 tokens. #1379 counts tokens.
 */
export const MODEL_INPUT_BYTES = 48_000;
export const inputBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export const inputTooLarge = (message: string) => new ApiError(422, message, { reason: "input_too_large" });

export interface SceneInput {
  /** Everything the model needs to change these objects. */
  objects: ReturnType<typeof sceneListing>;
  /** The rest, by id, name and role only. Absent when `objects` is the whole scene. */
  others?: [id: string, name: string, role: string][];
  /** How many objects are not shown at all, because even their names did not fit. */
  notShown?: number;
}

/**
 * The scene in at most `room` bytes: all of it when it fits, otherwise the
 * objects in `full` and an index of the rest.
 */
export function sceneInput(objects: SceneObject[], full: ReadonlySet<string>, room: number): SceneInput {
  const everything: SceneInput = { objects: sceneListing(objects) };
  if (inputBytes(everything) <= room) return everything;
  const chosen = sceneListing(objects.filter((o) => full.has(o.id))), rest = objects.filter((o) => !full.has(o.id));
  const indexed: SceneInput = { objects: chosen, others: rest.map((o) => [o.id, o.name, o.role]) };
  if (inputBytes(indexed) <= room) return indexed;
  if (!chosen.length) throw inputTooLarge('This scene is too large to send whole. Pick the objects to change with "@", then ask again.');
  const alone: SceneInput = { objects: chosen, notShown: rest.length };
  if (inputBytes(alone) <= room) return alone;
  throw inputTooLarge('Too many objects for one request. Pick fewer with "@", then ask again.');
}
