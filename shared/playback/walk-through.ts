/**
 * A score driven by somebody walking (#1224): where they are becomes the
 * presence input, with the zone test VR uses, and every input is logged where
 * it happened, so a recorded walk replays to the same cues (replay.ts).
 */
import { presence } from "../xr/navigation";
import { Playback, Recorder, type Fire, type Input, type LoggedInput } from "./engine";
import type { Score } from "./score";
import type { ZoneShape } from "./targets";
import type { Vec3 } from "../lens/geometry";

export class WalkThrough {
  private readonly recorder: Recorder;
  private zones = "[]";
  constructor(score: Score, private readonly rooms: readonly ZoneShape[], wallClock?: () => number) {
    this.recorder = new Recorder(new Playback(score), wallClock);
  }
  get playback(): Playback { return this.recorder.playback; }
  get log(): readonly LoggedInput[] { return this.recorder.log; }
  get fires(): readonly Fire[] { return this.playback.fires; }
  get ended(): boolean { return !this.playback.playing && this.playback.tick >= this.playback.score.durationTicks; }

  get playing(): boolean { return this.playback.playing; }
  get events() { return this.playback.events; }
  /** Every input goes through here, so none is missing from the log. */
  apply(input: Input) { this.recorder.input(input); }
  advance(ticks: number): number { return this.playback.advance(ticks); }
  /** Where the person's feet are. Only a change of rooms is an input; after the end nothing fires. */
  at(feet: Vec3) {
    const now = presence({ zones: this.rooms }, feet), key = JSON.stringify(now);
    if (key === this.zones || this.ended) return;
    this.zones = key;
    this.recorder.input({ kind: "presence", zoneIds: now });
  }
}
