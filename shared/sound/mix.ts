/**
 * Monitor mix rules (#387): mute, solo, gain envelopes and ramps. Pure, so the
 * preview and the offline renderer agree.
 *
 * Mute is the intended state saved with each emitter. Solo is a transient
 * monitor selection. An emitter is heard when it is not muted and either no
 * solo is active or it is soloed. Leaving solo therefore restores exactly the
 * saved mutes; solo never writes to them.
 */
import { z } from "zod";
import type { Emitter } from "./layout";

export type Audibility = {
  emitterId: string;
  audible: boolean;
  reason: "playing" | "muted" | "not_soloed";
};

export function audibility(
  emitters: Pick<Emitter, "id" | "muted">[],
  soloIds: Iterable<string>,
): Audibility[] {
  const solo = new Set(soloIds);
  const known = new Set(emitters.map((e) => e.id));
  // Solo of an emitter that no longer exists does not silence everything else.
  const active = Array.from(solo).some((id) => known.has(id));
  return [...emitters]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((e) =>
      e.muted
        ? { emitterId: e.id, audible: false, reason: "muted" }
        : active && !solo.has(e.id)
          ? { emitterId: e.id, audible: false, reason: "not_soloed" }
          : { emitterId: e.id, audible: true, reason: "playing" },
    );
}

/** Toggling solo for a set of selected emitters: all selected become soloed, or all leave solo. */
export function toggleSolo(
  current: ReadonlySet<string>,
  selected: string[],
): Set<string> {
  const next = new Set(current);
  const allOn = selected.length > 0 && selected.every((id) => next.has(id));
  for (const id of selected) allOn ? next.delete(id) : next.add(id);
  return next;
}

/** An existing gain envelope: breakpoints at integer ticks, linear in amplitude between them. */
export const envelopeSchema = z
  .array(
    z
      .object({
        tick: z.number().int().min(0),
        gain: z.number().finite().min(0).max(4),
      })
      .strict(),
  )
  .min(1)
  .max(1000)
  .refine(
    (points) => points.every((p, i) => i === 0 || p.tick > points[i - 1].tick),
    "Breakpoint ticks must strictly increase",
  );
export type Envelope = z.infer<typeof envelopeSchema>;

/** Refuses an envelope with any non-finite or out-of-range value, with the first reason. */
export function checkEnvelope(
  raw: unknown,
): { ok: true; envelope: Envelope } | { ok: false; message: string } {
  const r = envelopeSchema.safeParse(raw);
  return r.success
    ? { ok: true, envelope: r.data }
    : { ok: false, message: r.error.issues[0].message };
}

/** The envelope's value at a tick: exact at a breakpoint, held before the first and after the last. */
export function sampleEnvelope(envelope: Envelope, tick: number): number {
  if (!Number.isFinite(tick)) throw new RangeError("Tick must be finite");
  if (tick <= envelope[0].tick) return envelope[0].gain;
  const last = envelope[envelope.length - 1];
  if (tick >= last.tick) return last.gain;
  let lo = 0,
    hi = envelope.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (envelope[mid].tick <= tick) lo = mid;
    else hi = mid;
  }
  const a = envelope[lo],
    b = envelope[hi];
  if (tick === a.tick) return a.gain;
  return a.gain + ((b.gain - a.gain) * (tick - a.tick)) / (b.tick - a.tick);
}

/** Minimum time for any gain change in the preview: avoids a step (click) on mute, solo or fader moves. */
export const MIN_RAMP_SECONDS = 0.01;

export interface GainRamp {
  from: number;
  to: number;
  startTime: number;
  endTime: number;
}

/** A linear ramp from the current gain to a target, at least MIN_RAMP_SECONDS long. */
export function planRamp(
  from: number,
  to: number,
  startTime: number,
  seconds = MIN_RAMP_SECONDS,
): GainRamp {
  for (const [name, v] of [
    ["from", from],
    ["to", to],
    ["startTime", startTime],
    ["seconds", seconds],
  ] as const)
    if (!Number.isFinite(v))
      throw new RangeError(`Ramp ${name} must be finite`);
  if (from < 0 || to < 0) throw new RangeError("Gain must not be negative");
  return {
    from,
    to,
    startTime,
    endTime: startTime + Math.max(seconds, MIN_RAMP_SECONDS),
  };
}

/** The ramp's value at a time; used by the offline renderer and to check continuity. */
export function rampValue(r: GainRamp, time: number): number {
  if (time <= r.startTime) return r.from;
  if (time >= r.endTime) return r.to;
  return (
    r.from +
    ((r.to - r.from) * (time - r.startTime)) / (r.endTime - r.startTime)
  );
}
