/**
 * Guided Studio (#5, Session 1 design pass): one large view of the same scene
 * with Plan/3D, Undo, the selection and one next action. Every expert control
 * stays in Advanced, one switch away; Scene tools lists what left this view.
 * Nothing here owns scene, selection, camera, tool, take or history state:
 * the Studio page passes them in, so a switch keeps all of them.
 */
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { blockoutSettings, type Scene, type SceneOp } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { LengthInput } from "@/components/ui/length-input";
import { StatusDot } from "@/components/ui/status-dot";
import { StatusLabel } from "@/components/ui/status-label";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { drawToOp } from "./blockout";
import { SceneHistoryControls } from "./scene-history-controls";
import { Viewport, type CameraPose, type ViewportTool } from "./viewport";
import { deferredControls, editable, guidedNextAction, nudge, type GuidedNextAction, type StudioWorkspace } from "./guided-model";

export type GuidedView = "perspective" | "plan";

interface History { pending: boolean; canUndo: boolean; canRedo: boolean; undo: () => Promise<void>; redo: () => Promise<void> }

export interface GuidedTools {
  onRehearse: () => void;
  onExport: () => void;
  onShare: () => void;
  onTakes: () => void;
  onField: () => void;
  onNewScene: () => void;
  /** Advanced Blockout with its primitive tools (focus lands on Blockout 1). */
  onDraw: () => void;
}

const directions = [
  { id: "back", label: "Move back", key: "ArrowUp", glyph: "↑" },
  { id: "left", label: "Move left", key: "ArrowLeft", glyph: "←" },
  { id: "right", label: "Move right", key: "ArrowRight", glyph: "→" },
  { id: "forward", label: "Move forward", key: "ArrowDown", glyph: "↓" },
] as const;
type Direction = (typeof directions)[number]["id"];

export function GuidedSaveState({ pending, connection, refused, compact = false }: { pending: boolean; connection: string; refused?: string; compact?: boolean }) {
  // Status is text plus a mark, never colour alone. Compact (Field's slim
  // header, #156) shows a short word; the full wording stays its title.
  const label = (full: string, short: string) => compact ? <span title={full}>{short}</span> : full;
  if (pending) return <StatusLabel role="status" intent="working" data-testid="guided-save-state"><span aria-hidden>◌</span>Saving…</StatusLabel>;
  if (refused) return <StatusLabel role="status" intent="error" data-testid="guided-save-state"><span aria-hidden>✕</span>{label("Last edit not saved · rolled back", "Not saved · rolled back")}</StatusLabel>;
  if (connection !== "live")
    return <StatusLabel role="status" intent="warning" data-testid="guided-save-state"><span aria-hidden>↻</span>{connection === "connecting" ? "Connecting…" : label("Reconnecting · checking for saved changes", "Reconnecting…")}</StatusLabel>;
  return <StatusLabel role="status" data-testid="guided-save-state"><span aria-hidden>✓</span>{label("All changes saved", "Saved")}</StatusLabel>;
}

export function WorkspaceSwitch({ value, onChange, guidedRef, advancedRef, className }: {
  value: StudioWorkspace; onChange: (value: StudioWorkspace) => void;
  guidedRef?: RefObject<HTMLButtonElement>; advancedRef?: RefObject<HTMLButtonElement>; className?: string;
}) {
  return (
    <div role="group" aria-label="Studio workspace" className={cn("inline-flex rounded-md border bg-background/90", className)}>
      {(["guided", "advanced"] as const).map((option) => (
        <Button key={option} ref={option === "guided" ? guidedRef : advancedRef} size="sm" type="button"
          variant={value === option ? "secondary" : "ghost"} aria-pressed={value === option}
          aria-keyshortcuts="Shift+G" className="capitalize" onClick={() => value !== option && onChange(option)}>
          {option === "guided" ? "Guided" : "Advanced"}
        </Button>
      ))}
    </div>
  );
}

