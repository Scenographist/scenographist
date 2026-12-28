import { glbResponse } from "./glb-response";

/** How long a download goes on with nobody waiting: long enough for the next view to ask for it. */
export const HANDOVER_MS = 5_000;
/** A download that brought nothing for this long is not handed over: the connection may be dead. */
export const STALLED_MS = 5_000;

interface Download {
  data: Promise<ArrayBuffer>;
  waiting: number;
  stop: AbortController;
  /** When it started or last brought bytes. */
  alive: number;
  timer?: ReturnType<typeof setTimeout>;
}
const downloads = new Map<string, Download>();

function forget(url: string, download: Download) {
  clearTimeout(download.timer);
  if (downloads.get(url) === download) downloads.delete(url);
}

/**
 * Fetch a model's bytes. Views that ask for the same model during its download
 * share it, and a view that closes does not end it at once: changing between
 * Blockout and Dress replaces the view, and used to start a large model again
 * from its first byte (#157). Nothing is kept once the bytes are handed over.
 * A stalled one that nobody waits for starts again, so changing the view still
 * helps a person whose connection died.
 */
export function downloadModel(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const closedView = () => new DOMException("Viewport closed", "AbortError");
  if (signal.aborted) return Promise.reject(closedView());
  let download = downloads.get(url);
  if (download && !download.waiting && Date.now() - download.alive >= STALLED_MS) {
    forget(url, download);
    download.stop.abort();
    download = undefined;
  }
  if (!download) {
    const stop = new AbortController();
    const started: Download = {
      stop, waiting: 0, alive: Date.now(),
      data: fetch(url, { credentials: "include", signal: stop.signal })
        .then((response) => glbResponse(response, () => { started.alive = Date.now(); })),
    };
    // A failure is not kept, so the next request tries again.
    started.data.catch(() => forget(url, started));
    downloads.set(url, started);
    download = started;
  }
  const current = download;
  clearTimeout(current.timer);
  current.waiting++;
  return new Promise((resolve, reject) => {
    let done = false;
    const leave = () => {
      if (done) return false;
      done = true;
      current.waiting--;
      signal.removeEventListener("abort", closed);
      return true;
    };
    const closed = () => {
      if (!leave()) return;
      if (!current.waiting)
        current.timer = setTimeout(() => { forget(url, current); current.stop.abort(); }, HANDOVER_MS);
      reject(closedView());
    };
    signal.addEventListener("abort", closed);
    current.data.then(
      (data) => { if (leave()) { if (!current.waiting) forget(url, current); resolve(data); } },
      (error) => { if (leave()) reject(error); },
    );
  });
}
