/**
 * Plays the scene's stored score as written captions (#543, #137), in Guided
 * and on a review link, where the scene is the link's frozen take.
 * It reads the same score with the same engine as Rehearse, changes nothing,
 * and makes no sound. Its own component, so a moving playhead does not draw
 * the object list again. The caption is always worked out from the place in
 * the visit, never kept beside it, so the two cannot disagree.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { Scene } from "@shared/scene";
import { Playback } from "@shared/playback/engine";
import { cueTick, orderedCues } from "@shared/playback/authoring";
import { disableDangling } from "@shared/playback/persist";
import { PLAYBACK_SETTINGS_KEY, readScore, type Cue, type Score } from "@shared/playback/score";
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

/** What can be played on this scene, and why the rest cannot. */
function readVisit(scene: Pick<Scene, "settings" | "objects">): { score: Score; cues: Cue[]; skipped: { id: string; why: string }[] } | null {
  const read = readScore(scene.settings[PLAYBACK_SETTINGS_KEY]);
  if (read.status !== "ok") return null;
  const { targets, zones } = snapshotTargets(scene as Scene);
  const split = disableDangling(read.score, resolveTargets(read.score, { takeId: "live", digest: "", targets, assetDigests: {}, zones, source: "double" }));
  const skipped = split.disabled.map((d) => ({ id: d.cueId, why: "something it uses is missing" }));
  const cues = orderedCues(split.playable).filter((cue) => {
    const why = cue.trigger.type === "zone-entry" ? "it waits for a visitor to enter a room"
      // The engine plays up to the end, not onto it.
      : cueTick(cue) >= split.playable.durationTicks ? "it comes at or after the end" : null;
    if (why) skipped.push({ id: cue.id, why });
    return !why;
  });
  return { score: { ...split.playable, cues }, cues, skipped };
}

/** The cues of a scene that play here: none without a score that can be read. */
export const playableCueIds = (scene: Pick<Scene, "settings" | "objects">) => readVisit(scene)?.cues.map((cue) => cue.id) ?? [];
export const hasPlayableVisit = (scene: Pick<Scene, "settings" | "objects">) => playableCueIds(scene).length > 0;

/** Cues at one time are one step: their captions show together. */
function stepsOf(cues: Cue[]) {
  const steps: { at: number; ids: string[] }[] = [];
  for (const cue of cues) {
    const at = cueTick(cue), last = steps[steps.length - 1];
    if (last?.at === at) last.ids.push(cue.id); else steps.push({ at, ids: [cue.id] });
  }
  return steps;
}

export interface VisitHandle {
  step: (delta: number) => void;
  /** Stops a visit that is playing, and says why. */
  pause: (why: string) => void;
}
const EDITED = "Paused, because the scene changed.", AWAY = "Paused, because this page was left or fell behind.";
const GUIDED = { id: "studio-guided", name: "Guided" };

