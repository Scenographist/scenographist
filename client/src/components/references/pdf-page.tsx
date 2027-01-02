import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { Button } from "@/components/ui/button";
import { Sheet, sheetSize, type Region } from "./sheet";

/** Most pixels one page is drawn with: 20 MB, which a phone can hold. */
export const MAX_PIXELS = 5_000_000;
/** Longest side of a canvas that every browser can draw. */
const MAX_SIDE = 8192;
/** A focused button that became `disabled` would drop keyboard focus, so at either end it only looks and says so. */
const endClass = "aria-disabled:cursor-default aria-disabled:opacity-50";

/** What went wrong, in words. The library names its errors. */
const reason = (error: unknown) => {
  const name = error instanceof Error ? error.name : "";
  if (name === "PasswordException") return "This PDF is locked with a password, so its pages cannot be shown here.";
  if (name === "InvalidPDFException") return "This PDF is damaged, so its pages cannot be shown here.";
  return "The PDF could not be opened.";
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

/** One page of a PDF at a time, drawn as a flat picture: no scripts, form fields or links (#551). */
export function PdfPage({ url, page, region }: { url: string; page: number; region: Region }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [number, setNumber] = useState(page);
  const [near, setNear] = useState(false);
  /** The page on the canvas, and what it is like. */
  const [drawn, setDrawn] = useState<{ number: number; note: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let live = true, task: Awaited<ReturnType<typeof openPdf>> | undefined;
    void openPdf(url).then(async opened => {
      task = opened;
      // Closed while the library was loading.
      if (!live) return void task.destroy();
      const doc = await task.promise;
      if (!live) return;
      if (page > doc.numPages) setFailed(`This PDF has ${doc.numPages} ${doc.numPages === 1 ? "page" : "pages"}, so page ${page} is not in it.`);
      else setPdf(doc);
    }).catch(error => { if (live) setFailed(reason(error)); });
    return () => { live = false; void task?.destroy(); };
  }, [url, page]);

  useEffect(() => {
    if (!pdf) return;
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
    }).catch(() => { if (live) setFailed(`Page ${number} could not be drawn whole, so it is not shown.`); });
    return () => { live = false; stop(); };
  }, [pdf, number, near]);

  const shown = drawn?.number === number && !failed;
  // A new drawing starts on an empty canvas, so no page is shown until it ends.
  const go = (next: number) => { setFailed(null); setDrawn(null); setNumber(next); };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {pdf && <>
          <Button type="button" size="sm" variant="outline" className={endClass} aria-disabled={number === 1} onClick={() => { if (number > 1) go(number - 1); }}>Previous page</Button>
          <Button type="button" size="sm" variant="outline" className={endClass} aria-disabled={number === pdf.numPages} onClick={() => { if (number < pdf.numPages) go(number + 1); }}>Next page</Button>
          {!failed && <Button type="button" size="sm" variant="outline" onClick={() => { setDrawn(null); setNear(on => !on); }}>{near ? "Fit the page" : "Enlarge"}</Button>}
        </>}
        <a className="underline" href={`${url}#page=${number}`} target="_blank" rel="noreferrer">Open page {number}</a>
      </div>
      <p role="status">
        {failed ? "" : !pdf ? "Opening the PDF…" : !shown ? `Drawing page ${number} of ${pdf.numPages}…`
          : `Page ${number} of ${pdf.numPages}${drawn.note}.${number === page ? "" : ` The marked place is on page ${page}.`}`}
      </p>
      {failed ? <p role="alert">{failed}</p> : pdf && (
        <Sheet label="The page" near={near} region={shown && number === page ? region : undefined} drawn={drawn}>
          <canvas ref={canvas} role="img" aria-label={`Page ${number} of the reference PDF`} className={sheetSize(near)} />
        </Sheet>
      )}
    </>
  );
}
