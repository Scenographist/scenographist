import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useDialogReturnFocus } from "@/hooks/use-dialog-return-focus";
import { sceneHasBriefKey } from "@/hooks/use-scene";
import { SCENE_BRIEF_COMMAND, useShortcut } from "@/lib/shortcuts";
import type { SceneBrief as SceneBriefText } from "@shared/scene-creation";

/** The brief this scene was started from, to read beside the work (#362). A scene
 * without one shows nothing: Studio learns that from the scene it reads anyway, and
 * asks for the text only once the person opens it. The button is for 900 px and up;
 * narrower top bars have no room for it, so there More lists the command registered here. */
export function SceneBrief({ sceneId }: { sceneId: string }) {
  const [open, setOpen] = useState(false);
  const returnFocus = useDialogReturnFocus();
  const { data: shown = false } = useQuery<boolean>({ queryKey: sceneHasBriefKey(sceneId), enabled: false });
  const query = useQuery<SceneBriefText>({ queryKey: [`/api/scenes/${sceneId}/brief`], enabled: shown && open, networkMode: "always" });
  const brief = query.data?.brief;
  useShortcut({
    id: SCENE_BRIEF_COMMAND, label: "Studio: read the scene's brief", key: "",
    run: useCallback(() => setOpen(true), []), enabled: useCallback(() => shown, [shown]),
  });
  if (!shown) return null;
  return (<>
    <Button variant="outline" size="sm" className="hidden min-[900px]:inline-flex" aria-haspopup="dialog"
      onClick={() => setOpen(true)} data-testid="button-scene-brief">
      <FileText className="h-4 w-4" aria-hidden />Brief
    </Button>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg" {...returnFocus}>
        <SheetHeader>
          <SheetTitle>Scene brief</SheetTitle>
          <SheetDescription>The text this scene was started from. Only you can read it here; takes, review links and exports do not include it.</SheetDescription>
        </SheetHeader>
        {brief || query.isPending ? (
          // Focusable, so a brief longer than the sheet scrolls from the keyboard. It is
          // there while the text is read, so focus lands on it and stays.
          <div role="region" aria-label="Brief text" aria-busy={!brief} tabIndex={0} className="mt-4 whitespace-pre-wrap break-words border p-3 text-sm leading-6" data-testid="scene-brief-text">{brief ?? "Reading the brief…"}</div>
        ) : (
          <div role="alert" className="mt-4 space-y-3 border border-destructive p-3 text-sm">
            <p><span aria-hidden>▲ </span>The brief could not be read. Nothing was changed.</p>
            <Button variant="outline" className="h-11 sm:h-9" onClick={() => void query.refetch()}>Retry</Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  </>);
}
