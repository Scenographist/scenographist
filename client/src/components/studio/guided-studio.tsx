/**
 * Guided Studio (#5, Session 1 design pass): one large view of the same scene
 * with Plan/3D, Undo, the selection and one next action. Every expert control
 * stays in Advanced, one switch away; Scene tools lists what left this view.
 * Nothing here owns scene, selection, camera, tool, take or history state:
 * the Studio page passes them in, so a switch keeps all of them.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type MutableRefObject, type RefObject } from "react";
import { blockoutSettings, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { LengthInput } from "@/components/ui/length-input";
import { StatusDot } from "@/components/ui/status-dot";
import { StatusLabel } from "@/components/ui/status-label";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { useMedia } from "@/hooks/use-media";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { lengthInput } from "@shared/units";
import { useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useLargeText } from "@/hooks/use-large-text";
import { drawToOp } from "./blockout";
import { savedDetail, useToday } from "./saved-time";
import { GrabHandle, useSwipeDown } from "./swipe-down";
import { SceneHistoryControls } from "./scene-history-controls";
import { SceneWalk } from "./scene-walk";
import { measuredText, type Measured } from "./measure-model";
import { useCanvasNames } from "./canvas-names";
import { FirstStepsStrip, type FirstStepsState } from "./first-steps";
import { cueCaptions, objectsByRoom, roomLine } from "./object-list-model";
import { GuidedPath } from "./guided-path";
import { contentKey, hasRoute, readPath, writePath, type PathStep } from "./guided-path-model";
import { hasNativeGeometry } from "./native-starters";
import { nothingFocused } from "@/lib/return-focus";
import { Viewport, type CameraPose, type ViewportExtras, type ViewportTool } from "./viewport";
import { deferredControls, editable, guidedNextAction, nudge, type GuidedNextAction, type StudioWorkspace } from "./guided-model";
import { resizeOps } from "@shared/resize";
import { GuidedName } from "./guided-name";
import { GuidedObjectList, InSlot, type ObjectListHandle } from "./guided-object-list";

export type GuidedView = "perspective" | "plan";

interface History { refused?: unknown; conflict?: unknown; pending: boolean; canUndo: boolean; canRedo: boolean; undo: () => Promise<void>; redo: () => Promise<void>; unsaved?: string | null; undoNote?: string; redoNote?: string }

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

const NOTHING: string[] = [];
const pathStorage = () => { try { return window.localStorage; } catch { return undefined; } };
/** Scenes walked since the page was opened: the handoff is their next action, also after a visit to Advanced or Field. */
export const walkedScenes = new Set<string>();

