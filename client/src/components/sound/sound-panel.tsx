/**
 * Sound-only panel (#387): numeric source positions, mute and solo, monitor
 * choice and a user-started browser preview. It edits a SoundLayout through
 * onChange and owns nothing else; where the layout is saved is the host's
 * concern. Closing the panel releases every audio node.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { SceneObject } from "@shared/scene";
import {
  placeEmitters,
  setEmitterMuted,
  setEmitterPosition,
  setScatter,
  soundscapeStatus,
  validateTransform,
  type Emitter,
  type ScatterChange,
  type ScatterEmitter,
  type SoundLayout,
} from "@shared/sound/layout";
import { ROOM_ACOUSTICS, listenerFromCamera } from "@shared/sound/listener";
import { toggleSolo } from "@shared/sound/mix";
import type { StemReference } from "@shared/sound/ports";
import type { ResolvedStem } from "@shared/sound/stems";
import {
  MONITOR_OPTIONS,
  browserAudio,
  startPreview,
  type AudioContextLike,
  type MonitorMode,
  type Preview,
} from "@/lib/sound/preview";

type Axis = "x" | "y" | "z";

function PositionEditor({
  emitter,
  onCommit,
}: {
  emitter: Extract<Emitter, { kind: "point" | "scatter" }>;
  onCommit: (position: unknown) => string | null;
}) {
  const [draft, setDraft] = useState(() => ({
    x: String(emitter.position.x),
    y: String(emitter.position.y),
    z: String(emitter.position.z),
  }));
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  useEffect(() => {
    setDraft({
      x: String(emitter.position.x),
      y: String(emitter.position.y),
      z: String(emitter.position.z),
    });
  }, [emitter.position.x, emitter.position.y, emitter.position.z]);
  const commit = () => {
    const value = {
      x: Number(draft.x),
      y: Number(draft.y),
      z: Number(draft.z),
    };
    const empty = (["x", "y", "z"] as Axis[]).find(
      (a) => draft[a].trim() === "",
    );
    setError(
      empty ? `${empty.toUpperCase()} needs a number.` : onCommit(value),
    );
  };
  return (
    <fieldset>
      <legend>
        {emitter.anchorObjectId
          ? `Offset from ${emitter.anchorObjectId} (metres)`
          : "Position (metres)"}
      </legend>
      {(["x", "y", "z"] as Axis[]).map((axis) => (
        <label key={axis}>
          {axis.toUpperCase()}
          <input
            type="number"
            step="0.1"
            inputMode="decimal"
            value={draft[axis]}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(e) =>
              setDraft((d) => ({ ...d, [axis]: e.target.value }))
            }
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
            }}
          />
        </label>
      ))}
      {error && <p id={errorId}>{error}</p>}
    </fieldset>
  );
}

/** A recording of the project that may be used now. */
export interface Recording { name: string; stem: StemReference }
const sameStem = (a: StemReference, b: StemReference) => a.assetId === b.assetId && a.version === b.version && a.sha256 === b.sha256;
const MAX_RECORDINGS = 16;
const AREA = [["x", "Width"], ["y", "Height"], ["z", "Depth"]] as const;
type Commit = (change: Partial<ScatterChange>) => void;

/** The recordings a scatter source picks from. It keeps at least one. */
function Recordings({ emitter: e, recordings, onCommit }: { emitter: ScatterEmitter; recordings: Recording[]; onCommit: Commit }) {
  const [next, setNext] = useState(""), list = useRef<HTMLFieldSetElement>(null);
  const free = recordings.filter((r) => !e.stems.some((s) => sameStem(s, r.stem)));
  const chosen = free.find((r) => r.stem.assetId + r.stem.version === next) ?? free[0];
  // The pressed button may be gone.
  const change = (stems: StemReference[]) => { onCommit({ stems }); list.current?.focus(); };
  return (
    <fieldset ref={list} tabIndex={-1}>
      <legend>Recordings of {e.name}</legend>
      <ul>
        {e.stems.map((s, i) => {
          const known = recordings.find((r) => sameStem(s, r.stem)), name = known?.name ?? `recording ${i + 1}`;
          return <li key={i}>{known ? name : `Recording ${i + 1} is not available.`} {e.stems.length > 1 && <button type="button" onClick={() => change(e.stems.filter((_, k) => k !== i))}>Take {name} out of {e.name}</button>}</li>;
        })}
      </ul>
      {e.stems.length >= MAX_RECORDINGS ? <p>A source holds {MAX_RECORDINGS} recordings, and this one is full.</p>
        : chosen ? <>
          <label>Another recording <select className="min-h-9 max-w-full border bg-background" value={chosen.stem.assetId + chosen.stem.version} onChange={(ev) => setNext(ev.target.value)}>
            {free.map((r) => <option key={r.stem.assetId + r.stem.version} value={r.stem.assetId + r.stem.version}>{r.name}</option>)}
          </select></label>
          <button type="button" onClick={() => change([...e.stems, chosen.stem])}>Add to {e.name}</button>
        </> : <p>Upload and allow another sound to add it here. With two or more, no recording plays twice in a row.</p>}
    </fieldset>
  );
}

