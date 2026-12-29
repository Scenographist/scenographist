import { useCallback, useLayoutEffect, useRef } from "react";
import { Link, useLocation } from "wouter";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import type { SceneCreation } from "@shared/scene-creation";
import { useCreationCheck, useFreeSceneRecovery, useIsCreationSheetOpen, type CreationCheck } from "@/lib/free-scene-recovery";
import type { AskFirst } from "./leave-question";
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
export function RecoveredCreationRow({ testId = "creation-recovered", onOpen, askFirst }: { testId?: string; onOpen?: () => void; askFirst?: AskFirst }) {
  const [, navigate] = useLocation();
  const { recoveredCreation: found, dismissRecovered } = useFreeSceneRecovery();
  // In the sheet, the control in use goes with the request it was for. Focus
  // moves to the saved scene, not on to a form that would make another.
  const open = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => {
    const sheet = open.current?.closest("[role=dialog]");
    const at = document.activeElement;
    if (sheet && (!at || at === document.body || at === sheet)) open.current!.focus();
  }, [found]);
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
          <Link ref={open} href={`/studio/${found.scene.id}`} onClick={(e) => {
            const leave = () => { dismissRecovered(); onOpen?.(); };
            if (askFirst?.("close", () => { navigate(`/studio/${found.scene.id}`); leave(); })) e.preventDefault();
            else leave();
          }}>Open scene</Link>
        </Button>
      )}
      <Button type="button" variant="outline" className={touch} onClick={(e) => { focusAround(e.currentTarget); dismissRecovered(); }}>Dismiss</Button>
    </div>
  );
}

const pendingText: Record<CreationCheck, string> = {
  sending: "It is still being created; there is no reply yet. Your choices are kept.",
  checking: "Checking whether it was saved…",
  none: "No saved scene was found for it. Your choices are kept.",
  unknown: "Whether it was saved could not be checked. Your choices are kept.",
};

/**
 * On Scenes and Projects: a creation that was sent and never confirmed, and
 * those that were refused, with their choices (#543).
 * After a reload nothing else on the page would mention them.
 */
export function CreationNotice() {
  const sheetOpen = useIsCreationSheetOpen();
  const { pendingCreation, refusedCreations, recoveredCreation, dismissRefused } = useFreeSceneRecovery();
  const check = useCreationCheck(!sheetOpen);
  const waiting: { request: SceneCreation; reason?: string }[] = [...(pendingCreation ? [{ request: pendingCreation }] : []), ...refusedCreations];
  const enabled = waiting.length > 0 && !sheetOpen;
  const refusedRequestId = pendingCreation ? undefined : refusedCreations[0]?.request.requestId;
  useShortcut({
    id: "creation-continue",
    label: pendingCreation ? "New scene: continue the scene that is not confirmed" : "New scene: continue the scene that was not created",
    key: "",
    run: useCallback(() => openNewScene({ refusedRequestId }), [refusedRequestId]),
    enabled: useCallback(() => enabled, [enabled]),
  });
  if (!waiting.length && (sheetOpen || !recoveredCreation)) return null;
  // Hidden, not removed, while the sheet speaks for the request: closing the
  // sheet returns focus to Continue scene, so that button has to outlive it,
  // also when the row is then for the request that replaced the refused one.
  return (
    <div className="space-y-2" hidden={sheetOpen} data-testid="creation-notice">
      {waiting.map(({ request, reason }, n) => (
        <div key={n} role="status" className={row}>
          <StatusLabel intent="warning"><span aria-hidden>▲</span> {reason ? "Not created" : "Not confirmed"}</StatusLabel>
          <span className="min-w-0 flex-1 basis-56 break-words">
            {reason
              ? `“${request.title}” was refused. ${reason}`
              : `“${request.title}” is not confirmed. ${pendingText[check]}`}
          </span>
          {/* The sheet shows the unconfirmed request first, so only that one can be continued meanwhile. */}
          <Button type="button" variant="outline" className={cn(touch, n > 0 && pendingCreation && "hidden")}
            onClick={() => openNewScene(reason ? { refusedRequestId: request.requestId } : {})}>Continue scene</Button>
          {reason && (
            <Button type="button" variant="outline" className={touch} onClick={(e) => { focusAround(e.currentTarget); dismissRefused(request.requestId); }}>Dismiss</Button>
          )}
        </div>
      ))}
      {!sheetOpen && <RecoveredCreationRow testId="creation-saved" />}
    </div>
  );
}
