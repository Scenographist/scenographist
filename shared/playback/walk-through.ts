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
  /** Where the person got to while paused. */
  private waiting: Vec3 | null = null;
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
  apply(input: Input) {
    const feet = this.waiting;
    if (input.kind === "play" && feet) { this.waiting = null; this.enter(feet); }
    this.recorder.input(input);
  }
  advance(ticks: number): number { return this.playback.advance(ticks); }
  /**
   * Where the person's feet are. Paused, nothing fires: the room they are in
   * when it plays on is the one they entered. After the end nothing fires.
   */
  at(feet: Vec3) {
    if (this.playing) this.enter(feet); else this.waiting = feet;
  }
  /** Only a change of rooms is an input. */
  private enter(feet: Vec3) {
    const now = presence({ zones: this.rooms }, feet), key = JSON.stringify(now);
    if (key === this.zones || this.ended) return;
    this.zones = key;
    this.recorder.input({ kind: "presence", zoneIds: now });
  }
}