/** How often, where and how differently a scatter source calls. "New variation" gives the same calls another order, timing and place. */
function ScatterEditor({ emitter: e, playing, recordings, onCommit }: { emitter: ScatterEmitter; playing: boolean; recordings?: Recording[]; onCommit: Commit }) {
  const [error, setError] = useState<{ of: "times" | "area"; text: string } | null>(null), errorId = useId();
  const number = (form: HTMLFormElement, name: string) => { const v = String(new FormData(form).get(name) ?? "").trim(); return v === "" ? NaN : Number(v); };
  const inside = (v: number, lo: number, hi: number) => v >= lo && v <= hi;
  const times = (form: HTMLFormElement) => {
    const min = number(form, "min"), max = number(form, "max");
    if (!(inside(min, 0.1, 3600) && inside(max, 0.1, 3600) && min <= max)) return setError({ of: "times", text: "Give two times from 0.1 to 3600 seconds, the shorter one first." });
    setError(null);
    onCommit({ interval: { min, max } });
  };
  const area = (form: HTMLFormElement) => {
    const region = { x: number(form, "x"), y: number(form, "y"), z: number(form, "z") }, gainVaryDb = number(form, "gain"), pitchVary = number(form, "pitch");
    if (!AREA.every(([axis]) => inside(region[axis], 0, 1000))) return setError({ of: "area", text: "Give the area in metres, from 0 to 1000." });
    if (!inside(gainVaryDb, 0, 24) || !inside(pitchVary, 0, 12)) return setError({ of: "area", text: "Give a level from 0 to 24 decibels and a pitch from 0 to 12 semitones." });
    setError(null);
    onCommit({ region, gainVaryDb, pitchVary });
  };
  const problem = (of: "times" | "area") => error?.of === of && <p id={errorId} role="alert">{error.text}</p>, described = (of: "times" | "area") => (error?.of === of ? errorId : undefined);
  return (
    <div>
      <p>{e.stems.length} recording{e.stems.length === 1 ? "" : "s"} · about {Number((120 / (e.interval.min + e.interval.max)).toPrecision(2))} calls a minute · variation {e.seed}</p>
      {recordings && <Recordings emitter={e} recordings={recordings} onCommit={onCommit} />}
      <form key={`${e.interval.min}/${e.interval.max}`} noValidate onSubmit={(ev) => { ev.preventDefault(); times(ev.currentTarget); }}>
        <fieldset aria-describedby={described("times")}>
          <legend>Time between calls (seconds)</legend>
          <label>Shortest<input name="min" type="number" step="any" min="0.1" max="3600" defaultValue={e.interval.min} /></label>
          <label>Longest<input name="max" type="number" step="any" min="0.1" max="3600" defaultValue={e.interval.max} /></label>
          <button type="submit">Set times for {e.name}</button>
        </fieldset>
        {problem("times")}
      </form>
      <form key={[e.region.x, e.region.y, e.region.z, e.gainVaryDb, e.pitchVary].join("/")} noValidate onSubmit={(ev) => { ev.preventDefault(); area(ev.currentTarget); }}>
        <fieldset aria-describedby={described("area")}>
          <legend>Area of the calls (metres), and how much they differ</legend>
          {AREA.map(([axis, label]) => <label key={axis}>{label}<input name={axis} type="number" step="any" min="0" max="1000" defaultValue={e.region[axis]} /></label>)}
          <label>Quieter by up to (decibels)<input name="gain" type="number" step="any" min="0" max="24" defaultValue={e.gainVaryDb} /></label>
          <label>Higher or lower by up to (semitones)<input name="pitch" type="number" step="any" min="0" max="12" defaultValue={e.pitchVary} /></label>
          <button type="submit">Set area and differences for {e.name}</button>
        </fieldset>
        {problem("area")}
      </form>
      <button type="button" onClick={() => onCommit({ seed: (e.seed + 1) >>> 0 })}>New variation of {e.name}</button>
      {playing && <p>Changes to calls are heard when you play the preview again.</p>}
    </div>
  );
}

