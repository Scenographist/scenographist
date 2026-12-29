/**
 * #157: a part of Studio that downloads the first time it opens. Once loaded it
 * renders like an ordinary import. A failed download says so in the part's place
 * and can be tried again without a reload, so unsaved work in the tab is kept.
 */
import { useEffect, useState, type ComponentType } from "react";
import { Button } from "@/components/ui/button";

interface Options<P> {
  /** As the user knows it, such as "Export". */
  part: string;
  load: () => Promise<ComponentType<P>>;
  /** For a dialog, which has no place on the page: whether it is open, and how to close it. */
  dialog?: { open: (props: P) => boolean; close: (props: P) => void };
}

export function onDemand<P extends object>({ part, load, dialog }: Options<P>): ComponentType<P> {
  let loaded: ComponentType<P> | null = null;
  return function OnDemand(props: P) {
    const open = dialog?.open(props) ?? true;
    // A dialog stays after its first opening, so it can close as it always did.
    const [asked, setAsked] = useState(open);
    if (open && !asked) setAsked(true);
    const [, setReady] = useState(false), [failed, setFailed] = useState(false);
    // Opening it again is a new try.
    if (!open && failed) setFailed(false);
    const waiting = open && !loaded && !failed;
    useEffect(() => {
      if (!waiting) return;
      let live = true;
      load().then(
        (component) => { loaded = component; if (live) setReady(true); },
        () => { if (live) setFailed(true); },
      );
      return () => { live = false; };
    }, [waiting]);
    if (!asked) return null;
    const Part = loaded;
    if (Part) return <Part {...props} />;
    if (!open) return null;
    // Focus stays on the control that opened it, which is where the dialog returns it.
    const place = dialog ? "fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md border bg-background p-4 shadow-lg" : "p-2";
    if (!failed) return <p role="status" className={`${place} text-sm`}>Opening {part}…</p>;
    return (
      <div role="alert" className={`${place} space-y-3 text-sm`}>
        <p>{part} could not load. Nothing was changed. If it keeps failing, reload the page. Unsaved changes in this tab may be lost.</p>
        <div className="flex flex-wrap gap-2">
          <Button className="min-h-11" onClick={() => setFailed(false)}>Try again</Button>
          {dialog && <Button className="min-h-11" variant="outline" onClick={() => dialog.close(props)}>Close</Button>}
        </div>
      </div>
    );
  };
}
