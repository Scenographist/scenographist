/**
 * The sound panel bound to one frozen take of one project (#387). It loads
 * the take's sound extension through the release adapter and hands the
 * landed SoundPanel only stems that resolved. Mounting this in the Studio
 * shell is S02's integration; this component owns no route or shell slot.
 *
 * Mute, solo and position changes here are listening choices for this
 * session: the frozen take is never written. Switching project or take
 * remounts the panel, which closes the previous audio context and stops its
 * sources.
 */
import { useEffect, useRef, useState } from "react";
import type { AssetAuthority, AssetBytes } from "@shared/sound/ports";
import { stemsOf, type Emitter, type SoundLayout } from "@shared/sound/layout";
import {
  loadTakeSound,
  type FrozenTake,
  type ReleaseAdapter,
  type TakeSound,
} from "@shared/sound/take-sound";
import { SoundPanel } from "./sound-panel";
import type { AudioContextLike } from "@/lib/sound/preview";

export function TakeSoundView({
  actorId,
  projectId,
  take,
  releases,
  authority,
  bytes,
  camera,
  createContext,
  isActivation,
  listenOnly = false,
  current,
}: {
  actorId: string;
  projectId: string;
  take: FrozenTake;
  releases: ReleaseAdapter;
  authority: AssetAuthority;
  bytes: AssetBytes;
  camera: {
    position: [number, number, number];
    target: [number, number, number];
  };
  createContext?: (() => AudioContextLike) | null;
  isActivation?: (event: Event) => boolean;
  /** For a reviewer: plain words in place of what an owner could do about a missing sound. */
  listenOnly?: boolean;
  /** The stems released right now. With it, every load and every Play asks again, and a stem that is gone stops playing. */
  current?: () => Promise<{ assetId: string; version: number; sha256: string }[]>;
}) {
  const key = `${projectId}/${take.identity.takeId}/${take.identity.digest}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    sound: TakeSound;
  } | null>(null);
  const [layout, setLayout] = useState<SoundLayout | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setLoaded(null);
    setLayout(null);
    setFailed(false);
    // One question for the whole load. Its failure is reported by the load itself.
    void current?.().catch(() => {});
    void loadTakeSound({
      actorId,
      projectId,
      take,
      releases,
      authority,
      bytes,
    }).then((sound) => {
      if (!live) return;
      setLoaded({ key, sound });
      setLayout(sound.state === "bound" ? sound.layout : null);
    }).catch(() => { if (live) setFailed(true); });
    return () => {
      live = false;
    };
    // The key names the take; ports are stable for one project.
  }, [key, attempt]);
  const root = useRef<HTMLDivElement>(null), retried = useRef(false);
  // "Try again" is gone once pressed. Focus stays with this take, unless it was moved elsewhere meanwhile.
  useEffect(() => {
    if (!retried.current) return;
    if (!document.activeElement || document.activeElement === document.body) root.current?.focus();
    if (loaded || failed) retried.current = false;
  }, [attempt, loaded, failed]);
  const retry = (
    <button type="button" onClick={() => { retried.current = true; setLoaded(null); setFailed(false); setAttempt((n) => n + 1); }}>
      Try again
    </button>
  );

  if (failed)
    return (
      <section ref={root} tabIndex={-1} aria-label="Sound">
        <p role="alert">The take's sound could not be loaded. {retry}</p>
      </section>
    );
  if (!loaded || loaded.key !== key)
    return (
      <section ref={root} tabIndex={-1} aria-label="Sound" aria-busy="true">
        <p role="status">Loading the take's sound…</p>
      </section>
    );
  const { sound } = loaded;
  if (sound.state !== "bound")
    return (
      <section ref={root} tabIndex={-1} aria-label="Sound">
        <p role="status">{sound.message}</p>
      </section>
    );
  const confirm = current && (async () => {
    const now = new Set((await current()).map((s) => `${s.assetId} ${s.version} ${s.sha256}`));
    const may = (e: Emitter) => stemsOf(e).every((s) => now.has(`${s.assetId} ${s.version} ${s.sha256}`));
    // What is no longer released is let go, not kept for later.
    setLoaded((l) => l && l.key === key && l.sound.state === "bound" && l.sound.layout.emitters.some((e) => (l.sound as typeof sound).emitters[e.id].state === "ready" && !may(e))
      ? { key, sound: { ...l.sound, emitters: Object.fromEntries(l.sound.layout.emitters.map((e) => { const s = (l.sound as typeof sound).emitters[e.id];
          return [e.id, s.state !== "ready" || may(e) ? s : { state: "unavailable" as const, stemState: "unauthorized" as const, message: `${e.name}: no longer released.`, action: "Choose a released stem for this source and freeze a new take." }]; })) } }
      : l);
    return may;
  });
  const unread = Object.values(sound.emitters).some((s) => s.state === "unavailable" && s.stemState === "read_failed");
  const notices = sound.layout.emitters.flatMap((e) => {
    const s = sound.emitters[e.id];
    return s.state === "ready" ? [] : [{ id: e.id, s }];
  });
  return (
    <div ref={root} tabIndex={-1} role="group" aria-label="Sound of this take" data-testid="take-sound" data-take={sound.take.takeId}>
      <p>
        {!listenOnly &&
          `Take ${sound.take.takeId}, revision ${sound.take.sceneRevision}. `}
        Changes here are for listening only; the frozen take is not changed.
      </p>
      {notices.length > 0 && (
        <ul aria-label="Sources that will not play">
          {notices.map(({ id, s }) => (
            <li key={id} data-testid={`take-sound-${id}`} data-state={s.state}>
              {listenOnly
                ? `${sound.layout.emitters.find((e) => e.id === id)?.name}: ${s.state === "unavailable" && s.stemState === "read_failed" ? "could not be loaded." : "not available in this review."}`
                : `${s.state === "pending_release" ? "Release pending. " : "Unavailable. "}${s.message} Next: ${s.action}`}
            </li>
          ))}
        </ul>
      )}
      {unread && <p>{retry}</p>}
      <SoundPanel
        key={`${key} ${attempt}`}
        layout={layout ?? sound.layout}
        onChange={setLayout}
        objects={sound.placed.length ? take.snapshot.objects : []}
        camera={camera}
        stemFor={(e) => {
          const s = sound.emitters[e.id];
          return s?.state === "ready" ? s.stems ?? s.stem : null;
        }}
        createContext={createContext}
        isActivation={isActivation}
        listenOnly={listenOnly}
        confirm={confirm}
      />
    </div>
  );
}
