import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

export type Region = { left: number; top: number; right: number; bottom: number };

/** The marked area. Dashed outside, solid inside, so it reads on any picture without relying on colour. */
export const Mark = ({ region }: { region: Region }) => (
  <span aria-hidden="true" data-testid="source-mark" className="absolute border-2 border-primary outline-dashed outline-2 outline-background"
    style={{ left: `${region.left * 100}%`, top: `${region.top * 100}%`,
      width: `${(region.right - region.left) * 100}%`, height: `${(region.bottom - region.top) * 100}%` }} />
);

function Original({ url, region }: { url: string; region: Region }) {
  const [near, setNear] = useState(false);
  const [failed, setFailed] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  // Enlarged, the picture is wider than its frame: bring the marked area to the middle.
  const centre = () => {
    const el = frame.current;
    if (!el) return;
    el.scrollLeft = (region.left + region.right) / 2 * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = (region.top + region.bottom) / 2 * el.scrollHeight - el.clientHeight / 2;
  };
  useLayoutEffect(centre, [near]);
  if (failed) return <p role="alert">The picture could not be opened.</p>;
  return (
    <>
      <Button type="button" size="sm" variant="outline" className="justify-self-start" onClick={() => setNear(on => !on)}>
        {near ? "Fit the picture" : "Enlarge"}
      </Button>
      {/* Focusable, so the arrow keys move an enlarged picture. */}
      <div ref={frame} tabIndex={0} role="region" aria-label="The picture"
        className="max-h-[66dvh] overflow-auto border bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
        <div className={`relative ${near ? "w-[max(1200px,200%)]" : "mx-auto w-fit max-w-full"}`}>
          <img src={url} alt="Reference picture" className={`block ${near ? "w-full max-w-none" : "max-h-[64dvh] max-w-full"}`}
            onLoad={centre} onError={() => setFailed(true)} />
          <Mark region={region} />
        </div>
      </div>
    </>
  );
}

/** Opens the original inside the app, large enough to read, with the place still marked (#551). */
export function DocumentView({ url, region, place }: { url: string; region: Region; /** The marked area in words. */ place: string }) {
  return (
    <Dialog>
      <DialogTrigger asChild><Button type="button" size="sm" variant="outline">Open picture</Button></DialogTrigger>
      <DialogContent className="max-h-[92dvh] max-w-5xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>The original picture</DialogTitle>
          <DialogDescription>{place}</DialogDescription>
        </DialogHeader>
        <Original url={url} region={region} />
      </DialogContent>
    </Dialog>
  );
}