export function GuidedStudio({
  scene, selected, tool, mobile, onSelect, setSelected, onEdit, disabled, assetUrl, history,
  connection, refusedMessage, refusedBanner, view, onViewChange, goTo, onCamera, onWorkspace, onNext,
  tools, placeKeyAvailable, guidedRef, walkAvailable,
}: {
  scene: Scene;
  selected: string[];
  tool: ViewportTool;
  mobile: boolean;
  onSelect: (id: string, extend: boolean) => void;
  setSelected: (ids: string[]) => void;
  onEdit: (ops: SceneOp[]) => void;
  disabled: boolean;
  assetUrl: (key: string) => string;
  history: History;
  connection: string;
  refusedMessage?: string;
  refusedBanner?: ReactNode;
  view: GuidedView;
  onViewChange: (view: GuidedView) => void;
  goTo?: CameraPose & { key: string };
  onCamera: (pose: CameraPose) => void;
  onWorkspace: (value: StudioWorkspace) => void;
  onNext: (action: GuidedNextAction) => void;
  tools: GuidedTools;
  /** False while another screen owns the P key (the build sheet). */
  placeKeyAvailable: boolean;
  guidedRef: RefObject<HTMLButtonElement>;
  walkAvailable: boolean;
}) {
  useDisplayUnits();
  const ids = useId();
  const object = selected.length === 1 ? scene.objects.find((o) => o.id === selected[0]) : undefined;
  const objects = scene.objects.filter(editable);
  const fixed = !object || object.locked || blockoutSettings(scene).structureLocked;
  const [panelOpen, setPanelOpen] = useState(!!object);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [placing, setPlacing] = useState(false);
  const adjustButton = useRef<HTMLButtonElement>(null),
    toolsButton = useRef<HTMLButtonElement>(null),
    toolsPanel = useRef<HTMLDivElement>(null),
    sizeFields = useRef<HTMLFieldSetElement>(null),
    placeButton = useRef<HTMLButtonElement>(null),
    focusLength = useRef(false);
  // A new selection opens its size and move panel; Close keeps the selection.
  useEffect(() => {
    setPanelOpen(!!object);
    setPlacing(false);
  }, [object?.id]);
  useEffect(() => {
    if (panelOpen && focusLength.current) {
      focusLength.current = false;
      sizeFields.current?.querySelector("input")?.focus();
    }
  }, [panelOpen]);
  useEffect(() => {
    if (toolsOpen) toolsPanel.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [toolsOpen]);
  const openPanel = useCallback(() => {
    if (!object) return;
    focusLength.current = true;
    setPanelOpen(true);
    if (panelOpen) sizeFields.current?.querySelector("input")?.focus();
  }, [object, panelOpen]);
  const closePanel = () => {
    setPanelOpen(false);
    setPlacing(false);
    requestAnimationFrame(() => (adjustButton.current ?? toolsButton.current)?.focus({ preventScroll: true }));
  };
  const closeTools = () => {
    setToolsOpen(false);
    requestAnimationFrame(() => toolsButton.current?.focus({ preventScroll: true }));
  };
  const move = (direction: Direction, large = false) => {
    if (!object || fixed || disabled) return;
    onEdit([{ type: "move", id: object.id, position: nudge(object, direction, large) }]);
  };
  const liveMove = useRef(move);
  liveMove.current = move;
  const startPlacing = useCallback(() => {
    if (!object || fixed || disabled) return;
    setPlacing((value) => !value);
    if (view !== "plan") onViewChange("plan");
  }, [object, fixed, disabled, view, onViewChange]);
  const next = guidedNextAction(scene);
  const nextRun = useRef(() => {});
  nextRun.current = () => {
    if (next.id === "place") {
      if (disabled) return;
      const op = drawToOp(scene, { kind: "platform", x0: -1, z0: -0.5, x1: 1, z1: 0.5 });
      onEdit([op]);
      if (op.type === "add") setSelected([op.object.id]);
      return;
    }
    onNext(next);
  };
  const runNext = useCallback(() => nextRun.current(), []);
  const switchView = useCallback(() => onViewChange(view === "plan" ? "perspective" : "plan"), [view, onViewChange]);
  const toggleTools = useCallback(() => setToolsOpen((open) => !open), []);
  const single = useCallback(() => !!object, [object]);
  const canPlace = useCallback(() => !!object && !fixed && !disabled, [object, fixed, disabled]);
  useShortcut({ id: "studio-guided-view", label: "Guided: switch Plan / 3D", key: "shift+x", run: switchView });
  useShortcut({ id: "studio-guided-tools", label: "Guided: open Scene tools", key: "shift+k", run: toggleTools });
  useShortcut({ id: "studio-guided-next", label: `Guided: next action · ${next.label}`, key: "shift+n", run: runNext });
  useShortcut({ id: "studio-guided-adjust", label: "Guided: adjust the selected object", key: "shift+i", run: openPanel, enabled: single });
  const nudgeLeft = useCallback(() => liveMove.current("left"), []),
    nudgeRight = useCallback(() => liveMove.current("right"), []),
    nudgeBack = useCallback(() => liveMove.current("back"), []),
    nudgeForward = useCallback(() => liveMove.current("forward"), []);
  useShortcut({ id: "studio-guided-nudge-left", label: "Guided: move the selection left 0.1 m", key: "", run: nudgeLeft, enabled: canPlace });
  useShortcut({ id: "studio-guided-nudge-right", label: "Guided: move the selection right 0.1 m", key: "", run: nudgeRight, enabled: canPlace });
  useShortcut({ id: "studio-guided-nudge-back", label: "Guided: move the selection back 0.1 m", key: "", run: nudgeBack, enabled: canPlace });
  useShortcut({ id: "studio-guided-nudge-forward", label: "Guided: move the selection forward 0.1 m", key: "", run: nudgeForward, enabled: canPlace });
  return (
    <section
      aria-label="Guided Studio"
      className="relative flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        // Esc steps back one layer: placing, then Scene tools, then the panel.
        if (event.key !== "Escape") return;
        if (placing) setPlacing(false);
        else if (toolsOpen) closeTools();
        else if (panelOpen && object) closePanel();
        else return;
        event.stopPropagation();
        event.preventDefault();
      }}
    >
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5">
        <h1 className="min-w-0 truncate font-serif text-xl leading-tight">{scene.title}</h1>
        <span className="text-[11px] text-muted-foreground">{scene.discipline} · {objects.length} {objects.length === 1 ? "object" : "objects"}</span>
        <span className="ml-auto"><GuidedSaveState pending={history.pending} connection={connection} refused={refusedMessage} /></span>
      </header>
      <div className="relative min-h-0 flex-1" data-testid="guided-scene">
        <div className="absolute inset-0">
          <Viewport
            key={view}
            scene={scene}
            view={view}
            selected={selected}
            tool={tool}
            onSelect={onSelect}
            onEdit={onEdit}
            disabled={disabled}
            assetUrl={assetUrl}
            transformLocked={blockoutSettings(scene).structureLocked}
            goTo={goTo}
            onCamera={view === "perspective" ? onCamera : undefined}
            onPlanPoint={placing && object ? (point) => {
              onEdit([{ type: "move", id: object.id, position: { x: point.x, y: object.position.y, z: point.z } }]);
              setPlacing(false);
              placeButton.current?.focus({ preventScroll: true });
            } : undefined}
            contextLostHint="Scene objects stay listed below and the size panel still edits. Your scene is safe."
            minimalReadouts
          />
        </div>
        <div role="toolbar" aria-label="Scene controls" className="absolute left-2 top-2 z-20 flex flex-wrap items-center gap-1">
          <div role="group" aria-label="View" className="inline-flex rounded-md border bg-background/90">
            {(["plan", "perspective"] as const).map((value) => (
              <Button key={value} size="sm" type="button" variant={view === value ? "secondary" : "ghost"} aria-pressed={view === value}
                aria-keyshortcuts="Shift+X" className={mobile ? "min-h-11" : undefined} onClick={() => onViewChange(value)}>
                {value === "plan" ? "Plan" : "3D"}
              </Button>
            ))}
          </div>
          {!mobile && <span className="inline-flex rounded-md border bg-background/90"><SceneHistoryControls history={history} /></span>}
          <WorkspaceSwitch value="guided" onChange={onWorkspace} guidedRef={guidedRef} className={mobile ? "[&>button]:min-h-11" : undefined} />
          {!mobile && (
            <Button ref={toolsButton} size="sm" type="button" variant="outline" className="bg-background/90" aria-expanded={toolsOpen}
              aria-controls={`${ids}-tools`} aria-keyshortcuts="Shift+K" onClick={toggleTools}>
              Scene tools
            </Button>
          )}
        </div>
        {refusedBanner && <div className="absolute left-0 right-0 top-12 z-30">{refusedBanner}</div>}
        {placing && object && (
          <p role="status" className="absolute left-1/2 top-14 z-20 -translate-x-1/2 rounded-md border bg-background/95 px-3 py-1.5 text-xs">
            Placing {object.name} · click the plan where it goes · Esc cancels
          </p>
        )}
        {toolsOpen && (
          <div ref={toolsPanel} id={`${ids}-tools`} role="region" aria-label="Scene tools"
            className={cn("absolute z-30 space-y-3 overflow-y-auto rounded-md border bg-background p-3 text-xs shadow-lg",
              mobile ? "inset-x-0 bottom-0 max-h-[70%]" : "left-2 top-12 max-h-[calc(100%-4rem)] w-80")}>
            <div className="flex items-center justify-between">
              <h2 className="font-serif text-lg">Scene tools</h2>
              <Button size="sm" variant="ghost" type="button" className={mobile ? "min-h-11" : undefined} onClick={closeTools}>Close</Button>
            </div>
            <section aria-labelledby={`${ids}-now`} className="space-y-1">
              <h3 id={`${ids}-now`} className="uppercase tracking-wider text-muted-foreground">Actions</h3>
              <div className={cn("grid grid-cols-2 gap-1 [&>button]:justify-start", mobile && "[&>button]:min-h-11")}>
                <Button size="sm" variant="ghost" type="button" disabled={!walkAvailable} aria-describedby={`${ids}-walk`} onClick={() => onNext({ id: "walk", label: "Walk", reason: "" })}>Walk</Button>
                <Button size="sm" variant="ghost" type="button" aria-describedby={`${ids}-rehearse`} onClick={tools.onRehearse}>Rehearse</Button>
                <Button size="sm" variant="ghost" type="button" disabled aria-describedby={`${ids}-render`}>Render</Button>
                <Button size="sm" variant="ghost" type="button" onClick={tools.onExport}>Export <kbd className="ml-auto text-[10px]">⌘⇧E</kbd></Button>
                <Button size="sm" variant="ghost" type="button" onClick={tools.onShare}>Share</Button>
                <Button size="sm" variant="ghost" type="button" onClick={tools.onTakes}>Takes <kbd className="ml-auto text-[10px]">T</kbd></Button>
                <Button size="sm" variant="ghost" type="button" onClick={tools.onField}>Field mode <kbd className="ml-auto text-[10px]">⇧B</kbd></Button>
                <Button size="sm" variant="ghost" type="button" onClick={tools.onNewScene}>New scene <kbd className="ml-auto text-[10px]">N</kbd></Button>
                <Button size="sm" variant="ghost" type="button" className="col-span-2" onClick={tools.onDraw}>Draw primitives · Advanced Blockout</Button>
              </div>
              <p id={`${ids}-walk`} className="text-muted-foreground">Walk opens Game's Blockout walk controls in Advanced. It is unavailable in other disciplines or while already walking; Esc exits.</p>
              <p id={`${ids}-rehearse`} className="text-muted-foreground">Rehearse opens the score dock in Advanced. Opening it saves nothing and starts no job.</p>
              <p id={`${ids}-render`} className="text-muted-foreground">Render needs an admitted render recipe and an approved quote. No render submission is connected here.</p>
            </section>
            <section aria-labelledby={`${ids}-left`} className="space-y-1">
              <h3 id={`${ids}-left`} className="uppercase tracking-wider text-muted-foreground">Left the default view</h3>
              <ul className="space-y-0.5">
                {deferredControls.map((control) => (
                  <li key={control.name} className="flex justify-between gap-2"><span>{control.name}</span><span className="text-muted-foreground">{control.where}</span></li>
                ))}
              </ul>
              <Button size="sm" variant="outline" type="button" className={mobile ? "min-h-11" : undefined} onClick={() => onWorkspace("advanced")}>Open Advanced · same selection</Button>
            </section>
            <p className="text-muted-foreground">Esc closes and returns focus to Scene tools.</p>
          </div>
        )}
        {panelOpen && object && (
          <aside
            aria-label={`${object.name} size and position`}
            className={cn("absolute z-20 space-y-3 overflow-y-auto border bg-background/95 p-3 text-xs shadow-lg",
              mobile ? "inset-x-0 bottom-0 max-h-[60%] rounded-t-md" : "right-2 top-2 max-h-[calc(100%-4.5rem)] w-72 rounded-md")}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="truncate font-serif text-xl leading-tight">{object.name}</h2>
                <p className="flex items-center gap-1.5 text-muted-foreground">
                  <StatusDot status={object.status} decorative />
                  <span className="capitalize">{object.status}</span> · at {formatLength(object.position.x)}, {formatLength(object.position.z)}
                </p>
              </div>
              <Button size="sm" variant="ghost" type="button" className={mobile ? "min-h-11" : undefined} onClick={closePanel}>Close</Button>
            </div>
            <ProvenanceTag value={object.provenance} />
            <fieldset ref={sizeFields} disabled={fixed || disabled} className="grid grid-cols-3 gap-2">
              <legend className="mb-1">Size{fixed ? " · locked" : ""}</legend>
              {([["Length", "width"], ["Depth", "depth"], ["Height", "height"]] as const).map(([name, axis]) => (
                <label key={axis} className="space-y-1">
                  <span>{name}</span>
                  <LengthInput aria-label={name} value={object.size[axis]} min={Number.MIN_VALUE}
                    className={mobile ? "min-h-11" : undefined}
                    onCommit={(value) => onEdit([{ type: "resize", id: object.id, size: { ...object.size, [axis]: value } }])} />
                </label>
              ))}
            </fieldset>
            <div role="group" aria-label={`Move ${object.name}, step 0.1 m`} className="space-y-1"
              onKeyDown={(event: KeyboardEvent) => {
                const direction = directions.find((d) => d.key === event.key);
                if (!direction) return;
                event.preventDefault();
                event.stopPropagation();
                move(direction.id, event.shiftKey);
              }}>
              <p>Move · step {formatLength(0.1)}</p>
              <div className="flex flex-wrap gap-1">
                {directions.map((direction) => (
                  <Button key={direction.id} size="sm" variant="outline" type="button" aria-label={`${direction.label} ${formatLength(0.1)}`}
                    // Saving keeps focus here (aria-disabled), so arrow keys continue after it.
                    disabled={fixed} aria-disabled={disabled || undefined} className={mobile ? "min-h-11 min-w-11" : undefined} onClick={(event) => move(direction.id, event.shiftKey)}>
                    {direction.glyph}
                  </Button>
                ))}
                <Button ref={placeButton} size="sm" variant={placing ? "secondary" : "outline"} type="button" aria-pressed={placing}
                  aria-keyshortcuts={placeKeyAvailable ? "P" : undefined} disabled={fixed} aria-disabled={disabled || undefined} className={mobile ? "min-h-11" : undefined}
                  onClick={startPlacing}>
                  Place{placeKeyAvailable && <kbd className="ml-1 text-[10px]">P</kbd>}
                </Button>
              </div>
              <p className="text-muted-foreground">
                {mobile ? "Place, then tap the plan. No drag needed." : "Arrow keys nudge · Shift for 1.0 m · Place, then click the plan, no drag."}
              </p>
            </div>
            <Button size="sm" variant="ghost" type="button" className={cn("px-0", mobile && "min-h-11")} onClick={() => onWorkspace("advanced")}>
              Rotation, material and history · Advanced
            </Button>
          </aside>
        )}
        {placeKeyAvailable && <PlaceShortcut run={startPlacing} enabled={canPlace} />}
        <div className={cn("absolute bottom-2 left-2 z-20 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-2 rounded-md border bg-background/90 px-2 py-1 text-xs",
          mobile && panelOpen && object && "hidden")} data-testid="guided-selection-bar">
          <p role="status" className="flex items-center gap-1.5">
            {object ? (<>
              <span className="text-muted-foreground">Selected</span>{" "}
              <span className="text-primary">{object.name}</span>{" "}
              <StatusDot status={object.status} decorative /><span className="capitalize">{object.status}</span>
            </>) : selected.length > 1 ? `${selected.length} selected · adjust them together in Advanced`
              : objects.length ? "Nothing selected · click an object or pick it by name" : "Empty scene · place a platform to start"}
          </p>
          {object && !panelOpen && !mobile && (
            <Button ref={adjustButton} size="sm" variant="outline" type="button" aria-keyshortcuts="Shift+I" onClick={openPanel}>Adjust</Button>
          )}
          {objects.length > 0 && <ObjectPicker objects={objects} selected={selected} onSelect={(id) => setSelected([id])} mobile={mobile} />}
          {!mobile && (
            <span className="flex items-center gap-2">
              <span className="text-muted-foreground">Next</span>
              <Button size="sm" type="button" aria-keyshortcuts="Shift+N" title={next.reason} onClick={runNext}>{next.label}</Button>
            </span>
          )}
        </div>
      </div>
      {mobile && (
        <nav aria-label="Guided actions" className="grid shrink-0 grid-cols-4 gap-1 border-t p-1 [&_button]:min-h-11 [&_button]:w-full">
          <Button ref={adjustButton} size="sm" variant="outline" type="button" disabled={!object} onClick={openPanel}>Adjust</Button>
          <span className="flex [&>span]:flex [&>span]:w-full"><SceneHistoryControls history={history} /></span>
          <Button ref={toolsButton} size="sm" variant="outline" type="button" aria-expanded={toolsOpen} aria-controls={`${ids}-tools`} onClick={toggleTools}>Scene tools</Button>
          <Button size="sm" type="button" title={next.reason} onClick={runNext} className="whitespace-normal">{next.label}</Button>
        </nav>
      )}
    </section>
  );
}

