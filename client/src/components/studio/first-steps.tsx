/** The first scene's next step, with the tool it uses, in Guided (#362). */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { useMedia } from "@/hooks/use-media";
import { useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { currentStep, FIRST_STEPS, observe, openedScene, readFirstSteps, together, writeFirstSteps, type FirstStep, type FirstSteps } from "./first-steps-model";

let reloadCounted = false;
/** The first scene opened by a reloaded page was not left and opened again. */
function openedByReload() {
  if (reloadCounted) return false;
  reloadCounted = true;
  const entry = typeof performance.getEntriesByType === "function" ? (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined) : undefined;
  return entry?.type === "reload";
}

/** The steps for the open scene, or null when it is not somebody's first. For the Studio page: Guided comes and goes with the workspace. */
export function useFirstSteps(account: string | null | undefined, sceneId: string | undefined, now: { revision: number; canUndo: boolean; canRedo: boolean; saving: boolean; exporting: boolean; guided: boolean }) {
  const [steps, setSteps] = useState<FirstSteps | null>(null), openedAt = useRef(now.revision);
  useEffect(() => {
    openedAt.current = now.revision;
    setSteps(account && sceneId ? openedScene(account, sceneId, openedByReload()) : null);
  }, [account, sceneId]);
  const { revision, canUndo, canRedo, saving, exporting, guided } = now;
  const save = useCallback((next: FirstSteps) => {
    if (!account) return;
    const all = together(next, readFirstSteps(account));
    setSteps(all);
    writeFirstSteps(account, all);
  }, [account]);
  useEffect(() => {
    if (!steps || steps.sceneId !== sceneId) return;
    const next = observe(steps, { canUndo, canRedo, saving, exporting, advanced: revision > openedAt.current });
    if (next !== steps) save(next);
  }, [steps, sceneId, revision, canUndo, canRedo, saving, exporting, save]);
  const hide = useCallback((hidden: boolean) => { if (steps) save({ ...steps, hidden }); }, [steps, save]);
  const own = steps?.sceneId === sceneId ? steps : null;
  const show = useCallback(() => hide(false), [hide]), can = useCallback(() => guided && !!own?.hidden, [guided, own?.hidden]);
  useShortcut({ id: "studio-first-steps", label: "Guided: show the first scene steps", key: "", run: show, enabled: can });
  return { steps: own, hide };
}
export type FirstStepsState = ReturnType<typeof useFirstSteps>;

export function FirstStepsStrip({ said: place = null, steps, mobile, empty, canUndo, onHide }: {
  /** Where what is said lives: a phone's sheet takes the strip away with the list. */
  said?: HTMLElement | null; steps: FirstSteps; mobile: boolean; empty: boolean; canUndo: boolean; onHide: () => void }) {
  const ids = useId(), [open, setOpen] = useState(false);
  // The Back button is the phone's; from 768 px the rail has Scenes.
  const wide = useMedia("(min-width: 768px)");
  const text: Record<FirstStep, [what: string, tool: string]> = {
    open: ["Open the scene", "Scenes"],
    edit: empty ? ["Place a platform", "The green button below"] : ["Make one edit", mobile ? "Pick an object, then Adjust" : "Pick an object in the list, then change its Length"],
    undo: !canUndo ? ["Make another edit, then undo it", "Undo is for this visit"] : ["Undo it", mobile ? "Undo" : "Undo · ⌘Z"],
    saved: ["Saved as you go", mobile ? "Under the scene's name" : "At the end of the title row"],
    reopen: ["Leave, and open it again", wide ? "Scenes, then Resume" : "Back, then Resume"],
    export: ["Open Export to hand it off", mobile ? "Scene tools" : "Scene tools · ⌘⇧E"],
  };
  const next = currentStep(steps), count = `${steps.done.length} of ${FIRST_STEPS.length}`;
  // Its own live line: the workspace's says what the edit did, and must not be spoken over.
  const said = useRef(steps.done.length), [spoken, setSpoken] = useState("");
  useEffect(() => {
    if (steps.done.length > said.current) setSpoken(next ? `First scene, ${count} done. Next: ${text[next][0]}.` : "First scene steps done.");
    said.current = steps.done.length;
  }, [steps.done.length]);
  const touch = mobile ? "min-h-11" : "h-7";
  return (
    <section aria-label="First scene steps" data-testid="first-steps" className={cn("text-xs", mobile ? "rounded-md border p-1" : "border-b bg-card px-3 py-1")}>
      {place && createPortal(<p className="sr-only" role="status" data-testid="first-steps-said">{spoken}</p>, place)}
      <div className="flex flex-wrap items-center gap-x-2">
        <p className="min-w-0 flex-[1_1_9rem]" data-testid="first-steps-next">
          <span className="text-muted-foreground">First scene · {count} · </span>
          {next ? <>{text[next][0]} <span className="text-muted-foreground">· {text[next][1]}</span></> : "All done."}
        </p>
        <Button type="button" size="sm" variant="ghost" className={touch} aria-expanded={open} aria-controls={open ? `${ids}-all` : undefined} onClick={() => setOpen((was) => !was)}>{open ? "Less" : "All steps"}</Button>
        <Button type="button" size="sm" variant="ghost" className={touch} aria-label="Hide first scene steps" onClick={onHide}>Hide</Button>
      </div>
      {open && (
        <ol id={`${ids}-all`} className={cn("py-1", !mobile && "flex flex-wrap gap-x-4")}>
          {FIRST_STEPS.map((step, i) => {
            const done = steps.done.includes(step);
            return <li key={step} aria-current={step === next ? "step" : undefined} className={done ? "text-muted-foreground" : undefined}>
              <span aria-hidden className="inline-block w-4 tabular-nums">{done ? "✓" : i + 1}</span> {text[step][0]}{done ? <span className="sr-only">, done</span> : <span className="text-muted-foreground"> · {text[step][1]}</span>}
            </li>;
          })}
          <li className="text-muted-foreground"><span aria-hidden className="inline-block w-4" /> None of these steps costs credits</li>
        </ol>
      )}
    </section>
  );
}
