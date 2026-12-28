import { Suspense, useCallback, useRef, useState, type MutableRefObject } from "react";
import { ErrorBoundary, lazyRoute, PartUnavailable } from "@/components/error-boundary";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
const SketchBoard = lazyRoute(() => import("@/pages/draw"));
/** The sketch board over the brief. `drawn` is the sheet's own mark that the board holds a drawing. */
export function useSketchBoard({ open, drawn, mounted, upload }: {
  open: boolean;
  drawn: MutableRefObject<boolean>;
  mounted: MutableRefObject<boolean>;
  upload: (files: File[], wanted?: () => boolean) => Promise<boolean>;
}) {
  const [sketching, setSketching] = useState(open);
  // The board keeps its drawing nowhere else, so leaving one that holds a drawing asks first.
  const [discarding, setDiscarding] = useState(false);
  const setDrawn = useCallback((now: boolean) => { drawn.current = now; }, [drawn]);
  // Counts the boards that were left, so a sketch still being added when it is discarded stays out of the brief.
  const boardsLeft = useRef(0);
  const closeBoard = () => { boardsLeft.current += 1; drawn.current = false; setDiscarding(false); setSketching(false); };
  const leaveBoard = () => (drawn.current ? setDiscarding(true) : closeBoard());
  const addSketch = async (file: File) => {
    const board = boardsLeft.current, wanted = () => mounted.current && boardsLeft.current === board;
    if (await upload([file], wanted) && wanted()) closeBoard();
  };
  return { sketching, setSketching, discarding, setDiscarding, setDrawn, closeBoard, leaveBoard, addSketch };
}
/** The board fills the window, as its own page did; the brief waits underneath. */
export function SketchDialog({ board, error }: { board: ReturnType<typeof useSketchBoard>; error: string }) {
  const { sketching, discarding, setDiscarding, setDrawn, closeBoard, leaveBoard, addSketch } = board;
  return (
    <Dialog open={sketching} onOpenChange={(next) => !next && leaveBoard()}>
      <DialogContent className="flex h-dvh max-h-none w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 p-0 left-0 top-0 sm:rounded-none [&>button]:hidden" data-testid="brief-sketch">
        <DialogTitle className="sr-only">Draw a reference</DialogTitle>
        <DialogDescription className="sr-only">Draw a plan or an idea. Add to brief puts it with the reference images; nothing is generated here.</DialogDescription>
        {error && <p role="alert" className="border-b border-destructive px-4 py-2 text-xs text-destructive">{error}</p>}
        <div className="min-h-0 flex-1">
          <ErrorBoundary fallback={<PartUnavailable part="The sketch board" reload="What you wrote is still in the brief, but reloading the page clears it. Copy your brief before you reload to try again." back="Back to the brief" onBack={closeBoard} />}>
            <Suspense fallback={<p role="status" className="p-4 text-sm">Opening the board…</p>}>
              <SketchBoard sketch={{ onDrawn: setDrawn, onCancel: leaveBoard, onUse: addSketch }} />
            </Suspense>
          </ErrorBoundary>
        </div>
        <AlertDialog open={discarding} onOpenChange={setDiscarding}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Discard this sketch?</AlertDialogTitle>
              <AlertDialogDescription>It has not been added to the brief, and it is not saved anywhere else.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep drawing</AlertDialogCancel>
              <AlertDialogAction onClick={closeBoard}>Discard sketch</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
