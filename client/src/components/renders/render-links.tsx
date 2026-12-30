import { Link } from "wouter";

const link = "flex min-h-11 items-center text-foreground underline-offset-4 hover:underline dark:text-primary";

/** The two ways on from a render: its scene, when there still is one, and everything recorded about it. */
export function RenderLinks({ name, sceneId, onDetails }: { name: string; sceneId: string | null; onDetails: () => void }) {
  return (
    <div className="flex flex-wrap gap-x-5">
      {sceneId && <Link href={`/studio/${sceneId}`} aria-label={`Open its scene: ${name}`} className={link}>Open its scene</Link>}
      <button type="button" aria-label={`Details: ${name}`} className={link} onClick={onDetails}>Details</button>
    </div>
  );
}
