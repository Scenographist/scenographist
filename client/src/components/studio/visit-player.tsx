/**
 * Plays the scene's stored score in Guided as written captions (#543, #137).
 * It reads the same score with the same engine as Rehearse, changes nothing,
 * and makes no sound. Its own component, so a moving playhead does not draw
 * the object list again.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Scene } from "@shared/scene";
import { Playback } from "@shared/playback/engine";
import { cueTick } from "@shared/playback/authoring";
import { disableDangling } from "@shared/playback/persist";
import { PLAYBACK_SETTINGS_KEY, readScore, type Score } from "@shared/playback/score";
import { resolveTargets, snapshotTargets } from "@shared/playback/targets";
import { TICKS_PER_SECOND } from "@shared/playback/ticks";
import { Button } from "@/components/ui/button";
import { browserClock, useTransportClock, type Clock } from "@/components/rehearsal/transport-clock";
import { useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import type { CueCaption } from "./object-list-model";

/** 00:42. Whole seconds, so the line does not flicker. */
export const minutes = (ticks: number) => {
  const s = Math.floor(ticks / TICKS_PER_SECOND);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

/** The stored cues that can play on this scene; the rest are skipped, as in Rehearse. */
function playable(scene: Pick<Scene, "settings" | "objects">): { score: Score; skipped: number } | null {
  const read = readScore(scene.settings[PLAYBACK_SETTINGS_KEY]);
  if (read.status !== "ok") return null;
  const { targets, zones } = snapshotTargets(scene as Scene);
  const split = disableDangling(read.score, resolveTargets(read.score, { takeId: "live", digest: "", targets, assetDigests: {}, zones, source: "double" }));
  // Nobody walks here, so a cue that waits for a visitor to enter a zone does not fire.
  return { score: split.playable, skipped: split.disabled.length + split.playable.cues.filter((c) => c.trigger.type === "zone-entry").length };
}

export function VisitPlayer({ scene, captions, cue, onCue, mobile, clock = browserClock }: {
  scene: Pick<Scene, "settings" | "objects">;
  captions: CueCaption[];
  /** The caption shown now, as an index in `captions`. */
  cue: number;
  /** A cue was reached while playing or by moving along the visit. */
  onCue: (index: number) => void;
  mobile: boolean;
  clock?: Clock;
}) {
  const visit = useMemo(() => playable(scene), [scene.settings, scene.objects]);
  const score = visit?.score;
  const playback = useRef<Playback>(null!);
  playback.current ??= new Playback(score!);
  const [shown, setShown] = useState({ tick: 0, playing: false, held: null as string | null });
  const [left, setLeft] = useState(false);
  const cueShown = useRef(cue);
  const sync = useCallback(() => {
    const { tick, playing, held } = playback.current;
    // Four times a second is enough for a slider and a clock in seconds.
    const step = (t: number) => Math.floor((t * 4) / TICKS_PER_SECOND);
    setShown((was) => was.playing === playing && was.held === held && step(was.tick) === step(tick) ? was : { tick, playing, held });
  }, []);
  const reach = (id: string | undefined) => {
    const index = captions.findIndex((c) => c.id === id);
    if (index < 0) return;
    cueShown.current = index;
    onCue(index);
  };
  const seek = (to: number) => {
    const wasPlaying = playback.current.playing;
    playback.current.apply({ kind: "seek", to });
    if (wasPlaying) playback.current.apply({ kind: "play" });
    setShown({ tick: to, playing: playback.current.playing, held: null });
  };

  // An edit to the scene makes a new score: stay where the visit was, paused.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!score) return;
    const at = Math.min(playback.current.tick, score.durationTicks);
    playback.current = new Playback(score);
    if (at) playback.current.apply({ kind: "seek", to: at });
    sync();
  }, [score, sync]);
  // Previous, Next and their keys move the visit to that cue.
  useEffect(() => {
    if (cue === cueShown.current) return;
    cueShown.current = cue;
    const target = score?.cues.find((c) => c.id === captions[cue]?.id);
    if (target) seek(Math.min(cueTick(target), score!.durationTicks));
  }, [cue]);

  useTransportClock({
    playback, playing: shown.playing, clock,
    onAdvance: (from) => {
      const fired = playback.current.events.slice(from).filter((e) => e.type === "cue");
      if (fired.length) reach(fired[fired.length - 1].cueId);
      sync();
    },
    onSuspend: () => { setLeft(true); sync(); },
  });

  const ready = !!score?.cues.some((c) => c.trigger.type !== "zone-entry");
  const toggle = () => {
    if (!ready || !score) return;
    setLeft(false);
    const pb = playback.current;
    if (pb.held) {
      const from = pb.events.length;
      pb.apply({ kind: "go" });
      reach(pb.events.slice(from).find((e) => e.type === "cue")?.cueId);
      pb.apply({ kind: "play" });
    } else if (pb.playing) pb.apply({ kind: "pause" });
    else {
      if (pb.tick >= score.durationTicks) pb.apply({ kind: "seek", to: 0 });
      pb.apply({ kind: "play" });
    }
    sync();
  };
  const live = useRef(toggle);
  live.current = toggle;
  useShortcut({ id: "studio-guided-visit", label: "Guided: play or pause the visit, with captions", key: "", run: useCallback(() => live.current(), []), enabled: useCallback(() => ready, [ready]) });
  if (!visit || !score) return null;

  const duration = score.durationTicks;
  const held = shown.held ? captions.find((c) => c.id === shown.held)?.label : null;
  return (
    <div className="space-y-1" data-testid="guided-visit">
      {/* The desktop list is narrow: the slider takes a row of its own there. */}
      <div className={cn("flex items-center gap-x-2", !mobile && "flex-wrap gap-y-1")}>
        <Button size="sm" variant="outline" type="button" className={cn("shrink-0", mobile && "min-h-11")} disabled={!ready} onClick={toggle}>
          {held ? "Go" : shown.playing ? "Pause visit" : shown.tick >= duration ? "Play again" : "Play visit"}
        </Button>
        <input type="range" aria-label="Place in the visit" className={cn("min-w-0 accent-primary", mobile ? "h-11 flex-1" : "order-last basis-full")} disabled={!ready}
          min={0} max={Math.floor(duration / TICKS_PER_SECOND)} step={1} value={Math.floor(shown.tick / TICKS_PER_SECOND)}
          aria-valuetext={`${minutes(shown.tick)} of ${minutes(duration)}`}
          onChange={(event) => {
            const to = Math.min(Number(event.target.value) * TICKS_PER_SECOND, duration);
            seek(to);
            reach(captions.filter((c) => { const at = score.cues.find((s) => s.id === c.id); return at && at.trigger.type !== "zone-entry" && cueTick(at) <= to; }).at(-1)?.id);
          }} />
        <span className="ml-auto shrink-0 tabular-nums" data-testid="guided-visit-time">{minutes(shown.tick)} / {minutes(duration)}</span>
      </div>
      {held && <p role="status">Waiting at {held}. Go starts it.</p>}
      {left && !shown.playing && <p role="status" className="text-muted-foreground">Paused when this page was left.</p>}
      {!ready && <p className="text-muted-foreground">No cue in this score can play here. Rehearse, in Scene tools, says why.</p>}
      {ready && visit.skipped > 0 && <p className="text-muted-foreground">{visit.skipped} {visit.skipped === 1 ? "cue is" : "cues are"} not played here. Rehearse, in Scene tools, says why.</p>}
    </div>
  );
}
