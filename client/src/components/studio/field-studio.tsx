import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { distance, type Scene, type SceneOp } from "@shared/scene";
import type { GenerationJob } from "@shared/dress";
import { Button } from "@/components/ui/button";
import { LengthInput } from "@/components/ui/length-input";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useShortcut } from "@/lib/shortcuts";
import { closeSheetEntry, dropSheetEntry, openSheetEntry, sheetEntryLeft, skipStaleSheetEntry } from "@/lib/sheet-history";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { objectDressState } from "./dress";
import { Outliner } from "./outliner";
import { partParams } from "./part-view";
import { Viewport, type ViewportTool } from "./viewport";

export type FieldPanel = "select" | "measure" | "more" | "inspect" | null;
type Point = { x: number; y: number; z: number };
const origin: Point = { x: 0, y: 0, z: 0 };
// The sheet itself does not scroll: its title and Close stay on screen in
// 844×390 while the body scrolls to the focused control.
const sheetClass = "flex flex-col gap-2 [&>button:last-child]:h-11 [&>button:last-child]:w-11 [&>button:last-child]:top-1 [&>button:last-child]:right-1";
const sheetBody = "-mx-6 min-h-0 flex-1 overflow-y-auto overscroll-contain px-6";

/** Real Studio data and operations, using the existing #156 prototype layout. */
export function FieldStudio({ scene, selected, tool, panel, onPanelChange, onSelect, onEdit, onTool, onComment, onExit, onTakes, onShare, onExport, inspector, jobs, disabled, assetUrl, saveMessage, refused }: {
  scene: Scene; selected: string[]; tool: ViewportTool; panel: FieldPanel;
  onPanelChange: (panel: FieldPanel) => void;
  onSelect: (id: string, extend: boolean) => void; onEdit: (ops: SceneOp[]) => void;
  onTool: (tool: ViewportTool) => void; onComment: (id: string) => void;
  onExit: () => void; onTakes: () => void; onShare: () => void; onExport: () => void;
  inspector: ReactNode; jobs: GenerationJob[]; disabled: boolean; assetUrl: (key: string) => string;
  saveMessage?: string; refused?: string;
}) {
  useDisplayUnits();
  const [view, setView] = useState<"perspective" | "plan">("perspective");
  const [a, setA] = useState<Point>(origin), [b, setB] = useState<Point>(origin);
  const [measurement, setMeasurement] = useState<number | null>(null);
  const geometry = JSON.stringify(scene.objects.map(o => [o.id, o.parentId, o.kind, o.params, o.position, o.rotation, o.size, o.asset, o.visible]));
  useEffect(() => { setMeasurement(null); }, [geometry]);
  const primary = selected.length === 1 ? scene.objects.find(o => o.id === selected[0]) : undefined;
  // A failed or generating object says so here too, not only in the chooser.
  const dress = primary && { generating: "generating", failed: "generation failed", candidates: "candidates ready" }[objectDressState(primary, jobs).kind as string];
  const name = primary ? primary.kind === "part" ? partParams(primary).name : primary.name : selected.length ? `${selected.length} objects selected` : "No object selected";
  const triggers = { select: useRef<HTMLButtonElement>(null), measure: useRef<HTMLButtonElement>(null), comment: useRef<HTMLButtonElement>(null), more: useRef<HTMLButtonElement>(null) };
  const exit = useRef<HTMLButtonElement>(null);
  const inspectorHost = useRef<HTMLDivElement>(null);
  const moreSheet = useRef<HTMLDivElement>(null);
  // An in-flight scene operation disables inspector inputs. If the browser
  // drops focus from that input to body, retain a keyboard target in the sheet.
  useLayoutEffect(() => {
    if ((panel === "more" || panel === "inspect") && document.activeElement === document.body) moreSheet.current?.focus({ preventScroll: true });
  }, [disabled, scene.revision, panel]);
  // Rotating, resizing or a shrinking visible height keeps the focused control
  // of any open sheet in view, including Share and Takes opened from Field;
  // the browser does not scroll an inner region for a layout change.
  useEffect(() => {
    const reveal = () => requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest('[role="dialog"]')) active.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    addEventListener("resize", reveal);
    return () => removeEventListener("resize", reveal);
  }, []);
  const lastPanel = useRef<"select" | "measure" | "more">("select");
  const afterClose = useRef<(() => void) | null>(null);
  if (panel) lastPanel.current = panel === "inspect" ? "more" : panel;
  useEffect(() => { exit.current?.focus({ preventScroll: true }); }, []);
  // Each opening starts A at the current object's scene-space centre. Typed B
  // remains an explicit draft; closing a sheet does not discard it.
  useLayoutEffect(() => { if (panel === "measure") setA(primary ? { ...primary.position } : origin); }, [panel]);
  const open = (next: Exclude<FieldPanel, null>) => { if (next === "select") onTool("select"); if (next === "measure") onTool("measure"); onPanelChange(next); };
  const comment = () => { if (primary?.visible) { triggers.comment.current?.focus(); onComment(primary.id); } };
  const handoff = (action: () => void) => { afterClose.current = action; onPanelChange(null); };
  // Back closes an open sheet: each open sheet owns one same-URL history entry.
  const open_ = !!panel;
  useEffect(() => { if (open_) openSheetEntry(); else void closeSheetEntry(); }, [open_]);
  const panelNow = useRef(panel);
  panelNow.current = panel;
  const close = useRef(onPanelChange);
  close.current = onPanelChange;
  useEffect(() => {
    const back = () => { if (sheetEntryLeft() && panelNow.current) close.current(null); else if (!panelNow.current) skipStaleSheetEntry(); };
    if (!panelNow.current) skipStaleSheetEntry();
    addEventListener("popstate", back);
    return () => { removeEventListener("popstate", back); dropSheetEntry(); };
  }, []);
  const restore = (event: Event) => {
    event.preventDefault();
    triggers[lastPanel.current].current?.focus({ preventScroll: true });
    const action = afterClose.current;
    afterClose.current = null;
    if (action) void closeSheetEntry().then(() => requestAnimationFrame(action));
  };
  useShortcut({ id: "studio-field-comment", label: "Field: comment on a saved take", key: "shift+j", run: comment, enabled: () => !!primary?.visible });
  useShortcut({ id: "studio-field-more", label: "Field: more tools", key: "shift+m", run: () => open("more") });
  useShortcut({ id: "studio-field-plan", label: "Field: Plan view", key: "", run: () => { setView("plan"); onPanelChange(null); } });
  useShortcut({ id: "studio-field-perspective", label: "Field: 3D view", key: "", run: () => { setView("perspective"); onPanelChange(null); } });
  return (
    <section aria-label="Viewport-first Studio" data-testid="studio-field-mode" className="flex min-h-0 flex-1 flex-col bg-background [@media(max-height:500px)_and_(orientation:landscape)]:flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col [@media(max-height:500px)_and_(orientation:landscape)]:min-w-[50%]">
        <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3 text-xs">
          <h1 className="min-w-0 flex-1 truncate">{scene.title} · Field</h1>
          <Button ref={exit} variant="ghost" className="h-11 shrink-0 px-2 text-xs" aria-keyshortcuts="Shift+B" onClick={onExit}>Full Studio</Button>
        </header>
        <div className="relative min-h-0 flex-1" data-testid="field-viewport">
          <Viewport scene={scene} assetUrl={assetUrl} readOnly selected={selected} view={view} tool={tool === "measure" ? "measure" : "select"}
            onPick={hit => onSelect(hit.objectId, false)} onDistanceMeasured={setMeasurement} worldLayout="phone" />
          {measurement !== null && <p role="status" className="absolute left-2 right-2 top-2 pointer-events-none bg-background/95 border px-2 py-1 text-xs" data-testid="field-measurement">Scene distance {formatLength(measurement)}</p>}
          {measurement === null && tool === "measure" && <p className="absolute left-2 right-2 top-2 pointer-events-none bg-background/95 border px-2 py-1 text-xs">Measure · pick two points</p>}
          {refused && <p role="alert" className="absolute left-2 right-2 bottom-2 border bg-background px-2 py-1 text-xs">Change not saved: {refused}</p>}
        </div>
      </div>
      <div className="shrink-0 border-t bg-card [@media(max-height:500px)_and_(orientation:landscape)]:flex [@media(max-height:500px)_and_(orientation:landscape)]:w-52 [@media(max-height:500px)_and_(orientation:landscape)]:max-w-[50%] [@media(max-height:500px)_and_(orientation:landscape)]:flex-col [@media(max-height:500px)_and_(orientation:landscape)]:overflow-y-auto [@media(max-height:500px)_and_(orientation:landscape)]:border-l [@media(max-height:500px)_and_(orientation:landscape)]:border-t-0">
        <section aria-label="Field selection" aria-live="polite" className="flex min-h-8 min-w-0 items-center gap-2 px-3 py-1 text-xs" data-testid="field-selection">
          <span className="min-w-0 flex-1 truncate">{name}</span>
          {dress && <span className="shrink-0 text-muted-foreground">{dress}</span>}
          {primary && <ProvenanceTag value={primary.provenance} />}
          {saveMessage && <span role="status" className="shrink-0 text-muted-foreground">{saveMessage}</span>}
        </section>
        <nav aria-label="Field actions" className="grid grid-cols-4 gap-1 px-2 pt-1 pb-[max(.5rem,env(safe-area-inset-bottom))] [@media(max-height:500px)_and_(orientation:landscape)]:mt-auto [@media(max-height:500px)_and_(orientation:landscape)]:grid-cols-[repeat(auto-fit,minmax(min(100%,5.5rem),1fr))]">
          <Button ref={triggers.select} className="h-12 px-1 py-1 flex-col gap-0 text-xs" variant="outline" aria-pressed={tool !== "measure"} aria-keyshortcuts="Q" onClick={() => open("select")}>Select <kbd className="text-[10px]">Q</kbd></Button>
          <Button ref={triggers.measure} className="h-12 px-1 py-1 flex-col gap-0 text-xs" variant={tool === "measure" ? "secondary" : "outline"} aria-pressed={tool === "measure"} aria-keyshortcuts="M" onClick={() => open("measure")}>Measure <kbd className="text-[10px]">M</kbd></Button>
          <Button ref={triggers.comment} className="h-12 px-1 py-1 flex-col gap-0 text-xs" variant="outline" aria-keyshortcuts="Shift+J" disabled={!primary?.visible} onClick={comment}>Comment <kbd className="text-[10px]">⇧J</kbd></Button>
          <Button ref={triggers.more} className="h-12 px-1 py-1 flex-col gap-0 text-xs" variant="outline" aria-keyshortcuts="Shift+M" onClick={() => open("more")}>More <kbd className="text-[10px]">⇧M</kbd></Button>
        </nav>
      </div>
      <Sheet open={panel === "select"} onOpenChange={open => !open && onPanelChange(null)}>
        <SheetContent side="bottom" className={`max-h-[75dvh] ${sheetClass}`} onCloseAutoFocus={restore}>
          <SheetHeader className="shrink-0 pr-8"><SheetTitle>Choose an object</SheetTitle><SheetDescription>The same selection as picking it in the viewport.</SheetDescription></SheetHeader>
          <div className={sheetBody}>
            <Outliner scene={scene} selected={selected} onSelect={(id, extend) => { onSelect(id, extend); if (!extend) onPanelChange(null); }} onEdit={onEdit} disabled={disabled} mode="Dress" jobs={jobs} />
          </div>
        </SheetContent>
      </Sheet>
      <Sheet open={panel === "measure"} onOpenChange={open => !open && onPanelChange(null)}>
        <SheetContent side="bottom" className={`max-h-[80dvh] ${sheetClass}`} onCloseAutoFocus={restore}>
          <SheetHeader className="shrink-0 pr-8"><SheetTitle>Measure scene distance</SheetTitle><SheetDescription>Pick two surfaces in the view, or enter two scene-space points. Display units follow Studio. This is scene geometry, not a site survey.</SheetDescription></SheetHeader>
          <form className={`${sheetBody} space-y-3 pb-1`} onSubmit={e => { e.preventDefault(); setMeasurement(distance(a, b)); onPanelChange(null); }}>
            {([['Point A', a, setA], ['Point B', b, setB]] as const).map(([label, point, update]) => <fieldset key={label} className="space-y-1">
              <legend className="text-xs">{label}</legend>
              <div className="grid grid-cols-3 gap-2">{(['x', 'y', 'z'] as const).map(axis => <label key={axis} className="text-xs">{axis.toUpperCase()}<LengthInput required className="h-11 text-base" aria-label={`${label} ${axis}`} value={point[axis]} onCommit={value => update(previous => ({ ...previous, [axis]: value }))} /></label>)}</div>
            </fieldset>)}
            <div className="flex flex-wrap gap-2"><Button className="min-h-11" type="submit">Measure coordinates</Button><Button className="min-h-11" type="button" variant="outline" onClick={() => onPanelChange(null)}>Pick in viewport</Button></div>
          </form>
        </SheetContent>
      </Sheet>
      <Sheet open={panel === "more" || panel === "inspect"} onOpenChange={open => !open && onPanelChange(null)}>
        <SheetContent ref={moreSheet} side="bottom" className={`max-h-[80dvh] ${sheetClass}`} onCloseAutoFocus={restore}
          onOpenAutoFocus={event => { if (panel === "inspect") { const input = inspectorHost.current?.querySelector<HTMLInputElement>('input:not([disabled])'); if (input) { event.preventDefault(); input.focus(); } } }}>
          <SheetHeader className="shrink-0 pr-8"><SheetTitle>More tools</SheetTitle><SheetDescription>Existing Studio tools use this scene and selection.</SheetDescription></SheetHeader>
          <div className={sheetBody}>
          <p className="text-xs text-muted-foreground">Scene revision {scene.revision}</p>
          <label className="mt-3 flex items-center gap-2 text-xs">View<select aria-label="Field view" className="h-11 rounded-sm border bg-background px-2" value={view} onChange={e => setView(e.target.value as typeof view)}><option value="perspective">3D</option><option value="plan">Plan</option></select></label>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button className="min-h-11 flex-col gap-0 whitespace-normal px-2 text-xs" variant="outline" onClick={() => handoff(onTakes)}>Takes <kbd>T</kbd></Button>
            <Button className="min-h-11 flex-col gap-0 whitespace-normal px-2 text-xs" variant="outline" onClick={() => handoff(onShare)}>Share for review <kbd>⌘⇧S</kbd></Button>
            <Button className="min-h-11 flex-col gap-0 whitespace-normal px-2 text-xs" variant="outline" onClick={() => handoff(onExport)}>Export <kbd>⌘⇧E</kbd></Button>
            <Button className="min-h-11 flex-col gap-0 whitespace-normal px-2 text-xs" variant="outline" onClick={() => handoff(onExit)}>Full Studio <kbd>⇧B</kbd></Button>
          </div>
          <div ref={inspectorHost} className="mt-3 border-t">{inspector}</div>
          </div>
        </SheetContent>
      </Sheet>
    </section>
  );
}
