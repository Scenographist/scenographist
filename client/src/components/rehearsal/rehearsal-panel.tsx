/**
 * #386 T2: an isolated rehearsal panel over the T1 playback engine. It starts
 * with three controls (stop, add a light fade, play) and keeps precise timing
 * behind an explicit disclosure. It owns no storage: edits go to `onScoreChange`,
 * review pins to `review`, and the clock is injectable. Wiring it into Studio
 * belongs to the Studio shell owner.
 */
import { lightLevels } from "@/lib/light-levels";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Scene } from "@shared/scene";
import { reviewStops } from "@shared/review-stops";
import { experienceOf } from "@shared/lens/experience/saved";
import { cueForVisit, type JourneyCue } from "@shared/lens/experience/journey-views";
import { Playback, type PlaybackEvent } from "@shared/playback/engine";
import { readScore, type Change, type Score, type Trigger } from "@shared/playback/score";
import { insideZone, resolveTargets, snapshotTargets } from "@shared/playback/targets";
import { addObjectCue, addStopFade, cueAtPlayhead, cueSheet, cueTick, EditHistory, formatTimecode, orderedCues, parseTimecode, reopenPin, retime, setChange, setLoop, setTrigger, snapTick, type EditResult, type PlaybackPin } from "@shared/playback/authoring";
import { framesToTicks, ticksToFrames } from "@shared/playback/ticks";
import { FadeTime, isFade } from "./fade-time";
import { FrameRateForm } from "./frame-rate-form";
import { browserClock, useTransportClock, type Clock } from "./transport-clock";

export type { Clock };
/** The review boundary: create a comment pinned to a take, cue and tick. */
export interface ReviewBoundary { pin(pin: PlaybackPin): Promise<void> }

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
type FiredCue = Extract<PlaybackEvent, { type: "cue" }>;

