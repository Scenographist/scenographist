/**
 * #386: a dedicated adapter from a playback pin `{takeId, cueId, tick}` to the
 * review service's accepted comment contract. That contract is
 * `POST /api/review/:token/comments` with a `stopId` (or an object plus
 * anchor), de-duplicated by an `Idempotency-Key`.
 *
 * This legacy adapter anchors the comment to a journey stop and carries playback
 * position in a readable reference line. New Review forms submit a structured
 * cue anchor with independent tick and rate readback.
 */
import { formatTimecode, reopenPin, type PinReopen, type PlaybackPin } from "./authoring";
import type { Score } from "./score";
import type { FrameRate } from "./ticks";

/** Structured readback for a cue comment written against a pinned review take. */
export interface ReviewCueAnchor {
  takeId: string;
  sceneRevision: number;
  cueId: string;
  tick: number;
  frameRate: FrameRate;
}

const REF = /^Playback: take ([A-Za-z0-9._:/-]+) · cue ([A-Za-z0-9._:/-]+|none) · tick (\d+)(?: \([0-9:;]+\))?$/m;

/** The reference line, keyed by IDs and the exact tick, never by a cue's (changeable) label. */
export function playbackRef(pin: PlaybackPin, score: Score) {
  return `Playback: take ${pin.takeId} · cue ${pin.cueId ?? "none"} · tick ${pin.tick} (${formatTimecode(pin.tick, score.frameRate)})`;
}
export function readPlaybackRef(text: string): PlaybackPin | null {
  const m = REF.exec(text);
  if (!m) return null;
  const tick = Number(m[3]);
  return Number.isSafeInteger(tick) ? { takeId: m[1], cueId: m[2] === "none" ? null : m[2], tick } : null;
}

export type PinRequest =
  | { ok: true; body: { authorName: string; body: string; stopId: string } }
  | { ok: false; error: string };
/**
 * The comment for a pin, on the review link's own frozen take only. A cue with
 * no stop has nothing the accepted contract can anchor to.
 */
export function pinRequest(pin: PlaybackPin, score: Score, linkTakeId: string, text: { authorName: string; body: string }): PinRequest {
  if (pin.takeId !== linkTakeId) return { ok: false, error: `This review link shows take ${linkTakeId}; a pin on take ${pin.takeId} needs that take's link` };
  const cue = pin.cueId ? score.cues.find((c) => c.id === pin.cueId) : null;
  if (pin.cueId && !cue) return { ok: false, error: `Cue ${pin.cueId} is not in take ${pin.takeId}` };
  if (!cue?.stopId) return { ok: false, error: "Only a cue placed at a journey stop can be pinned in review for now" };
  return { ok: true, body: { authorName: text.authorName, body: `${text.body.trim()}\n\n${playbackRef(pin, score)}`, stopId: cue.stopId } };
}

/** From a comment's text back to playback in its own take; anything else is unavailable, not redirected. */
export function reopenFromComment(text: string, take: { id: string; score: Score } | null): PinReopen | { ok: false; error: string } {
  const pin = readPlaybackRef(text);
  if (!pin) return { ok: false, error: "This comment has no playback position" };
  return reopenPin(pin, take);
}

/** An operation key the review service accepts (8–100 of A–Z a–z 0–9 _ -), made once per submission and reused on retry. */
export function pinOperationKey(random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)) {
  return `pin-${Array.from(random(new Uint8Array(12)), (x) => x.toString(16).padStart(2, "0")).join("")}`;
}
