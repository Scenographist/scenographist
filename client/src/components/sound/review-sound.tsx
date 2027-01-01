/** The sound of a frozen take in a review link (#1114). Nothing is read or decoded until the reviewer opens it, and only released sounds play. */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Scene } from "@shared/scene";
import { localTakeIdentity } from "@shared/sound/exchange";
import { soundLayoutOf } from "@shared/sound/layout";
import type { TakeIdentity } from "@shared/sound/ports";
import { livePose } from "@/lib/live-pose";
import { REVIEW_PROJECT, reviewStemPorts } from "@/lib/sound/project-stems";
import type { AudioContextLike } from "@/lib/sound/preview";
import { TakeSoundView } from "./take-sound-view";

type Props = { token: string; grant: string; takeId: string; scene: Scene; createContext?: (() => AudioContextLike) | null; isActivation?: (event: Event) => boolean };
function OpenSound({ token, grant, takeId, scene, createContext, isActivation }: Props) {
  const ports = useMemo(() => reviewStemPorts(token, grant), [token, grant]), pose = useSyncExternalStore(livePose.subscribe, livePose.get);
  const [identity, setIdentity] = useState<TakeIdentity | null>(null);
  useEffect(() => {
    let live = true;
    setIdentity(null);
    void localTakeIdentity(takeId, scene).then((i) => { if (live) setIdentity(i); });
    return () => { live = false; };
  }, [takeId, scene]);
  if (!identity) return <p role="status">Loading the take's sound…</p>;
  const at = (v?: { x: number; y: number; z: number }): [number, number, number] => (v ? [v.x, v.y, v.z] : [0, 1.6, 0]);
  return <TakeSoundView actorId="reviewer" projectId={REVIEW_PROJECT} take={{ identity, projectId: REVIEW_PROJECT, snapshot: scene }} {...ports} listenOnly
    camera={{ position: at(pose?.position), target: pose ? at(pose.target) : [0, 1.6, -1] }}
    {...(createContext === undefined ? {} : { createContext })} {...(isActivation ? { isActivation } : {})} />;
}
export function ReviewSound(props: Props) {
  const [open, setOpen] = useState(false), sound = soundLayoutOf(props.scene);
  if (sound.state === "absent" || (sound.state === "present" && !sound.layout.emitters.length)) return null;
  return (
    <details className="text-sm" data-testid="review-sound" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="min-h-9 cursor-pointer py-2 text-muted-foreground">Sound in this take</summary>
      {open && <div className="space-y-2 [&_button]:min-h-9 [&_button]:border [&_button]:px-2"><OpenSound key={`${props.token} ${props.takeId}`} {...props} /></div>}
    </details>
  );
}
