/**
 * The visit on a review link: the frozen take's stored score, played as
 * captions. It reads only the snapshot the link already sent, asks the server
 * for nothing and saves nothing.
 */
import { forwardRef, useMemo, useState } from "react";
import type { Scene } from "@shared/scene";
import { useWindowUnder } from "@/hooks/use-mobile";
import { cueCaptions } from "@/components/studio/object-list-model";
import { hasPlayableVisit, playableCueIds, VisitPlayer, type VisitHandle } from "@/components/studio/visit-player";

export const CHOSE_VIEW = "Paused, because you chose another view.";
/** Whether playing this take's visit shows anything the designer wrote for a stop. */
export function showsStopNotes(scene: Scene) {
  const played = playableCueIds(scene);
  return cueCaptions(scene).some((cue) => played.includes(cue.id) && (cue.line || cue.viewpoint));
}
const COMMANDS = { id: "review", name: "Review" };

export const ReviewVisit = forwardRef<VisitHandle, {
  scene: Scene;
  mobile: boolean;
  /** Not offered now, though it keeps its place. */
  off: boolean;
  /** Under the comments on a phone. */
  covered: boolean;
  onStop: (stopId: string) => void;
}>(function ReviewVisit({ scene, mobile, off, covered, onStop }, ref) {
  const playable = useMemo(() => hasPlayableVisit(scene), [scene]);
  const captions = useMemo(() => cueCaptions(scene), [scene]);
  // On a phone, held either way, the view and the answer need the room until the visit is asked for.
  const short = useWindowUnder("height", 600);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? !(mobile || short);
  const [said, setSaid] = useState("");
  if (!playable) return null;
  // Where the page runs out of height the open visit scrolls inside before the 3D view gets smaller, but its first caption stays.
  return (
    <details hidden={off} open={open} onToggle={(event) => { if (event.currentTarget.open !== open) setChosen(event.currentTarget.open); }} className={`max-h-[45dvh] ${mobile && open ? "min-h-[22dvh]" : "min-h-11"} shrink-[99] overflow-y-auto border-t px-3 py-2 text-xs font-mono`} data-testid="review-visit">
      <summary className={`cursor-pointer focus-visible:outline ${mobile ? "min-h-11 py-3" : ""}`}>Play the visit as captions</summary>
      <VisitPlayer ref={ref} scene={scene} captions={captions} onStop={onStop} announce={setSaid} mobile={mobile} hidden={off || covered || !open}
        commands={COMMANDS} note="Captions only. The light and sound do not change on this page." />
      <p className="sr-only" aria-live="polite" data-testid="review-visit-announcer">{said}</p>
    </details>
  );
});
