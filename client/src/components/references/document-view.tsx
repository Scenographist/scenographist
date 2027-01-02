import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { PdfPage } from "./pdf-page";
import { Sheet, sheetSize, type Region } from "./sheet";

export function Picture({ url, region, onMark, onFail }: {
  url: string;
  region?: Region;
  onMark?: (region: Region) => void;
  onFail?: () => void;
}) {
  const [near, setNear] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) return <p role="alert">The picture could not be opened.</p>;
  return (
    <>
      <Button type="button" size="sm" variant="outline" className="justify-self-start max-sm:min-h-11" onClick={() => setNear(on => !on)}>
        {near ? "Fit the picture" : "Enlarge"}
      </Button>
      <Sheet label="The picture" near={near} region={region} drawn={loaded} onMark={loaded ? onMark : undefined}>
        <img src={url} alt="Reference picture" className={sheetSize(near)} onLoad={() => setLoaded(true)} onError={() => { setFailed(true); onFail?.(); }} />
      </Sheet>
    </>
  );
}

/** Opens the original inside the app, large enough to read, with the place still marked (#551). */
export function DocumentView({ url, region, place, page }: {
  url: string;
  region: Region;
  /** The marked area in words. */
  place: string;
  /** The marked page, when the original is a PDF. */
  page?: number;
}) {
  return (
    <Dialog>
      <DialogTrigger asChild><Button type="button" size="sm" variant="outline">{page ? `View page ${page} here` : "Open picture"}</Button></DialogTrigger>
      <DialogContent className="max-h-[92dvh] max-w-5xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{page ? "The original PDF" : "The original picture"}</DialogTitle>
          <DialogDescription>{place}</DialogDescription>
        </DialogHeader>
        {page ? <PdfPage url={url} page={page} region={region} /> : <Picture url={url} region={region} />}
      </DialogContent>
    </Dialog>
  );
}