export function RehearsalPanel({ scene, score: initial, takeId = null, onScoreChange, review, openAt, visitCue, clock = browserClock, initialStopId, onStopChange, active = true, skipped }: {
  scene: Scene; score: Score; takeId?: string | null; onScoreChange?: (score: Score, label: string) => void;
  review?: ReviewBoundary; openAt?: PlaybackPin; clock?: Clock;
  visitCue?: JourneyCue;
  /** A stop chosen earlier, kept by the host across reopening; ignored if the scene no longer has it. */
  initialStopId?: string | null; onStopChange?: (stopId: string) => void;
  /** False while the host keeps it out of sight: nothing goes on playing there. */
  active?: boolean;
  /** Ids of the cues the host leaves out here and keeps in the score, so that a new cue takes none of them. */
  skipped?: string[];
}) {
  const history = useRef(new EditHistory(initial));
  const [score, setScore] = useState(initial);
  const [, bump] = useState(0);
  const stops = useMemo(() => reviewStops(scene), [scene]);
  const stopLabels = useMemo(() => new Map(stops.map((stop) => {
    const visits = stops.filter((other) => other.routeId === stop.routeId && other.zoneId === stop.zoneId);
    const repeat = visits.length > 1 ? ` · visit ${visits.indexOf(stop) + 1} of ${visits.length}` : "";
    return [stop.id, `${stop.routeName} · stop ${stop.number} · ${stop.zoneName}${repeat}`];
  })), [stops]);
  const lights = useMemo(() => scene.objects.filter((o) => o.kind === "lighting_position"), [scene]);
  const [stopId, setStopId] = useState((initialStopId && stops.some((s) => s.id === initialStopId) ? initialStopId : stops[0]?.id) ?? "");
  const [advanced, setAdvanced] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [snapping, setSnapping] = useState(true);
  const [message, setMessage] = useState<{ text: string; kind: "status" | "alert" } | null>(null);
  const playback = useRef(new Playback(score));
  const [tick, setTick] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [held, setHeld] = useState<string | null>(null);
  const [captions, setCaptions] = useState<FiredCue[]>([]);
  const [interrupted, setInterrupted] = useState(false);
  const interruption = useRef(false);
  const addRef = useRef<HTMLButtonElement>(null);

  const validation = useMemo(() => {
    const read = readScore(score);
    if (read.status !== "ok") return { ok: false, reason: read.status === "invalid" ? read.issues[0] : "This score can't be played here" };
    const { targets, zones } = snapshotTargets(scene);
    const res = resolveTargets(score, { takeId: takeId ?? "live", digest: "", targets, assetDigests: {}, zones, source: "double" });
    if (!res.ok) return { ok: false, reason: `Missing ${res.dangling[0].target.kind} ${res.dangling[0].target.id}` };
    if (!score.cues.length) return { ok: false, reason: "Add a cue first" };
    return { ok: true, reason: "" };
  }, [score, scene, takeId]);

  const sync = () => { const pb = playback.current; setTick(pb.tick); setPlaying(pb.playing); setHeld(pb.held); };
  const captureCues = (from: number) => {
    const fired = playback.current.events.slice(from).filter((event): event is FiredCue => event.type === "cue");
    if (fired.length) setCaptions(fired);
    return fired.length > 0;
  };
  // One clock drives one transport; edits rebuild the transport at the same tick.
  const rebuild = (next: Score) => {
    const at = Math.min(playback.current.tick, next.durationTicks);
    const pb = new Playback(next);
    if (at) pb.apply({ kind: "seek", to: at });
    playback.current = pb;
    setCaptions([]);
    sync();
  };
  const commit = (result: EditResult, label: string, focusOnRefusal?: HTMLElement | null) => {
    if (!result.ok) { setMessage({ text: result.error, kind: "alert" }); focusOnRefusal?.focus(); return false; }
    history.current.apply(result.score, label);
    setScore(result.score); rebuild(result.score); onScoreChange?.(result.score, label); setMessage(null);
    return true;
  };
  const step = (dir: "undo" | "redo") => {
    const label = dir === "undo" ? history.current.undoLabel : history.current.redoLabel;
    if (!(dir === "undo" ? history.current.undo() : history.current.redo())) return;
    const next = history.current.present;
    setScore(next); rebuild(next); onScoreChange?.(next, `${dir} ${label}`); bump((n) => n + 1);
    setMessage({ text: `${dir === "undo" ? "Undid" : "Redid"} ${label}`, kind: "status" });
  };

  useTransportClock({
    playback, playing, clock,
    onAdvance: (previousEvents) => { captureCues(previousEvents); sync(); },
    onSuspend: () => { interruption.current = true; setInterrupted(true); setCaptions([]); sync(); },
  });

  useEffect(() => {
    if (active || !playback.current.playing) return;
    playback.current.apply({ kind: "pause" });
    sync();
  }, [active]);

  useEffect(() => {
    if (!openAt) return;
    const opened = reopenPin(openAt, takeId ? { id: takeId, score } : null);
    if (!opened.ok) { setMessage({ text: opened.error, kind: "alert" }); return; }
    playback.current.apply({ kind: "seek", to: opened.tick }); setSelected(opened.cueId); setAdvanced(true); sync();
    setMessage({ text: opened.notice ?? `Opened take ${opened.takeId} at ${formatTimecode(opened.tick, score.frameRate)}`, kind: opened.notice ? "alert" : "status" });
  }, []);

  useEffect(() => {
    if (!visitCue) return;
    const transport = playback.current;
    const cue = cueForVisit(transport.score, visitCue);
    transport.apply({ kind: 'pause' });
    if (!cue || !stops.some(stop => stop.id === visitCue.stopId) || cueTick(cue) > transport.score.durationTicks) {
      sync();
      setMessage({ text: 'This visit’s cue is unavailable in Rehearsal.', kind: 'alert' });
      return;
    }
    const at = cueTick(cue);
    transport.apply({ kind: 'seek', to: at });
    setStopId(visitCue.stopId);
    setSelected(cue.id);
    setAdvanced(true);
    sync();
    setMessage({ text: `Opened ${cue.label || cue.id} at ${formatTimecode(at, transport.score.frameRate)}`, kind: 'status' });
  }, [visitCue]);

  // Once started, the 3D view shows the lights at the playhead; at the very start and on closing it shows their saved levels.
  const lightsFollow = (playing || tick > 0) && score.tracks.some((t) => t.target.kind === "light" && t.param === "intensity");
  useEffect(() => {
    lightLevels.set(lightsFollow ? new Map(playback.current.sample(tick).filter((v) => v.target.kind === "light" && v.param === "intensity").map((v) => [v.target.id, Math.min(1, Math.max(0, v.value))])) : null);
  }, [lightsFollow, tick, score]);
  useEffect(() => () => lightLevels.set(null), []);

  const stop = stops.find((s) => s.id === stopId);
  const lightFor = () => {
    const plan = (() => { try { return experienceOf(scene); } catch { return null; } })();
    const zone = plan?.zones.find((z) => z.id === stop?.zoneId);
    // A light listed in the stop's zone, else one standing inside it, else any light.
    return lights.find((l) => zone?.objectIds.includes(l.id))
      ?? lights.find((l) => zone && insideZone({ id: zone.id, outline: zone.outline }, { x: l.position.x, z: l.position.z })) ?? lights[0];
  };
  const addFade = () => {
    if (!stop) return;
    const light = lightFor();
    if (!light) { setMessage({ text: "No light to fade. Add a lighting position in the Stage lens, then add the cue.", kind: "alert" }); addRef.current?.focus(); return; }
    const at = snapTick(playback.current.tick, score.frameRate, snapping);
    commit(addStopFade(score, { stopId: stop.id, stopLabel: `stop ${stop.number} (${stop.zoneName})`, lightId: light.id, at, level: 1, frames: 48, taken: skipped }), "add light fade", addRef.current);
  };
  const toggle = () => {
    if (document.visibilityState === "hidden") return;
    interruption.current = false;
    setInterrupted(false);
    playback.current.apply({ kind: playback.current.playing ? "pause" : "play" });
    sync();
  };
  const go = () => {
    if (interruption.current || document.visibilityState === "hidden") return;
    const previousEvents = playback.current.events.length;
    playback.current.apply({ kind: "go" });
    sync();
    setMessage(captureCues(previousEvents) ? null : { text: "No cue is waiting for Go", kind: "status" });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!advanced || e.repeat || typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "g" || e.key === "G") { e.preventDefault(); go(); }
  };

  const shown = playing ? cueAtPlayhead(score, tick) : selected;
  const cue = score.cues.find((c) => c.id === shown) ?? null;
  const rate = score.frameRate;
  const heldCue = held ? score.cues.find((c) => c.id === held) : null;

  return (
    <section aria-label="Rehearsal" className="space-y-3 p-3 text-sm" onKeyDown={onKeyDown} data-testid="rehearsal-panel">
      <h2 className="font-serif text-xl leading-tight">Rehearse</h2>
      <p className="text-xs text-muted-foreground">Simulation only</p>
      {stops.length === 0 ? (
        <p data-testid="rehearsal-no-stops">This scene has no journey stops yet. Add a visitor route with stops in the Experience plan; each cue is placed at a stop.</p>
      ) : (
        <label className="flex flex-col gap-1">Stop
          <select className="h-11 w-full min-w-0 rounded border bg-background px-2" value={stopId} onChange={(e) => { setStopId(e.target.value); onStopChange?.(e.target.value); }}>
            {stops.map((s) => <option key={s.id} value={s.id}>{stopLabels.get(s.id)}</option>)}
          </select>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <button ref={addRef} type="button" className="min-h-11 rounded border px-3" disabled={!stop} aria-describedby={message?.kind === "alert" ? "rehearsal-message" : undefined} onClick={addFade}>Add light fade</button>
        <button type="button" className="min-h-11 rounded border border-primary bg-primary px-3 text-primary-foreground aria-disabled:opacity-50" aria-disabled={!validation.ok || undefined} aria-describedby={validation.ok ? undefined : "rehearsal-play-reason"}
          onClick={() => { if (validation.ok) toggle(); }}>{playing ? "Pause" : interrupted ? "Resume rehearsal" : "Play"}</button>
      </div>
      {!validation.ok && <p id="rehearsal-play-reason" className="text-muted-foreground">{validation.reason}</p>}
      <p role="status" data-testid="rehearsal-status">{interrupted ? `Interrupted at ${formatTimecode(tick, rate)}. Resume to continue.` :
        heldCue ? `Holding for Go at ${heldCue.label ?? heldCue.id}${advanced ? "" : ". Open Timing and cue details to release it."}` : playing ? "Playing" : tick ? `Paused at ${formatTimecode(tick, rate)}` : ""}</p>
      <div role="status" aria-label="Cue captions" data-testid="rehearsal-captions">
        {captions.map((event) => {
          const source = score.cues.find((candidate) => candidate.id === event.cueId);
          const visit = source?.stopId && stopLabels.get(source.stopId);
          return <p key={`${event.pass}:${event.tick}:${event.cueId}`} className="break-words">
            Last fired · {source?.label ?? event.cueId}{visit && ` · ${visit}`}
          </p>;
        })}
      </div>
      {message && <p id="rehearsal-message" role={message.kind} data-testid="rehearsal-message">{message.text}</p>}
      <button type="button" className="min-h-11 underline" aria-expanded={advanced} aria-controls="rehearsal-advanced" onClick={() => setAdvanced((v) => !v)}>Timing and cue details</button>
      {advanced && (
        <div id="rehearsal-advanced" className="space-y-3">
          <button type="button" className="min-h-11 rounded border px-3" aria-keyshortcuts="G" disabled={interrupted} onClick={go}>Go</button>
          <p data-testid="rehearsal-playhead">Playhead {formatTimecode(tick, rate)}</p>
          <label className="flex items-center gap-2">Scrub
            <input type="range" aria-label="Scrub playhead" min={0} max={ticksToFrames(score.durationTicks, rate)} value={ticksToFrames(tick, rate)}
              onChange={(e) => { playback.current.apply({ kind: "seek", to: framesToTicks(Number(e.target.value), rate) }); setCaptions([]); sync(); }} />
          </label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={snapping} onChange={(e) => setSnapping(e.target.checked)} />Snap to frames</label>
          <p data-testid="rehearsal-snap">{snapping ? `Snapping to ${rate.num}/${rate.den} fps frames` : "Snapping off: cues keep exact ticks"}</p>
          <div className="flex gap-2">
            <button type="button" className="min-h-11 rounded border px-3" disabled={!history.current.undoLabel} onClick={() => step("undo")}>{history.current.undoLabel ? `Undo ${history.current.undoLabel}` : "Undo"}</button>
            <button type="button" className="min-h-11 rounded border px-3" disabled={!history.current.redoLabel} onClick={() => step("redo")}>{history.current.redoLabel ? `Redo ${history.current.redoLabel}` : "Redo"}</button>
          </div>
          <h3 className="font-medium">Tracks</h3>
          <ul aria-label="Tracks">{score.tracks.map((t) => <li key={t.id} data-key={t.id}>{`${t.id} · ${t.target.kind} ${t.target.id} · ${t.param}`}</li>)}</ul>
          <h3 className="font-medium">Cues</h3>
          <ul aria-label="Cues">{orderedCues(score).map((c) => (
            <li key={c.id}><button type="button" className="min-h-11" aria-pressed={c.id === shown} aria-current={c.id === cueAtPlayhead(score, tick) ? "time" : undefined}
              onClick={() => setSelected(c.id)}>{`${c.label ?? c.id} · ${formatTimecode(cueTick(c), rate)}`}</button></li>))}</ul>
          <p data-testid="rehearsal-levels">{playback.current.sample(tick).map((v) => `${v.target.id} ${v.param} ${v.value.toFixed(2)}`).join(" · ") || "No tracks yet"}</p>
          {cue?.changes.map((change) => {
            const track = score.tracks.find((t) => t.id === change.trackId);
            return track?.param === "intensity" && isFade(change) && <FadeTime key={`${cue.id}:${change.trackId}`} score={score} cueId={cue.id} change={change} commit={commit}
              light={scene.objects.find((o) => o.id === track.target.id)?.name ?? track.target.id} />;
          })}
          {cue && <CueEditor key={`${rate.num}/${rate.den}:${cue.id}`} score={score} cueId={cue.id} snapping={snapping} commit={commit}
            zone={stops.find((s) => s.id === cue.stopId)?.zoneId ?? null} />}
          {stop && <ObjectCueForm scene={scene} score={score} stop={stop} at={snapTick(playback.current.tick, score.frameRate, snapping)} commit={commit} />}
          <LoopEditor key={JSON.stringify([score.loop, rate])} score={score} commit={commit} />
          <FrameRateForm key={`${rate.num}/${rate.den}`} score={score} commit={commit} />
          {review && <button type="button" className="min-h-11 rounded border px-3" aria-disabled={!takeId || undefined} aria-describedby={takeId ? undefined : "rehearsal-pin-reason"}
            onClick={() => { if (takeId) void review.pin({ takeId, cueId: shown, tick: playback.current.tick }).then(() => setMessage({ text: `Comment pinned at ${formatTimecode(playback.current.tick, rate)}`, kind: "status" })); }}>Pin review comment here</button>}
          {review && !takeId && <p id="rehearsal-pin-reason">Save a take first: review comments pin to a frozen take.</p>}
          <table aria-label="Cue sheet" className="w-full text-xs">
            <thead><tr><th>ID</th><th>Label</th><th>Trigger</th><th>Time</th><th>Ticks</th><th>Changes</th></tr></thead>
            <tbody>{cueSheet(score).map((r) => <tr key={r.id}><td>{r.id}</td><td>{r.label}</td><td>{r.trigger}</td><td>{r.timecode}</td><td>{r.ticks}</td><td>{r.changes}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function CueEditor({ score, cueId, snapping, commit, zone }: { score: Score; cueId: string; snapping: boolean; zone: string | null; commit: (r: EditResult, label: string, focus?: HTMLElement | null) => boolean }) {
  const cue = score.cues.find((c) => c.id === cueId)!;
  const rate = score.frameRate;
  const [time, setTime] = useState(formatTimecode(cueTick(cue), rate));
  // An edit refreshes the texts in place: starting again would drop the field that is getting the focus.
  useEffect(() => setTime(formatTimecode(cueTick(cue), rate)), [cue]);
  const commitTime = (el: HTMLInputElement) => {
    // Text nobody changed is not an edit, also when the cue starts between two frames and the text shows the frame before.
    if (time === formatTimecode(cueTick(cue), rate)) return;
    const parsed = parseTimecode(time, rate);
    if (!parsed.ok) { commit({ ok: false, error: parsed.error, score }, "retime", el); setTime(formatTimecode(cueTick(cue), rate)); return; }
    const tick = snapTick(parsed.tick, rate, snapping);
    if (tick === cueTick(cue)) return; // unchanged: no edit
    commit(retime(score, cue.id, tick), "retime", el);
  };
  const trigger = (type: string) => {
    const at = cueTick(cue);
    if (type === "zone-entry" && !zone) { commit({ ok: false, error: "Only a cue placed at a stop can trigger on entering its zone", score }, "trigger change"); return; }
    const next: Trigger = type === "zone-entry" ? { type: "zone-entry", zoneId: zone!, after: at, rearm: "once" } : { type: type as "manual" | "time", at };
    commit(setTrigger(score, cue.id, next), "trigger change");
  };
  return (
    <fieldset className="space-y-2 border p-2" aria-label={`Cue ${cue.label ?? cue.id}`}>
      <legend>{cue.label ?? cue.id}</legend>
      <label className="flex items-center gap-2">Trigger
        <select className="h-11 rounded border bg-background px-2" value={cue.trigger.type} onChange={(e) => trigger(e.target.value)}>
          <option value="manual">Manual (Go)</option><option value="zone-entry">Zone entry</option><option value="time">Time</option>
        </select>
      </label>
      <label className="flex items-center gap-2">Cue time
        <input className="h-11 rounded border px-2 font-mono" aria-label="Cue time (timecode)" value={time} onChange={(e) => setTime(e.target.value)}
          onBlur={(e) => commitTime(e.currentTarget)} onKeyDown={(e) => { if (e.key === "Enter") commitTime(e.currentTarget); }} />
      </label>
      {cue.changes.map((change) => <ChangeEditor key={change.trackId} score={score} cueId={cue.id} change={change} commit={commit} />)}
    </fieldset>
  );
}

/** The points of one change: a level from 0 to 1, or for an object metres or degrees from where the scene puts it. */
function ChangeEditor({ score, cueId, change, commit }: { score: Score; cueId: string; change: Change; commit: (r: EditResult, label: string, focus?: HTMLElement | null) => boolean }) {
  const rate = score.frameRate, cue = score.cues.find((c) => c.id === cueId)!, param = score.tracks.find((t) => t.id === change.trackId)?.param ?? "level";
  const what = { visible: "In sight", turn: "Turn", "move-x": "Move across", "move-y": "Move up", "move-z": "Move forward or back", intensity: "Light", gain: "Sound", level: "Level" }[param];
  const unit = param === "turn" ? "degrees" : param.startsWith("move") ? "metres" : param === "visible" ? "in sight" : "level", many = cue.changes.length > 1;
  const range = param === "turn" || param.startsWith("move") ? {} : { min: 0, max: 1 };
  const [points, setPoints] = useState(change.points.map((p) => ({ frames: String(ticksToFrames(p.at, rate)), value: String(p.value) })));
  const commitPoints = (el: HTMLInputElement) => {
    const next = { ...change, points: points.map((p, i) => ({ at: p.frames === String(ticksToFrames(change.points[i].at, rate)) ? change.points[i].at : Number(p.frames) >= 0 && Number.isInteger(Number(p.frames)) ? framesToTicks(Number(p.frames), rate) : NaN, value: Number(p.value) })) };
    if (next.points.some((p) => Number.isNaN(p.at))) { commit({ ok: false, error: "Point times are whole frames from 0", score }, "curve edit", el); return reset(); }
    if (JSON.stringify(next.points) === JSON.stringify(change.points)) return; // unchanged: no edit, keep any message
    if (!commit(setChange(score, cue.id, next), "curve edit", el)) reset();
  };
  const reset = () => setPoints(change.points.map((p) => ({ frames: String(ticksToFrames(p.at, rate)), value: String(p.value) })));
  useEffect(reset, [change]);
  return (
    <>
      {points.map((p, i) => (
        <div key={i} className="flex gap-2">
          <label>{many && `${what} `}Point {i + 1} frame<input type="number" min={0} step={1} className="ml-1 h-11 w-24 rounded border px-2" value={p.frames}
            onChange={(e) => setPoints(points.map((q, j) => (j === i ? { ...q, frames: e.target.value } : q)))} onBlur={(e) => commitPoints(e.currentTarget)} /></label>
          <label>{unit}<input type="number" {...range} step={0.05} className="ml-1 h-11 w-24 rounded border px-2" value={p.value}
            onChange={(e) => setPoints(points.map((q, j) => (j === i ? { ...q, value: e.target.value } : q)))} onBlur={(e) => commitPoints(e.currentTarget)} /></label>
        </div>
      ))}
    </>
  );
}

/** A cue that shows, hides or moves one object when a visitor walks into the stop's zone (#1224). */
function ObjectCueForm({ scene, score, stop, at, commit }: { scene: Scene; score: Score; stop: { id: string; zoneId: string; zoneName: string; number: number }; at: number; commit: (r: EditResult, label: string, focus?: HTMLElement | null) => boolean }) {
  const objects = scene.objects.filter((o) => o.kind !== "part" && o.kind !== "world");
  const [objectId, setObjectId] = useState(objects[0]?.id ?? ""), [does, setDoes] = useState<"appear" | "disappear" | "move">("appear");
  const [by, setBy] = useState({ x: "0", y: "0", z: "0", turn: "0", seconds: "2" });
  const object = objects.find((o) => o.id === objectId);
  if (!objects.length) return <p>This scene has no object a cue could change.</p>;
  const add = (el: HTMLElement) => {
    if (!object) return;
    const [x, y, z, turn, seconds] = [by.x, by.y, by.z, by.turn, by.seconds].map((v) => (v.trim() ? Number(v) : NaN));
    if (does === "move" && ![x, y, z, turn, seconds].every(Number.isFinite)) { commit({ ok: false, error: "Distances, turn and seconds are numbers", score }, "object cue", el); return; }
    commit(addObjectCue(score, { stopId: stop.id, zoneId: stop.zoneId, objectId, label: `${object.name} ${does === "move" ? "moves" : does === "appear" ? "appears" : "goes"}`.slice(0, 200), after: at,
      frames: Math.round((seconds * score.frameRate.num) / score.frameRate.den), action: does === "move" ? { do: "move", x, y, z, turn } : { do: does } }), "add object cue", el);
  };
  const number = (key: keyof typeof by, label: string, step: number) => (
    <label key={key}>{label}<input type="number" step={step} min={key === "seconds" ? 0 : undefined} className="ml-1 h-11 w-20 rounded border px-2" value={by[key]} onChange={(e) => setBy({ ...by, [key]: e.target.value })} /></label>
  );
  return (
    <fieldset className="space-y-2 border p-2"><legend>Change an object</legend>
      <p className="text-xs text-muted-foreground">When a visitor walks into {stop.zoneName}, from the playhead on. Play it by walking the scene in the simple Studio.</p>
      <div className="flex flex-wrap gap-2">
        <label>Object<select className="ml-1 h-11 max-w-full rounded border bg-background px-2" value={objectId} onChange={(e) => setObjectId(e.target.value)}>{objects.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
        <label>What it does<select className="ml-1 h-11 rounded border bg-background px-2" value={does} onChange={(e) => setDoes(e.target.value as typeof does)}>
          <option value="appear">Appears</option><option value="disappear">Goes out of sight</option><option value="move">Moves</option></select></label>
        {does === "move" && [number("x", "Across (m)", 0.1), number("y", "Up (m)", 0.1), number("z", "Towards the front (m)", 0.1), number("turn", "Turn left (°)", 5), number("seconds", "Seconds", 0.5)]}
      </div>
      <button type="button" className="min-h-11 rounded border px-3" onClick={(e) => add(e.currentTarget)}>Add object cue</button>
    </fieldset>
  );
}

function LoopEditor({ score, commit }: { score: Score; commit: (r: EditResult, label: string, focus?: HTMLElement | null) => boolean }) {
  const rate = score.frameRate;
  const [start, setStart] = useState(score.loop ? formatTimecode(score.loop.start, rate) : "");
  const [end, setEnd] = useState(score.loop ? formatTimecode(score.loop.end, rate) : "");
  const apply = (el: HTMLElement) => {
    if (!start && !end) { commit(setLoop(score, null), "clear loop"); return; }
    const s = parseTimecode(start, rate), e = parseTimecode(end, rate);
    if (!s.ok || !e.ok) { commit({ ok: false, error: (!s.ok ? s.error : !e.ok ? e.error : ""), score }, "loop", el); return; }
    // An end nobody retyped keeps its exact time, also between two frames.
    const kept = (text: string, was: number | undefined, tick: number) => (was !== undefined && text === formatTimecode(was, rate) ? was : tick);
    commit(setLoop(score, { start: kept(start, score.loop?.start, s.tick), end: kept(end, score.loop?.end, e.tick) }), "loop", el);
  };
  return (
    <fieldset className="flex flex-wrap gap-2 border p-2"><legend>Loop</legend>
      <label>Start<input className="ml-1 h-11 rounded border px-2 font-mono" aria-label="Loop start (timecode)" value={start} onChange={(e) => setStart(e.target.value)} /></label>
      <label>End<input className="ml-1 h-11 rounded border px-2 font-mono" aria-label="Loop end (timecode)" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
      <button type="button" className="min-h-11 rounded border px-3" onClick={(e) => apply(e.currentTarget)}>Set loop</button>
    </fieldset>
  );
}
