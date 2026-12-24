import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { blockoutSettings, distance, type Scene, type SceneOp } from "@shared/scene";
import { CAD_KIND } from "@shared/native-cad/saved";
import type { GenerationJob } from "@shared/dress";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { Textarea } from "@/components/ui/textarea";
import { LengthInput } from "@/components/ui/length-input";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useShortcut } from "@/lib/shortcuts";
import { closeSheetEntry, dropSheetEntry, openSheetEntry, sheetEntryLeft, skipStaleSheetEntry } from "@/lib/sheet-history";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { cn } from "@/lib/utils";
import { objectDressState } from "./dress";
import { Outliner } from "./outliner";
import { partParams } from "./part-view";
import { useCanvasNames } from "./canvas-names";
import { Viewport, type CameraPose, type ViewportTool } from "./viewport";
import { GuidedSaveState } from "./guided-studio";
import { SceneHistoryControls } from "./scene-history-controls";
import { attachToNote, type FieldNotes } from "./field-notes";
import { gapBetween, measuredBetween, measuredHow, measuredLength, measuredText, objectName, type Measured, type Point } from "./measure-model";

export type FieldView = "perspective" | "plan";
type History = { pending: boolean; canUndo: boolean; canRedo: boolean; undo: () => Promise<void>; redo: () => Promise<void>; unsaved?: string | null };

export type FieldPanel = "select" | "measure" | "note" | "more" | "inspect" | "dimensions" | null;
const origin: Point = { x: 0, y: 0, z: 0 };
// The sheet itself does not scroll: its title and Close stay on screen in
// 844×390 while the body scrolls to the focused control.
const sheetClass = "flex flex-col gap-2 [&>button:last-child]:h-11 [&>button:last-child]:w-11 [&>button:last-child]:top-1 [&>button:last-child]:right-1";
const sheetBody = "-mx-6 min-h-0 flex-1 overflow-y-auto overscroll-contain px-6";

/**
 * Field mode (#156): one full-width canvas with a Plan/3D switch, a slim Back
 * and saved header, the selection strip and thumb actions Select, Measure,
 * Note and More. Every secondary tool is in one temporary bottom sheet. The
 * view, measurement, drafts, selection, camera and dock live on the Studio
 * page, so rotating, closing a sheet or going Back keeps them.
 */
