/** The first scene's next step, with the tool it uses, in Guided (#362). */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { currentStep, FIRST_STEPS, observe, openedScene, writeFirstSteps, type FirstStep, type FirstSteps } from "./first-steps-model";

/** The steps for the open scene, or null when it is not somebody's first. For the Studio page: Guided comes and goes with the workspace. */
export type FirstStepsState = ReturnType<typeof useFirstSteps>;
export function useFirstSteps(sceneId: string | undefined, now: { canUndo: boolean; canRedo: boolean; saving: boolean; exporting: boolean }) {
  const [steps, setSteps] = useState<FirstSteps | null>(null);
  useEffect(() => { setSteps(sceneId ? openedScene(sceneId) : null); }, [sceneId]);
  const { canUndo, canRedo, saving, exporting } = now;
  const save = useCallback((next: FirstSteps) => { setSteps(next); writeFirstSteps(next); }, []);
  useEffect(() => {
    if (!steps || steps.sceneId !== sceneId) return;
    const next = observe(steps, { canUndo, canRedo, saving, exporting });
    if (next !== steps) save(next);
  }, [steps, sceneId, canUndo, canRedo, saving, exporting, save]);
  const hide = useCallback((hidden: boolean) => { if (steps) save({ ...steps, hidden }); }, [steps, save]);
  const own = steps?.sceneId === sceneId ? steps : null;
  const show = useCallback(() => hide(false), [hide]), can = useCallback(() => !!own?.hidden, [own?.hidden]);
  useShortcut({ id: "studio-first-steps", label: "Guided: show the first scene steps", key: "", run: show, enabled: can });
  return { steps: own, hide };
}

export function FirstStepsStrip({ steps, mobile, onHide, announce }: { steps: FirstSteps; mobile: boolean; onHide: () => void; announce: (text: string) => void }) {
  const ids = useId(), [open, setOpen] = useState(false);
  const text: Record<FirstStep, [what: string, tool: string]> = {
    open: ["Open the scene", "Scenes"],
    edit: ["Make one edit", mobile ? "Pick an object, then Adjust" : "Pick an object in the list, then change its Length"],
    undo: ["Undo it", mobile ? "Undo" : "Undo · ⌘Z"],
    saved: ["Saved as you go", mobile ? "Under the scene's name" : "At the end of the title row"],
    reopen: ["Leave, and open it again", mobile ? "Back, then Resume" : "Scenes, then Resume"],
    export: ["Open Export to hand it off", mobile ? "Scene tools" : "Scene tools · ⌘⇧E"],
  };
  const next = currentStep(steps), count = `${steps.done.length} of ${FIRST_STEPS.length}`;
  const said = useRef(steps.done.length);
  useEffect(() => {
    if (steps.done.length > said.current) announce(next ? `First scene, ${count} done. Next: ${text[next][0]}.` : "First scene steps done.");
    said.current = steps.done.length;
  }, [steps.done.length]);
  const touch = mobile ? "min-h-11" : "h-7";
  return (
    <section aria-label="First scene steps" data-testid="first-steps" className={cn("text-xs", mobile ? "rounded-md border p-1" : "border-b bg-card px-3 py-1")}>
      <div className="flex flex-wrap items-center gap-x-2">
        <p className="min-w-0 flex-1" data-testid="first-steps-next">
          <span className="text-muted-foreground">First scene · {count} · </span>
          {next ? <>{text[next][0]} <span className="text-muted-foreground">· {text[next][1]}</span></> : "All done. Your scene is saved."}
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