function PlaceShortcut({ run, enabled }: { run: () => void; enabled: () => boolean }) {
  useShortcut({ id: "studio-guided-place", label: "Guided: place the selected object, then click the plan", key: "p", run, enabled });
  return null;
}

/** Scene objects by name: one Tab stop, arrow keys move, Enter selects. */
function ObjectPicker({ objects, selected, onSelect, mobile }: {
  objects: Scene["objects"]; selected: string[]; onSelect: (id: string) => void; mobile: boolean;
}) {
  const [focus, setFocus] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const current = Math.min(focus, objects.length - 1);
  useEffect(() => {
    const index = objects.findIndex((o) => selected.includes(o.id));
    if (index >= 0) setFocus(index);
  }, [selected.join(","), objects.length]);
  const go = (index: number) => {
    const next = (index + objects.length) % objects.length;
    setFocus(next);
    buttons.current[next]?.focus();
  };
  return (
    <div role="toolbar" aria-label="Scene objects" className={cn("flex max-w-full gap-1 overflow-x-auto", mobile ? "w-full" : "max-w-[36rem]")}
      onKeyDown={(event) => {
        const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
        if (event.key === "Home") go(0);
        else if (event.key === "End") go(objects.length - 1);
        else if (delta) go(current + delta);
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}>
      {objects.map((object, index) => (
        <Button key={object.id} ref={(element) => { buttons.current[index] = element; }} size="sm" type="button"
          variant="ghost" tabIndex={index === current ? 0 : -1} aria-pressed={selected.includes(object.id)}
          className={cn("shrink-0", mobile && "min-h-11", selected.includes(object.id) && "border-primary text-primary")}
          onClick={() => { setFocus(index); onSelect(object.id); }}>
          {object.name}
        </Button>
      ))}
    </div>
  );
}
