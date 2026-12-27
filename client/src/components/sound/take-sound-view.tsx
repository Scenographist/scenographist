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
import { useEffect, useState } from "react";
import type { AssetAuthority, AssetBytes } from "@shared/sound/ports";
import type { SoundLayout } from "@shared/sound/layout";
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
}) {
  const key = `${projectId}/${take.identity.takeId}/${take.identity.digest}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    sound: TakeSound;
  } | null>(null);
  const [layout, setLayout] = useState<SoundLayout | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setLoaded(null);
    setLayout(null);
    setFailed(false);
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
  }, [key]);

  if (failed)
    return (
      <section aria-label="Sound">
        <p role="alert">The take's sound could not be loaded. Close and open this section to try again.</p>
      </section>
    );
  if (!loaded || loaded.key !== key)
    return (
      <section aria-label="Sound" aria-busy="true">
        <p role="status">Loading the take's sound…</p>
      </section>
    );
  const { sound } = loaded;
  if (sound.state !== "bound")
    return (
      <section aria-label="Sound">
        <p role="status">{sound.message}</p>
      </section>
    );
  const notices = sound.layout.emitters.flatMap((e) => {
    const s = sound.emitters[e.id];
    return s.state === "ready" ? [] : [{ id: e.id, s }];
  });
  return (
    <div data-testid="take-sound" data-take={sound.take.takeId}>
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
                ? `${sound.layout.emitters.find((e) => e.id === id)?.name}: not available in this review.`
                : `${s.state === "pending_release" ? "Release pending. " : "Unavailable. "}${s.message} Next: ${s.action}`}
            </li>
          ))}
        </ul>
      )}
      <SoundPanel
        key={key}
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
      />
    </div>
  );
}
