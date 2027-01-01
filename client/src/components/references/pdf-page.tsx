import { useEffect, useId, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { Button } from "@/components/ui/button";
import { MAX_LINES, readSizes, type FoundSize, type SizeLine } from "./page-sizes";
import { inWords, Sheet, sheetSize, type Region } from "./sheet";

/** Most pixels one page is drawn with: 20 MB, which a phone can hold. */
export const MAX_PIXELS = 5_000_000;
/** Longest side of a canvas that every browser can draw. */
const MAX_SIDE = 8192;
/** A focused button that became `disabled` would drop keyboard focus, so at either end it only looks and says so. */
const endClass = "max-sm:min-h-11 aria-disabled:cursor-default aria-disabled:opacity-50";

/** What went wrong, in words. The library names its errors; any other may pass, or the file is gone. */
const REASONS: Record<string, string | undefined> = {
  PasswordException: "This PDF is locked with a password, so its pages cannot be shown here.",
  InvalidPDFException: "This PDF is damaged, so its pages cannot be shown here.",
};

/** The library is large, so it is loaded when a PDF opens and not before. Everything it needs is served by the app. */
async function openPdf(url: string) {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  // Written by pdfFiles in vite.config.ts.
  const files = `/assets/pdfjs-${pdfjs.version}/`;
  return pdfjs.getDocument({
    url,
    cMapUrl: `${files}cmaps/`,
    iccUrl: `${files}iccs/`,
    standardFontDataUrl: `${files}standard_fonts/`,
    wasmUrl: `${files}wasm/`,
    // Refuse a page the library reports as broken: a missing line or size must not pass for the original.
    // It does not report damage inside compressed data (docs/brief-drafts.md).
    stopAtErrors: true,
    // A larger scan is made smaller as it is read.
    canvasMaxAreaInBytes: MAX_PIXELS * 4,
  });
}

/** A size somebody picked from the page's own text, with the line it stands on. */
export interface TakenSize extends FoundSize { page: number; text: string; region: Region }
const counted = (lines: number) => `${lines} ${lines === 1 ? "line" : "lines"}`;

/** One page of a PDF at a time, drawn as a flat picture: no scripts, form fields or links (#551). */
export function PdfPage({ url, page, region, onPage, onPages, onMark, onTake, onFail }: {
  url: string;
  /** The page to open at: the marked one, when there is a mark. */
  page: number;
  region?: Region;
  /** Somebody turned to another page. */
  onPage?: (page: number) => void;
  /** How many pages the file has, once it is open. */
  onPages?: (count: number) => void;
  /** Takes a place marked by dragging, and its page. */
  onMark?: (region: Region, page: number) => void;
  /** Takes a size from the page's own text. Without it the page offers none. */
  onTake?: (taken: TakenSize) => void;
  /** The file could not be read, for a reason that may pass. */
  onFail?: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null), id = useId();
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [number, setNumber] = useState(page);
  const [near, setNear] = useState(false);
  /** The page on the canvas, and what it is like. */
  const [drawn, setDrawn] = useState<{ number: number; note: string } | null>(null);
  const [unopened, setUnopened] = useState<string | null>(null);
  const [undrawn, setUndrawn] = useState<number | null>(null);
  /** The page whose sizes were asked for, and what its text says. */
  const [asked, setAsked] = useState<number | null>(null);
  const [read, setRead] = useState<{ lines: SizeLine[] | null } | "failed" | null>(null);
  const told = useRef({ onPages, onFail });
  told.current = { onPages, onFail };
  const failed = unopened ?? (pdf && number > pdf.numPages ? `This PDF has ${pdf.numPages} ${pdf.numPages === 1 ? "page" : "pages"}, so page ${number} is not in it.`
    : undrawn === number ? `Page ${number} could not be drawn whole, so it is not shown.` : null);

  // Another place in the same file turns to its page, without reading the file again.
  // It also closes the list of sizes, so that the page is in view with the place marked.
  useEffect(() => { setNumber(page); setAsked(null); }, [page, region]);

  useEffect(() => {
    let live = true, task: Awaited<ReturnType<typeof openPdf>> | undefined;
    void openPdf(url).then(async opened => {
      task = opened;
      // Closed while the library was loading.
      if (!live) return void task.destroy();
      const doc = await task.promise;
      if (!live) return;
      setPdf(doc);
      told.current.onPages?.(doc.numPages);
    }).catch(error => {
      if (!live) return;
      const known = REASONS[error instanceof Error ? error.name : ""];
      setUnopened(known ?? "The PDF could not be opened.");
      if (!known) told.current.onFail?.();
    });
    return () => { live = false; void task?.destroy(); };
  }, [url]);

  useEffect(() => {
    if (!pdf || number > pdf.numPages) return;
    let live = true, stop = () => {};
    void pdf.getPage(number).then(async sheet => {
      const el = canvas.current;
      if (!live || !el) return;
      const size = sheet.getViewport({ scale: 1 });
      // As many dots as the screen shows it with (see sheetSize), so thin lines are not lost in shrinking.
      const wide = Math.min(1024, innerWidth);
      const fit = near ? Math.max(1200, 2 * wide) / size.width : Math.min(wide / size.width, 0.64 * innerHeight / size.height);
      const scale = Math.min(fit * devicePixelRatio, Math.sqrt(MAX_PIXELS / (size.width * size.height)), MAX_SIDE / Math.max(size.width, size.height));
      const viewport = sheet.getViewport({ scale });
      el.width = Math.max(1, Math.floor(viewport.width));
      el.height = Math.max(1, Math.floor(viewport.height));
      const drawing = sheet.render({ canvas: el, viewport });
      // Lets go of its pictures too: many scans in a row would fill a phone.
      stop = () => { drawing.cancel(); sheet.cleanup(); };
      await drawing.promise;
      // The library leaves out a picture it cannot read, and only warns the console.
      // One that several pages share is kept for the whole file, so look only for those this page draws.
      const unread = Array.from(sheet.commonObjs).filter(([, data]) => data === null).map(([id]) => id);
      const used = unread.length ? (await sheet.getOperatorList()).argsArray.flat() : [];
      if (Array.from(sheet.objs).some(([, data]) => data === null) || unread.some(id => used.includes(id))) throw new Error("A picture on the page cannot be read");
      const words = (await sheet.getTextContent()).items.some(item => "str" in item && item.str.trim());
      if (live) setDrawn({ number, note: [
        size.width > size.height && ", landscape",
        sheet.rotate && `, turned ${sheet.rotate}° as the file asks`,
        !words && ". It holds no text that can be read, so it may be a scan",
      ].filter(Boolean).join("") });
    }).catch(() => { if (live) setUndrawn(number); });
    return () => { live = false; stop(); };
  }, [pdf, number, near]);

  useEffect(() => {
    if (!pdf || asked === null) return;
    let live = true;
    void pdf.getPage(asked).then(readSizes).then(lines => { if (live) setRead({ lines }); }, () => { if (live) setRead("failed"); });
    return () => { live = false; };
  }, [pdf, asked]);

  const shown = drawn?.number === number && !failed;
  const listing = !!onTake && shown && asked === number, lines = listing && read && read !== "failed" ? read.lines : undefined;
  const go = (next: number) => { setUndrawn(null); setAsked(null); setNumber(next); onPage?.(next); };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {pdf && <>
          <Button type="button" size="sm" variant="outline" className={endClass} aria-disabled={number === 1} onClick={() => { if (number > 1) go(Math.min(number - 1, pdf.numPages)); }}>Previous page</Button>
          <Button type="button" size="sm" variant="outline" className={endClass} aria-disabled={number >= pdf.numPages} onClick={() => { if (number < pdf.numPages) go(number + 1); }}>Next page</Button>
          {!failed && <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => setNear(on => !on)}>{near ? "Fit the page" : "Enlarge"}</Button>}
          {shown && onTake && <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" aria-expanded={listing} onClick={() => { setRead(null); setAsked(listing ? null : number); }}>Sizes in the text</Button>}
        </>}
        <a className="underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center" href={`${url}#page=${number}`} target="_blank" rel="noreferrer">Open page {number}</a>
      </div>
      <p role="status">
        {failed ? "" : !pdf ? "Opening the PDF…" : !shown ? `Drawing page ${number} of ${pdf.numPages}…`
          : `Page ${number} of ${pdf.numPages}${drawn.note}.${!region || number === page ? "" : ` The marked place is on page ${page}.`}`}
      </p>
      {onTake && <p role="status" className={listing ? undefined : "sr-only"}>
        {!listing ? "" : !read ? `Reading the text of page ${number}…`
          : read === "failed" ? `The text of page ${number} could not be read. Mark it by hand.`
          : !lines ? "No text on this page. Mark it by hand."
          : !lines.length ? `No size was found in the text of page ${number}. Mark it by hand.`
          : `${counted(lines.length)} on page ${number} may hold a size. ${lines.length > MAX_LINES ? `Only the first ${MAX_LINES} are listed: mark the others by hand. ` : ""}Pick one to start a statement from it. Picking saves nothing.`}
      </p>}
      {!!lines?.length && (
        <ul aria-label={`Sizes in the text of page ${number}`} className="max-h-[30dvh] divide-y overflow-y-auto rounded-md border">
          {lines.slice(0, MAX_LINES).map(({ text, region, sizes }, n) => <li key={n} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
            <p className="min-w-0 flex-1 basis-48 break-words">“{text}” <span id={`${id}-${n}`} className="block text-xs text-muted-foreground">{inWords(region)}</span></p>
            <div className="flex flex-wrap gap-2">
              {sizes.map(size => <Button key={size.written} type="button" size="sm" variant="outline" className="max-w-full whitespace-normal max-sm:min-h-11" aria-describedby={`${id}-${n}`}
                aria-label={size.written === text ? undefined : `Use ${size.written} from “${text}”`} onClick={() => onTake!({ ...size, page: number, text, region })}>Use {size.written}</Button>)}
            </div>
          </li>)}
        </ul>
      )}
      {failed ? <p role="alert">{failed}</p> : pdf && (
        <Sheet label="The page" near={near} region={shown && number === page ? region : undefined} drawn={drawn}
          onMark={shown && onMark ? made => onMark(made, number) : undefined}>
          <canvas ref={canvas} role="img" aria-label={`Page ${number} of the reference PDF`} className={sheetSize(near)} />
        </Sheet>
      )}
    </>
  );
}
