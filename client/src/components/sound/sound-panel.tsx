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
  type ScatterEmitter,
  type SoundLayout,
} from "@shared/sound/layout";
import { ROOM_ACOUSTICS, listenerFromCamera } from "@shared/sound/listener";
import { toggleSolo } from "@shared/sound/mix";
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

/** How often a scatter source calls. "New variation" gives the same calls another order, timing and place. */
function ScatterEditor({ emitter: e, playing, onCommit }: { emitter: ScatterEmitter; playing: boolean; onCommit: (change: Partial<Pick<ScatterEmitter, "interval" | "seed">>) => void }) {
  const [error, setError] = useState<string | null>(null), errorId = useId();
  const commit = (form: HTMLFormElement) => {
    const fields = new FormData(form), min = Number(fields.get("min")), max = Number(fields.get("max"));
    if (!(min >= 0.1 && max <= 3600 && min <= max)) return setError("Give two times from 0.1 to 3600 seconds, the shorter one first.");
    setError(null);
    onCommit({ interval: { min, max } });
  };
  return (
    <form key={`${e.interval.min}/${e.interval.max}`} onSubmit={(ev) => { ev.preventDefault(); commit(ev.currentTarget); }}>
      <p>{e.stems.length} recording{e.stems.length === 1 ? "" : "s"} · about {Number((120 / (e.interval.min + e.interval.max)).toPrecision(2))} calls a minute · variation {e.seed}</p>
      <fieldset aria-describedby={error ? errorId : undefined}>
        <legend>Time between calls (seconds)</legend>
        <label>Shortest<input name="min" type="number" step="any" min="0.1" max="3600" defaultValue={e.interval.min} /></label>
        <label>Longest<input name="max" type="number" step="any" min="0.1" max="3600" defaultValue={e.interval.max} /></label>
        <button type="submit">Set times for {e.name}</button>
      </fieldset>
      {error && <p id={errorId} role="alert">{error}</p>}
      <button type="button" onClick={() => onCommit({ seed: (e.seed + 1) >>> 0 })}>New variation of {e.name}</button>
      {playing && <p>Changes to calls are heard when you play the preview again.</p>}
    </form>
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
              {e.kind === "scatter" && !listenOnly && <ScatterEditor emitter={e} playing={playing} onCommit={(change) => onChange(setScatter(layout, e.id, change))} />}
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
