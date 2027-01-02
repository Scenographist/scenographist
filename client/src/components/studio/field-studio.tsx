import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { blockoutSettings, distance, type Scene, type SceneOp } from "@shared/scene";
import { CAD_KIND } from "@shared/native-cad/saved";
import type { GenerationJob } from "@shared/dress";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { Textarea } from "@/components/ui/textarea";
import { LengthInput } from "@/components/ui/length-input";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { FieldSheet, leaveField, sheetBody } from "./field-sheet";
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
import { resizeOps } from "@shared/resize";
import { SceneHistoryControls } from "./scene-history-controls";
import { objectsByRoom, roomLine } from "./object-list-model";
import { attachToNote, COMMENT_LIMIT, type FieldNotes } from "./field-notes";
import { gapBetween, measuredBetween, measuredHow, measuredLength, measuredText, objectName, type Measured, type Point } from "./measure-model";

export type FieldView = "perspective" | "plan";
type History = { pending: boolean; canUndo: boolean; canRedo: boolean; undo: () => Promise<void>; redo: () => Promise<void>; unsaved?: string | null; undoNote?: string; redoNote?: string };

export type FieldPanel = "select" | "measure" | "note" | "more" | "inspect" | "dimensions" | null;
const origin: Point = { x: 0, y: 0, z: 0 };

/**
 * Field mode (#156): one full-width canvas with a Plan/3D switch, a slim Back
 * and saved header, the selection strip and thumb actions Select, Measure,
 * Note and More. Every secondary tool is in one temporary bottom sheet. The
 * view, measurement, drafts, selection, camera and dock live on the Studio
 * page, so rotating, closing a sheet or going Back keeps them.
 */
