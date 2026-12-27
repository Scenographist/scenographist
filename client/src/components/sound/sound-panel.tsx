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
  soundscapeStatus,
  validateTransform,
  type Emitter,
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
  emitter: Extract<Emitter, { kind: "point" }>;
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
}: {
  layout: SoundLayout;
  onChange: (next: SoundLayout) => void;
  objects: Pick<SceneObject, "id" | "position" | "rotation">[];
  camera: {
    position: [number, number, number];
    target: [number, number, number];
  };
  stemFor: (emitter: Emitter) => ResolvedStem | null;
  createContext?: (() => AudioContextLike) | null;
  /** Whether an event is a real user activation. Browsers mark clicks and key presses as trusted. */
  isActivation?: (event: Event) => boolean;
  /** For someone who may hear the layout but not change it: positions are not shown as fields. */
  listenOnly?: boolean;
  /** Offers to take a source out of the layout. */
  onRemove?: (emitterId: string) => void;
}) {
  const [mode, setMode] = useState<MonitorMode>("stereo");
  const [solo, setSolo] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const preview = useRef<Preview | null>(null);
  const [playing, setPlaying] = useState(false);
  /** The sources the running preview started with. */
  const started = useRef<string[]>([]);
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
      if (p.state === "placed")
        preview.current?.setPosition(p.emitterId, p.position);
  }, [placed]);

  const stop = async () => {
    await preview.current?.dispose();
    preview.current = null;
    setPlaying(false);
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

  const play = async (event: Event) => {
    await stop();
    const r = await startPreview({
      activation: { isTrusted: isActivation(event) },
      createContext,
      mode,
      emitters: layout.emitters,
      placed,
      stems: stemFor,
      listener: listenerFromCamera(camera),
      loop: true,
    });
    if (r.state === "playing") {
      preview.current = r.preview;
      started.current = playable.split(" ").filter(Boolean);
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
      <h2>Sound</h2>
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
                {e.kind === "ambient" ? "ambient bed" : "point source"})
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
                  }}
                >
                  Remove {e.name}
                </button>
              )}
              {e.kind === "point" && !listenOnly && (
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