export function GuidedSaveState({ pending, connection, refused, unsaved, savedAt, take, compact = false, inline = false }: { pending: boolean; connection: string; refused?: string; unsaved?: string | null; savedAt?: string; take?: number; compact?: boolean; inline?: boolean }) {
  useToday();
  // Status is text plus a mark, never colour alone. Compact (Field's slim
  // header, #156) shows a short word; the full wording stays its title.
  // Inline (Guided's phone header, #5) is the same short word without a box,
  // with the full wording for screen readers.
  // The status bar says why a change is not saved, and what to do about it.
  const kept = "Your last changes are kept on this page and are not saved yet";
  const [intent, mark, full, short, title]: ["warning" | "working" | "error" | undefined, string, string, string, string?] =
    unsaved ? ["warning", "!", inline ? kept : "Not saved yet", "Not saved yet", kept]
      : pending ? ["working", "◌", "Saving…", "Saving…"]
        : refused ? ["error", "✕", "Last edit not saved · rolled back", inline ? "Not saved" : "Not saved · rolled back"]
          : connection === "connecting" ? ["warning", "↻", "Connecting…", "Connecting…"]
            : connection !== "live" ? ["warning", "↻", "Reconnecting · checking for saved changes", "Reconnecting…"]
              : [undefined, "✓", "All changes saved", "Saved"];
  // When, and from which take, only once it is all saved. Not part of what is announced:
  // it also changes when nobody here did anything.
  const detail = intent ? { full: "", brief: "" } : savedDetail(savedAt, take), said = title ?? [full, detail.full].filter(Boolean).join(" ");
  // The scene's name and the selection need a phone's width more than the time does.
  const when = detail.brief && <span aria-hidden={inline || undefined} className={inline ? "max-[379px]:hidden" : "max-[479px]:hidden"}>{" "}{detail.brief}</span>;
  return (
    <StatusLabel className={inline ? "relative shrink-0 border-0 bg-transparent p-0" : undefined} intent={intent} data-testid="guided-save-state">
      <span aria-hidden>{mark}</span>
      <span title={inline || compact || title ? said : undefined}>
        <span role="status">
          {inline ? <><span aria-hidden>{short}</span>{" "}<span className="sr-only">{full}</span></> : compact ? short : full}
        </span>
        {inline || compact ? <>{when}{inline && detail.full && <span className="sr-only">{" "}{detail.full}</span>}</> : detail.full && ` ${detail.full}`}
      </span>
    </StatusLabel>
  );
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
  connection, refusedMessage, refusedBanner, restored, view, onViewChange, goTo, onCamera, onWorkspace, onNext,
  tools, placeKeyAvailable, guidedRef, edited = new Set<string>(), noted, fieldDrafts, notice, first, measured = null, onMeasured, savedAt, take, ask, extras,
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
  /** Selected again as the scene opened, not chosen: the list shows it, and its panel stays shut. */
  restored?: MutableRefObject<string | null>;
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
  /** #137: objects edited during this visit, marked "edited" in the list. */
  edited?: ReadonlySet<string>;
  /** #156: objects with a draft note from Field. */
  noted?: ReadonlySet<string>;
  /** #156: what Field left in this browser, for one object or for the scene. */
  fieldDrafts?: (objectId?: string) => ReactNode;
  /** #5: what was kept on return from Advanced. */
  notice?: ReactNode;
  /** When the scene was last saved, and the take it came from. */
  savedAt?: string;
  take?: number;
  /** Measured in Field, and still drawn here (#156). */
  measured?: Measured | null;
  onMeasured?: (measured: Measured | null) => void;
  /** The first scene's steps (#362). */
  first?: FirstStepsState;
  /** The ask bar, under the scene. */
  ask?: ReactNode;
  /** The open proposal's outlines. */
  extras?: ViewportExtras;
}) {
  const units = useDisplayUnits();
  const ids = useId();
  const object = selected.length === 1 ? scene.objects.find((o) => o.id === selected[0]) : undefined;
  const objects = useMemo(() => scene.objects.filter(editable), [scene.objects]);
  const room = useMemo(() => (object ? roomLine(objectsByRoom(scene, [object])?.groups[0]) : ""), [scene.settings, object]);
  const fixed = !object || object.locked || blockoutSettings(scene).structureLocked;
  // Back from Advanced or Field on a phone, the sheet stays closed: it would
  // cover the scene and the note of what was kept (#5).
  const [panelOpen, setPanelOpen] = useState(!!object && !mobile);
  const [lost, setLost] = useState(false);
  const [walking, setWalking] = useState(false);
  const [walked, setWalked] = useState(() => walkedScenes.has(scene.id));
  // Read by the shortcuts of controls that are away during a walk.
  const walkingNow = useRef(false);
  walkingNow.current = walking;
  const walkFromPlan = useRef(false);
  // The guided path (#543): its open step, and what was gone through for this content.
  const routed = useMemo(() => hasRoute(scene), [scene.settings]);
  const content = useMemo(() => (routed ? contentKey(scene) : ""), [routed, scene.objects, scene.bounds, scene.settings]);
  const [pathStep, setPathStep] = useState<PathStep | null>(null);
  const [pathDone, setPathDone] = useState<PathStep[]>([]);
  const [pathReady, setPathReady] = useState(false);
  const [pathNav, setPathNav] = useState<HTMLElement | null>(null);
  const [visitSlot, setVisitSlot] = useState<HTMLElement | null>(null);
  useEffect(() => { setPathDone(routed ? readPath(scene.id, content, pathStorage())?.done ?? [] : []); }, [routed, scene.id, content]);
  useEffect(() => { setPathStep(null); }, [scene.id]);
  const finishStep = (step: PathStep) => {
    const done = pathDone.includes(step) ? pathDone : [...pathDone, step];
    setPathDone(done);
    writePath(scene.id, { content, done, last: step }, pathStorage());
  };
  const [viewportNotice, setViewportNotice] = useState(false);
  // Hides the outlines, and nothing else. Every new preview starts with them drawn.
  const [original, setOriginal] = useState(false);
  useEffect(() => { setOriginal(false); }, [extras]);
  // A phone held sideways: the scene is about 140 px high, with width to spare.
  const narrow = useMedia("(max-width: 639px)"), short = useMedia("(max-height: 500px)"), phone = mobile && (narrow || short);
  const tiny = useMedia("(max-height: 640px)");
  // At large text the words need a phone's screen: the scene waits behind Show plan, 3D (#137).
  // A tablet has room for both.
  const enlarged = useLargeText() && mobile, large = enlarged && phone, [sceneShown, setSceneShown] = useState(false);
  const [noticeSlot, setNoticeSlot] = useState<HTMLElement | null>(null), [walkSlot, setWalkSlot] = useState<HTMLElement | null>(null);
  // On a low screen that is not enough: there Guided scrolls as a page does.
  const scrolls = large && tiny;
  const sideways = useMedia("(min-width: 560px) and (max-height: 500px)") && mobile && !large;
  const [toolsOpen, setToolsOpen] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const adjustButton = useRef<HTMLButtonElement>(null),
    toolsButton = useRef<HTMLButtonElement | null>(null),
    nextButton = useRef<HTMLButtonElement>(null),
    stopButton = useRef<HTMLButtonElement>(null),
    toolsPanel = useRef<HTMLDivElement>(null),
    sizeFields = useRef<HTMLFieldSetElement>(null),
    nameField = useRef<HTMLInputElement>(null),
    placeButton = useRef<HTMLButtonElement>(null),
    placingLine = useRef<HTMLParagraphElement>(null),
    sceneBox = useRef<HTMLDivElement>(null),
    focusLength = useRef(false),
    list = useRef<ObjectListHandle>(null),
    // #137: Esc or Close returns focus to whatever opened the panel: the
    // object's row in the list, or Adjust.
    opener = useRef<"list" | "adjust">("adjust");
  // One polite live region for list, inspector and cue announcements.
  const [announcement, setAnnouncement] = useState({ text: "", key: 0 });
  const announce = useCallback((text: string) => setAnnouncement((current) => ({ text, key: current.key + 1 })), []);
  // The last applied size change, shown in the panel with the value it replaced.
  const [applied, setApplied] = useState<{ id: string; name: string; was: number; value: number; revision: number } | null>(null);
  // A new selection opens its size and move panel; Close keeps the selection.
  // A row chosen by arrow keys leaves the panel closed until Enter (#137).
  const quietId = useRef<string | null>(null);
  // The first add on a phone, or a return to one: its panel stays closed, also when Undo then Redo
  // brings the object back, until something else is selected (#5).
  const firstAdd = useRef<string | null>(mobile && object ? object.id : null);
  useEffect(() => {
    setPanelOpen(!!object && quietId.current !== object.id && firstAdd.current !== object.id && restored?.current !== object.id);
    quietId.current = null;
    if (object && restored) restored.current = null;
    if (!(selected.length === 1 && selected[0] === firstAdd.current)) firstAdd.current = null;
    setPlacing(false);
    setRenaming(false);
    setApplied(null);
  }, [object?.id]);
  // An edit is "applied" once it is saved, not when it is sent: the server can
  // still refuse it or meet somebody else's revision (#543).
  const awaiting = useRef<{ id: string; revision: number; refused: unknown; conflict: unknown; met?: boolean; saved: (object: SceneObject) => boolean; say: () => void } | null>(null);
  const sayWhenSaved = (id: string, saved: (object: SceneObject) => boolean, say: () => void) => {
    awaiting.current = { id, revision: scene.revision, refused: history.refused, conflict: history.conflict, saved, say };
    setApplied(null);
    hush();
  };
  const hush = () => setAnnouncement((current) => current.text ? { text: "", key: current.key + 1 } : current);
  useEffect(() => {
    // The rollback and conflict banners are alerts and speak for themselves.
    if (refusedMessage || history.conflict) setApplied(null);
    if (refusedMessage || history.conflict || history.unsaved) hush();
  }, [refusedMessage, history.refused, history.conflict, history.unsaved]);
  useEffect(() => {
    const edit = awaiting.current;
    if (!edit) return;
    if (history.refused && history.refused !== edit.refused) { awaiting.current = null; return; }
    if (history.conflict && history.conflict !== edit.conflict) { edit.met = true; return; }
    if (edit.met) {
      // "Save my change" sends it again, on the newer revision; keeping the newer version drops it.
      if (history.pending || history.unsaved) Object.assign(edit, { met: false, revision: scene.revision });
      else awaiting.current = null;
      return;
    }
    if (history.pending || history.unsaved || scene.revision <= edit.revision) return;
    awaiting.current = null;
    const now = scene.objects.find((o) => o.id === edit.id);
    if (now && edit.saved(now)) edit.say();
  }, [scene, history.pending, history.unsaved, history.conflict, history.refused]);
  // A value typed but not applied would be lost on a reload: ask first, as for
  // edits that are not saved yet.
  const unapplied = useRef<() => boolean>(() => false);
  unapplied.current = () => {
    if (!object) return false;
    if (nameField.current && nameField.current.value !== object.name) return true;
    const sizes = [object.size.width, object.size.depth, object.size.height];
    return Array.from(sizeFields.current?.querySelectorAll("input") ?? []).some((input, index) => input.value !== lengthInput(sizes[index], units));
  };
  const panelShown = panelOpen && !!object;
  // A phone's sheets lie over the object list, under the scene or beside it, so the scene stays whole (#137, #543).
  const [dock, setDock] = useState<HTMLElement | null>(null), [said, setSaid] = useState<HTMLElement | null>(null);
  const revealList = useCallback(() => { setPanelOpen(false); setPlacing(false); if (mobile) { setToolsOpen(false); setPathStep(null); } }, [mobile]);
  useEffect(() => {
    if (!panelShown) return;
    const warn = (event: BeforeUnloadEvent) => { if (unapplied.current()) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [panelShown]);
  useEffect(() => { if (!panelShown) setRenaming(false); }, [panelShown]);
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
    opener.current = "adjust";
    focusLength.current = true;
    setPanelOpen(true);
    if (panelOpen) sizeFields.current?.querySelector("input")?.focus();
  }, [object, panelOpen]);
  const selectFromList = useCallback((id: string, extend: boolean, quiet = false) => {
    // Space and Shift+click can leave one object selected too: the list stays then as well.
    const next = !extend ? [id] : selected.includes(id) ? selected.filter((other) => other !== id) : [...selected, id];
    quietId.current = quiet && next.length === 1 ? next[0] : null;
    onSelect(id, extend);
  }, [onSelect, selected]);
  const openFromList = useCallback((id: string, how: "key" | "pointer") => {
    // Enter opens on Length and Esc comes back to the row; a tap or click
    // opens the panel the way a pick on the plan does.
    opener.current = how === "key" ? "list" : "adjust";
    quietId.current = null;
    focusLength.current = how === "key";
    setPanelOpen(true);
    // A row already selected keeps the panel mounted: focus Length now.
    if (how === "key" && object?.id === id && panelOpen) {
      focusLength.current = false;
      sizeFields.current?.querySelector("input")?.focus();
    }
  }, [object?.id, panelOpen]);
  const closePanel = () => {
    setPanelOpen(false);
    setPlacing(false);
    const fromList = opener.current === "list";
    opener.current = "adjust";
    if (object) announce(`Inspector closed. ${object.name}, selected.`);
    requestAnimationFrame(() => {
      if (!nothingFocused()) return;
      // The phone's list is away while the path is open: its button takes the focus.
      if (mobile && pathShown) return void pathNav?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
      if (fromList && object && list.current?.focusRow(object.id)) return;
      (adjustButton.current ?? toolsButton.current)?.focus({ preventScroll: true });
    });
  };
  // Esc steps back one layer: placing, then Scene tools, then the panel.
  const pathShown = !!pathStep && pathReady;
  const showStep = (step: PathStep | null) => {
    if (!step) return closePath();
    // One sheet at a time on a phone.
    if (mobile) setPanelOpen(false);
    setToolsOpen(false);
    setPathStep(step);
  };
  const closePath = () => {
    const from = pathStep;
    setPathStep(null);
    requestAnimationFrame(() => nothingFocused() && (pathNav?.querySelector<HTMLElement>(`[data-path-step="${from}"]`) ?? pathNav?.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true }));
  };
  const stepBack = () => {
    if (placing) setPlacing(false);
    else if (toolsOpen) closeTools();
    else if (panelOpen && object) closePanel();
    else if (pathShown) closePath();
    else return false;
    return true;
  };
  const liveStepBack = useRef(stepBack);
  liveStepBack.current = stepBack;
  // Enter applies a length by leaving the field, so focus can rest on the
  // page; Esc from there still steps back and returns focus to the row (#137).
  const layered = placing || toolsOpen || (panelOpen && !!object) || pathShown;
  useEffect(() => {
    if (!layered) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (!nothingFocused()) return;
      if (liveStepBack.current()) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [layered]);
  const closeTools = () => {
    setToolsOpen(false);
    requestAnimationFrame(() => nothingFocused() && toolsButton.current?.focus({ preventScroll: true }));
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
  // Walking is a look from inside: it needs the 3D view, and somewhere to walk.
  const canWalk = !lost && (objects.length > 0 || hasNativeGeometry(scene));
  const walk = () => {
    if (!canWalk || walking) return;
    setToolsOpen(false);
    setPlacing(false);
    walkFromPlan.current = view === "plan";
    if (view !== "perspective") onViewChange("perspective");
    setWalking(true);
  };
  const startedWalking = () => {
    walkedScenes.add(scene.id);
    setWalked(true);
  };
  const stopWalking = () => {
    setWalking(false);
    if (walkFromPlan.current) onViewChange("plan");
    announce(`Stopped walking. ${walkFromPlan.current ? "Plan" : "The view"} is as you left it.`);
    requestAnimationFrame(() => nothingFocused() && nextButton.current?.focus({ preventScroll: true }));
  };
  // Losing the 3D view, or going from it to Plan, ends the walk; arriving from Plan does not.
  const viewBefore = useRef(view);
  useEffect(() => {
    if (lost || (view === "plan" && viewBefore.current !== "plan")) {
      if (walkingNow.current) announce(lost ? "Stopped walking: the 3D view was lost." : "Stopped walking. Plan is open.");
      setWalking(false);
    }
    viewBefore.current = view;
  }, [lost, view]);
  useEffect(() => { setWalking(false); setWalked(walkedScenes.has(scene.id)); }, [scene.id]);
  useEffect(() => { if (walking) stopButton.current?.focus({ preventScroll: true }); }, [walking]);
  const next = guidedNextAction(scene, { walked, canWalk });
  const nextRun = useRef(() => {});
  nextRun.current = () => {
    if (walking) return;
    if (next.id === "place") {
      if (disabled) return;
      const op = drawToOp(scene, { kind: "platform", x0: -1, z0: -0.5, x1: 1, z1: 0.5 });
      onEdit([op]);
      if (op.type === "add") {
        // On a phone the size sheet covers most of the scene, so the first
        // object stays in view, selected; Adjust opens the sheet (#5).
        if (mobile) firstAdd.current = op.object.id;
        setSelected([op.object.id]);
      }
      return;
    }
    if (next.id === "walk") return walk();
    onNext(next);
  };
  const runNext = useCallback(() => nextRun.current(), []);
  const switchView = useCallback(() => onViewChange(view === "plan" ? "perspective" : "plan"), [view, onViewChange]);
  const toggleTools = useCallback(() => { if (!walkingNow.current) setToolsOpen((open) => !open); }, []);
  const single = useCallback(() => !!object && !walkingNow.current, [object]);
  const startRename = useCallback(() => {
    if (!object) return;
    setPanelOpen(true);
    setRenaming(true);
  }, [object]);
  const canPlace = useCallback(() => !!object && !fixed && !disabled && !walkingNow.current, [object, fixed, disabled]);
  useShortcut({ id: "studio-guided-view", label: "Guided: switch Plan / 3D", key: "shift+x", run: switchView });
  useShortcut({ id: "studio-guided-tools", label: "Guided: open Scene tools", key: "shift+k", run: toggleTools });
  useShortcut({ id: "studio-guided-next", label: `Guided: next action · ${next.label}`, key: "shift+n", run: runNext });
  useShortcut({ id: "studio-guided-adjust", label: "Guided: adjust the selected object", key: "shift+i", run: openPanel, enabled: single });
  useShortcut({ id: "studio-guided-rename", label: "Guided: rename the selected object", key: "", run: startRename, enabled: single });
  const nudgeLeft = useCallback(() => liveMove.current("left"), []),
    nudgeRight = useCallback(() => liveMove.current("right"), []),
    nudgeBack = useCallback(() => liveMove.current("back"), []),
    nudgeForward = useCallback(() => liveMove.current("forward"), []);
  useShortcut({ id: "studio-guided-nudge-left", label: "Guided: move the selection left 0.1 m", key: "", run: nudgeLeft, enabled: canPlace });
  useShortcut({ id: "studio-guided-nudge-right", label: "Guided: move the selection right 0.1 m", key: "", run: nudgeRight, enabled: canPlace });
  useShortcut({ id: "studio-guided-nudge-back", label: "Guided: move the selection back 0.1 m", key: "", run: nudgeBack, enabled: canPlace });
  useShortcut({ id: "studio-guided-nudge-forward", label: "Guided: move the selection forward 0.1 m", key: "", run: nudgeForward, enabled: canPlace });
  const firstSteps = first?.steps && !first.steps.hidden && !walking && <FirstStepsStrip said={said} steps={first.steps} mobile={mobile} empty={!objects.length} canUndo={history.canUndo} onHide={() => {
    first.hide(true);
    announce("First scene steps hidden. Commands can show them again.");
    requestAnimationFrame(() => nothingFocused() && (toolsButton.current ?? nextButton.current)?.focus({ preventScroll: true }));
  }} />;
  const written = useCanvasNames(scene, selected, view, { active: !walking, few: phone, measured });
  const hasVisit = useMemo(() => routed && cueCaptions(scene).length > 0, [routed, scene.settings, scene.objects]);
  const details = `${scene.discipline} · ${objects.length} ${objects.length === 1 ? "object" : "objects"} · revision ${scene.revision}${edited.size ? ` · ${edited.size} edited this visit` : ""}`;
  const viewSwitch = (
    <div role="group" aria-label="View" className="inline-flex shrink-0 rounded-md border bg-background/90">
      {(["plan", "perspective"] as const).map((value) => (
        <Button key={value} size="sm" type="button" variant={view === value ? "secondary" : "ghost"} aria-pressed={view === value}
          aria-keyshortcuts="Shift+X" className={mobile ? "min-h-11 min-w-11" : undefined} onClick={() => onViewChange(value)}>
          {value === "plan" ? "Plan" : "3D"}
        </Button>
      ))}
    </div>
  );
  // A walk, a placement and what the 3D view has to say need it open.
  const needed = walking || placing || lost || viewportNotice, folded = large && !sceneShown && !needed;
  const docked = mobile && !walking && (panelShown || toolsOpen || pathShown);
  // Where Guided scrolls as a page, a sheet opened from far down the list starts at its title.
  useEffect(() => {
    if (scrolls && docked && !placing && !dock?.contains(document.activeElement)) dock?.scrollIntoView?.({ block: "start" });
  }, [scrolls, docked, dock, panelShown, toolsOpen, pathStep]);
  // And a placement starts at the plan, then comes back to its button.
  const placed = useRef(false);
  useEffect(() => {
    if (scrolls && placing) placingLine.current?.scrollIntoView?.({ block: "start" });
    else if (scrolls && placed.current) placeButton.current?.scrollIntoView?.({ block: "nearest" });
    placed.current = placing;
  }, [scrolls, placing]);
  // The button that hides the scene is away while 3D is lost.
  useEffect(() => {
    if (large && lost) requestAnimationFrame(() => {
      if (nothingFocused()) list.current?.focusRow();
      if (scrolls) sceneBox.current?.scrollIntoView?.({ block: "start" });
    });
  }, [large, lost]);
  useEffect(() => { if (scrolls && walking) sceneBox.current?.scrollIntoView?.({ block: "start" }); }, [scrolls, walking]);
  const swipePanel = useSwipeDown(closePanel), swipeTools = useSwipeDown(closeTools);
  return (
    <section
      aria-label="Guided Studio"
      className={cn("relative flex min-h-0 flex-1 flex-col", // What the keyboard reaches stays clear of the actions at the bottom.
        scrolls && "overflow-y-auto", scrolls && !short && !walking && "scroll-pb-[132px]")}
      onKeyDown={(event) => {
        // A dialog opened from here keeps its own Escape.
        if (event.key !== "Escape" || !event.currentTarget.contains(event.target as Node) || !stepBack()) return;
        event.stopPropagation();
        event.preventDefault();
      }}
    >
      {/* On a phone the header holds what would otherwise be painted over the
          scene (#5: 55% of the screen clear at 390 × 844): the scene name, one
          line of saved state and selection, and Plan/3D. Its height is fixed,
          so no state or name takes height from the model. The details stay
          for AT. */}
      {mobile ? (
        <header className={cn("flex min-w-0 items-center gap-2 border-b px-3", enlarged && "shrink-0 gap-y-1 py-1.5", large && "flex-wrap", scrolls && walking && "hidden")}>
          <div className={cn("min-w-0 flex-1", large && "basis-full")}>
            <h1 className={cn("font-serif text-lg leading-6", enlarged ? "line-clamp-2 break-words" : "truncate")} title={scene.title}>{scene.title}</h1>
            <span className="sr-only">{details}</span>
            <div className={cn("flex min-w-0 items-center gap-x-1.5 text-[11px] leading-4", enlarged ? "flex-wrap" : "h-4")}>
              <GuidedSaveState inline savedAt={savedAt} take={take} pending={history.pending} connection={connection} refused={refusedMessage} unsaved={history.unsaved} />
              <p role="status" data-testid="guided-selection-bar" className={cn("relative min-w-0 truncate", panelOpen && object && "hidden")}>
                {!enlarged && <span aria-hidden className="text-muted-foreground">· </span>}
                {object ? (<>
                  <span className="text-muted-foreground">Selected</span>{" "}
                  <span className="text-primary">{object.name}</span>
                  {/* The selected row under the scene shows the status in words. */}
                  <span className="sr-only"> {object.status}</span>
                </>) : selected.length > 1 ? `${selected.length} selected · edit in Advanced` : objects.length ? "Nothing selected" : "Empty scene"}
              </p>
            </div>
          </div>
          {large && !needed && (
            <Button size="sm" type="button" variant="outline" className="min-h-11" aria-expanded={!folded} aria-controls={`${ids}-scene`}
              onClick={() => setSceneShown(folded)}>{folded ? "Show plan, 3D" : "Hide"}{!folded && <span className="sr-only"> plan, 3D</span>}</Button>
          )}
          {!folded && viewSwitch}
          {large && <div ref={setPathNav} className="contents" />}
        </header>
      ) : (
        <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5">
          <h1 className="min-w-0 truncate font-serif text-xl leading-tight">{scene.title}</h1>
          <span className="text-[11px] text-muted-foreground">{details}{written.caption && <span data-testid="canvas-caption"> · {written.caption}</span>}</span>
          <div ref={setPathNav} className="contents" />
          <span className="ml-auto"><GuidedSaveState savedAt={savedAt} take={take} pending={history.pending} connection={connection} refused={refusedMessage} unsaved={history.unsaved} /></span>
        </header>
      )}
      {!mobile && firstSteps}
      {!mobile && notice}
      <p className="sr-only" role="status" aria-live="polite" data-testid="guided-announcer" key={announcement.key}>{announcement.text}</p>
      {/* Over a sheet too: beside one the scene can be too low for what it says, and it scrolls where the screen is. */}
      {mobile && refusedBanner && <div className={cn("z-40 overflow-y-auto p-3 [&>[role=alert]]:static",
        // Where the page scrolls it stays at its top edge.
        scrolls ? "sticky top-0 max-h-[70dvh] shrink-0 bg-background" : cn("absolute inset-x-0 max-h-[calc(100%-3rem)]", docked ? "top-12" : "top-24"))}>{refusedBanner}</div>}
      <div ref={setSaid} />
      {large && <div ref={setNoticeSlot} className="shrink-0 [&>div>*]:static [&>div>*]:rounded-none [&>div>*]:border-x-0 [&>div>*]:border-t-0" />}
      {/* Not over the plan at large text: it would hide where to tap. */}
      {large && placing && object && <p ref={placingLine} role="status" className="shrink-0 border-b px-3 py-1.5 text-xs">Placing {object.name} · tap the plan where it goes</p>}
      {/* #156: a phone on its side has width to spare, not height: the list or an open sheet is beside the scene. */}
      <div className={cn("flex", scrolls ? "shrink-0" : "min-h-0 flex-1", docked && sideways ? "flex-row" : "flex-col", mobile && !docked && !large && "[@media(max-height:499px)]:flex-row")}>
      <div ref={sceneBox} className={cn("relative min-w-0 flex-1", docked && "overflow-hidden", !docked || sideways ? "min-h-0" : lost ? "min-h-[7.5rem]" : "min-h-[30%]", large && (lost || placing) && "min-h-[45%]",
        // It keeps its size, so 3D goes on: only out of sight, touch and speech.
        folded ? "invisible absolute inset-0 -z-10" : scrolls ? "h-[min(260px,45dvh)] flex-none" : large && !docked && !lost && "min-h-[40%]")} id={`${ids}-scene`} data-testid="guided-scene">
        <div className="absolute inset-0">
          <Viewport
            key={view}
            scene={scene}
            view={view}
            // A walk only looks: no selection to drag, and a tap picks nothing.
            selected={walking ? NOTHING : selected}
            tool={walking ? "select" : tool}
            // Picking what is selected already, as after a reload, opens its panel too.
            onSelect={walking ? undefined : (id, extend) => { if (!extend && object?.id === id) setPanelOpen(true); onSelect(id, extend); }}
            // The Measure tool stays on after Back: one answer, not a second line beside it.
            onDistanceMeasured={onMeasured}
            measureReadout={onMeasured && (measured ? `Measured · ${measuredText(scene, measured)}` : "Measure · pick two points")}
            onEdit={walking ? undefined : onEdit}
            disabled={disabled}
            assetUrl={assetUrl}
            transformLocked={blockoutSettings(scene).structureLocked}
            // Plan is a fixed north-up orthographic view: a perspective pose
            // would tilt it (Field does the same).
            goTo={view === "perspective" ? goTo : undefined}
            onCamera={view === "perspective" ? onCamera : undefined}
            onPlanPoint={placing && object ? (point) => {
              onEdit([{ type: "move", id: object.id, position: { x: point.x, y: object.position.y, z: point.z } }]);
              setPlacing(false);
              placeButton.current?.focus({ preventScroll: true });
            } : undefined}
            contextLostHint="Scene objects stay in the object list and the size panel still edits. Your scene is safe."
            restartFocus={() => list.current?.focusRow() ?? false}
            minimalReadouts
            names={written.names}
            extras={walking || original ? undefined : extras}
            // On a wide screen the list lies over this corner: the title row has it there.
            caption={mobile ? written.caption : undefined}
            planZoom="controls"
            onUnavailable={setLost}
            onNotice={setViewportNotice}
            // Clear of the scene controls, the list or size panel, and the selection bar.
            noticeInset={mobile ? large ? "inset-x-1 bottom-1 top-1" : "inset-x-1 bottom-1 top-14" : "bottom-14 left-[21rem] right-2 top-14"}
          />
        </div>
        {/* Focus order (#137): the object list, then Plan/3D and the scene controls. */}
        {walking && <InSlot slot={large ? walkSlot : null}><SceneWalk scene={scene} mobile={mobile} below={large} onStop={stopWalking} onStart={startedWalking} announce={announce} stopRef={stopButton} /></InSlot>}
        {!mobile && <GuidedObjectList ref={list} scene={scene} objects={objects} selected={selected} edited={edited} mobile={false}
          hidden={walking || (panelOpen && !!object)} noted={noted} visitSlot={visitSlot} visitCovered={walking || (panelOpen && !!object && !(pathShown && pathStep === "visit"))}
          onSelect={selectFromList} onOpen={openFromList} onReveal={revealList} announce={announce} />}
        {!walking && <div role="toolbar" aria-label="Scene controls" className="absolute left-2 top-2 z-20 flex flex-wrap items-center gap-1">
          {!mobile && viewSwitch}
          {!mobile && <span className="inline-flex rounded-md border bg-background/90"><SceneHistoryControls history={history} /></span>}
          {/* At large text Scene tools has the way to Advanced, and stands in for this one's focus. */}
          {!large && <WorkspaceSwitch value="guided" onChange={onWorkspace} guidedRef={guidedRef} className={mobile ? "[&>button]:min-h-11" : undefined} />}
          {mobile && !large && <div ref={setPathNav} className="contents" />}
          {!mobile && (
            <Button ref={toolsButton} size="sm" type="button" variant="outline" className="bg-background/90" aria-expanded={toolsOpen}
              aria-controls={`${ids}-tools`} aria-keyshortcuts="Shift+K" onClick={toggleTools}>
              Scene tools
            </Button>
          )}
        </div>}
        {extras && !walking && (
          <div className="absolute right-2 top-2 z-20 rounded-md bg-background/90">
            <Button size="sm" type="button" variant="outline" onClick={() => setOriginal((value) => !value)}>
              {original ? "Show the change" : "Show original"}
            </Button>
          </div>
        )}
        {!mobile && refusedBanner && <div className="absolute left-0 right-0 top-12 z-30">{refusedBanner}</div>}
        {/* On a phone it lies on the scene, and gives way to the sheet and to what the viewport itself has to say. */}
        {mobile && !panelOpen && !viewportNotice && !(large && walking) && notice && <InSlot slot={folded ? noticeSlot : null}>{notice}</InSlot>}
        {placing && object && !large && (
          <p role="status" className="absolute left-1/2 top-14 z-20 -translate-x-1/2 rounded-md border bg-background/95 px-3 py-1.5 text-xs">
            Placing {object.name} · click the plan where it goes · Esc cancels
          </p>
        )}
        {toolsOpen && (
          <InSlot slot={mobile ? dock : null}><div ref={toolsPanel} id={`${ids}-tools`} role="region" aria-label="Scene tools" data-swipe-sheet={mobile || undefined}
            className={cn("space-y-3 bg-background p-3 text-xs",
              mobile ? "relative pt-4" : "absolute left-2 top-12 z-30 max-h-[calc(100%-4rem)] w-80 overflow-y-auto rounded-md border shadow-lg")}>
            <div className={cn("flex items-center justify-between", mobile && "-mt-4 touch-none select-none pt-4")} {...(mobile ? swipeTools : {})}>
              {mobile && <GrabHandle />}
              <h2 className="font-serif text-lg">Scene tools</h2>
              <Button size="sm" variant="ghost" type="button" className={mobile ? "min-h-11" : undefined} onClick={closeTools}>Close</Button>
            </div>
            <section aria-labelledby={`${ids}-now`} className="space-y-1">
              <h3 id={`${ids}-now`} className="uppercase tracking-wider text-muted-foreground">Actions</h3>
              <div className={cn("grid grid-cols-2 gap-1 [&>button]:justify-start", mobile && "[&>button]:min-h-11", large && "[&>button]:text-left [&_kbd]:hidden")}>
                <Button size="sm" variant="ghost" type="button" disabled={!canWalk} aria-describedby={`${ids}-walk`} onClick={walk}>Walk</Button>
                <Button size="sm" variant="ghost" type="button" aria-describedby={`${ids}-rehearse`} onClick={tools.onRehearse}>Rehearse</Button>
                <Button size="sm" variant="ghost" type="button" disabled aria-describedby={`${ids}-render`}>Render</Button>
                <Button size="sm" variant="ghost" type="button" onClick={tools.onExport}>Export <kbd className="ml-auto text-[10px]">⌘⇧E</kbd></Button>
                <Button size="sm" variant="ghost" type="button" onClick={tools.onShare}>Share</Button>
                <Button size="sm" variant="ghost" type="button" onClick={tools.onTakes}>Takes <kbd className="ml-auto text-[10px]">T</kbd></Button>
                <Button size="sm" variant="ghost" type="button" onClick={tools.onField}>Field mode <kbd className="ml-auto text-[10px]">⇧B</kbd></Button>
                <Button size="sm" variant="ghost" type="button" onClick={tools.onNewScene}>New scene <kbd className="ml-auto text-[10px]">N</kbd></Button>
                <Button size="sm" variant="ghost" type="button" className="col-span-2 h-auto whitespace-normal py-1 text-left" onClick={tools.onDraw}>Draw primitives · Advanced Blockout</Button>
              </div>
              <p id={`${ids}-walk`} className="text-muted-foreground">{lost ? "Walk needs the 3D view. Restart it first." : "Walk looks at the scene from inside at eye height, here in Guided. It changes nothing; Esc stops."}</p>
              <p id={`${ids}-rehearse`} className="text-muted-foreground">Rehearse opens the score dock in Advanced. Opening it saves nothing and starts no job.</p>
              <p id={`${ids}-render`} className="text-muted-foreground">Render needs an admitted render recipe and an approved quote. No render submission is connected here.</p>
            </section>
            {fieldDrafts?.()}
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
          </div></InSlot>
        )}
        {panelOpen && object && !walking && (
          <InSlot slot={mobile ? dock : null}><aside data-swipe-sheet={mobile || undefined}
            // Opaque (#543). The .999 is invisible, and keeps Chromium's software
            // compositor from blanking the canvas beside a fully opaque layer.
            style={{ backgroundColor: "hsl(var(--card))", opacity: 0.999 }}
            aria-label={`${object.name} size and position`}
            className={cn("space-y-3 bg-background/95 p-3 text-xs",
              mobile ? cn("relative pt-4", toolsOpen && "hidden") : "absolute left-2 top-12 z-20 max-h-[calc(100%-7.5rem)] w-72 overflow-y-auto rounded-md border shadow-lg")}
          >
            <div className={cn("flex items-start justify-between gap-2", mobile && "-mt-4 touch-none pt-4")} {...(mobile ? swipePanel : {})}>
              {mobile && <GrabHandle />}
              <div className="min-w-0 flex-1">
                <GuidedName key={object.id} object={object} mobile={mobile} disabled={disabled} editing={renaming} field={nameField}
                  onEditing={setRenaming} onRename={(op) => {
                    onEdit([op]);
                    sayWhenSaved(op.id, (o) => o.name === op.name, () => announce(`Renamed to ${op.name}.`));
                  }} />
                <p className={cn("flex items-center gap-x-1.5 text-muted-foreground", large && "flex-wrap")}>
                  <StatusDot status={object.status} decorative />
                  <span className="capitalize">{object.status}</span> · at {formatLength(object.position.x)}, {formatLength(object.position.z)}
                </p>
                {room && <p className="text-muted-foreground" data-testid="guided-room">{room}</p>}
              </div>
              <Button size="sm" variant="ghost" type="button" className={mobile ? "min-h-11" : undefined} onClick={closePanel}>Close</Button>
            </div>
            <div className={cn("flex", mobile && "[@media(max-height:619px)]:absolute [@media(max-height:619px)]:right-3 [@media(max-height:619px)]:top-14")}><ProvenanceTag value={object.provenance} /></div>
            {/* Saving makes the fields read-only rather than disabled, so a
                field being typed in keeps focus while the last edit saves (#137). */}
            <fieldset ref={sizeFields} disabled={fixed} className="grid grid-cols-3 gap-2">
              <legend className="mb-1">Size{fixed ? " · locked" : ""}</legend>
              {([["Length", "width"], ["Depth", "depth"], ["Height", "height"]] as const).map(([name, axis]) => (
                <label key={axis} className="space-y-1">
                  <span>{name}</span>
                  <LengthInput aria-label={name} value={object.size[axis]} positive
                    className={mobile ? "min-h-11" : undefined} readOnly={disabled || undefined}
                    onCommit={(value) => {
                      const was = object.size[axis];
                      onEdit(resizeOps(object, axis, value));
                      if (value !== was) {
                        sayWhenSaved(object.id, (o) => o.size[axis] === value, () => {
                          setApplied({ id: object.id, name, was, value, revision: scene.revision });
                          announce(`${name} ${formatLength(value, undefined, 2)} applied.`);
                        });
                      }
                    }} />
                </label>
              ))}
            </fieldset>
            {applied?.id === object.id && (
              <p data-testid="guided-applied"><span aria-hidden>✓ </span>{applied.name} {formatLength(applied.value, undefined, 2)} applied · was {formatLength(applied.was, undefined, 2)} at revision {applied.revision}</p>
            )}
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
            {fieldDrafts?.(object.id)}
            <Button size="sm" variant="ghost" type="button" className={cn("px-0", mobile && "min-h-11", enlarged && "text-left")} onClick={() => onWorkspace("advanced")}>
              Rotation, material and history · Advanced
            </Button>
          </aside></InSlot>
        )}
        {routed && <GuidedPath key={scene.id} dock={mobile ? dock : null} scene={scene} mobile={mobile} sideways={sideways} step={pathStep} onStep={showStep} done={pathDone} onDone={finishStep}
          covered={walking || (mobile && (toolsOpen || (panelOpen && !!object)))} navSlot={walking ? null : pathNav} onVisitSlot={setVisitSlot}
          hasVisit={hasVisit} saving={!!history.pending || !!history.unsaved || !!history.conflict || !!disabled} onOpenObject={(id) => { openFromList(id, "key"); if (object?.id !== id) onSelect(id, false); }}
          onExport={tools.onExport} onTakes={tools.onTakes} announce={announce} onChanges={setPathReady} />}
        {placeKeyAvailable && <PlaceShortcut run={startPlacing} enabled={canPlace} />}
        {!mobile && !walking && <div className={cn("absolute bottom-2 left-2 z-20 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-2 rounded-md border bg-background/90 px-2 py-1 text-xs",
          // Clear of the zoom controls: a long name takes a second line instead.
          view === "plan" && "max-w-[calc(100%-14.5rem)]")} data-testid="guided-selection-bar">
          <p role="status" className="flex min-w-0 flex-[1_1_10rem] items-center gap-1.5">
            {object ? (<>
              <span className="text-muted-foreground">Selected</span>{" "}
              <span className="line-clamp-2 min-w-0 break-words text-primary" title={object.name}>{object.name}</span>{" "}
              <StatusDot status={object.status} decorative /><span className="capitalize">{object.status}</span>
            </>) : selected.length > 1 ? `${selected.length} selected · adjust them together in Advanced`
              : objects.length ? `Nothing selected · click an object or pick it in the list` : "Empty scene · place a platform to start"}
          </p>
          {object && !panelOpen && (
            <Button ref={adjustButton} size="sm" variant="outline" type="button" aria-keyshortcuts="Shift+I" onClick={openPanel}>Adjust</Button>
          )}
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">Next</span>
            <Button size="sm" type="button" aria-keyshortcuts="Shift+N" title={next.reason} ref={nextButton} onClick={runNext}>{next.label}</Button>
          </span>
        </div>}
      </div>
      {large && <div ref={setWalkSlot} className="shrink-0" />}
      {/* Always there: gone in the same turn, it would take what is typed in a sheet with it. */}
      <div ref={setDock} data-testid="guided-sheet" className={cn(!docked && "hidden", "overflow-y-auto overscroll-contain bg-card", sideways ? "w-1/2 shrink-0 border-l" : scrolls ? "border-t" : folded ? "min-h-0 flex-1" : cn("min-h-0 border-t", pathShown && !panelShown && !toolsOpen ? "max-h-[max(36dvh,15rem)]" : "max-h-[45dvh]"))} />
      {mobile && <GuidedObjectList ref={list} lead={firstSteps || undefined} leadLast={sideways || tiny} hidden={walking || docked} visitSlot={visitSlot} visitCovered={walking || panelShown || toolsOpen || (pathShown && pathStep !== "visit")} scene={scene} objects={objects} selected={selected} edited={edited} mobile
        roomy={lost && !sideways} large={large} fills={scrolls ? "page" : folded} noted={noted}
        onSelect={selectFromList} onOpen={openFromList} onReveal={revealList} announce={announce} />}
      </div>
      {/* Kept during a walk, out of sight: what was typed or proposed is there afterwards. */}
      {ask && <div hidden={walking}>{ask}</div>}
      {mobile && !walking && (
        <nav aria-label="Guided actions" className={cn("shrink-0 gap-1 border-t p-1", scrolls && !short && "sticky bottom-0 z-30 bg-background", large ? "grid grid-cols-6 [&>*:nth-child(1)]:col-span-2 [&>*:nth-child(2)]:col-span-4 [&>*:nth-child(n+3)]:col-span-3 [&_button]:leading-tight" : "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_minmax(0,1.2fr)]", "[&_button]:min-h-11 [&_button]:w-full [&_button]:min-w-11 [&_button]:whitespace-normal [&_button]:px-2")}>
          <Button ref={adjustButton} size="sm" variant="outline" type="button" disabled={!object} onClick={openPanel}>Adjust</Button>
          <span className="flex [&>span]:flex [&>span]:w-full"><SceneHistoryControls history={history} /></span>
          <Button ref={(element) => {
            toolsButton.current = element;
            if (large && guidedRef) (guidedRef as MutableRefObject<HTMLButtonElement | null>).current = element;
          }} size="sm" variant="outline" type="button" aria-expanded={toolsOpen} aria-controls={`${ids}-tools`} onClick={toggleTools}>Scene tools</Button>
          <Button size="sm" type="button" title={next.reason} ref={nextButton} onClick={runNext}>{next.label}</Button>
        </nav>
      )}
    </section>
  );
}

function PlaceShortcut({ run, enabled }: { run: () => void; enabled: () => boolean }) {
  useShortcut({ id: "studio-guided-place", label: "Guided: place the selected object, then click the plan", key: "p", run, enabled });
  return null;
}