/** How often a running preview asks whether it may go on. */
export const CONFIRM_EVERY_MS = 30_000;

export function SoundPanel({
  layout,
  onChange,
  objects,
  camera,
  stemFor,
  createContext = browserAudio(),
  isActivation = (event) => event.isTrusted,
  listenOnly = false,
  onRemove,
  recordings,
  confirm,
}: {
  layout: SoundLayout;
  onChange: (next: SoundLayout) => void;
  objects: Pick<SceneObject, "id" | "position" | "rotation">[];
  camera: {
    position: [number, number, number];
    target: [number, number, number];
  };
  /** One recording, or every recording of a scatter source in its order. */
  stemFor: (emitter: Emitter) => ResolvedStem | ResolvedStem[] | null;
  createContext?: (() => AudioContextLike) | null;
  /** Whether an event is a real user activation. Browsers mark clicks and key presses as trusted. */
  isActivation?: (event: Event) => boolean;
  /** For someone who may hear the layout but not change it: positions are not shown as fields. */
  listenOnly?: boolean;
  /** Offers to take a source out of the layout. */
  onRemove?: (emitterId: string) => void;
  /** The project's recordings a scatter source may use. Without it, its recordings are not shown. */
  recordings?: Recording[];
  /** Which sources may still play. Asked at every Play, and every half minute while playing. */
  confirm?: () => Promise<(emitter: Emitter) => boolean>;
}) {
  const [mode, setMode] = useState<MonitorMode>("stereo");
  const [solo, setSolo] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const preview = useRef<Preview | null>(null);
  const [playing, setPlaying] = useState(false);
  /** The sources the running preview started with. */
  const started = useRef<string[]>([]);
  /** Counts starts and stops, so a start that was overtaken never sounds. */
  const turn = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const placed = useMemo(
    () => placeEmitters(layout, objects),
    [layout, objects],
  );
  const placedById = useMemo(
    () => new Map(placed.map((p) => [p.emitterId, p])),
    [placed],
  );
  const status = soundscapeStatus(
    { state: "present", layout },
    (e) => !!stemFor(e) && placedById.get(e.id)?.state !== "anchor_missing",
  );
  const monitorName = useId();

  useEffect(
    () => () => {
      turn.current++;
      void preview.current?.dispose();
      preview.current = null;
    },
    [],
  );
  useEffect(() => {
    preview.current?.setListener(listenerFromCamera(camera));
  }, [camera]);
  useEffect(() => {
    for (const p of placed)
      preview.current?.setPlace(p);
  }, [placed]);

  const stop = async () => {
    turn.current++;
    const old = preview.current;
    preview.current = null;
    setPlaying(false);
    await old?.dispose();
  };
  // A source that was withdrawn, or taken out by undo, must not go on sounding.
  const playable = layout.emitters
    .filter((e) => stemFor(e))
    .map((e) => e.id)
    .join(" ");
  useEffect(() => {
    if (!playing) return;
    const now = new Set(playable.split(" "));
    if (started.current.some((id) => !now.has(id))) {
      void stop();
      setNotice("The preview stopped because one of its sounds was removed.");
    }
  }, [playing, playable]);

  const ask = useRef(confirm);
  ask.current = confirm;
  const now = useRef(layout.emitters);
  now.current = layout.emitters;
  const asks = !!confirm;
  useEffect(() => {
    if (!playing || !asks) return;
    const mine = turn.current;
    const end = (why: string) => {
      if (mine !== turn.current) return;
      void stop();
      setNotice(why);
    };
    const timer = setInterval(() => {
      void ask.current!().then(
        (may) => {
          if (now.current.some((e) => started.current.includes(e.id) && !may(e)))
            end("The preview stopped because one of its sounds may no longer be played.");
        },
        () => end("The preview stopped because it could not be checked that its sounds may still be played."),
      );
    }, CONFIRM_EVERY_MS);
    return () => clearInterval(timer);
  }, [playing, asks]);

  const play = async (event: Event) => {
    const stopped = stop(), mine = turn.current;
    await stopped;
    if (mine !== turn.current) return;
    if (confirm) setNotice("Starting…");
    let may: ((emitter: Emitter) => boolean) | undefined;
    const r = await startPreview({
      activation: { isTrusted: isActivation(event) },
      createContext,
      mode,
      emitters: layout.emitters,
      placed,
      stems: stemFor,
      listener: listenerFromCamera(camera),
      loop: true,
      ...(confirm && { confirm: async () => (may = await confirm()) }),
    });
    // Stopped, pressed again or left while it was starting.
    if (mine !== turn.current) {
      if (r.state === "playing") await r.preview.dispose();
      return;
    }
    if (r.state === "playing") {
      preview.current = r.preview;
      started.current = layout.emitters
        .filter((e) => stemFor(e) && (!may || may(e)))
        .map((e) => e.id);
      r.preview.setSolo(solo);
      setPlaying(true);
      setNotice(null);
    } else setNotice(r.message);
  };

  const mute = (id: string, muted: boolean) => {
    onChange(setEmitterMuted(layout, id, muted));
    preview.current?.setMuted(id, muted);
  };
  const applySolo = (next: Set<string>) => {
    setSolo(next);
    preview.current?.setSolo(next);
  };

  return (
    <section aria-label="Sound" data-testid="sound-panel">
      <h2 ref={heading} tabIndex={-1}>Sound</h2>
      <p role="status" aria-live="polite">
        {notice ?? status.message}
      </p>
      <p>Room acoustics: unmeasured. {ROOM_ACOUSTICS.note}</p>
      <fieldset>
        <legend>Monitor</legend>
        {(Object.keys(MONITOR_OPTIONS) as MonitorMode[]).map((m) => (
          <label key={m}>
            <input
              type="radio"
              name={monitorName}
              value={m}
              checked={mode === m}
              disabled={playing}
              onChange={() => setMode(m)}
            />
            {MONITOR_OPTIONS[m].label}
            <span> {MONITOR_OPTIONS[m].description}</span>
          </label>
        ))}
      </fieldset>
      {playing ? (
        <button type="button" onClick={() => void stop()}>
          Stop preview
        </button>
      ) : (
        <button type="button" onClick={(e) => void play(e.nativeEvent)}>
          Play preview
        </button>
      )}
      <button
        type="button"
        disabled={selected.size === 0}
        onClick={() => applySolo(toggleSolo(solo, Array.from(selected).sort()))}
      >
        Solo selected
      </button>
      <ul>
        {layout.emitters.map((e) => {
          const p = placedById.get(e.id);
          const ready = !!stemFor(e);
          return (
            <li key={e.id} data-testid={`sound-emitter-${e.id}`}>
              <label>
                <input
                  type="checkbox"
                  checked={selected.has(e.id)}
                  onChange={(ev) =>
                    setSelected((s) => {
                      const n = new Set(s);
                      if (ev.target.checked) n.add(e.id);
                      else n.delete(e.id);
                      return n;
                    })
                  }
                />
                {e.name} (
                {e.kind === "ambient" ? "ambient bed" : e.kind === "scatter" ? "scattered calls" : "point source"})
              </label>
              {!ready && <p>Stem unavailable: this source will not play.</p>}
              {p?.state === "anchor_missing" && <p>{p.message}</p>}
              <button
                type="button"
                aria-pressed={e.muted}
                onClick={() => mute(e.id, !e.muted)}
              >
                Mute {e.name}
              </button>
              <button
                type="button"
                aria-pressed={solo.has(e.id)}
                onClick={() => applySolo(toggleSolo(solo, [e.id]))}
              >
                Solo {e.name}
              </button>
              {onRemove && (
                <button
                  type="button"
                  onClick={() => {
                    void stop();
                    onRemove(e.id);
                    heading.current?.focus();
                  }}
                >
                  Remove {e.name}
                </button>
              )}
              {e.kind === "scatter" && !listenOnly && <ScatterEditor emitter={e} playing={playing} recordings={recordings} onCommit={(change) => { if (change.stems) void stop(); onChange(setScatter(layout, e.id, change)); }} />}
              {e.kind !== "ambient" && !listenOnly && (
                <PositionEditor
                  emitter={e}
                  onCommit={(position) => {
                    const checked = validateTransform(position);
                    if (!checked.ok) return checked.message;
                    onChange(setEmitterPosition(layout, e.id, checked.value));
                    return null;
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