export function FieldStudio({ scene, selected, tool, panel, onPanelChange, onSelect, onEdit, onTool, onComment, onExit, onTakes, onShare, onExport, inspector, jobs, disabled, assetUrl, history, connection, refused,
  view, onViewChange, measurement, onMeasurement, notes, onNote, goTo, onCamera }: {
  scene: Scene; selected: string[]; tool: ViewportTool; panel: FieldPanel;
  onPanelChange: (panel: FieldPanel) => void;
  onSelect: (id: string, extend: boolean) => void; onEdit: (ops: SceneOp[]) => void;
  onTool: (tool: ViewportTool) => void; onComment: (id: string) => void;
  onExit: () => void; onTakes: () => void; onShare: () => void; onExport: () => void;
  inspector: ReactNode; jobs: GenerationJob[]; disabled: boolean; assetUrl: (key: string) => string;
  history: History; connection: string; refused?: string;
  view: FieldView; onViewChange: (view: FieldView) => void;
  measurement: Measured | null; onMeasurement: (measured: Measured | null) => void;
  notes: FieldNotes; onNote: (objectId: string, text: string) => void;
  goTo?: CameraPose & { key: string }; onCamera?: (pose: CameraPose) => void;
}) {
  useDisplayUnits();
  const [a, setA] = useState<Point>(origin), [b, setB] = useState<Point>(origin);
  const setMeasurement = onMeasurement;
  const primary = selected.length === 1 ? scene.objects.find(o => o.id === selected[0]) : undefined;
  // A failed or generating object says so here too, not only in the chooser.
  const dress = primary && { generating: "generating", failed: "generation failed", candidates: "candidates ready" }[objectDressState(primary, jobs).kind as string];
  const name = primary ? primary.kind === "part" ? partParams(primary).name : primary.name : selected.length ? `${selected.length} objects selected` : "No object selected";
  const triggers = { select: useRef<HTMLButtonElement>(null), measure: useRef<HTMLButtonElement>(null), note: useRef<HTMLButtonElement>(null), more: useRef<HTMLButtonElement>(null), inspect: useRef<HTMLButtonElement>(null) };
  const draft = primary ? notes[primary.id] ?? "" : "";
  const noteField = useRef<HTMLTextAreaElement>(null);
  const draftCount = Object.keys(notes).length;
  const exit = useRef<HTMLButtonElement>(null);
  const sizeFields = useRef<HTMLFieldSetElement>(null);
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
  const panelNow = useRef(panel);
  panelNow.current = panel;
  const lastPanel = useRef<Exclude<FieldPanel, "dimensions" | null>>("select");
  const afterClose = useRef<(() => void) | null>(null);
  // I opens the inspector from More (Escape returns to More); Dimensions, and
  // the inspector opened from it, return to Dimensions.
  const inspectFromStrip = useRef(false);
  if (panel) lastPanel.current = panel === "inspect" && !inspectFromStrip.current ? "more" : panel === "dimensions" ? "inspect" : panel;
  if (panel !== "inspect") inspectFromStrip.current = false;
  const inspectAll = () => { inspectFromStrip.current = true; onPanelChange("inspect"); };
  // A split part takes its size from its mesh and a world from its scan: those open the inspector.
  const openDimensions = () => { if (!primary) return; if (primary.kind === "part" || primary.kind === "world") inspectAll(); else onPanelChange("dimensions"); };
  const sizeFixed = !primary || primary.locked || blockoutSettings(scene).structureLocked || primary.kind === CAD_KIND;
  // Opened on a sheet from Studio (a draft note, the measurement), that sheet has the focus.
  useEffect(() => { if (!panelNow.current) exit.current?.focus({ preventScroll: true }); }, []);
  // Each opening starts A at the current object's scene-space centre. Typed B
  // remains an explicit draft; closing a sheet does not discard it.
  useLayoutEffect(() => { if (panel === "measure") setA(primary ? { ...primary.position } : origin); }, [panel]);
  const open = (next: Exclude<FieldPanel, null>) => { if (next === "select") onTool("select"); if (next === "measure") onTool("measure"); onPanelChange(next); };
  const comment = () => { if (primary?.visible) { triggers.note.current?.focus(); onComment(primary.id); } };
  const handoff = (action: () => void) => { afterClose.current = action; onPanelChange(null); };
  // Back closes an open sheet: each open sheet owns one same-URL history entry.
  const open_ = !!panel;
  useEffect(() => { if (open_) openSheetEntry(); else void closeSheetEntry(); }, [open_]);
  const close = useRef(onPanelChange);
  close.current = onPanelChange;
  useEffect(() => {
    const back = () => {
      if (sheetEntryLeft() && panelNow.current) {
        // A typed size is saved on leaving its field, by Back as by Close.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        close.current(null);
      } else if (!panelNow.current) skipStaleSheetEntry();
    };
    if (!panelNow.current) skipStaleSheetEntry();
    addEventListener("popstate", back);
    return () => { removeEventListener("popstate", back); dropSheetEntry(); };
  }, []);
  const restore = (event: Event) => {
    event.preventDefault();
    // Dimensions opens the inspector; I opens it from More when nothing is selected.
    (triggers[lastPanel.current].current ?? triggers.more.current)?.focus({ preventScroll: true });
    const action = afterClose.current;
    afterClose.current = null;
    if (action) void closeSheetEntry().then(() => requestAnimationFrame(action));
  };
  useShortcut({ id: "studio-field-comment", label: "Field: comment on a saved take", key: "shift+j", run: comment, enabled: () => !!primary?.visible });
  useShortcut({ id: "studio-field-more", label: "Field: more tools", key: "shift+m", run: () => open("more") });
  useShortcut({ id: "studio-field-dimensions", label: "Field: dimensions of the selected object", key: "shift+i", run: openDimensions, enabled: () => !!primary });
  // A result from the sheet, or a new start, ends a pick that was begun in the view.
  const [round, setRound] = useState(0);
  const settle = (next: Measured | null) => { setRound(n => n + 1); setMeasurement(next); };
  const written = useCanvasNames(scene, selected, view, { measured: measurement });
  useShortcut({ id: "studio-field-plan", label: "Field: Plan view", key: "", run: () => { onViewChange("plan"); onPanelChange(null); } });
  useShortcut({ id: "studio-field-perspective", label: "Field: 3D view", key: "", run: () => { onViewChange("perspective"); onPanelChange(null); } });
  const others = primary ? scene.objects.filter(o => o.visible && o.id !== primary.id && o.kind !== "world" && o.kind !== "part") : [];
  const size = primary && `${formatLength(primary.size.width)} × ${formatLength(primary.size.depth)} × ${formatLength(primary.size.height)}`;
  // #156 board: with every sheet closed mint marks the current tool; the one
  // mint action belongs to the open sheet (Measure, Save draft).
  const current = "bg-primary/10 text-primary";
  const thumb = "h-12 min-w-0 px-1 py-1 flex-col gap-0 whitespace-normal text-xs leading-tight";
  return (
    <section aria-label="Viewport-first Studio" data-testid="studio-field-mode" className="flex min-h-0 flex-1 flex-col bg-background [@media(max-height:500px)_and_(orientation:landscape)]:flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col [@media(max-height:500px)_and_(orientation:landscape)]:min-w-[50%]">
        <header className="flex h-11 shrink-0 items-center gap-2 border-b pr-2 text-xs">
          <Button ref={exit} variant="ghost" className="h-11 shrink-0 px-3 text-xs" aria-keyshortcuts="Shift+B" onClick={onExit}><span aria-hidden>‹ </span>Back<span className="sr-only"> to Studio</span></Button>
          <h1 className="min-w-0 flex-1 truncate" title={`${scene.title} · Field`}>{scene.title} · Field</h1>
          <span className="min-w-0 truncate"><GuidedSaveState compact pending={disabled} connection={connection} refused={refused} unsaved={history.unsaved} /></span>
          {/* Undo and its shortcuts work with every sheet closed; the header row
              is as tall as its touch targets, so the canvas keeps its height. */}
          <SceneHistoryControls icons history={history} />
        </header>
        <div className="relative min-h-0 flex-1" data-testid="field-viewport">
          <Viewport scene={scene} assetUrl={assetUrl} readOnly selected={selected} onShowObject={id => onSelect(id, false)} view={view} tool={tool === "measure" ? "measure" : "select"}
            onPick={hit => onSelect(hit.objectId, false)} onDistanceMeasured={setMeasurement} measureRound={round} worldLayout="phone" maxPixelRatio={1.5}
            minimalReadouts="scale" names={written.names} caption={written.caption} planZoom="controls" noticeInset="inset-x-1 bottom-1 top-14"
            // The 3D camera carries across layouts; Plan stays north-up and keeps its own zoom.
            goTo={view === "perspective" ? goTo : undefined} onCamera={view === "perspective" ? onCamera : undefined} contextLostHint="Choose objects by name in Select, and edit sizes in Dimensions. Your selection, measurement and drafts are kept." />
          {measurement !== null && <p role="status" className="absolute left-2 right-[7.5rem] top-2 pointer-events-none bg-background/95 border px-2 py-1 text-xs" data-testid="field-measurement">{measuredBetween(scene, measurement) ? `${measuredBetween(scene, measurement)} · ` : "Scene distance "}{measuredLength(measurement.metres)}</p>}
          {measurement === null && tool === "measure" && <p className="absolute left-2 right-[7.5rem] top-2 pointer-events-none bg-background/95 border px-2 py-1 text-xs">Measure · pick two points</p>}
          {/* One canvas: Plan and 3D are one switch, not two small views. */}
          <div role="group" aria-label="Field view" className="absolute right-2 top-2 z-20 inline-flex rounded-md border bg-background/95">
            {(["plan", "perspective"] as const).map(value => (
              <Button key={value} type="button" variant={view === value ? "secondary" : "ghost"} aria-pressed={view === value} aria-keyshortcuts="V"
                className="h-11 min-w-11 px-3 text-xs" onClick={() => onViewChange(value)}>{value === "plan" ? "Plan" : "3D"}</Button>
            ))}
          </div>
          {refused && <p role="alert" className="absolute left-2 right-2 bottom-2 z-20 border bg-background px-2 py-1 text-xs">Change not saved: {refused}</p>}
        </div>
      </div>
      <div className="shrink-0 border-t bg-card [@media(max-height:500px)_and_(orientation:landscape)]:flex [@media(max-height:500px)_and_(orientation:landscape)]:w-52 [@media(max-height:500px)_and_(orientation:landscape)]:max-w-[50%] [@media(max-height:500px)_and_(orientation:landscape)]:flex-col [@media(max-height:500px)_and_(orientation:landscape)]:overflow-y-auto [@media(max-height:500px)_and_(orientation:landscape)]:border-l [@media(max-height:500px)_and_(orientation:landscape)]:border-t-0">
        <section aria-label="Field selection" aria-live="polite" className="flex min-h-11 min-w-0 items-center gap-2 px-3 text-xs [@media(max-height:500px)_and_(orientation:landscape)]:shrink-0 [@media(max-height:500px)_and_(orientation:landscape)]:flex-wrap [@media(max-height:500px)_and_(orientation:landscape)]:py-1" data-testid="field-selection">
          {/* On its side the column is narrow: the name and size take its full width, on as many lines as they need.
              It never shrinks, or the actions below would cover Dimensions at a larger text size; the column scrolls. */}
          <span className="min-w-0 flex-1 [@media(max-height:500px)_and_(orientation:landscape)]:basis-full [@media(max-height:500px)_and_(orientation:landscape)]:[&>span]:whitespace-normal [@media(max-height:500px)_and_(orientation:landscape)]:[&>span]:break-words">
            <span className="block truncate">{primary ? `${name} · selected` : name}</span>
            {size && <span className="block truncate text-[11px] text-muted-foreground">{size}{draft && " · draft note"}</span>}
          </span>
          {dress && <span className="shrink-0 text-muted-foreground">{dress}</span>}
          {primary && <ProvenanceTag value={primary.provenance} />}
          {primary && <Button ref={triggers.inspect} type="button" variant="outline" className="h-11 shrink-0 px-2 text-xs" aria-keyshortcuts="Shift+I" onClick={openDimensions}>Dimensions</Button>}
        </section>
        <nav aria-label="Field actions" className="grid grid-cols-4 gap-1 px-2 pt-1 pb-[max(.25rem,env(safe-area-inset-bottom))] [@media(max-height:500px)_and_(orientation:landscape)]:mt-auto [@media(max-height:500px)_and_(orientation:landscape)]:grid-cols-[repeat(auto-fit,minmax(min(100%,5.5rem),1fr))]">
          <Button ref={triggers.select} className={cn(thumb, tool !== "measure" && current)} variant="outline" aria-pressed={tool !== "measure"} aria-keyshortcuts="Q" onClick={() => open("select")}>Select <kbd className="text-[10px]">Q</kbd></Button>
          <Button ref={triggers.measure} className={cn(thumb, tool === "measure" && current)} variant="outline" aria-pressed={tool === "measure"} aria-keyshortcuts="M" onClick={() => open("measure")}>Measure <kbd className="text-[10px]">M</kbd></Button>
          <Button ref={triggers.note} className={thumb} variant="outline" aria-keyshortcuts="N" disabled={!primary?.visible} onClick={() => open("note")}>Note <kbd className="text-[10px]">N</kbd></Button>
          <Button ref={triggers.more} className={thumb} variant="outline" aria-keyshortcuts="Shift+M" onClick={() => open("more")}>More <kbd className="text-[10px]">⇧M</kbd></Button>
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
          <SheetHeader className="shrink-0 pr-8"><SheetTitle>Measure scene distance</SheetTitle><SheetDescription>Pick two places in the view; they snap to edges and corners. Or measure to an object by name. This is scene geometry, not a site survey.</SheetDescription></SheetHeader>
          <form className={`${sheetBody} space-y-3 pb-1`} onSubmit={e => { e.preventDefault(); settle({ kind: "points", a, b, metres: distance(a, b) }); onPanelChange(null); }}>
            <div aria-live="polite">{measurement !== null && <div className="flex flex-wrap items-center gap-2 border px-2 py-1 text-xs" data-testid="field-measure-result">
              <span className="min-w-0 flex-1"><span className="text-muted-foreground">{measuredBetween(scene, measurement) || "Scene distance"}</span> <strong className="block text-lg font-normal text-foreground">{measuredLength(measurement.metres)}</strong>
                <span className="text-muted-foreground">{measuredHow(measurement)} · kept when this sheet closes</span></span>
              {primary?.visible && <Button className="min-h-11" type="button" variant="outline" onClick={() => { onNote(primary.id, attachToNote(draft, `Measured ${measuredText(scene, measurement)}`)); open("note"); }}>Add to note</Button>}
            </div>}</div>
            {primary && <div className="space-y-2 text-xs">
              <p><span className="text-muted-foreground">{name}</span> · W {measuredLength(primary.size.width)} · D {measuredLength(primary.size.depth)} · H {measuredLength(primary.size.height)}</p>
              {others.length > 0 && <label className="block">From {name} to
                <select className="mt-1 h-11 w-full rounded-[3px] border bg-background px-2 text-base" value={measurement?.kind === "gap" && measurement.a.objectId === primary.id ? measurement.b.objectId : ""} onChange={event => { const to = others.find(o => o.id === event.target.value); if (to) settle(gapBetween(primary, to)); }}>
                  <option value="">Choose an object</option>
                  {others.map(o => <option key={o.id} value={o.id}>{objectName(o)}</option>)}
                </select>
              </label>}
            </div>}
            <Button className="min-h-11 w-full" type="button" onClick={() => { setRound(n => n + 1); onPanelChange(null); }}>{measurement ? "Keep measurement" : "Pick in viewport"}</Button>
            {measurement && <Button className="min-h-11 w-full" type="button" variant="outline" onClick={() => { settle(null); onPanelChange(null); }}>Measure again</Button>}
            <details open={!measurement}><summary className="min-h-11 cursor-pointer py-3.5 text-xs">By coordinates</summary>
            {([['Point A', a, setA], ['Point B', b, setB]] as const).map(([label, point, update]) => <fieldset key={label} className="space-y-1">
              <legend className="text-xs">{label}</legend>
              <div className="grid grid-cols-3 gap-2">{(['x', 'y', 'z'] as const).map(axis => <label key={axis} className="text-xs">{axis.toUpperCase()}<LengthInput required className="h-11 text-base" aria-label={`${label} ${axis}`} value={point[axis]} onCommit={value => update(previous => ({ ...previous, [axis]: value }))} /></label>)}</div>
            </fieldset>)}
            <Button className="mt-2 min-h-11" type="submit" variant="outline">Measure coordinates</Button></details>
          </form>
        </SheetContent>
      </Sheet>
      <Sheet open={panel === "note" && !!primary?.visible} onOpenChange={open => !open && onPanelChange(null)}>
        {/* Above a phone's keyboard there is room for the title row, with Save
            draft in it, and the field; the rest of the sheet scrolls. */}
        <SheetContent side="bottom" className={`max-h-[80dvh] [@media(max-height:499px)]:max-h-[60dvh] [@media(max-height:499px)]:gap-1 [@media(max-height:499px)]:py-1 ${sheetClass}`} onCloseAutoFocus={restore}
          onOpenAutoFocus={event => { event.preventDefault(); const field = noteField.current; if (field) { field.focus(); field.setSelectionRange(field.value.length, field.value.length); } }}>
          <SheetHeader className="shrink-0 pr-8 [@media(max-height:499px)]:min-h-11 [@media(max-height:499px)]:flex-row [@media(max-height:499px)]:items-center [@media(max-height:499px)]:gap-2 [@media(max-height:499px)]:space-y-0">
            <SheetTitle className="min-w-0 [@media(max-height:499px)]:flex-1 [@media(max-height:499px)]:truncate [@media(max-height:499px)]:text-base">Note on {name}</SheetTitle>
            <Button className="hidden h-11 shrink-0 [@media(max-height:499px)]:inline-flex" type="submit" form="field-draft-note-form">Save draft</Button>
            <SheetDescription className="[@media(max-height:499px)]:sr-only">A draft for this object. It is kept on this device as you type and is not posted until you post it to a saved-take review.</SheetDescription>
          </SheetHeader>
          <form id="field-draft-note-form" className={`${sheetBody} space-y-2 pb-1 [@media(max-height:499px)]:space-y-1`} onSubmit={e => { e.preventDefault(); onPanelChange(null); }}>
            <label className="block text-xs" htmlFor="field-draft-note">Draft note</label>
            <Textarea ref={noteField} id="field-draft-note" rows={3} className="text-base [@media(max-height:499px)]:h-16 [@media(max-height:499px)]:min-h-0" value={draft} onChange={e => primary && onNote(primary.id, e.target.value)} />
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="field-note-state">
              {draft ? <><StatusDot status="draft" decorative />Draft · not posted · kept on this device</> : <>No draft yet</>}
            </p>
            <div className="flex flex-wrap gap-2">
              {measurement !== null && primary && <Button className="min-h-11" type="button" variant="outline" onClick={() => { onNote(primary.id, attachToNote(draft, `Measured ${measuredText(scene, measurement)}`)); noteField.current?.focus(); }}>Attach {measuredLength(measurement.metres)}</Button>}
              <Button className="min-h-11 [@media(max-height:499px)]:hidden" type="submit">Save draft</Button>
              <Button className="min-h-11" type="button" variant="outline" aria-keyshortcuts="Shift+J" onClick={() => handoff(comment)}>Post to review <kbd className="ml-1 text-[10px]">⇧J</kbd></Button>
            </div>
          </form>
        </SheetContent>
      </Sheet>
      <Sheet open={panel === "dimensions" && !!primary} onOpenChange={open => !open && onPanelChange(null)}>
        <SheetContent side="bottom" className={`max-h-[75dvh] ${sheetClass}`} onCloseAutoFocus={restore}
          onOpenAutoFocus={event => { const input = sizeFields.current?.querySelector<HTMLInputElement>("input:enabled"); if (input) { event.preventDefault(); input.focus(); } }}>
          <SheetHeader className="shrink-0 pr-8"><SheetTitle>Dimensions of {name}</SheetTitle><SheetDescription>{sizeFixed ? "These sizes are fixed: the object, the structure or its CAD recipe locks them." : "Each size is saved when you leave its field."}</SheetDescription></SheetHeader>
          {primary && <div className={`${sheetBody} space-y-3 pb-1`}>
            {/* The same alert on the canvas is behind this sheet. */}
            {refused && <p role="alert" className="text-xs text-destructive">Change not saved: {refused}</p>}
            <fieldset ref={sizeFields} disabled={sizeFixed} className="grid grid-cols-3 gap-2">
              <legend className="sr-only">Size of {name}</legend>
              {([["Width", "width"], ["Depth", "depth"], ["Height", "height"]] as const).map(([label, axis]) => (
                <label key={axis} className="text-xs">{label}
                  <LengthInput className="h-11 text-base" aria-label={label} value={primary.size[axis]} min={Number.MIN_VALUE} readOnly={disabled || undefined}
                    onCommit={value => onEdit([{ type: "resize", id: primary.id, size: { ...primary.size, [axis]: value } }])} />
                </label>
              ))}
            </fieldset>
            <Button className="min-h-11" type="button" variant="outline" onClick={inspectAll}>All properties</Button>
          </div>}
        </SheetContent>
      </Sheet>
      <Sheet open={panel === "more" || panel === "inspect"} onOpenChange={open => !open && onPanelChange(null)}>
        <SheetContent ref={moreSheet} side="bottom" className={`max-h-[80dvh] ${sheetClass}`} onCloseAutoFocus={restore}
          onOpenAutoFocus={event => { if (panel === "inspect") { const input = inspectorHost.current?.querySelector<HTMLInputElement>('input:not([disabled])'); if (input) { event.preventDefault(); input.focus(); } } }}>
          <SheetHeader className="shrink-0 pr-8"><SheetTitle>More tools</SheetTitle><SheetDescription>Existing Studio tools use this scene and selection.</SheetDescription></SheetHeader>
          <div className={sheetBody}>
          <p className="text-xs text-muted-foreground">Scene revision {scene.revision}{draftCount ? ` · ${draftCount} draft ${draftCount === 1 ? "note" : "notes"} on this device` : ""}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs [&_button]:min-h-11"><SceneHistoryControls shortcuts={false} history={history} /></div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button className="min-h-11 flex-col gap-0 whitespace-normal px-2 text-xs" variant="outline" onClick={() => open("select")}>Find object <kbd>Q</kbd></Button>
            <Button className="min-h-11 flex-col gap-0 whitespace-normal px-2 text-xs" variant="outline" disabled={!primary?.visible} onClick={() => handoff(comment)}>Comment on a saved take <kbd>⇧J</kbd></Button>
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
