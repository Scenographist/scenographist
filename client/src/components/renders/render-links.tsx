import { Link } from "wouter";
import { FINISH_PARAM } from "./job-words";

const link = "flex min-h-11 items-center text-foreground underline-offset-4 hover:underline dark:text-primary";

/** The ways on from a render: its scene, when there still is one, a finished object beside what is there now, and everything recorded about it. */
export function RenderLinks({ name, sceneId, compare, onDetails }: { name: string; sceneId: string | null; /** The job to compare, when it can be. */ compare?: string; onDetails: () => void }) {
  return (
    <div className="flex flex-wrap gap-x-5">
      {sceneId && <Link href={`/studio/${sceneId}`} aria-label={`Open its scene: ${name}`} className={link}>Open its scene</Link>}
      {sceneId && compare && <Link href={`/studio/${sceneId}?${FINISH_PARAM}=${encodeURIComponent(compare)}`} aria-label={`Compare with the scene: ${name}`} className={link}>Compare with the scene</Link>}
      <button type="button" aria-label={`Details: ${name}`} className={link} onClick={onDetails}>Details</button>
    </div>
  );
}
