/**
 * What a frozen take's score says at a moment of output time (#380, #445).
 * It runs Studio's own playback engine from the start, with the recorded Go
 * inputs at their recorded times, so a frame shows what a visit would.
 */
import { Playback, type TrackValue } from '../../shared/playback/engine';
import type { Score } from '../../shared/playback/score';
import { msToTicks } from './timebase';

export interface GoInput { seq: number; cueId: string; tick: number; wallMs: number }
export interface ScoreMoment { projectTick: number; values: TrackValue[] }

/** The most passes of a loop times cues that one frame may replay. */
const MAX_REPLAY = 100_000;

/** `refuse` turns a recording that does not fit this score into the caller's own error. */
export function scoreAt(score: Score, inputs: readonly GoInput[], outputTick: number, refuse: (message: string) => Error): ScoreMoment {
  if (score.loop && Math.ceil(outputTick / (score.loop.end - score.loop.start)) * (score.cues.length + 2) > MAX_REPLAY) throw refuse('The score loops too often before this frame');
  const wanted: number[] = [], playback = new Playback(score, wanted);
  playback.apply({ kind: 'play' });
  let at = 0;
  for (const go of [...inputs].sort((a, b) => a.seq - b.seq)) {
    const when = msToTicks(go.wallMs);
    if (when < at) throw refuse(`Go for ${go.cueId} was recorded before the input that precedes it`);
    if (when > outputTick) break;
    playback.advance(when - at);
    at = when;
    playback.apply({ kind: 'go' });
    const done = playback.events[playback.events.length - 1];
    if (done.type !== 'cue' || done.cueId !== go.cueId || done.tick !== go.tick) throw refuse(`Go for ${go.cueId} does not release that cue at its recorded time`);
  }
  playback.advance(outputTick - at);
  // A cue at this very tick counts: the engine fires it as time moves past, so move one tick on and read this one.
  const { tick, pass } = playback;
  wanted.push(tick);
  playback.advance(1);
  return { projectTick: tick, values: playback.samples.get(`${pass}@${tick}`) ?? playback.sample(tick) };
}