export function FieldStudio({ scene, selected, tool, panel, onPanelChange, onSelect, onEdit, onTool, onComment, onPost, onExit, onTakes, onShare, onExport, inspector, jobs, disabled, assetUrl, history, connection, refused, savedAt, take,
  view, onViewChange, measurement, onMeasurement, notes, onNote, goTo, onCamera }: {
  scene: Scene; selected: string[]; tool: ViewportTool; panel: FieldPanel;
  onPanelChange: (panel: FieldPanel) => void;
  onSelect: (id: string, extend: boolean) => void; onEdit: (ops: SceneOp[]) => void;
  onTool: (tool: ViewportTool) => void; onComment: (id: string) => void;
  /** #1091: posts the note as the account on the latest saved take; says what happened, or throws why not. */
  onPost: (objectId: string, text: string) => Promise<string>;
  onExit: () => void; onTakes: () => void; onShare: () => void; onExport: () => void;
  inspector: ReactNode; jobs: GenerationJob[]; disabled: boolean; assetUrl: (key: string) => string;
  history: History; connection: string; refused?: string;
  savedAt?: string; take?: number;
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
  const dress = primary && { generating: "generating", failed: "generation failed", unknown: "result not known", candidates: "candidates ready" }[objectDressState(primary, jobs).kind as string];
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
  const shut = () => onPanelChange(null);
  const [posting, setPosting] = useState(false);
  const [posted, setPosted] = useState<{ objectId: string; text: string; failed: boolean } | null>(null);
  const draftNow = useRef(notes);
  draftNow.current = notes;
  const postNote = async () => {
    const objectId = primary?.id, text = draft.trim();
    if (!objectId || !text || posting) return;
    setPosting(true); setPosted(null);
    try {
      const said = await onPost(objectId, text);
      if (draftNow.current[objectId]?.trim() === text) onNote(objectId, "");
      setPosted({ objectId, text: said, failed: false });
    } catch (e) { setPosted({ objectId, text: `Not confirmed. Your note is kept. ${e instanceof Error ? e.message : ""}`.trim(), failed: true }); }
    finally { setPosting(false); }
  };
  // The object went (undone, deleted or hidden by someone): its sheet goes too.
  const gone = (panel === "note" && !primary?.visible) || (panel === "dimensions" && !primary);
  useLayoutEffect(() => { if (gone) onPanelChange(null); }, [gone]);
  // Another object picked with a sheet open is said: the strip that says it is out of sight.
  const openedOn = useRef(primary?.id);
  if (!panel) openedOn.current = primary?.id;
  // A thumb action closes the sheet it opened. Some screen readers press a
  // control without moving the focus: a typed size is saved first.
  const toggle = (next: "select" | "measure" | "note" | "more") => { leaveField(); if (panel === next || (next === "more" && panel === "inspect")) shut(); else open(next); };
  // A tap on the scene leaves a size half typed in an open sheet: save it to
  // the object it was typed for before the selection moves.
  const pick = (id: string) => { leaveField(); onSelect(id, false); };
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
    // Another sheet took this one's place, and has the focus.
    if (panelNow.current) return;
    // Dimensions opens the inspector; I opens it from More when nothing is selected.
    const opener = triggers[lastPanel.current].current;
    (opener && !opener.disabled ? opener : triggers.more.current)?.focus({ preventScroll: true });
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
  const room = useMemo(() => (primary ? roomLine(objectsByRoom(scene, [primary])?.groups[0]) : ""), [scene.settings, primary]);
  const size = primary && `${formatLength(primary.size.width)} × ${formatLength(primary.size.depth)} × ${formatLength(primary.size.height)}`;
  // #156 board: with every sheet closed mint marks the current tool; the one
  // mint action belongs to the open sheet (Measure, Save draft).
  const current = "bg-primary/10 text-primary";
  const thumb = "h-[48px] large-text:h-auto large-text:min-h-[48px] min-w-0 px-1 py-1 flex-col gap-0 whitespace-normal text-xs leading-tight";
  return (
    <section aria-label="Viewport-first Studio" data-testid="studio-field-mode" className={cn("relative flex min-h-0 flex-1 flex-col bg-background [@media(max-height:500px)_and_(orientation:landscape)]:flex-row", panel && "overflow-y-auto")}>
      <p className="sr-only" aria-live="polite">{panel && primary && primary.id !== openedOn.current ? `${name} · selected` : ""}</p>
      <div className={cn("flex min-w-0 flex-1 flex-col [@media(max-height:500px)_and_(orientation:landscape)]:min-h-0", panel ? "min-h-[calc(2.75rem+100px)]" : "min-h-0 [@media(max-height:500px)_and_(orientation:landscape)]:min-w-[50%]")}>
        <header className="flex h-11 shrink-0 items-center gap-2 border-b pr-2 text-xs large-text:max-md:h-auto large-text:max-md:flex-wrap large-text:max-md:gap-y-0">
          <Button ref={exit} variant="ghost" className="h-11 shrink-0 px-3 text-xs" aria-keyshortcuts="Shift+B" onClick={onExit}><span aria-hidden>‹ </span>Back<span className="sr-only"> to Studio</span></Button>
          <h1 className="min-w-0 flex-1 truncate large-text:max-md:order-last large-text:max-md:basis-full large-text:max-md:px-3 large-text:max-md:pb-1" title={`${scene.title} · Field`}>{scene.title} · Field</h1>
          <span className="min-w-0 truncate large-text:max-md:mr-auto"><GuidedSaveState compact savedAt={savedAt} take={take} pending={disabled} connection={connection} refused={refused} unsaved={history.unsaved} /></span>
          {/* Undo and its shortcuts work with every sheet closed; the header row
              is as tall as its touch targets, so the canvas keeps its height. */}
          <SceneHistoryControls icons history={history} />
        </header>
        <div className="relative min-h-0 flex-1 overflow-hidden" data-testid="field-viewport">
          <Viewport scene={scene} assetUrl={assetUrl} readOnly selected={selected} onShowObject={id => onSelect(id, false)} view={view} tool={tool === "measure" ? "measure" : "select"}
            onPick={hit => pick(hit.objectId)} onDistanceMeasured={setMeasurement} measureRound={round} worldLayout="phone" maxPixelRatio={1.5}
            minimalReadouts="scale" names={written.names} caption={written.caption} planZoom="controls" noticeInset="inset-x-1 bottom-1 top-14"
            // The 3D camera carries across layouts; Plan stays north-up and keeps its own zoom.
            goTo={view === "perspective" ? goTo : undefined} onCamera={view === "perspective" ? onCamera : undefined} contextLostHint="Choose objects by name in Select, and edit sizes in Dimensions. Your selection, measurement and drafts are kept." />
          {measurement !== null && <p role={panel === "measure" ? undefined : "status"} className="absolute left-2 right-[7.5rem] top-2 pointer-events-none bg-background/95 border px-2 py-1 text-xs" data-testid="field-measurement">{measuredBetween(scene, measurement) ? `${measuredBetween(scene, measurement)} · ` : "Scene distance "}{measuredLength(measurement.metres)}</p>}
          {measurement === null && tool === "measure" && <p className="absolute left-2 right-[7.5rem] top-2 pointer-events-none bg-background/95 border px-2 py-1 text-xs">Measure · pick two points</p>}
          {/* One canvas: Plan and 3D are one switch, not two small views. */}
          <div role="group" aria-label="Field view" className="absolute right-2 top-2 z-20 inline-flex rounded-md border bg-background/95">
            {(["plan", "perspective"] as const).map(value => (
              <Button key={value} type="button" variant={view === value ? "secondary" : "ghost"} aria-pressed={view === value} aria-keyshortcuts="V"
                className="h-11 min-w-11 px-3 text-xs" onClick={() => { leaveField(); onViewChange(value); }}>{value === "plan" ? "Plan" : "3D"}</Button>
            ))}
          </div>
          {refused && panel !== "dimensions" && <p role="alert" className="absolute left-2 right-2 bottom-2 z-20 border bg-background px-2 py-1 text-xs">Change not saved: {refused}</p>}
        </div>
      </div>
      <FieldSheet open={panel === "select"} onClose={shut} onCloseAutoFocus={restore} title="Choose an object" description="The same selection as picking it in the scene.">
          <div className={sheetBody}>
            <Outliner scene={scene} selected={selected} onSelect={(id, extend) => { onSelect(id, extend); if (!extend) onPanelChange(null); }} onEdit={onEdit} disabled={disabled} mode="Dress" jobs={jobs} />
          </div>
      </FieldSheet>
      <FieldSheet open={panel === "measure"} onClose={shut} onCloseAutoFocus={restore} title="Measure scene distance" description="Pick two places in the scene; they snap to edges and corners. Not a site survey.">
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
            <div className="flex gap-2"><Button className="min-h-11 flex-1" type="button" onClick={shut}>{measurement ? "Keep measurement" : "Pick in viewport"}</Button>
            {measurement && <Button className="min-h-11" type="button" variant="outline" onClick={() => { settle(null); shut(); }}>Measure again</Button>}</div>
            <details open={!measurement}><summary className="min-h-11 cursor-pointer py-3.5 text-xs">By coordinates</summary>
            {([['Point A', a, setA], ['Point B', b, setB]] as const).map(([label, point, update]) => <fieldset key={label} className="space-y-1">
              <legend className="text-xs">{label}</legend>
              <div className="grid grid-cols-3 gap-2">{(['x', 'y', 'z'] as const).map(axis => <label key={axis} className="text-xs">{axis.toUpperCase()}<LengthInput required className="h-11 text-base" aria-label={`${label} ${axis}`} value={point[axis]} onCommit={value => update(previous => ({ ...previous, [axis]: value }))} /></label>)}</div>
            </fieldset>)}
            <Button className="mt-2 min-h-11" type="submit" variant="outline">Measure coordinates</Button></details>
          </form>
      </FieldSheet>
      {/* Where the sheet is short, Save draft is beside the title and the rest scrolls. */}
      <FieldSheet open={panel === "note" && !!primary?.visible} onClose={shut} onCloseAutoFocus={restore}
        onOpenAutoFocus={event => { event.preventDefault(); const field = noteField.current; if (field) { field.focus(); field.setSelectionRange(field.value.length, field.value.length); } }}
        title={<>Note on {name}</>} description="Kept on this device as you type. It is posted only when you choose to."
        action={<Button className="hidden h-11 shrink-0 [@media(max-height:640px)]:inline-flex" type="submit" form="field-draft-note-form">Save draft</Button>}>
          <form id="field-draft-note-form" className={`${sheetBody} space-y-2 pb-1 [@media(max-height:499px)]:space-y-1`} onSubmit={e => { e.preventDefault(); onPanelChange(null); }}>
            <label className="block text-xs [@media(max-height:499px)]:sr-only" htmlFor="field-draft-note">Draft note</label>
            <Textarea ref={noteField} id="field-draft-note" rows={3} className="text-base [@media(max-height:499px)]:h-16 [@media(max-height:499px)]:min-h-0" value={draft} onChange={e => primary && onNote(primary.id, e.target.value)} />
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="field-note-state">
              {draft ? <><StatusDot status="draft" decorative />Draft · not posted · kept on this device{draft.trim().length > COMMENT_LIMIT && ` · too long to post: ${draft.trim().length.toLocaleString("en")} of ${COMMENT_LIMIT.toLocaleString("en")} characters`}</> : <>No draft yet</>}
            </p>
            {posted && posted.objectId === primary?.id && <p role={posted.failed ? "alert" : "status"} className={`text-xs ${posted.failed ? "text-destructive" : ""}`}>{posted.text}</p>}
            <div className="flex flex-wrap gap-2">
              {measurement !== null && primary && <Button className="min-h-11" type="button" variant="outline" onClick={() => { onNote(primary.id, attachToNote(draft, `Measured ${measuredText(scene, measurement)}`)); noteField.current?.focus(); }}>Attach {measuredLength(measurement.metres)}</Button>}
              <Button className="min-h-11 [@media(max-height:640px)]:hidden" type="submit">Save draft</Button>
              <Button className="min-h-11" type="button" variant="outline" disabled={!draft.trim() || draft.trim().length > COMMENT_LIMIT} aria-disabled={posting || undefined} onClick={() => void postNote()}>{posting ? "Posting…" : "Post for me only"}</Button>
              <Button className="min-h-11" type="button" variant="outline" aria-keyshortcuts="Shift+J" onClick={() => handoff(comment)}>Post to review <kbd className="ml-1 text-[10px]">⇧J</kbd></Button>
            </div>
          </form>
      </FieldSheet>
      <FieldSheet open={panel === "dimensions" && !!primary} onClose={shut} onCloseAutoFocus={restore}
          onOpenAutoFocus={event => { const input = sizeFields.current?.querySelector<HTMLInputElement>("input:enabled"); if (input) { event.preventDefault(); input.focus(); } }}
          title={<>Dimensions of {name}</>} description={sizeFixed ? "These sizes are fixed: the object, the structure or its CAD recipe locks them." : "Each size is saved when you leave its field."}>
          {primary && <div className={`${sheetBody} space-y-3 pb-1`}>
            {/* Said here, beside the size, in place of on the canvas. */}
            {refused && <p role="alert" className="text-xs text-destructive">Change not saved: {refused}</p>}
            <fieldset key={primary.id} ref={sizeFields} disabled={sizeFixed} className="grid grid-cols-3 gap-2">
              <legend className="sr-only">Size of {name}</legend>
              {([["Width", "width"], ["Depth", "depth"], ["Height", "height"]] as const).map(([label, axis]) => (
                <label key={axis} className="text-xs">{label}
                  <LengthInput className="h-11 text-base" aria-label={label} value={primary.size[axis]} positive readOnly={disabled || undefined}
                    onCommit={value => onEdit(resizeOps(primary, axis, value))} />
                </label>
              ))}
            </fieldset>
            <Button className="min-h-11" type="button" variant="outline" onClick={inspectAll}>All properties</Button>
          </div>}
      </FieldSheet>
      <FieldSheet open={panel === "more" || panel === "inspect"} onClose={shut} contentRef={moreSheet} onCloseAutoFocus={restore}
          onOpenAutoFocus={event => { if (panel === "inspect") { const input = inspectorHost.current?.querySelector<HTMLInputElement>('input:not([disabled])'); if (input) { event.preventDefault(); input.focus(); } } }}
          title="More tools" description="Existing Studio tools use this scene and selection.">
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
          <div key={primary?.id} ref={inspectorHost} className="mt-3 border-t">{inspector}</div>
          </div>
      </FieldSheet>
      <div className={cn("shrink-0 border-t bg-card [@media(max-height:500px)_and_(orientation:landscape)]:flex [@media(max-height:500px)_and_(orientation:landscape)]:w-52 [@media(max-height:500px)_and_(orientation:landscape)]:max-w-[50%] [@media(max-height:500px)_and_(orientation:landscape)]:flex-col [@media(max-height:500px)_and_(orientation:landscape)]:overflow-y-auto [@media(max-height:500px)_and_(orientation:landscape)]:border-l [@media(max-height:500px)_and_(orientation:landscape)]:border-t-0", panel && "[@media(max-height:500px)_and_(orientation:landscape)]:max-w-[30%]")}>
        <section aria-label="Field selection" aria-live="polite" className={cn("flex min-h-11 min-w-0 items-center gap-2 px-3 text-xs [@media(max-height:500px)_and_(orientation:landscape)]:shrink-0 [@media(max-height:500px)_and_(orientation:landscape)]:flex-wrap [@media(max-height:500px)_and_(orientation:landscape)]:py-1", panel && "[@media(orientation:portrait)]:hidden")} data-testid="field-selection">
          {/* On its side the column is narrow: the name and size take its full width, on as many lines as they need.
              It never shrinks, or the actions below would cover Dimensions at a larger text size; the column scrolls. */}
          <span className="min-w-0 flex-1 [@media(max-height:500px)_and_(orientation:landscape)]:basis-full [@media(max-height:500px)_and_(orientation:landscape)]:[&>span]:whitespace-normal [@media(max-height:500px)_and_(orientation:landscape)]:[&>span]:break-words">
            <span className="block truncate">{primary ? `${name} · selected` : name}</span>
            {size && <span className="block truncate text-[11px] text-muted-foreground">{size}{draft && " · draft note"}</span>}
            {room && <span className="block truncate text-[11px] text-muted-foreground" title={room}>{room}</span>}
          </span>
          {dress && <span className="shrink-0 text-muted-foreground">{dress}</span>}
          {primary && <ProvenanceTag value={primary.provenance} />}
          {primary && <Button ref={triggers.inspect} type="button" variant="outline" className="h-11 shrink-0 px-2 text-xs" aria-keyshortcuts="Shift+I" aria-expanded={panel === "dimensions" || undefined} onClick={() => { leaveField(); if (panel === "dimensions" || panel === "inspect") shut(); else openDimensions(); }}>Dimensions</Button>}
        </section>
        <nav aria-label="Field actions" className="grid grid-cols-4 large-text:max-md:grid-cols-2 gap-1 px-2 pt-1 pb-[max(.25rem,env(safe-area-inset-bottom))] [@media(max-height:500px)_and_(orientation:landscape)]:mt-auto [@media(max-height:500px)_and_(orientation:landscape)]:grid-cols-[repeat(auto-fit,minmax(min(100%,5.5rem),1fr))]">
          <Button ref={triggers.select} className={cn(thumb, tool !== "measure" && current)} variant="outline" aria-pressed={tool !== "measure"} aria-keyshortcuts="Q" aria-expanded={panel === "select" || undefined} onClick={() => toggle("select")}>Select <kbd className="text-[10px]">Q</kbd></Button>
          <Button ref={triggers.measure} className={cn(thumb, tool === "measure" && current)} variant="outline" aria-pressed={tool === "measure"} aria-keyshortcuts="M" aria-expanded={panel === "measure" || undefined} onClick={() => toggle("measure")}>Measure <kbd className="text-[10px]">M</kbd></Button>
          <Button ref={triggers.note} className={thumb} variant="outline" aria-keyshortcuts="N" disabled={!primary?.visible} aria-expanded={panel === "note" || undefined} onClick={() => toggle("note")}>Note <kbd className="text-[10px]">N</kbd></Button>
          <Button ref={triggers.more} className={thumb} variant="outline" aria-keyshortcuts="Shift+M" aria-expanded={panel === "more" || panel === "inspect" || undefined} onClick={() => toggle("more")}>More <kbd className="text-[10px]">⇧M</kbd></Button>
        </nav>
      </div>
    </section>
  );
}
