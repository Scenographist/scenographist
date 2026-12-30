/** Finish, and Lights and cues, in the simple Studio's Precision: the full workspace's own controls, put in a row.
 * Opening one reads what is there and what it would cost. It starts, plays and saves nothing. */
import { useEffect, useRef, type MutableRefObject, type ReactNode } from "react";
import { dressableObjects } from "@shared/dress";
import type { Scene } from "@shared/scene";
import { LensShown } from "@/components/lens/common";
import { RehearsalDock } from "@/components/rehearsal/rehearsal-dock";
import { Button } from "@/components/ui/button";
import { BudgetBar, DressedHeader } from "./dress";
import { inspectorSection, modePanels, type PanelProps } from "./mode-panels";

/** Not there until it is first opened, then kept out of sight: a prompt, a daylight setting or a cue that is not saved
 * stays while its row, Precision or a phone's sheet is closed. */
function Kept({ open, children }: { open: boolean; children: ReactNode }) {
  const seen = useRef(false);
  if (open) seen.current = true;
  return seen.current ? <>{children}</> : null;
}

export function FinishRow({ scene, selected, open, shown, controls, onDressAll, onEdit, disabled }: Omit<PanelProps, "onSelect"> & {
  open: boolean;
  /** Read by Shift+D, which opens Dress all while this row is open. */
  shown: MutableRefObject<boolean>;
  /** The selected object's own prices, provider, candidates and Retry. */
  controls: ReactNode;
  onDressAll: () => void;
}) {
  useEffect(() => {
    shown.current = open;
    return () => { shown.current = false; };
  }, [open, shown]);
  const object = selected.length === 1 ? dressableObjects(scene).find((o) => o.id === selected[0]) : undefined;
  return (
    // Relative: the hidden file field would otherwise make the page around Precision longer.
    <div className="relative space-y-3 touch:[&_button]:min-h-11 touch:[&_select]:min-h-11">
      {open && <>
        <p>Makes a detailed 3D model for a grey box. The size and place of the box do not change, and nothing goes into the scene until you choose it.</p>
        <div className="flex flex-wrap items-center justify-between gap-2 [&>p]:p-0">
          <DressedHeader scene={scene} />
          <Button size="sm" type="button" variant="outline" className="min-h-11" aria-keyshortcuts="Shift+D" onClick={onDressAll}>Dress all <kbd className="ml-1 text-[10px]">⇧D</kbd></Button>
        </div>
      </>}
      {object ? <Kept key={object.id} open={open}>{controls}</Kept>
        : <p className="text-muted-foreground">{selected.length === 1 ? "This kind of object is not finished by itself." : "Pick one object to finish it alone, with its own price."}</p>}
      {open && <div className="border-t [&>div]:border-b-0 [&>div]:px-0"><BudgetBar scene={scene} onEdit={onEdit} disabled={disabled} /></div>}
    </div>
  );
}

export function LightsRow({ open, ...panel }: PanelProps & { open: boolean }) {
  const { scene, selected } = panel;
  const panels = modePanels("Light", scene.discipline);
  // What a light bar carries, or where a light points and how wide it is on the floor.
  const object = selected.length === 1 ? scene.objects.find((o) => o.id === selected[0]) : undefined;
  const Section = object && ["lighting_position", "fixture"].includes(object.kind) ? inspectorSection(object.kind) : undefined;
  return (
    <Kept open={open}>
      <div data-testid="lights-row" className="space-y-3 touch:[&_button]:min-h-11 touch:[&_select]:min-h-11">
        {/* A closed row draws no beams, no sun and no seat's view over the scene. */}
        <LensShown.Provider value={open}>
          <div className="overflow-x-auto">
            {panels.map((p) => <p.component key={p.id} {...panel} />)}
            {!panels.length && <p className="text-muted-foreground">There are no extra Light tools for {scene.discipline} scenes.</p>}
          </div>
        </LensShown.Provider>
        {open && object && Section && <Section scene={scene} object={object} onEdit={panel.onEdit} disabled={panel.disabled} />}
        <div className="overflow-x-auto border-t [&_section]:px-0"><RehearsalDock scene={scene} active={open} /></div>
      </div>
    </Kept>
  );
}