export const VisitPlayer = forwardRef<VisitHandle, {
  scene: Pick<Scene, "settings" | "objects">;
  captions: CueCaption[];
  selected?: string[];
  /** Without it the objects of a cue are only named. */
  onSelect?: (id: string) => void;
  /** The visit reached a cue at this stop, or plays on from one. */
  onStop?: (stopId: string) => void;
  announce: (text: string) => void;
  /** Whether Previous and Next can go anywhere, for the same controls in Options. */
  onEdges?: (edges: { previous: boolean; next: boolean }) => void;
  mobile: boolean;
  /** Covered by another panel: a visit nobody can see or pause does not play. */
  hidden?: boolean;
  clock?: Clock;
  /** Whose commands these are, in the command list. */
  commands?: { id: string; name: string };
  /** What playing leaves as it is. */
  note?: string;
}>(function VisitPlayer({ scene, captions, selected = [], onSelect, onStop, announce, onEdges, mobile, hidden = false, clock = browserClock, commands = GUIDED, note = "Captions only · no sound" }, ref) {
  const visit = useMemo(() => readVisit(scene), [scene.settings, scene.objects]);
  const cues = visit?.cues ?? [], duration = visit?.score.durationTicks ?? 0;
  const steps = useMemo(() => stepsOf(visit?.cues ?? []), [visit]);
  const playback = useRef<Playback>(null!);
  playback.current ??= new Playback(visit!.score);
  const [paused, setPaused] = useState("");

  /** The last step reached, with those of its cues that have been: a cue held for Go has not. */
  const place = () => {
    const pb = playback.current, fired = new Set(pb.fires.map((f) => f.cueId));
    const heldAt = pb.held ? cues.findIndex((c) => c.id === pb.held) : -1;
    const reached = new Set(cues.filter((c, i) => cueTick(c) <= pb.tick && (heldAt < 0 || i < heldAt) && (c.trigger.type !== "manual" || fired.has(c.id))).map((c) => c.id));
    for (let step = steps.length - 1; step >= 0; step--) {
      const ids = steps[step].ids.filter((id) => reached.has(id));
      if (ids.length) return { step, ids };
    }
    return { step: -1, ids: [] as string[] };
  };
  const look = () => ({ tick: playback.current.tick, playing: playback.current.playing, held: playback.current.held, ...place() });
  const [shown, setShown] = useState(look);
  const spoken = useRef(shown.ids.join());
  const sync = () => {
    const now = look();
    // Four times a second is enough for a slider and a clock in seconds.
    const quarter = (t: number) => Math.floor((t * 4) / TICKS_PER_SECOND);
    setShown((was) => was.playing === now.playing && was.held === now.held && was.ids.join() === now.ids.join() && quarter(was.tick) === quarter(now.tick) ? was : now);
    if (now.ids.join() === spoken.current) return;
    spoken.current = now.ids.join();
    if (now.ids.length) announce(now.ids.map(speak).join(" "));
    follow(now.ids);
  };
  const follow = (ids: string[]) => {
    const at = ids.map((id) => caption(id)?.stopId).filter(Boolean).pop();
    // Through the ref: the clock keeps the functions of the render that started it.
    if (at) live.current.onStop?.(at);
  };
  const caption = (id: string) => captions.find((c) => c.id === id);
  const number = (id: string) => cues.findIndex((c) => c.id === id) + 1;
  /** A cue that plays, by name or else by the number it is shown with. */
  const name = (id: string) => caption(id)?.label ?? `Cue ${number(id)}`;
  const speak = (id: string) => {
    const c = caption(id);
    return c ? `Cue ${number(id)} of ${cues.length}${c.label ? `, ${c.label}` : ""}${c.line ? `. ${c.line}` : ""}${c.objects.length ? `: ${c.objects.map((o) => o.name).join(", ")}` : ""}.` : "";
  };
  /** Moving there passes the holds on the way, as somebody pressing Go at each would have. */
  const move = (to: number, hold = false) => {
    const pb = playback.current;
    pb.apply({ kind: "seek", to });
    const fired = new Set(pb.fires.map((f) => f.cueId));
    const holds = cues.filter((c) => c.trigger.type === "manual" && !fired.has(c.id) && (hold ? cueTick(c) < to : cueTick(c) <= to)).length;
    for (let i = 0; i < holds; i++) pb.apply({ kind: "go" });
  };
  const goTo = (to: number) => { move(to); setPaused(""); sync(); };
  const step = (delta: number) => {
    const target = steps[shown.step + delta];
    if (target) goTo(target.at);
  };

  // An edit to the scene: stay at the same time, paused.
  const read = useRef(visit);
  useEffect(() => {
    if (read.current === visit || !visit) return;
    const pb = playback.current, same = JSON.stringify(read.current?.score) === JSON.stringify(visit.score);
    read.current = visit;
    if (same) return;
    const wasPlaying = pb.playing;
    playback.current = new Playback(visit.score);
    if (pb.tick) move(Math.min(pb.tick, duration), !!pb.held);
    if (wasPlaying) setPaused(EDITED);
    sync();
  }, [visit]);
  useEffect(() => {
    if (!hidden || !playback.current.playing) return;
    playback.current.apply({ kind: "pause" });
    sync();
  }, [hidden]);

  useTransportClock({
    playback, playing: shown.playing, clock,
    onAdvance: () => { playback.current.events.length = 0; sync(); },
    onSuspend: () => { setPaused(AWAY); sync(); },
  });

  const ready = steps.length > 0;
  const toggle = () => {
    if (!ready || hidden) return;
    setPaused("");
    const pb = playback.current;
    if (pb.held) { pb.apply({ kind: "go" }); pb.apply({ kind: "play" }); }
    else if (pb.playing) pb.apply({ kind: "pause" });
    else {
      if (pb.tick >= duration) pb.apply({ kind: "seek", to: 0 });
      pb.apply({ kind: "play" });
    }
    sync();
    // Another stop may have been looked at since this cue was reached.
    if (pb.playing) follow(place().ids);
  };
  const pause = (why: string) => {
    if (!playback.current.playing) return;
    playback.current.apply({ kind: "pause" });
    setPaused(why);
    sync();
  };
  const live = useRef({ toggle, step, pause, onStop });
  live.current = { toggle, step, pause, onStop };
  useImperativeHandle(ref, () => ({ step: (delta) => live.current.step(delta), pause: (why) => live.current.pause(why) }), []);
  const can = useCallback(() => ready && !hidden, [ready, hidden]);
  useShortcut({ id: `${commands.id}-visit`, label: `${commands.name}: play or pause the visit, with captions`, key: "", run: useCallback(() => live.current.toggle(), []), enabled: can });
  useShortcut({ id: `${commands.id}-cue-previous`, label: `${commands.name}: previous cue caption`, key: "[", run: useCallback(() => live.current.step(-1), []), enabled: can });
  useShortcut({ id: `${commands.id}-cue-next`, label: `${commands.name}: next cue caption`, key: "]", run: useCallback(() => live.current.step(1), []), enabled: can });
  const previous = shown.step > 0, next = shown.step < steps.length - 1;
  useEffect(() => onEdges?.({ previous, next }), [previous, next]);
  if (!visit) return null;

  const touch = mobile ? "min-h-11" : undefined;
  const held = shown.held ? name(shown.held) : null;
  const now = shown.ids.map(caption).filter((c): c is CueCaption => !!c);
  const objects = Array.from(new Map(now.flatMap((c) => c.objects).map((o) => [o.id, o])).values());
  const first = steps[0];
  return (
    <div role="group" aria-label="Cue captions" className="shrink-0 space-y-1 rounded-md border p-2" data-testid="guided-captions">
      {now.length > 0 ? now.map((c, i) => {
        const again = i > 0 && now[i - 1].stop === c.stop && now[i - 1].line === c.line;
        return (
          <div key={c.id} className="space-y-0.5 [overflow-wrap:anywhere]" data-testid="guided-caption-text">
            <p>Cue {number(c.id)} of {cues.length}{c.label && ` · ${c.label}`}</p>
            {!again && c.stop && <p className="text-muted-foreground">{c.stop}</p>}
            {!again && c.line && <p className="text-sm text-foreground">{c.line}</p>}
            {!again && c.viewpoint && <p>{c.viewpoint}</p>}
          </div>
        );
      }) : first && <p data-testid="guided-caption-text">Before the first cue · {name(first.ids[0])} at {minutes(first.at)}</p>}
      {/* The desktop list is narrow: the slider takes a row of its own there. */}
      <div className={cn("flex items-center gap-x-2", !mobile && "flex-wrap gap-y-1")} data-testid="guided-visit">
        <Button size="sm" variant="outline" type="button" className={cn("shrink-0", touch)} disabled={!ready} onClick={toggle}>
          {held ? "Go" : shown.playing ? "Pause visit" : ready && shown.tick >= duration ? "Play again" : "Play visit"}
        </Button>
        <input type="range" aria-label="Place in the visit" className={cn("min-w-0 accent-primary", mobile ? "h-11 flex-1" : "order-last basis-full")} disabled={!ready}
          min={0} max={Math.max(1, Math.ceil(duration / TICKS_PER_SECOND))} step={1}
          value={shown.tick >= duration ? Math.ceil(duration / TICKS_PER_SECOND) : Math.floor(shown.tick / TICKS_PER_SECOND)}
          aria-valuetext={`${minutes(shown.tick)} of ${minutes(duration)}`}
          onChange={(event) => goTo(Math.min(Number(event.target.value) * TICKS_PER_SECOND, duration))} />
        <span className="ml-auto shrink-0 tabular-nums" data-testid="guided-visit-time">{minutes(shown.tick)} / {minutes(duration)}</span>
      </div>
      {held ? <p role="status">Waiting at {held}. Go starts it.</p> : paused && !shown.playing ? <p role="status" className="text-muted-foreground">{paused}</p> : null}
      {now.length > 0 && (
        <p>
          {!onSelect && objects.length > 0 && "Objects: "}
          {objects.length ? objects.map((o, i) => (
            <span key={o.id}>{i > 0 && ", "}
              {onSelect ? <button type="button" className={cn("underline", touch, selected.includes(o.id) && "text-primary")} aria-pressed={selected.includes(o.id)} onClick={() => onSelect(o.id)}>
                {o.name}{selected.includes(o.id) && " · selected"}
              </button> : o.name}
            </span>
          )) : <span className="text-muted-foreground">{now.length > 1 ? "These cues change" : "This cue changes"} no scene object.</span>}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1">
        <Button size="sm" variant="ghost" type="button" className={touch} aria-label="Previous cue caption" disabled={!previous} onClick={() => step(-1)}>‹ Previous</Button>
        <Button size="sm" variant="ghost" type="button" className={touch} aria-label="Next cue caption" disabled={!next} onClick={() => step(1)}>Next ›</Button>
        <span className="text-muted-foreground">{note}</span>
      </div>
      {visit.skipped.length > 0 && (
        <details className="text-muted-foreground" data-testid="guided-visit-skipped">
          <summary className={cn("cursor-pointer", mobile && "flex min-h-11 items-center")}>{visit.skipped.length} {visit.skipped.length === 1 ? "cue does" : "cues do"} not play here</summary>
          <ul className="[overflow-wrap:anywhere]">{visit.skipped.map((s) => <li key={s.id}>{caption(s.id)?.label ?? "One cue"}: {s.why}</li>)}</ul>
        </details>
      )}
    </div>
  );
});
