/**
 * The scene's cues while somebody walks it (#1224): entering a room fires its
 * cue, and lights and objects change in the view. Nothing is saved, and
 * Reset or leaving the walk puts the scene back. Its own component, so the
 * clock does not draw the walk panel again.
 */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { Scene } from "@shared/scene";
import type { Vec3 } from "@shared/lens/geometry";
import { cueState, type ObjectCueState } from "@shared/playback/scene-state";
import { WalkThrough } from "@shared/playback/walk-through";
import { TICKS_PER_SECOND } from "@shared/playback/ticks";
import { browserClock, useTransportClock, type Clock } from "@/components/rehearsal/transport-clock";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { cueCaptions } from "./object-list-model";
import { viewportBridge } from "./viewport-bridge";
import { minutes, readVisit } from "./visit-score";

export interface WalkCuesHandle {
  moved: (feet: Vec3) => void;
  /** P plays and pauses, G is Go. True when the key was used. */
  key: (key: string) => boolean;
}
const CHANGED = "Stopped, because the cues or rooms changed.", AWAY = "Paused, because this page was left or fell behind.";
type Shown = { playing: boolean; held: string | null; ended: boolean; second: number };

export const WalkCues = forwardRef<WalkCuesHandle, {
  scene: Pick<Scene, "settings" | "objects">;
  /** Where the person's feet are now, or null with nobody walking. */
  feet: () => Vec3 | null;
  /** What the cues do to the objects now; null when they are as the scene has them. */
  onState: (state: ReadonlyMap<string, ObjectCueState> | null) => void;
  announce: (text: string) => void;
  mobile: boolean;
  clock?: Clock;
}>(function WalkCues({ scene, feet, onState, announce, mobile, clock = browserClock }, ref) {
  const visit = useMemo(() => readVisit(scene, true), [scene.settings, scene.objects]);
  const same = useMemo(() => JSON.stringify([visit?.score, visit?.zones]), [visit]);
  const captions = useMemo(() => cueCaptions(scene), [scene.settings, scene.objects]);
  const walk = useRef<WalkThrough | null>(null), playback = useRef<WalkThrough>(null!), values = useRef("");
  const [shown, setShown] = useState<Shown | null>(null);
  const [last, setLast] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const live = useRef({ scene, onState, announce, captions });
  live.current = { scene, onState, announce, captions };

  const put = (state: ReadonlyMap<string, ObjectCueState> | null) => { viewportBridge.setCues(state); live.current.onState(state); };
  /** Shows what the score says at this moment. A quiet stretch costs one comparison. */
  const sync = () => {
    const now = walk.current;
    if (!now) return;
    const fired = now.events.flatMap((e) => (e.type === "cue" ? [e.cueId] : []));
    now.events.length = 0;
    if (fired.length) {
      setLast(fired);
      live.current.announce(fired.map((id) => { const c = live.current.captions.find((c) => c.id === id); return c ? `Cue: ${c.label}${c.line ? `. ${c.line}` : ""}.` : ""; }).join(" ").trim());
    }
    const sample = now.playback.sample(), key = sample.map((v) => v.value).join();
    if (key !== values.current) { values.current = key; put(cueState(live.current.scene.objects, sample)); }
    const next = { playing: now.playing, held: now.playback.held, ended: now.ended, second: Math.floor(now.playback.tick / TICKS_PER_SECOND) };
    setShown((was) => (was && was.playing === next.playing && was.held === next.held && was.ended === next.ended && was.second === next.second ? was : next));
  };
  const reset = (why = "") => {
    if (!walk.current) return;
    walk.current = null;
    values.current = "";
    put(null);
    setShown(null);
    setLast([]);
    setNote(why);
  };
  const toggle = () => {
    if (!visit) return;
    setNote("");
    if (walk.current?.ended) walk.current = null;
    if (!walk.current) {
      walk.current = playback.current = new WalkThrough(visit.score, visit.zones);
      values.current = "";
      // Somebody already in a room has entered it.
      const at = feet();
      if (at) walk.current.at(at);
      walk.current.apply({ kind: "play" });
    } else walk.current.apply({ kind: walk.current.playing ? "pause" : "play" });
    sync();
  };
  const go = () => {
    if (!walk.current) return;
    walk.current.apply({ kind: "go" });
    if (!walk.current.playing) walk.current.apply({ kind: "play" });
    sync();
  };

  // Another score or other rooms: what was played no longer holds. Moved objects are only drawn again.
  const read = useRef(same);
  useEffect(() => {
    if (read.current !== same) { read.current = same; reset(CHANGED); }
    else if (walk.current) { values.current = ""; sync(); }
  }, [same, scene.objects]);
  useEffect(() => () => { walk.current = null; put(null); }, []);
  useTransportClock({ playback, playing: !!shown?.playing, clock, onAdvance: sync, onSuspend: () => { setNote(AWAY); sync(); } });
  useImperativeHandle(ref, () => ({
    moved: (at) => { const now = walk.current; if (!now) return; now.at(at); if (now.events.length) sync(); },
    key: (key) => {
      if (!visit?.cues.length || (key !== "p" && key !== "g")) return false;
      if (key === "p") toggle(); else go();
      return true;
    },
  }));

  if (!visit || !(visit.cues.length || visit.skipped.length)) return null;
  const size = cn(mobile && "min-h-11 flex-1"), label = (id: string) => captions.find((c) => c.id === id)?.label ?? id;
  const now = last.map((id) => captions.find((c) => c.id === id)).filter((c) => !!c);
  return (
    <div role="group" aria-label="Cues while walking" className="space-y-1" data-testid="walk-cues">
      <div className="flex flex-wrap items-center gap-1">
        {shown?.held ? <Button type="button" size="sm" className={size} aria-keyshortcuts="G" onClick={go}>Go</Button>
          : <Button type="button" size="sm" variant="outline" className={size} aria-keyshortcuts="P" disabled={!visit.cues.length} onClick={toggle}>{shown?.playing ? "Pause cues" : shown?.ended ? "Play cues again" : "Play cues"}</Button>}
        {shown && <Button type="button" size="sm" variant="ghost" className={size} onClick={() => reset()}>Reset cues</Button>}
        <span className="text-muted-foreground">{mobile ? "No sound" : "P plays · G is Go · no sound"}</span>
        <span className="ml-auto tabular-nums" data-testid="walk-cues-time">{minutes((shown?.second ?? 0) * TICKS_PER_SECOND)} / {minutes(visit.score.durationTicks)}</span>
      </div>
      {shown?.held ? <p>Waiting at {label(shown.held)}. Go starts it.</p> : note && !shown?.playing ? <p className="text-muted-foreground">{note}</p> : null}
      {now.map((c) => <p key={c.id} className="[overflow-wrap:anywhere]" data-testid="walk-cue">{c.stop ? `${c.stop} · ` : ""}{c.label}{c.line ? `: ${c.line}` : ""}</p>)}
      {visit.skipped.length > 0 && (
        <details className="text-muted-foreground">
          <summary className={cn("cursor-pointer", mobile && "flex min-h-11 items-center")}>{visit.skipped.length} {visit.skipped.length === 1 ? "cue does" : "cues do"} not play here</summary>
          <ul className="[overflow-wrap:anywhere]">{visit.skipped.map((s) => <li key={s.id}>{label(s.id)}: {s.why}</li>)}</ul>
        </details>
      )}
    </div>
  );
});
