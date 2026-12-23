import { useCallback } from "react";
import { Link } from "wouter";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { useShortcut } from "@/lib/shortcuts";
import { useCreationCheck, useFreeSceneRecovery, useIsCreationSheetOpen } from "@/lib/free-scene-recovery";
import { openNewScene } from "./new-scene-sheet";

const row = "border rounded-md p-3 [[role=dialog]_&]:mt-4 flex flex-wrap items-center gap-2 text-sm";
const touch = "h-11 sm:h-9";

/** Dismiss removes the row it is in: focus goes to the sheet or page around it, not to nothing. */
function focusAround(control: HTMLElement) {
  const around = control.closest<HTMLElement>("[role=dialog], main");
  if (!around) return;
  if (!around.hasAttribute("tabindex")) {
    // Focusable only while it holds focus, so a click on the page never lands on it.
    around.tabIndex = -1;
    around.style.outline = "none";
    around.addEventListener("blur", () => { around.removeAttribute("tabindex"); around.style.outline = ""; }, { once: true });
  }
  around.focus({ preventScroll: true });
}
const says = {
  saved: "was saved. It does not need to be sent again.",
  deleted: "was saved, and has been deleted since. Nothing is waiting.",
};

/** The server had saved a scene whose reply never arrived: say so, with the way to it (#543). */
export function RecoveredCreationRow({ testId = "creation-recovered", onOpen }: { testId?: string; onOpen?: () => void }) {
  const { recoveredCreation: found, dismissRecovered } = useFreeSceneRecovery();
  if (!found) return null;
  return (
    <div role="status" className={row} data-testid={testId}>
      {found.state === "unknown"
        ? <StatusLabel intent="warning"><span aria-hidden>▲</span> Not confirmed</StatusLabel>
        : <StatusLabel intent="neutral"><Check className="h-3 w-3" aria-hidden /> {found.state === "saved" ? "Saved" : "Deleted"}</StatusLabel>}
      <span className="min-w-0 flex-1 basis-56 break-words">
        {found.state === "unknown"
          ? `Whether “${found.title}” was saved could not be checked. Look for it in Projects before you make it again.`
          : `“${found.title}” ${says[found.state]}`}
      </span>
      {found.state === "saved" && (
        <Button asChild variant="outline" className={touch}>
          <Link href={`/studio/${found.scene.id}`} onClick={() => { dismissRecovered(); onOpen?.(); }}>Open scene</Link>
        </Button>
      )}
      <Button type="button" variant="outline" className={touch} onClick={(e) => { focusAround(e.currentTarget); dismissRecovered(); }}>Dismiss</Button>
    </div>
  );
}

/**
 * On Scenes and Projects: a creation that was sent and never confirmed (#543).
 * After a reload nothing else on the page would mention it.
 */
export function CreationNotice() {
  const sheetOpen = useIsCreationSheetOpen();
  const { pendingCreation: request } = useFreeSceneRecovery();
  const check = useCreationCheck(!sheetOpen);
  const pending = !!request && !sheetOpen;
  useShortcut({
    id: "creation-continue",
    label: "New scene: continue the scene that is not confirmed",
    key: "",
    run: useCallback(() => openNewScene(), []),
    enabled: useCallback(() => pending, [pending]),
  });
  if (!request) return sheetOpen ? null : <RecoveredCreationRow testId="creation-notice" />;
  // Hidden, not removed, while the sheet speaks for the request: closing the
  // sheet returns focus to Continue scene, so that button has to outlive it.
  return (
    <div role="status" className={sheetOpen ? undefined : row} hidden={sheetOpen} data-testid="creation-notice">
      <StatusLabel intent="warning"><span aria-hidden>▲</span> Not confirmed</StatusLabel>
      <span className="min-w-0 flex-1 basis-56 break-words">
        {`“${request.title}” is not confirmed. `}
        {check === "checking"
          ? "Checking whether it was saved…"
          : check === "none"
            ? "No saved scene was found for it. Your choices are kept."
            : "Whether it was saved could not be checked. Your choices are kept."}
      </span>
      <Button type="button" variant="outline" className={touch} onClick={() => openNewScene()}>Continue scene</Button>
    </div>
  );
}
