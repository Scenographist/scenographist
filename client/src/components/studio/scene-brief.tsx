import { useCallback, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { errorStatus } from "@/lib/request-reason";
import { useShortcut } from "@/lib/shortcuts";
import type { SceneBrief as SceneBriefText } from "@shared/scene-creation";

/** The brief this scene was started from, to read beside the work (#362). A scene without one shows nothing. */
export function SceneBrief({ sceneId }: { sceneId: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const query = useQuery<SceneBriefText>({ queryKey: [`/api/scenes/${sceneId}/brief`] });
  const brief = query.data?.brief;
  // A read that failed is said, not hidden: the person may be looking for it.
  const shown = !!brief || (query.isError && !query.data && errorStatus(query.error) !== 404);
  useShortcut({
    id: "studio-scene-brief", label: "Studio: read the scene's brief", key: "",
    run: useCallback(() => setOpen(true), []), enabled: useCallback(() => shown, [shown]),
  });
  if (!shown) return null;
  return (<>
    <Button ref={button} variant="outline" size="sm" className="h-11 w-11 p-0 sm:h-8 sm:w-auto sm:px-3" aria-label="Brief" aria-haspopup="dialog"
      onClick={() => setOpen(true)} data-testid="button-scene-brief">
      <FileText className="h-4 w-4" aria-hidden /><span className="hidden sm:inline">Brief</span>
    </Button>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg" onCloseAutoFocus={(e) => { e.preventDefault(); button.current?.focus(); }}>
        <SheetHeader>
          <SheetTitle>Scene brief</SheetTitle>
          <SheetDescription>The text this scene was started from. Only you can read it here; takes, review links and exports do not include it.</SheetDescription>
        </SheetHeader>
        {brief ? (
          // Focusable, so a brief longer than the sheet scrolls from the keyboard.
          <div role="region" aria-label="Brief text" tabIndex={0} className="mt-4 whitespace-pre-wrap break-words border p-3 text-sm leading-6" data-testid="scene-brief-text">{brief}</div>
        ) : (
          <div role="alert" className="mt-4 space-y-3 border border-destructive p-3 text-sm">
            <p><span aria-hidden>▲ </span>The brief could not be read. Nothing was changed.</p>
            <Button variant="outline" className="h-11 sm:h-9" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "Retrying…" : "Retry"}</Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  </>);
}
