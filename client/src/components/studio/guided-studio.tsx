/**
 * Guided Studio (#5, Session 1 design pass): one large view of the same scene
 * with Plan/3D, Undo, the selection and one next action. On a wide screen the
 * selection has a bar on the scene, and Precision beside it has the object
 * list, every field and the ways into the full workspace; on a narrow tablet it
 * is under the scene. A phone has its panels as sheets: Ask, the size of the
 * selection, and Precision's rows in Scene tools.
 * Nothing here owns scene, selection, camera, tool, take or history state:
 * the Studio page passes them in, so a switch keeps all of them.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type MutableRefObject, type RefObject } from "react";
import { ASSUMED_SIZES_KEY, openParts } from "@shared/assumed-sizes";
import { blockoutSettings, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { StatusLabel } from "@/components/ui/status-label";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { useMedia } from "@/hooks/use-media";
import { typingIn, useScreenKeyboard } from "@/hooks/use-screen-keyboard";
import { formatLength, formatMillimetres, useDisplayUnits } from "@/lib/units";
import { useShortcut } from "@/lib/shortcuts";
import { focusFirstOf, nothingFocused, onceFocusReturned } from "@/lib/return-focus";
import { cn } from "@/lib/utils";
import { useLargeText } from "@/hooks/use-large-text";
import { AskShown } from "./ask-voice";
import { ProposalVisit, type ProposedScene } from "./command-rail";
import { AddBar } from "./add-bar";
import { addShape, type ShapeName } from "./add-shape";
import { assumedOutlines, outlinedBoxes } from "./assumed-outlines";
import { AssumedSizesRow, AssumedSizesStrip, checkedPart, FIRST_PART } from "./assumed-sizes";
import { drawToOp } from "./blockout";
import { canDuplicate, duplicateOp } from "./duplicate";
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
import { Viewport, type CameraPose, type ViewportExtras, type ViewportTool } from "./viewport";
import { ARROW_STEPS, editable, guidedNextAction, nudge, WORKSPACE_NAMES, type GuidedNextAction, type StudioWorkspace } from "./guided-model";
import type { StudioMode } from "./mode-panels";
import { ObjectBar, SeveralBar } from "./object-bar";
import { ExplodeSlider, partParams } from "./part-view";
import { PrecisionPanel, PrecisionRows, type PrecisionAt, type PrecisionPlace } from "./precision-panel";
import { draftLine, onAxis, SizeFields, standsUpright, type SizeAxis, type SizeChange, type SizeDraft } from "./size-fields";
import { StudioHeader } from "./studio-header";
import { MODEL_FAILED, useFailedModels } from "./model-failures";
import { envelopeExceptions, exceptionList } from "@shared/lens/stage/envelope";
import { GuidedName } from "./guided-name";
import { ConversationPanel } from "@/components/sessions/conversation";
import { GuidedObjectList, InSlot, type ObjectListHandle } from "./guided-object-list";

export type GuidedView = "perspective" | "plan" | "front";
export const VIEW_NAMES: Record<GuidedView, string> = { plan: "Plan", perspective: "3D", front: "Front" };

interface History { refused?: unknown; conflict?: unknown; pending: boolean; canUndo: boolean; canRedo: boolean; undo: () => Promise<void>; redo: () => Promise<void>; unsaved?: string | null; undoNote?: string; redoNote?: string }

export interface GuidedTools {
  onRehearse: () => void;
  onExport: () => void;
  onShare: () => void;
  onTakes: () => void;
  onField: () => void;
  /** Field mode, on that tool. A note is about one object: undefined without one. */
  onMeasure: () => void;
  onNote?: () => void;
  onNewScene: () => void;
  /** The full workspace in Blockout with its primitive tools (focus lands on Blockout 1). */
  onDraw: () => void;
  onBuildSheet: () => void;
  /** The full workspace in this mode, or with this part of its dock open. */
  onMode: (mode: StudioMode) => void;
  onDock: (name: "Console" | "Scene") => void;
}

/** What the page keeps and Precision shows. */
export interface PrecisionContent {
  /** The outliner: groups, hide and lock. */
  groups: ReactNode;
  /** Every field of the selection, or of the scene with nothing selected. */
  fields: (active: boolean) => ReactNode;
  /** A CAD part's draft lives in its fields: they stay, out of sight, while their row is closed. */
  keepFields: boolean;
  /** The Dress controls, and the light panels with Rehearsal. Asked for closed rows too: they keep what is not saved. */
  finish?: (open: boolean) => ReactNode;
  lights?: (open: boolean) => ReactNode;
  units: ReactNode;
  /** Measurements and notes from Field. */
  siteCount: number;
}
/** Part view (#23), opened from the scene, the outliner or with Enter. */
export interface PartView {
  isolated: string | null;
  hovered: string | null;
  explode: number;
  onIsolate: (id: string | null) => void;
  onExplode: (value: number) => void;
}

/** The session's conversation, kept by the page as Precision is. */
export interface Talk { name: string | null; open: boolean; onOpen: (open: boolean) => void; content: ReactNode;
  /** The person closed it, and opened nothing in its place. */
  onClose: () => void }

const directions = [
  { id: "back", label: "Move back", key: "ArrowUp", glyph: "↑" },
  { id: "left", label: "Move left", key: "ArrowLeft", glyph: "←" },
  { id: "right", label: "Move right", key: "ArrowRight", glyph: "→" },
  { id: "forward", label: "Move forward", key: "ArrowDown", glyph: "↓" },
] as const;
type Direction = (typeof directions)[number]["id"];

const NOTHING: string[] = [];
const NOT_HERE = "Off while you walk a proposal.";
const pathStorage = () => { try { return window.localStorage; } catch { return undefined; } };
/** Scenes walked since the page was opened: the handoff is their next action, also after a visit to Advanced or Field. */
export const walkedScenes = new Set<string>();
/** Scenes whose line about assumed sizes was put away with "Not now", until the page is loaded again. */
export const quietScenes = new Set<string>();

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
          aria-keyshortcuts="Shift+G" onClick={() => value !== option && onChange(option)}>
          {WORKSPACE_NAMES[option]}
        </Button>
      ))}
    </div>
  );
}

export function GuidedStudio({
  scene, selected, tool, mobile, onSelect, setSelected, onEdit, disabled, assetUrl, history,
  connection, refusedMessage, refusedBanner, restored, view, onViewChange, goTo, onCamera, onWorkspace, onNext,
  project, precision, onPrecision, talk, panels, parts, onMenu, moved,
  tools, placeKeyAvailable, guidedRef, edited = new Set<string>(), noted, fieldDrafts, finished, notice, first, measured = null, onMeasured, savedAt, take, ask, askRef, askWaiting = false, askFailed = null, extras, onProposalWalk,
}: {
  scene: Scene;
  selected: string[];
  tool: ViewportTool;
  mobile: boolean;
  onSelect: (id: string, extend: boolean) => void;
  setSelected: (ids: string[]) => void;
  /** saved: told once the server has it. */
  onEdit: (ops: SceneOp[], saved?: () => void) => void;
  disabled: boolean;
  assetUrl: (key: string) => string;
  history: History;
  connection: string;
  refusedMessage?: string;
  refusedBanner?: ReactNode;
  /** Selected again as the scene opened, not chosen: the list shows it, and a phone's sheet stays shut. */
  restored?: MutableRefObject<string | null>;
  view: GuidedView;
  onViewChange: (view: GuidedView) => void;
  goTo?: CameraPose & { key: string };
  onCamera: (pose: CameraPose) => void;
  onWorkspace: (value: StudioWorkspace) => void;
  onNext: (action: GuidedNextAction) => void;
  /** The scene's project, for the way back to it. */
  project?: { id: string; title: string };
  /** What is open in Precision; null while it is closed. On a phone a request for a row opens it in Scene tools. */
  precision: PrecisionAt | null;
  onPrecision: (at: PrecisionAt | null) => void;
  /** Beside the scene in Precision's place, one of them at a time, and in a phone's Ask sheet. */
  talk?: Talk;
  panels: PrecisionContent;
  parts?: PartView;
  /** Brings the rail back; only while the app folded it for Precision. */
  onMenu?: () => void;
  /** Said beside the way to the full workspace. */
  moved?: ReactNode;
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
  /** A finished result for the selected object, with the way to compare it. */
  finished?: ReactNode;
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
  /** The ask bar: under the scene, or in a phone's sheet. */
  ask?: ReactNode;
  /** While Ask is a sheet: opens it and goes to its field. */
  askRef?: MutableRefObject<(() => void) | null>;
  /** A proposal is open, or an answer with nothing to apply, or the scene changed under one. */
  askWaiting?: boolean | "answer" | "changed";
  /** Why the last request failed, until the next one. */
  askFailed?: string | null;
  /** The open proposal's outlines. */
  extras?: ViewportExtras;
  /** Told while a proposal is walked: what saves or edits outside this layout is off then. */
  onProposalWalk?: (walking: boolean) => void;
}) {
  const units = useDisplayUnits();
  const ids = useId();
  const object = selected.length === 1 ? scene.objects.find((o) => o.id === selected[0]) : undefined;
  const objects = useMemo(() => scene.objects.filter(editable), [scene.objects]);
  const room = useMemo(() => (object ? roomLine(objectsByRoom(scene, [object])?.groups[0]) : ""), [scene.settings, object]);
  const structureLocked = blockoutSettings(scene).structureLocked, fixed = !object || object.locked || structureLocked;
  // A part is measured in its own object, and a world has no box to size.
  const sizable = !!object && editable(object), nameOf = (o: SceneObject) => o.kind === "part" ? partParams(o).name : o.name;
  const parent = object?.parentId ? scene.objects.find((o) => o.id === object.parentId) : undefined;
  // Back from Advanced or Field on a phone, the sheet stays closed: it would
  // cover the scene and the note of what was kept (#5).
  const [panelOpen, setPanelOpen] = useState(false);
  const [lost, setLost] = useState(false);
  const [walking, setWalking] = useState(false);
  const [walked, setWalked] = useState(() => walkedScenes.has(scene.id));
  // Read by the shortcuts of controls that are away during a walk.
  const walkingNow = useRef(false);
  walkingNow.current = walking;
  const walkFrom = useRef<GuidedView>("perspective");
  // A waiting proposal that is walked: as Ask has it now, and as it was when the walk began.
  const [proposed, setProposed] = useState<ProposedScene | null>(null), [visiting, setVisiting] = useState<ProposedScene | null>(null), [visitEnded, setVisitEnded] = useState("");
  const visitButton = useRef<HTMLElement | null>(null);
  const inProposal = walking && !!visiting, visit = inProposal && proposed?.key === visiting.key && proposed.scene.revision === scene.revision ? proposed : null;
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
  // A phone held sideways: the scene is about 140 px high, with width to spare.
  const narrow = useMedia("(max-width: 639px)"), short = useMedia("(max-height: 500px)"), phone = mobile && (narrow || short);
  const tiny = useMedia("(max-height: 640px)");
  // At large text the words need a phone's screen: the scene waits behind Show plan, 3D (#137).
  // A tablet has room for both.
  const enlarged = useLargeText() && mobile, large = enlarged && phone, tablet = useMedia("(max-width: 1023px)") && !mobile, [sceneShown, setSceneShown] = useState(false);
  const [noticeSlot, setNoticeSlot] = useState<HTMLElement | null>(null), [walkSlot, setWalkSlot] = useState<HTMLElement | null>(null);
  // On a low screen that is not enough: there Guided scrolls as a page does.
  const scrolls = large && tiny;
  // An open preview at large text would leave the object bar no room: there the scene keeps a height, goes
  // under the ask bar, and scrolls.
  const beside = !!ask && !mobile;
  const root = useRef<HTMLElement>(null), keyboard = useScreenKeyboard(root, mobile);
  const sideways = useMedia("(min-width: 560px) and (max-height: 500px)") && mobile && !large;
  const [toolsOpen, setToolsOpen] = useState(false), [toolsAt, setToolsAt] = useState<PrecisionPlace>("top");
  // One sheet at a time on a phone. Ask keeps what is in it while it is closed.
  const [askOpen, setAskOpen] = useState(false);
  const [placing, setPlacing] = useState(false);
  // Counts the sizes put back with a press: the fields start again from what is saved.
  const [backs, setBacks] = useState(0);
  const [renaming, setRenaming] = useState(false);
  // Where the check of assumed sizes is; null while it is closed.
  const [checkAt, setCheckAt] = useState<number | null>(null), [checkFrom, setCheckFrom] = useState<{ button: HTMLElement } | null>(null);
  const adjustButton = useRef<HTMLButtonElement>(null),
    toolsButton = useRef<HTMLButtonElement | null>(null),
    nextButton = useRef<HTMLButtonElement>(null),
    askButton = useRef<HTMLButtonElement>(null),
    askSheet = useRef<HTMLDivElement>(null),
    talkButton = useRef<HTMLButtonElement>(null),
    talkPanel = useRef<HTMLElement>(null),
    stopButton = useRef<HTMLButtonElement>(null),
    toolsPanel = useRef<HTMLDivElement>(null),
    sizeFields = useRef<HTMLFieldSetElement>(null),
    aside = useRef<HTMLElement>(null),
    region = useRef<HTMLElement>(null),
    moreButton = useRef<HTMLButtonElement>(null),
    aloneToggle = useRef<HTMLButtonElement>(null),
    nameField = useRef<HTMLInputElement>(null),
    placeButton = useRef<HTMLButtonElement>(null),
    placingLine = useRef<HTMLParagraphElement>(null),
    sceneBox = useRef<HTMLDivElement>(null),
    focusWidth = useRef(false),
    list = useRef<ObjectListHandle>(null),
    // #137: Esc or Close returns focus to whatever opened the sizes: the
    // object's row in the list, or something else.
    opener = useRef<"list" | "adjust">("adjust");
  // One polite live region for list, inspector and cue announcements.
  const [announcement, setAnnouncement] = useState({ text: "", key: 0 });
  const announce = useCallback((text: string) => setAnnouncement((current) => ({ text, key: current.key + 1 })), []);
  // The last applied size change, shown in the panel with the value it replaced.
  const [applied, setApplied] = useState<{ id: string; name: string; was: number; value: number; revision: number } | null>(null);
  const [step, setStep] = useState<number>(0.1), stepName = (metres: number) => units === "metric" && metres < 0.1 ? formatMillimetres(metres) : formatLength(metres), stepText = stepName(step);
  // What is typed in a size field and not saved. Somebody else's change of that size puts theirs in the field.
  const [draft, setDraft] = useState<SizeDraft | null>(null);
  const typed = draft && object && onAxis(object, draft.axis) === draft.was ? draft : null;
  // On a phone a new selection opens its size and move sheet; Close keeps the selection.
  // A row chosen by arrow keys leaves the panel closed until Enter (#137).
  const quietId = useRef<string | null>(null);
  // An add on a phone, or a return to one: its panel stays closed, also when Undo then Redo
  // brings the object back, until something else is selected (#5).
  const firstAdd = useRef<string | null>(mobile && object ? object.id : null);
  useEffect(() => {
    setPanelOpen(mobile && !askOpen && !!object && quietId.current !== object.id && firstAdd.current !== object.id && restored?.current !== object.id);
    quietId.current = null;
    if (object && restored) restored.current = null;
    if (!(selected.length === 1 && selected[0] === firstAdd.current)) firstAdd.current = null;
    setPlacing(false);
    setRenaming(false);
    setApplied(null);
    setDraft(null);
    inField.current = keptName.current = null;
    if (!mobile && object && focusWidth.current) focusSizes();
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
    return !!typed || (!!nameField.current && nameField.current.value !== object.name);
  };
  // The layout changes under a field of Ask or of a row of Precision. Its sheet, or the same row, is open in the other
  // place already in this render: what is typed in a row goes with the row.
  const turned = useRef(mobile), moving = useRef<{ row: boolean; field: HTMLElement } | null>(null);
  if (turned.current !== mobile) {
    const field = typingIn(), row = !!field?.closest(`[id^="${ids}-row-"]`);
    moving.current = field && (row || field.matches('[aria-label="Command"]')) && root.current?.contains(field) ? { row, field } : null;
  }
  const rowMoves = turned.current !== mobile && !!moving.current?.row;
  const rowAt = mobile ? (rowMoves && precision?.at) || toolsAt : rowMoves ? toolsAt : precision?.at ?? "top";
  const panelShown = mobile && panelOpen && !!object && !askOpen, precise = !mobile && (!!precision || rowMoves) && !walking;
  const talking = !!talk?.open && !walking && !precise, talkBeside = talking && !mobile;
  // The fields of the bar, Precision and a phone's sheet are not the same ones. A tablet turned over 1024 px, or 3D lost,
  // changes the place in the middle of a word: what is typed goes on there, with the focus. Closed, it is dropped.
  const inField = useRef<SizeAxis | null>(null), keptName = useRef<string | null>(null);
  useLayoutEffect(() => {
    const now = turned.current !== mobile && (!!typed || renaming);
    if (turned.current !== mobile && moving.current) {
      const { row } = moving.current;
      if (mobile) { setToolsAt(rowAt); setToolsOpen(row); setAskOpen(!row); }
      else if (row) { quietly.current = true; onPrecision({ at: toolsAt }); }
    }
    // A tablet turned to a phone: the conversation goes on in the Ask sheet.
    if (turned.current !== mobile && mobile && talk?.open && !moving.current?.row) setAskOpen(true);
    turned.current = mobile;
    if (now && mobile) setPanelOpen(true);
    else if (now && renaming && !precision) { quietly.current = true; onPrecision({ at: "top" }); }
    else if (!now) {
      if (!panelShown && !precise) { setRenaming(false); keptName.current = null; }
      if (mobile ? !panelShown : walking) { setDraft(null); inField.current = null; }
    }
    if (inField.current && nothingFocused()) sizeFields.current?.querySelector<HTMLElement>(`[data-axis="${inField.current}"]`)?.focus({ preventScroll: true });
  }, [mobile, panelShown, precise, walking]);
  const setSize = (id: string) => ({ axis, name, was, value, ops }: SizeChange) => {
    onEdit(ops);
    if (value === was) return;
    sayWhenSaved(id, (o) => Math.abs(onAxis(o, axis) - value) < 1e-6, () => {
      setApplied({ id, name, was, value, revision: scene.revision });
      announce(`${name} ${formatLength(value, undefined, 2)} applied.`);
    });
  };
  // A phone's sheets lie over the object list, under the scene or beside it, so the scene stays whole (#137, #543).
  const [dock, setDock] = useState<HTMLElement | null>(null), [said, setSaid] = useState<HTMLElement | null>(null);
  const [askSlot, setAskSlot] = useState<HTMLElement | null>(null), [toolsBody, setToolsBody] = useState<HTMLElement | null>(null), [sizesSlot, setSizesSlot] = useState<HTMLElement | null>(null), [precisionBody, setPrecisionBody] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (nothingFocused()) moving.current?.field.focus({ preventScroll: true });
  }, [mobile, askOpen, toolsOpen, precise, askSlot, toolsBody, precisionBody]);
  // By then every part is drawn in its new place, and what is opened next takes the focus as always.
  useEffect(() => {
    const frame = requestAnimationFrame(() => { moving.current = null; });
    return () => cancelAnimationFrame(frame);
  }, [mobile]);
  const revealList = useCallback(() => {
    setPanelOpen(false); setPlacing(false);
    if (mobile) { setToolsOpen(false); setAskOpen(false); setPathStep(null); }
    else { quietly.current = true; onPrecision({ at: "objects" }); }
  }, [mobile, onPrecision]);
  useEffect(() => {
    if (!object) return;
    const warn = (event: BeforeUnloadEvent) => { if (unapplied.current()) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [!object]);
  useEffect(() => {
    if (panelOpen && focusWidth.current) {
      focusWidth.current = false;
      sizeFields.current?.querySelector("input")?.focus();
    }
  }, [panelOpen]);
  useEffect(() => {
    if (toolsOpen && !moving.current) return onceFocusReturned(() => focusFirstOf([toolsPanel.current?.querySelector<HTMLElement>(`[data-precision-row="${toolsAt}"]`), toolsPanel.current?.querySelector<HTMLElement>("button")]));
  }, [toolsOpen]);
  const openTools = (at: PrecisionPlace) => {
    setAskOpen(false);
    setToolsAt(at);
    setToolsOpen(true);
    if (toolsOpen) toolsPanel.current?.querySelector<HTMLElement>(`[data-precision-row="${at}"]`)?.focus();
  };
  // Its field, or what waits for an answer: there the phone's keyboard would only be in the way.
  const focusAsk = () => { onceFocusReturned(() => askSheet.current?.querySelector<HTMLElement>(askWaiting || askFailed || talk?.open ? "h2" : "input")?.focus()); };
  const openAsk = () => {
    setPanelOpen(false); setToolsOpen(false); setPathStep(null); setPlacing(false);
    setAskOpen(true);
    if (askOpen) focusAsk();
  };
  // Opened from its button, or by the page: beside the scene, or in a phone's Ask sheet. Both take the focus to its title.
  useEffect(() => {
    if (!talk?.open) return;
    if (mobile) return openAsk();
    setPathStep(null);
    return onceFocusReturned(() => talkPanel.current?.querySelector<HTMLElement>("h2")?.focus());
  }, [talk?.open]);
  useEffect(() => { if (askOpen) return () => talk?.onOpen(false); }, [askOpen]);
  const closeTalk = () => {
    talk?.onClose();
    requestAnimationFrame(() => { if (nothingFocused()) focusFirstOf([talkButton.current]); });
  };
  // A sheet that is only hidden can still hold the focus for a moment.
  const left = (sheet: RefObject<HTMLElement>) => nothingFocused() || !!sheet.current?.contains(document.activeElement);
  const closeAsk = () => {
    if (talk?.open) talk.onClose();
    setAskOpen(false);
    requestAnimationFrame(() => left(askSheet) && focusFirstOf([askButton.current, toolsButton.current]));
  };
  // Back from a walk of its proposal, the button that began it takes the focus.
  useEffect(() => { if (askOpen && !moving.current && !visiting) focusAsk(); }, [askOpen]);
  useEffect(() => {
    if (!askRef) return;
    askRef.current = mobile && ask && !walking ? () => { talk?.onOpen(false); openAsk(); } : null;
    return () => { askRef.current = null; };
  });
  // The answer can come while the sheet is closed.
  useEffect(() => { if (askWaiting && mobile && !askOpen) announce(askWaiting === "changed" ? "The scene changed. What your proposal means now is under Ask." : `${askWaiting === "answer" ? "An answer" : "A proposal"} waits under Ask. Nothing has changed yet.`); }, [askWaiting]);
  useEffect(() => { if (askFailed && mobile && !askOpen) announce(`Ask failed. ${askFailed} Your text is kept under Ask.`); }, [askFailed]);
  // What is typed in stays in view above the keyboard, with what else the page still shows, and above the buttons that
  // come with the first digit.
  useEffect(() => {
    const at = document.activeElement;
    if ((keyboard.up || (mobile && typed)) && root.current?.contains(at)) for (const part of [at?.closest("label"), at]) part?.scrollIntoView?.({ block: "nearest" });
  }, [keyboard, !!typed]);
  // On a wide screen the sizes are there already, in the bar or in Precision.
  const focusSizes = () => { focusWidth.current = false; onceFocusReturned(() => sizeFields.current?.querySelector("input")?.focus()); };
  const openPanel = useCallback(() => {
    if (!object) return;
    opener.current = "adjust";
    if (!mobile) return focusSizes();
    focusWidth.current = true;
    setAskOpen(false);
    setPanelOpen(true);
    if (panelOpen) sizeFields.current?.querySelector("input")?.focus();
  }, [object, panelOpen, mobile]);
  const selectFromList = useCallback((id: string, extend: boolean, quiet = false) => {
    // Space and Shift+click can leave one object selected too: the list stays then as well.
    const next = !extend ? [id] : selected.includes(id) ? selected.filter((other) => other !== id) : [...selected, id];
    quietId.current = quiet && next.length === 1 ? next[0] : null;
    onSelect(id, extend);
  }, [onSelect, selected]);
  const openFromList = useCallback((id: string, how: "key" | "pointer") => {
    // Enter goes to Width and Esc comes back to the row; a tap or click
    // selects the way a pick on the plan does.
    opener.current = how === "key" ? "list" : "adjust";
    quietId.current = null;
    focusWidth.current = how === "key";
    if (!mobile) return void (how === "key" && object?.id === id && focusSizes());
    setPanelOpen(true);
    // A row already selected keeps the panel mounted: focus Width now.
    if (how === "key" && object?.id === id && panelOpen) {
      focusWidth.current = false;
      sizeFields.current?.querySelector("input")?.focus();
    }
  }, [object?.id, panelOpen, mobile]);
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
  // Precision (a wide screen). Opened, it takes the focus: its title, or the row that was asked for. Close and Esc give
  // it back to what opened it.
  const quietly = useRef(false), opened = useRef(!!precision), arrived = useRef(false), from = useRef<HTMLElement | "more" | null>(null);
  useEffect(() => {
    const was = opened.current, first = !arrived.current;
    opened.current = !!precision;
    arrived.current = true;
    if (!precision) from.current = null;
    if (mobile) {
      // O or I on a phone. What a tablet left open, or an entry, opens no sheet over the scene.
      if (precision && !first) { onPrecision(null); if (!walkingNow.current) openTools(precision.at); }
      return;
    }
    if (!precision) return;
    // Both lie over or beside the scene: one at a time, or it has no width left.
    setPathStep(null);
    const active = document.activeElement instanceof HTMLElement && !nothingFocused() ? document.activeElement : null;
    if (!was && from.current !== "more") from.current = active && !active.closest('[role="dialog"]') ? active : null;
    if (quietly.current || first) { quietly.current = false; return; }
    return onceFocusReturned(() => aside.current?.querySelector<HTMLElement>(precision.at === "top" ? "h2" : `[data-precision-row="${precision.at}"]`)?.focus());
  }, [precision]);
  // A button that goes away with its press hands the focus on, or it would fall to the page.
  const handOn = (...to: (() => HTMLElement | null | undefined)[]) => requestAnimationFrame(() => { if (nothingFocused()) focusFirstOf(to.map((find) => find())); });
  const openMore = (at: PrecisionPlace) => { from.current = "more"; onPrecision({ at }); };
  const closePrecision = () => {
    const back = from.current;
    inField.current = null;
    onPrecision(null);
    announce(`Precision closed.${object ? ` ${nameOf(object)}, selected.` : ""}`);
    requestAnimationFrame(() => {
      if (nothingFocused() || aside.current?.contains(document.activeElement)) focusFirstOf([back === "more" ? moreButton.current : back, toolsButton.current]);
    });
  };
  // The list is the way on while 3D is lost, so it opens by itself, and leaves the person where they are.
  useEffect(() => {
    if (!lost || mobile || aside.current?.contains(document.activeElement)) return;
    quietly.current = true;
    onPrecision({ at: "objects" });
  }, [lost, mobile]);
  // Esc steps back one layer: placing, then Scene tools, then the panel.
  const pathShown = !!pathStep && pathReady;
  const showStep = (step: PathStep | null) => {
    if (!step) return closePath();
    // One sheet at a time on a phone, and Precision or the path on a wide screen.
    if (mobile) { setPanelOpen(false); setAskOpen(false); }
    else { onPrecision(null); talk?.onOpen(false); }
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
    else if (precise) {
      const inSizes = nothingFocused() || !!region.current?.contains(document.activeElement);
      if (inSizes && opener.current === "list" && object && list.current?.focusRow(object.id)) {
        opener.current = "adjust";
        announce(`${nameOf(object)}, selected.`);
      // Esc in a field that was typed in only puts the saved size back.
      } else if (!typed) closePrecision();
    }
    else if (talkBeside) closeTalk();
    else if (toolsOpen) closeTools();
    else if (askOpen) closeAsk();
    else if (panelShown) closePanel();
    else if (pathShown) closePath();
    else if (checkAt !== null && sizesShown) setCheckAt(null);
    else return false;
    return true;
  };
  const liveStepBack = useRef(stepBack);
  liveStepBack.current = stepBack;
  // Enter applies a length by leaving the field, so focus can rest on the
  // page; Esc from there still steps back and returns focus to the row (#137).
  const layered = placing || precise || talkBeside || toolsOpen || askOpen || panelShown || pathShown || checkAt !== null;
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
    requestAnimationFrame(() => left(toolsPanel) && toolsButton.current?.focus({ preventScroll: true }));
  };
  const move = (direction: Direction, large = false) => {
    if (!object || fixed || disabled) return;
    onEdit([{ type: "move", id: object.id, position: nudge(object, direction, large, step) }]);
  };
  const liveMove = useRef(move);
  liveMove.current = move;
  // A save under way queues what comes next, and a press that ends a typed size starts one: Lock and Place still
  // take it. Not while edits are held for another account, which takes none.
  const held = disabled && !!history.unsaved;
  const startPlacing = useCallback(() => {
    if (!object || fixed || held) return;
    setPlacing((value) => !value);
    if (view !== "plan") onViewChange("plan");
  }, [object, fixed, held, view, onViewChange]);
  // Walking is a look from inside: it needs the 3D view, and somewhere to walk.
  const canWalk = !lost && (objects.length > 0 || hasNativeGeometry(scene));
  const enter = () => {
    setToolsOpen(false);
    setAskOpen(false);
    setPlacing(false);
    walkFrom.current = view;
    if (view !== "perspective") onViewChange("perspective");
    setVisitEnded("");
    setWalking(true);
  };
  const walk = () => { if (canWalk && !walking) enter(); };
  const visitProposal = useRef<(proposed: ProposedScene, button: HTMLElement) => void>(() => {});
  visitProposal.current = (proposed, button) => {
    if (lost || walking) return;
    visitButton.current = button;
    setVisiting(proposed);
    enter();
  };
  const visitor = useMemo(() => ({ onProposed: setProposed, onRequest: () => setVisitEnded(""), start: lost ? null : (proposed: ProposedScene, button: HTMLElement) => visitProposal.current(proposed, button) }), [lost]);
  const startedWalking = () => {
    walkedScenes.add(scene.id);
    setWalked(true);
  };
  const stopWalking = (why = visiting ? "Back to the proposal. It still waits, and nothing was saved." : "Stopped walking.") => {
    setWalking(false);
    if (walkFrom.current !== "perspective") onViewChange(walkFrom.current);
    announce(`${why} ${walkFrom.current === "front" ? "Front is open." : `${walkFrom.current === "plan" ? "Plan" : "The view"} is as you left it.`}`);
    // On a phone the next action is in Scene tools.
    if (!visiting) requestAnimationFrame(() => nothingFocused() && focusFirstOf([nextButton.current, toolsButton.current]));
  };
  // Losing the 3D view, or going from it to Plan or Front, ends the walk; arriving from there does not.
  const viewBefore = useRef(view);
  useEffect(() => {
    if (lost || (view !== "perspective" && viewBefore.current === "perspective")) {
      if (walkingNow.current) announce(lost ? "Stopped walking: the 3D view was lost." : `Stopped walking. ${VIEW_NAMES[view]} is open.`);
      setWalking(false);
    }
    viewBefore.current = view;
  }, [lost, view]);
  useEffect(() => { setWalking(false); setVisiting(null); setVisitEnded(""); setWalked(walkedScenes.has(scene.id)); }, [scene.id]);
  useEffect(() => { if (walking) stopButton.current?.focus({ preventScroll: true }); }, [walking]);
  useEffect(() => {
    if (!inProposal) return;
    onProposalWalk?.(true);
    return () => onProposalWalk?.(false);
  }, [inProposal, onProposalWalk]);
  // The words about a walk that ended go with its proposal, and with the next request or edit. Not with the same
  // proposal checked again: that follows at once, and nobody would have read them.
  useEffect(() => { setVisitEnded(""); }, [!askWaiting, disabled]);
  // What was walked is decided, replaced or out of date: nobody stays in it.
  useEffect(() => {
    if (!inProposal || visit) return;
    const why = `The walk ended: ${!askWaiting ? "the proposal does not wait any more." : askWaiting === "answer" ? "an answer came in place of the proposal." : proposed && proposed.key !== visiting.key ? "another proposal took its place." : "a newer revision was saved after the proposal you walked was made."}`;
    setVisitEnded(why);
    stopWalking(why);
  }, [inProposal, visit]);
  // However the walk of a proposal ended, the person is back at it: on a phone in its sheet.
  useEffect(() => {
    if (walking || !visiting) return;
    if (mobile && !askOpen) return setAskOpen(true);
    setVisiting(null);
    if (nothingFocused()) focusFirstOf([visitButton.current, askSheet.current?.querySelector<HTMLElement>("h2"), nextButton.current, toolsButton.current]);
  }, [walking, visiting, mobile, askOpen]);
  // A copy is selected once it is in the scene. If it is refused, or undone while selected, the original is again.
  const copied = useRef<{ id: string; of: string; there: boolean } | null>(null);
  const duplicable = useMemo(() => !!object && canDuplicate(scene, object), [scene, object]);
  const duplicate = () => {
    if (!object || !duplicable || held) return;
    const op = duplicateOp(scene, object);
    copied.current = { id: op.object.id, of: object.id, there: false };
    onEdit([op]);
    sayWhenSaved(op.object.id, () => true, () => announce(`${op.object.name} added beside ${object.name}, and selected.`));
  };
  useEffect(() => {
    const copy = copied.current, there = !!copy && scene.objects.some((o) => o.id === copy.id);
    if (!copy || there === copy.there) return;
    if (there) {
      copy.there = true;
      setSelected([copy.id]);
      // The copy may have no Duplicate itself, as an opening that took the wall's last place.
      return void handOn(() => aloneToggle.current, () => moreButton.current, () => toolsButton.current);
    }
    copied.current = null;
    if (!(selected.length === 1 && selected[0] === copy.id)) return;
    if (!panelOpen) quietId.current = copy.of;
    setSelected([copy.of]);
  }, [scene.objects]);
  // Only what is selected is drawn, on this screen alone: hide and show in the object list are saved edits.
  const [alone, setAlone] = useState(false);
  const aloneIds = useMemo(() => objects.filter((o) => o.visible && selected.includes(o.id)).map((o) => o.id), [objects, selected]);
  const onlyShown = alone && !walking && !parts?.isolated && aloneIds.length > 0;
  useEffect(() => { if (!aloneIds.length) setAlone(false); }, [aloneIds.length]);
  useEffect(() => { setAlone(false); }, [scene.id]);
  const aloneName = aloneIds.length === 1 ? objects.find((o) => o.id === aloneIds[0])!.name : `${aloneIds.length} objects`;
  const showAlone = (on: boolean) => {
    setAlone(on);
    announce(on ? `Only ${aloneName} shown. The scene itself is as it was.` : "The whole scene is drawn again.");
  };
  // The sizes nobody gave: the part being checked, and their outlines, which give way to a proposal's.
  const assumed = useMemo(() => openParts(scene), [scene.objects, scene.settings, scene.bounds]);
  const [quiet, setQuiet] = useState(() => quietScenes.has(scene.id));
  useEffect(() => { setCheckAt(null); setQuiet(quietScenes.has(scene.id)); }, [scene.id]);
  const sizesShown = !walking && !askWaiting && (mobile ? toolsOpen : !selected.length && (checkAt !== null || !quiet));
  const checking = sizesShown ? checkedPart(assumed, checkAt) : undefined;
  // Dashes alone say nothing: they are drawn where the words are, too.
  const dashed = sizesShown || (precise && rowAt === "sizes");
  // A new function draws the whole scene again, so it stays the same one until a line has to move.
  const boxes = useMemo(() => JSON.stringify(outlinedBoxes(scene, !dashed ? [] : checking ? [checking] : assumed, parts?.isolated ? [] : onlyShown ? aloneIds : undefined)), [scene.objects, scene.bounds, assumed, dashed, checking, parts?.isolated, onlyShown, aloneIds]);
  const assumedExtras = useMemo(() => assumedOutlines(JSON.parse(boxes)), [boxes]);
  // A new object is selected. On a phone the size sheet covers most of the scene, so the
  // object stays in view, selected; Adjust opens the sheet (#5).
  const insert = (op: Extract<SceneOp, { type: "add" }>) => {
    onEdit([op]);
    if (mobile) firstAdd.current = op.object.id;
    setSelected([op.object.id]);
  };
  // Plain shapes: open by itself where there is nothing yet, and it stays while more are added.
  const [addOpen, setAddOpen] = useState(!objects.length), [added, setAdded] = useState<{ id?: string; revision: number; text: string } | null>(null);
  useEffect(() => { setAddOpen(!objects.length); setAdded(null); }, [scene.id]);
  const add = (shape: ShapeName) => {
    // A lock would refuse the undo as well.
    const { op, text } = structureLocked ? { op: undefined, text: "The structure is locked. Nothing was added. Unlock it in the full workspace, in Blockout." } : addShape(scene, shape);
    setAdded({ id: op?.object.id, revision: scene.revision, text });
    if (!op) return announce(text);
    insert(op);
    sayWhenSaved(op.object.id, () => true, () => announce(text));
  };
  // About the object while it is selected, and about a refusal until something changes.
  const addNote = added && (added.id ? object?.id === added.id : scene.revision === added.revision) ? <p data-testid="add-note" className={mobile ? "border-b py-2" : "max-w-full self-center rounded-md border bg-background/95 px-3 py-1.5 text-xs"}>{added.text}</p> : null;
  const addBar = <AddBar sheet={mobile} open={addOpen} onOpen={setAddOpen} held={held} onAdd={add} />;
  const next = guidedNextAction(scene, { walked, canWalk });
  const nextRun = useRef(() => {});
  nextRun.current = () => {
    if (walking) return;
    if (next.id === "place") {
      if (disabled) return;
      const op = drawToOp(scene, { kind: "platform", x0: -1, z0: -0.5, x1: 1, z1: 0.5 });
      if (op.type === "add") insert(op);
      return;
    }
    if (next.id === "walk") return walk();
    onNext(next);
  };
  const runNext = useCallback(() => nextRun.current(), []);
  const switchView = useCallback(() => onViewChange(view === "plan" ? "perspective" : "plan"), [view, onViewChange]);
  const livePrecision = useRef(() => {});
  livePrecision.current = () => precision ? closePrecision() : onPrecision({ at: "top" });
  const liveTools = useRef(() => {});
  liveTools.current = () => toolsOpen ? closeTools() : openTools("top");
  const toggleTools = useCallback(() => {
    if (walkingNow.current) return;
    if (mobile) liveTools.current();
    else livePrecision.current();
  }, [mobile]);
  const single = useCallback(() => !!object && !walkingNow.current, [object]);
  const startRename = useCallback(() => {
    if (!object) return;
    if (mobile) { setAskOpen(false); setPanelOpen(true); }
    else if (!precision) { quietly.current = true; onPrecision({ at: "top" }); }
    setRenaming(true);
  }, [object, mobile, precision, onPrecision]);
  const liveDuplicate = useRef(duplicate), liveAlone = useRef(() => {});
  liveDuplicate.current = duplicate;
  liveAlone.current = () => showAlone(!alone);
  useShortcut({ id: "studio-guided-duplicate", label: "Studio: duplicate the selected object", key: "", run: useCallback(() => liveDuplicate.current(), []), enabled: useCallback(() => duplicable && !walkingNow.current, [duplicable]) });
  const canBeAlone = aloneIds.length > 0 && !parts?.isolated;
  useShortcut({ id: "studio-guided-alone", label: `Studio: ${alone ? "show the whole scene again" : "show only the selection"}`, key: "", run: useCallback(() => liveAlone.current(), []), enabled: useCallback(() => canBeAlone && !walkingNow.current, [canBeAlone]) });
  const canPlace = useCallback(() => !!object && !fixed && !disabled && !walkingNow.current, [object, fixed, disabled]);
  const placeable = useCallback(() => !!object && !fixed && !held && !walkingNow.current, [object, fixed, held]);
  useShortcut({ id: "studio-guided-view", label: "Studio: switch Plan / 3D", key: "shift+x", run: switchView });
  useShortcut({ id: "studio-guided-tools", label: mobile ? "Studio: open or close Scene tools" : "Studio: open or close Precision", key: "shift+k", run: toggleTools });
  useShortcut({ id: "studio-guided-next", label: `Studio: next action · ${next.label}`, key: "shift+n", run: runNext });
  useShortcut({ id: "studio-guided-adjust", label: mobile ? "Studio: adjust the selected object" : "Studio: size of the selected object", key: "shift+i", run: openPanel, enabled: single });
  useShortcut({ id: "studio-guided-rename", label: "Studio: rename the selected object", key: "", run: startRename, enabled: single });
  const nudgeLeft = useCallback(() => liveMove.current("left"), []),
    nudgeRight = useCallback(() => liveMove.current("right"), []),
    nudgeBack = useCallback(() => liveMove.current("back"), []),
    nudgeForward = useCallback(() => liveMove.current("forward"), []);
  useShortcut({ id: "studio-guided-nudge-left", label: `Studio: move the selection left ${stepText}`, key: "", run: nudgeLeft, enabled: canPlace });
  useShortcut({ id: "studio-guided-nudge-right", label: `Studio: move the selection right ${stepText}`, key: "", run: nudgeRight, enabled: canPlace });
  useShortcut({ id: "studio-guided-nudge-back", label: `Studio: move the selection back ${stepText}`, key: "", run: nudgeBack, enabled: canPlace });
  useShortcut({ id: "studio-guided-nudge-forward", label: `Studio: move the selection forward ${stepText}`, key: "", run: nudgeForward, enabled: canPlace });
  const firstSteps = first?.steps && !first.steps.hidden && !walking && <FirstStepsStrip said={said} steps={first.steps} mobile={mobile} empty={!objects.length} canUndo={history.canUndo} onHide={() => {
    first.hide(true);
    announce("First scene steps hidden. Commands can show them again.");
    requestAnimationFrame(() => nothingFocused() && (toolsButton.current ?? nextButton.current)?.focus({ preventScroll: true }));
  }} />;
  const written = useCanvasNames(scene, selected, view, { active: !walking, few: phone, measured });
  const names = useMemo(() => onlyShown ? written.names?.filter((name) => !name.objectId || aloneIds.includes(name.objectId)) : written.names, [onlyShown, written.names, aloneIds]);
  const hasVisit = useMemo(() => routed && cueCaptions(scene).length > 0, [routed, scene.settings, scene.objects]);
  const details = `${scene.discipline} · ${objects.length} ${objects.length === 1 ? "object" : "objects"} · revision ${scene.revision}${edited.size ? ` · ${edited.size} edited this visit` : ""}`;
  const partView = parts?.isolated && (
    <div role="group" aria-label="Part view" className="flex items-center gap-3 self-center rounded-md border bg-background/90 px-3 py-1 text-xs">
      <ExplodeSlider value={parts.explode} onChange={parts.onExplode} />
      <Button size="sm" type="button" variant="outline" className="min-h-11" onClick={() => { parts.onIsolate(null); handOn(() => moreButton.current, () => toolsButton.current); }}>Exit part view</Button>
    </div>
  );
  const aloneNote = onlyShown && (
    <div role="group" aria-label="Only the selection is drawn" className="flex max-w-full items-center gap-3 self-center rounded-md border border-primary bg-background/90 px-3 py-1 text-xs">
      <p className="min-w-0 truncate">Only {aloneName} shown</p>
      <Button size="sm" type="button" variant="outline" className="min-h-11" onClick={() => { showAlone(false); handOn(() => moreButton.current, () => toolsButton.current); }}>Show all</Button>
    </div>
  );
  const aloneButton = canBeAlone && <Button ref={aloneToggle} size="sm" type="button" variant={alone ? "secondary" : "ghost"} className="min-h-11" aria-pressed={alone} onClick={() => showAlone(!alone)}>Show only {selected.length > 1 ? "these" : "this"}</Button>;
  // In Precision and at the top of a phone's Scene tools: its size sheet has no height to spare.
  const objectActions = <>
    {duplicable && <Button size="sm" type="button" variant="ghost" className="min-h-11 px-2" aria-disabled={held || undefined} onClick={duplicate}>Duplicate</Button>}
    {aloneButton}
  </>;
  const viewSwitch = (
    <div role="group" aria-label="View" className="inline-flex shrink-0 rounded-md border bg-background/90">
      {/* A phone's header has room for two beside the state of the scene. Front is in Scene tools there, and here while it is open. */}
      {(mobile && view !== "front" ? ["plan", "perspective"] as const : ["plan", "perspective", "front"] as const).map((value) => (
        <Button key={value} size="sm" type="button" variant={view === value ? "secondary" : "ghost"} aria-pressed={view === value}
          aria-keyshortcuts={value === "front" ? undefined : "Shift+X"} className={cn("min-h-11 min-w-11", mobile && "px-2")} onClick={() => onViewChange(value)}>
          {VIEW_NAMES[value]}
        </Button>
      ))}
      {!mobile && <Button size="sm" type="button" variant="ghost" className="min-h-11" disabled={!canWalk} title={canWalk ? "Look at the scene from inside at eye height. It changes nothing; Esc stops." : undefined}
        aria-describedby={canWalk ? undefined : `${ids}-visitor`} onClick={walk}>Visitor</Button>}
      {!mobile && !canWalk && <span id={`${ids}-visitor`} className="self-center pr-2 text-muted-foreground">{lost ? "Visitor needs the 3D view" : "Nothing to walk in yet"}</span>}
    </div>
  );
  // A walk, a placement and what the 3D view has to say need it open.
  const needed = walking || placing || lost || viewportNotice, folded = large && !sceneShown && !needed;
  const docked = mobile && !walking && (panelShown || toolsOpen || askOpen || pathShown);
  // Where Guided scrolls as a page, a sheet opened from far down the list starts at its title.
  useEffect(() => {
    if (scrolls && docked && !placing && !dock?.contains(document.activeElement)) dock?.scrollIntoView?.({ block: "start" });
  }, [scrolls, docked, dock, panelShown, toolsOpen, askOpen, pathStep]);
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
  // Not before there is a place for them: at the end of the page they would scroll it.
  const rowsSlot = mobile ? toolsBody : precisionBody, rowsDrawn = useRef(false), rowsKept = useRef(false);
  if (rowsSlot) rowsDrawn.current = true;
  // Finish and Lights hold what is typed and not saved, also after a phone's sheet is closed.
  if ((mobile ? toolsOpen : precise) && (rowAt === "finish" || rowAt === "lights")) rowsKept.current = true;
  const swipePanel = useSwipeDown(closePanel), swipeTools = useSwipeDown(closeTools), swipeAsk = useSwipeDown(closeAsk);
  // Placing the first object is the one thing to do in an empty scene; after that, asking is.
  const askInNav = !!ask && (next.id !== "place" || askWaiting || !!askFailed);
  const [visitorSlot, setVisitorSlot] = useState<HTMLElement | null>(null);
  const cues = useMemo(() => cueCaptions(scene).length, [scene.settings, scene.objects]);
  const modelFailed = useFailedModels();
  // One line, and only for what the app works out already.
  const problem = (() => {
    const failed = scene.objects.find(modelFailed), outside = envelopeExceptions({ ...scene, objects: scene.objects.filter((o) => o.visible) }, ["lighting_position", "fixture"]);
    const id = failed?.id ?? outside[0]?.id;
    return id === undefined ? undefined : { id, text: failed ? `${nameOf(failed)}: ${MODEL_FAILED}. Its box is shown.` : `Outside the playing area: ${exceptionList(outside, units, 1)}.` };
  })();
  const fullWorkspace = { name: WORKSPACE_NAMES.advanced, note: "⇧G", run: () => onWorkspace("advanced") };
  const lockReason = structureLocked ? "The structure is locked. Unlock it in the full workspace, in Blockout." : object?.locked ? "Locked. Unlock it to change its size or place." : "";
  const sizeNote = typed ? draftLine(typed) : lockReason;
  const appliedLine = object && applied?.id === object.id && (
    <p data-testid="guided-applied"><span aria-hidden>✓ </span>{applied.name} {formatLength(applied.value, undefined, 2)} applied · was {formatLength(applied.was, undefined, 2)} at revision {applied.revision}</p>
  );
  // Like the other controls it keeps the focus while the last edit saves.
  const setLocked = () => object && !held && onEdit([{ type: "set locked", id: object.id, locked: !object.locked }]);
  // A phone's sheet and Precision.
  const renameRow = object && (
    <GuidedName key={object.id} object={object} mobile={mobile} disabled={disabled} editing={renaming} field={nameField} kept={keptName}
      onEditing={setRenaming} onRename={(op) => {
        onEdit([op]);
        sayWhenSaved(op.id, (o) => o.name === op.name, () => announce(`Renamed to ${op.name}.`));
      }} />
  );
  const moveGroup = object && (
    <div role="group" aria-label={`Move ${object.name}, step ${stepText}`} className="space-y-1"
      onKeyDown={(event: KeyboardEvent) => {
        const direction = directions.find((d) => d.key === event.key);
        if (!direction) return;
        event.preventDefault();
        event.stopPropagation();
        move(direction.id, event.shiftKey);
      }}>
      <p>Move · step {stepText}</p>
      <div className="flex flex-wrap gap-1">
        {directions.map((direction) => (
          <Button key={direction.id} size="sm" variant="outline" type="button" aria-label={`${direction.label} ${stepText}`}
            // Saving keeps focus here (aria-disabled), so arrow keys continue after it.
            disabled={fixed} aria-disabled={disabled || undefined} className="min-h-11 min-w-11" onClick={(event) => move(direction.id, event.shiftKey)}>
            {direction.glyph}
          </Button>
        ))}
        <Button ref={placeButton} size="sm" variant={placing ? "secondary" : "outline"} type="button" aria-pressed={placing}
          aria-keyshortcuts={placeKeyAvailable ? "P" : undefined} disabled={fixed} aria-disabled={held || undefined} className="min-h-11"
          onClick={startPlacing}>
          Place{placeKeyAvailable && <kbd className="ml-1 text-[10px]">P</kbd>}
        </Button>
      </div>
      <p className="text-muted-foreground">
        {mobile ? "Place, then tap the plan. No drag needed." : "Arrow keys nudge · Shift for 1.0 m · Place, then click the plan, no drag."}
      </p>
    </div>
  );
  return (
    <section
      ref={root}
      aria-label="Studio"
      style={keyboard.under ? { paddingBottom: keyboard.under } : undefined}
      className={cn("relative flex min-h-0 flex-1 flex-col", !mobile && "[container-type:inline-size]", // What the keyboard reaches stays clear of the actions at the bottom.
        scrolls && "overflow-y-auto", scrolls && !short && !walking && "scroll-pb-[132px]")}
      onKeyDown={(event) => {
        // A dialog opened from here keeps its own Escape.
        if (event.key !== "Escape" || !event.currentTarget.contains(event.target as Node)) return;
        // A field in a row of Precision, or of a phone's Scene tools, keeps its own Escape too: the panel stays.
        const at = event.target as HTMLElement;
        if ((aside.current ?? toolsPanel.current)?.contains(at) && !region.current?.contains(at) && (event.defaultPrevented || at.matches("input, textarea, select"))) return;
        if (!stepBack()) return;
        event.stopPropagation();
        event.preventDefault();
      }}
    >
      {/* On a phone the header holds what would otherwise be painted over the
          scene (#5: 55% of the screen clear at 390 × 844): the scene name, one
          line of saved state and selection, and Plan/3D. Its height is fixed,
          so no state or name takes height from the model. The details stay
          for AT. With the keyboard up on a phone held sideways, its height is what the field needs. */}
      {mobile ? (
        <header className={cn("flex min-w-0 items-center gap-2 border-b px-3", enlarged && "shrink-0 gap-y-1 py-1.5", large && "flex-wrap", ((scrolls && walking) || (sideways && keyboard.up)) && "hidden")}>
          <div className={cn("min-w-0 flex-1", large && "basis-full")}>
            <h1 className={cn("font-serif text-lg leading-6", enlarged ? "line-clamp-2 break-words" : "truncate")} title={scene.title}>{scene.title}</h1>
            <span className="sr-only">{details}{talk?.name && ` · session ${talk.name}`}</span>
            <div className={cn("flex min-w-0 items-center gap-x-1.5 text-[11px] leading-4", enlarged ? "flex-wrap" : "h-4")}>
              {/* Three views leave the selection no room beside the time. */}
              <GuidedSaveState inline savedAt={view === "front" ? undefined : savedAt} take={take} pending={history.pending} connection={connection} refused={refusedMessage} unsaved={history.unsaved} />
              <p role="status" data-testid="guided-selection-bar" className={cn("relative min-w-0 truncate", panelOpen && object && !keyboard.up && "hidden")}>
                {!enlarged && <span aria-hidden className="text-muted-foreground">· </span>}
                {object ? (<>
                  <span className="text-muted-foreground">Selected</span>{" "}
                  <span className="text-primary">{object.name}</span>
                  {/* The selected row under the scene shows the status in words. */}
                  <span className="sr-only"> {object.status}</span>
                </>) : selected.length > 1 ? `${selected.length} selected · edit in Scene tools` : objects.length ? "Nothing selected" : "Empty scene"}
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
        <StudioHeader title={scene.title} project={project} details={details} caption={written.caption || undefined} path={pathReady} navSlot={setPathNav}
          saved={<GuidedSaveState inline={tablet} savedAt={savedAt} take={take} pending={history.pending} connection={connection} refused={refusedMessage} unsaved={history.unsaved} />}
          history={<SceneHistoryControls history={inProposal ? { ...history, canUndo: false, canRedo: false, undoNote: NOT_HERE, redoNote: NOT_HERE } : history} />} open={precise} away={walking} panelId={`${ids}-precision`} onPrecision={toggleTools}
          precisionRef={(element) => {
            toolsButton.current = element;
            (guidedRef as MutableRefObject<HTMLButtonElement | null>).current = element;
          }} talk={talk && { name: talk.name, open: talkBeside, panelId: `${ids}-talk`, toggle: () => talkBeside ? closeTalk() : talk.onOpen(true), button: talkButton }} onShare={inProposal ? undefined : tools.onShare} onMenu={onMenu} />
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
      <div className={mobile ? "contents" : cn("flex min-h-0 flex-1", (precise || talkBeside) && "[@container_(max-width:819px)]:flex-col [@container_(max-width:819px)]:overflow-y-auto")}>
      <div className={mobile ? "contents" : cn("flex min-w-0 flex-1 flex-col", (precise || talkBeside) && "[@container_(max-width:819px)]:min-h-[max(60%,22rem)] [@container_(max-width:819px)]:flex-none", beside && !walking && "large-text:overflow-y-auto large-text:scroll-pb-[330px]")}>
      <div className={cn("flex", scrolls ? "shrink-0" : "min-h-0 flex-1", beside && !walking && "large-text:min-h-[290px]", docked && sideways ? "flex-row" : "flex-col", mobile && !docked && !large && "[@media(max-height:499px)]:flex-row")}>
      <div ref={sceneBox} className={cn("relative min-w-0 flex-1", docked && "overflow-hidden", !docked || sideways ? "min-h-0" : lost ? "min-h-[7.5rem]" : "min-h-[30%]", large && (lost || placing) && "min-h-[45%]",
        // It keeps its size, so 3D goes on: only out of sight, touch and speech.
        folded ? "invisible absolute inset-0 -z-10" : scrolls ? "h-[min(260px,45dvh)] flex-none" : large && !docked && !lost && "min-h-[40%]")} id={`${ids}-scene`} data-testid="guided-scene">
        <div className="absolute inset-0">
          <Viewport
            key={view}
            scene={visit?.scene ?? scene}
            view={view}
            // A walk only looks: no selection to drag, and a tap picks nothing.
            selected={walking ? NOTHING : selected}
            tool={walking ? "select" : tool}
            // On a phone, picking what is selected already, as after a reload, opens its sheet too.
            onSelect={walking ? undefined : (id, extend) => { if (mobile && !extend && !askOpen && object?.id === id) setPanelOpen(true); onSelect(id, extend); }}
            isolatedId={walking ? undefined : parts?.isolated}
            focusIds={onlyShown ? aloneIds : undefined}
            hoveredId={parts?.hovered}
            explode={parts?.explode}
            // On a phone part view opens from Scene tools, not from two quick taps on the scene.
            onDoubleSelect={mobile || walking ? undefined : parts?.onIsolate}
            // The Measure tool stays on after Back: one answer, not a second line beside it.
            onDistanceMeasured={onMeasured}
            measureReadout={onMeasured && (measured ? `Measured · ${measuredText(scene, measured)}` : "Measure · pick two points")}
            onEdit={walking ? undefined : onEdit}
            disabled={disabled}
            assetUrl={assetUrl}
            transformLocked={blockoutSettings(scene).structureLocked}
            // Plan and Front are fixed orthographic views: a perspective pose
            // would tilt them (Field does the same for its Plan).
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
            names={parts?.isolated ? undefined : names}
            extras={walking ? undefined : extras ?? assumedExtras}
            // On a wide screen the title row has it.
            caption={mobile ? written.caption : undefined}
            planZoom="controls"
            onUnavailable={setLost}
            onNotice={setViewportNotice}
            // Clear of the scene controls, the object bar and the next action.
            noticeInset={mobile ? large ? "inset-x-1 bottom-1 top-1" : "inset-x-1 bottom-1 top-14" : cn("inset-x-2 bottom-16", !precise && selected.length ? "top-36 max-[1199px]:top-52" : "top-16")}
          />
        </div>
        {walking && (visit || !visiting) && <InSlot slot={large ? walkSlot : null}><SceneWalk scene={visit?.scene ?? scene} mobile={mobile} below={large} onStop={() => stopWalking()}
          // The scene itself was not walked.
          onStart={visit ? undefined : startedWalking} proposal={visit ? `Proposal, not saved. ${visit.missing}`.trim() : undefined} announce={announce} stopRef={stopButton} onEdit={onEdit} disabled={disabled} /></InSlot>}
        {!mobile && !walking && (
          <div className="pointer-events-none absolute inset-x-2 top-2 z-20 flex flex-col items-start gap-2 [&>*]:pointer-events-auto">
            <div role="toolbar" aria-label="Scene controls" className={cn("flex flex-wrap items-start gap-2 self-stretch !pointer-events-none [&>*]:pointer-events-auto", !pathShown && "justify-between")}>{viewSwitch}{addBar}</div>
            {refusedBanner && <div className="self-stretch [&>[role=alert]]:static">{refusedBanner}</div>}
            {/* The path's panel lies over the right of the scene. */}
            <div data-testid="guided-selection-bar" className={cn("max-w-full text-xs", pathShown ? "max-w-[calc(100%-20.5rem)]" : "self-center")}>
              <p role="status" className="sr-only">
                {object ? `Selected ${nameOf(object)} ${object.status}` : selected.length > 1 ? `${selected.length} selected` : objects.length ? "Nothing selected" : "Empty scene · place a platform to start"}
              </p>
              {!precise && object && (
                <ObjectBar object={object} name={nameOf(object)} note={sizeNote} noteId={`${ids}-size`} applied={appliedLine} finished={finished} placing={placing} placeKey={placeKeyAvailable} fixed={fixed} held={held}
                  fields={sizable && <SizeFields ref={sizeFields} inline noteId={`${ids}-size`} object={object} axes={standsUpright(object) ? ["width", "height", "floor"] : ["width", "height"]} fixed={fixed} saving={disabled}
                    onSet={setSize(object.id)} draft={typed} onDraft={setDraft} onIn={(axis) => { inField.current = axis; }} />}
                  placeButton={placeButton} moreButton={moreButton} onPlace={startPlacing} onLock={setLocked} more={objectActions} onMore={() => openMore(sizable ? "top" : "fields")} />
              )}
              {!precise && selected.length > 1 && <SeveralBar count={selected.length} moreButton={moreButton} onClear={() => { setSelected([]); handOn(() => toolsButton.current); }} more={aloneButton} onMore={() => openMore("fields")} />}
            </div>
            {addNote}
            {partView}
            {aloneNote}
            {placing && object && (
              <p role="status" className="self-center rounded-md border bg-background/95 px-3 py-1.5 text-xs">Placing {object.name} · click the plan where it goes · Esc cancels</p>
            )}
          </div>
        )}
        {mobile && !walking && <div role="toolbar" aria-label="Scene controls" className="absolute left-2 top-2 z-20 flex flex-wrap items-center gap-1">
          {!large && <div ref={setPathNav} className="contents" />}
          {partView}
          {aloneNote}
        </div>}
        {/* On a phone it lies on the scene, and gives way to the sheet and to what the viewport itself has to say. */}
        {mobile && !panelOpen && !askOpen && !viewportNotice && !(large && walking) && notice && <InSlot slot={folded ? noticeSlot : null}>{notice}</InSlot>}
        {mobile && placing && object && !large && (
          <p role="status" className="absolute left-1/2 top-14 z-20 -translate-x-1/2 rounded-md border bg-background/95 px-3 py-1.5 text-xs">
            Placing {object.name} · click the plan where it goes · Esc cancels
          </p>
        )}
        {mobile && (
          <InSlot slot={dock}><div ref={toolsPanel} id={`${ids}-tools`} hidden={!toolsOpen} role="region" aria-label="Scene tools" data-swipe-sheet className="relative bg-background p-3 pt-4 text-xs">
            <div className="-mt-4 flex touch-none select-none items-center justify-between pt-4" {...swipeTools}>
              <GrabHandle />
              <h2 className="font-serif text-lg">Scene tools</h2>
              <Button size="sm" variant="ghost" type="button" className="min-h-11" onClick={closeTools}>Close</Button>
            </div>
            {toolsOpen && askInNav && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <Button size="sm" type="button" variant="outline" className="min-h-11 shrink-0" ref={nextButton} aria-describedby={`${ids}-next`} onClick={runNext}>{next.label}</Button>
                <p id={`${ids}-next`} className="min-w-0 flex-[1_1_10rem] text-muted-foreground">{next.reason}</p>
              </div>
            )}
            {toolsOpen && addBar}
            {toolsOpen && addNote}
            <div ref={setSizesSlot} />
            <div ref={setToolsBody} />
          </div></InSlot>
        )}
        {mobile && ask && (
          <InSlot slot={dock}><div ref={askSheet} id={`${ids}-ask`} hidden={!askOpen || walking} data-swipe-sheet className="relative bg-card pt-4 text-xs">
            <div className="-mt-4 flex touch-none select-none items-center justify-between px-3 pt-4" {...swipeAsk}>
              <GrabHandle />
              <div className="min-w-0 flex-1">
                <h2 tabIndex={-1} className="truncate font-serif text-lg outline-none">{talking ? "Conversation" : "Ask for a change"}</h2>
                {talk?.name && <p className="truncate text-[11px] text-muted-foreground">{talk.name}</p>}
              </div>
              {/* A press on it moves the focus to the title or the field: the words on the button change. */}
              {talk && <Button size="sm" variant="ghost" type="button" className="min-h-11" onClick={() => { if (talking) { talk.onOpen(false); requestAnimationFrame(() => askSheet.current?.querySelector("input")?.focus()); } else talk.onOpen(true); }}>{talking ? "Back to Ask" : "Conversation"}</Button>}
              <Button size="sm" variant="ghost" type="button" className="min-h-11" onClick={closeAsk}>Close</Button>
            </div>
            {talking && <div className="px-3 pb-3 pt-2">{talk?.content}</div>}
            <div ref={setAskSlot} hidden={talking} />
          </div></InSlot>
        )}
        {panelShown && object && !walking && (
          <InSlot slot={dock}><aside data-swipe-sheet
            // Opaque (#543). The .999 is invisible, and keeps Chromium's software
            // compositor from blanking the canvas beside a fully opaque layer.
            style={{ backgroundColor: "hsl(var(--card))", opacity: 0.999 }}
            aria-label={`${object.name} size and position`}
            className={cn("relative space-y-3 bg-background/95 p-3 pt-4 text-xs", toolsOpen && "hidden")}
          >
            <div className="-mt-4 flex touch-none items-start justify-between gap-2 pt-4" {...swipePanel}>
              <GrabHandle />
              <div className="min-w-0 flex-1">
                {renameRow}
                <p className={cn("flex items-center gap-x-1.5 text-muted-foreground", large && "flex-wrap")}>
                  <StatusDot status={object.status} decorative />
                  <span className="capitalize">{object.status}</span> · at {formatLength(object.position.x)}, {formatLength(object.position.z)}
                </p>
                {room && <p className="text-muted-foreground" data-testid="guided-room">{room}</p>}
              </div>
              <Button size="sm" variant="ghost" type="button" className="min-h-11" onClick={closePanel}>Close</Button>
            </div>
            <div className="flex [@media(max-height:619px)]:absolute [@media(max-height:619px)]:right-3 [@media(max-height:619px)]:top-14"><ProvenanceTag value={object.provenance} /></div>
            {finished}
            <SizeFields key={backs} ref={sizeFields} object={object} axes={["width", "height", "depth"]} mobile fixed={fixed} saving={disabled} onSet={setSize(object.id)} draft={typed} onDraft={setDraft} onIn={(axis) => { inField.current = axis; }} />
            {appliedLine}
            {moveGroup}
            {fieldDrafts?.(object.id)}
            <Button size="sm" variant="ghost" type="button" className={cn("-ml-2 min-h-11 px-2", enlarged && "text-left")} onClick={() => openTools("fields")}>
              Rotation, material and history · All fields
            </Button>
            {/* A phone's number keys have no Enter and no Escape. Neither press leaves the field first, which would save. */}
            {typed && (
              <div className="sticky bottom-0 -mx-3 !-mb-3 flex gap-2 border-t bg-card px-3 py-1.5" onPointerDown={(event) => event.preventDefault()}>
                <p role="status" className="sr-only">{sizeNote}</p>
                <Button size="sm" type="button" variant="outline" className="min-h-11 shrink-0" onClick={() => { inField.current = null; setDraft(null); setBacks((count) => count + 1); handOn(() => adjustButton.current, () => dock?.querySelector<HTMLElement>("[aria-label$='size and position'] button")); }}>Back to {formatLength(typed.was, undefined, 2)}</Button>
                <Button size="sm" type="button" className="min-h-11 min-w-0 flex-1 whitespace-normal" disabled={typed.value === null} onClick={() => sizeFields.current?.querySelector<HTMLElement>(`[data-axis="${typed.axis}"]`)?.blur()}>
                  {typed.value === null ? "Not a length yet" : `Set ${typed.axis} ${formatLength(typed.value, undefined, 2)}`}
                </Button>
              </div>
            )}
          </aside></InSlot>
        )}
        {routed && <GuidedPath key={scene.id} dock={mobile ? dock : null} scene={scene} mobile={mobile} sideways={sideways} step={pathStep} onStep={showStep} done={pathDone} onDone={finishStep}
          covered={walking || (mobile && (toolsOpen || askOpen || (panelOpen && !!object)))} navSlot={walking ? null : pathNav} onVisitSlot={setVisitSlot}
          hasVisit={hasVisit} saving={!!history.pending || !!history.unsaved || !!history.conflict || !!disabled} onOpenObject={(id) => { openFromList(id, "key"); if (object?.id !== id) onSelect(id, false); }}
          onExport={tools.onExport} onTakes={tools.onTakes} announce={announce} onChanges={setPathReady} />}
        {placeKeyAvailable && <PlaceShortcut run={startPlacing} enabled={placeable} />}
        {!mobile && !walking && (
          <div className="absolute bottom-2 left-2 z-20"><Button size="sm" type="button" className="min-h-11" aria-keyshortcuts="Shift+N" title={next.reason} ref={nextButton} onClick={runNext}>{next.label}</Button></div>
        )}
      </div>
      {large && <div ref={setWalkSlot} className="shrink-0" />}
      {/* Always there: gone in the same turn, it would take what is typed in a sheet with it. */}
      <div ref={setDock} data-testid="guided-sheet" data-conversation-scroll className={cn(!docked && "hidden", "overflow-y-auto overscroll-contain bg-card", panelShown && typed && "scroll-pb-[3.6rem]", sideways ? "w-1/2 shrink-0 border-l" : scrolls ? "border-t" : folded ? "min-h-0 flex-1" : cn("min-h-0 border-t", pathShown && !panelShown && !toolsOpen ? "max-h-[max(36dvh,15rem)]" : keyboard.up ? "max-h-[70%]" : "max-h-[45dvh]"))} />
      {mobile && <GuidedObjectList ref={list} lead={firstSteps || undefined} leadLast={sideways || tiny} hidden={walking || docked} visitSlot={visitSlot ?? visitorSlot} visitCovered={walking || panelShown || askOpen || (toolsOpen && !visitorSlot) || (pathShown && pathStep !== "visit")} scene={scene} objects={objects} selected={selected} edited={edited} mobile
        roomy={lost && !sideways} large={large} fills={scrolls ? "page" : folded} noted={noted}
        onSelect={selectFromList} onOpen={openFromList} onReveal={revealList} announce={announce} />}
      </div>
      <InSlot slot={mobile ? sizesSlot : null}>
        <AssumedSizesStrip scene={scene} open={assumed} shown={sizesShown} sheet={mobile} held={held} at={checkAt} from={checkFrom} onAt={(at) => { if (at === FIRST_PART) setCheckFrom(null); setCheckAt(at); }} onEdit={onEdit} announce={announce}
          onHide={mobile ? undefined : () => { quietScenes.add(scene.id); setQuiet(true); }} after={() => mobile ? toolsPanel.current?.querySelector<HTMLElement>("button") ?? null : toolsButton.current} />
      </InSlot>
      {/* Kept during a walk, out of sight: what was typed or proposed is there afterwards. */}
      {ask && <div hidden={walking && !mobile} className="large-text:sticky large-text:bottom-0 large-text:z-40 large-text:shrink-0"><InSlot slot={mobile ? askSlot : null}><AskShown.Provider value={!walking && (!mobile || (askOpen && !talking))}>{visitEnded && <div className="flex items-center gap-2 bg-card px-3 pt-1 text-xs">
        <p data-testid="visit-ended" className="min-w-0 flex-1">{visitEnded}</p>
        <Button size="sm" variant="ghost" className="min-h-9 touch:min-h-11" aria-label="Close the note about the walk" onClick={(e) => {
          const field = e.currentTarget.parentElement?.nextElementSibling?.querySelector<HTMLInputElement>("input[role=combobox]");
          setVisitEnded("");
          field?.focus();
        }}>Close</Button>
      </div>}<ProposalVisit.Provider value={visitor}>{ask}</ProposalVisit.Provider></AskShown.Provider></InSlot></div>}
      </div>
      {!mobile && <PrecisionPanel ref={aside} id={`${ids}-precision`} open={precise} onClose={closePrecision} body={setPrecisionBody} last={fullWorkspace} moved={moved} />}
      {talkBeside && <ConversationPanel ref={talkPanel} id={`${ids}-talk`} name={talk!.name} onClose={closeTalk}>{talk!.content}</ConversationPanel>}
      </div>
      {/* One set of rows, drawn into Precision or into a phone's Scene tools, so that a draft in them survives a turn. */}
      {rowsDrawn.current && (!mobile || toolsOpen || rowMoves || panels.keepFields || rowsKept.current) && <InSlot slot={rowsSlot}><PrecisionRows id={`${ids}-row`} open={mobile ? toolsOpen || rowMoves : precise} placed={!!rowsSlot} at={rowAt}
        onAt={(at) => { if (mobile) return setToolsAt(at); quietly.current = true; onPrecision({ at }); }}
        selection={!precise ? mobile && (duplicable || canBeAlone) && <div role="group" aria-label={object ? nameOf(object) : `${selected.length} selected`} className="-mx-2 flex flex-wrap gap-1">{objectActions}</div> : object ? (
          <section ref={region} aria-label={`${object.name} size and position`} className="space-y-3">
            <div>
              {renameRow}
              <p className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
                <StatusDot status={object.status} decorative />
                <span className="capitalize">{object.status}</span>{parent && ` · in ${nameOf(parent)}`} · at {formatLength(object.position.x)}, {formatLength(object.position.z)}
                <span className="ml-auto"><ProvenanceTag value={object.provenance} /></span>
              </p>
              {room && <p className="text-muted-foreground" data-testid="guided-room">{room}</p>}
            </div>
            {finished}
            {sizable ? (<>
              <SizeFields ref={sizeFields} object={object} axes={standsUpright(object) ? ["width", "height", "depth", "floor"] : ["width", "height", "depth"]} noteId={`${ids}-size`} fixed={fixed} saving={disabled}
                onSet={setSize(object.id)} draft={typed} onDraft={setDraft} onIn={(axis) => { inField.current = axis; }}>
                <label className="space-y-1"><span className="block">Arrow step</span>
                  <select value={step} onChange={(event) => setStep(Number(event.target.value))} className="h-11 w-full rounded-md border bg-background px-2">
                    {ARROW_STEPS.map((value) => <option key={value} value={value}>{stepName(value)}</option>)}
                  </select>
                </label>
              </SizeFields>
              {/* It keeps the height of two lines: Place and Lock, under it, stay where a press on them began. */}
              <div className="min-h-8">
                <p role="status" id={`${ids}-size`} data-testid="guided-size-note" className={sizeNote ? undefined : "sr-only"}>{sizeNote}</p>
                {!sizeNote && appliedLine}
              </div>
              {moveGroup}
              <div className="-mx-2 flex flex-wrap gap-1 empty:hidden">{objectActions}</div>
            </>) : <p>Its own fields are under All fields.</p>}
            <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="h-[18px] w-[18px] accent-primary" checked={object.locked} aria-disabled={held || undefined} onChange={setLocked} />Lock size and position</label>
          </section>
        ) : <><p>{selected.length > 1 ? `${selected.length} selected. All fields changes them together.` : "Nothing selected. Pick an object in the scene, or in Objects and layers."}</p>{aloneButton}</>}
        problem={problem && { text: problem.text, show: selected.length === 1 && selected[0] === problem.id ? undefined : () => { setSelected([problem.id]); handOn(() => aside.current?.querySelector("h2")); if (mobile) setToolsOpen(false); } }}
        rows={[
          { id: "site", name: "From the site", note: panels.siteCount ? `${panels.siteCount}` : "none yet", content: (open) => open && (panels.siteCount ? fieldDrafts?.() : <p className="text-muted-foreground">Nothing measured or noted in Field mode yet.</p>) },
          ...(scene.settings[ASSUMED_SIZES_KEY] ? [{ id: "sizes" as const, name: "Parts and sizes", note: assumed.length ? `${assumed.length} assumed` : "none assumed", content: (open: boolean) => open && (
            <AssumedSizesRow scene={scene} open={assumed} held={held} onEdit={onEdit} announce={announce}
              onSelect={(id) => { setToolsOpen(false); openFromList(id, "key"); if (object?.id !== id) onSelect(id, false); }}
              onCheck={mobile || askWaiting ? undefined : (button) => { setSelected([]); setCheckFrom({ button }); setCheckAt(FIRST_PART); }} />) }] : []),
          { id: "objects", name: mobile ? "Groups, hide and lock" : "Objects and layers", note: `${objects.filter((o) => o.visible).length} of ${objects.length} shown`, content: (open) => <>
            {/* Always there, so a visit that plays in it keeps its place. A phone has the list under its scene. */}
            {!mobile && <GuidedObjectList ref={list} scene={scene} objects={objects} selected={selected} edited={edited} mobile={false} hidden={!open} noted={noted}
              visitSlot={visitSlot ?? visitorSlot} visitCovered={walking || !(open || visitorSlot || (pathShown && pathStep === "visit"))}
              onShowVisit={walking || pathShown ? undefined : () => onPrecision({ at: "visitor" })}
              onSelect={selectFromList} onOpen={openFromList} onReveal={revealList} announce={announce} />}
            {open && <section aria-label="Groups, hide and lock" className={cn("[&>nav]:h-auto [&>nav]:p-0 touch:[&_button]:min-h-11 touch:[&_button]:min-w-11 touch:[&_input]:min-h-11", !mobile && "mt-3 border-t pt-2")}>{!mobile && <h3 className="mb-2 text-muted-foreground">Groups, hide and lock</h3>}{panels.groups}</section>}
          </> },
          { id: "fields", name: "All fields", note: selected.length > 1 ? `${selected.length} selected` : object ? undefined : "the scene", content: (open) => (open || panels.keepFields) && <div className="[&_aside]:h-auto [&_aside]:p-0">{panels.fields(open)}</div> },
          ...(panels.finish ? [{ id: "finish" as const, name: "Finish", content: panels.finish }] : []),
          ...(panels.lights ? [{ id: "lights" as const, name: "Lights and cues", content: panels.lights }] : []),
          { id: "visitor", name: "What a visitor sees", note: cues ? `${cues} ${cues === 1 ? "cue" : "cues"}` : undefined, content: (open) => open && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1">
                <Button size="sm" type="button" variant="outline" className="min-h-11" disabled={!canWalk} onClick={walk}>Walk in at eye height</Button>
                {pathReady && <Button size="sm" type="button" variant="outline" className="min-h-11" onClick={() => showStep("resume")}>Guided path</Button>}
              </div>
              {cues ? <div ref={setVisitorSlot} /> : <p className="text-muted-foreground">No visit is written for this scene yet. Rehearsal, in Lights and cues, writes its cues.</p>}
            </div>
          ) },
        ]}
        units={panels.units}
        links={[
          ...(mobile ? [{ name: "Front view", run: () => { setSceneShown(true); onViewChange("front"); closeTools(); } },
            { name: "Measure", note: "in Field mode", run: tools.onMeasure },
            { name: "Note", note: tools.onNote ? "in Field mode" : "pick one object first", disabled: !tools.onNote, run: () => tools.onNote?.() },
            { name: "Share", note: "⌘⇧S", run: tools.onShare },
            ...(talk ? [{ name: "Conversation", note: "in Ask", run: () => talk.onOpen(true) }] : [])] : []),
          { name: "Takes and history", note: "T", run: tools.onTakes }, { name: "Export", note: "⌘⇧E", run: tools.onExport }, { name: "Build sheet", run: tools.onBuildSheet },
          { name: "Field mode", note: "⇧B", run: tools.onField }, { name: "New scene", note: "N", run: tools.onNewScene },
        ]}
        full={[
          { name: "Dress mode", note: "2", run: () => tools.onMode("Dress") }, { name: "Light mode", note: "3", run: () => tools.onMode("Light") },
          { name: "Rehearsal", run: tools.onRehearse }, { name: "Camera shots", note: "Shoot 4", run: () => tools.onMode("Shoot") },
          { name: "Draw", note: "Blockout 1", run: tools.onDraw }, { name: "Console", run: () => tools.onDock("Console") }, { name: "Scene JSON", run: () => tools.onDock("Scene") },
          ...(mobile ? [fullWorkspace] : []),
        ]} /></InSlot>}
      {mobile && !walking && !keyboard.up && (
        <nav aria-label="Studio actions" className={cn("shrink-0 gap-1 border-t p-1", scrolls && !short && "sticky bottom-0 z-30 bg-background", large ? "grid grid-cols-6 [&>*:nth-child(1)]:col-span-2 [&>*:nth-child(2)]:col-span-4 [&>*:nth-child(n+3)]:col-span-3 [&_button]:leading-tight" : "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_minmax(0,1.2fr)]", "[&_button]:min-h-11 [&_button]:w-full [&_button]:min-w-11 [&_button]:whitespace-normal [&_button]:px-2")}>
          <Button ref={adjustButton} size="sm" variant="outline" type="button" disabled={!object} onClick={openPanel}>Adjust</Button>
          <span className="flex [&>span]:flex [&>span]:w-full"><SceneHistoryControls history={history} /></span>
          <Button ref={(element) => {
            toolsButton.current = element;
            (guidedRef as MutableRefObject<HTMLButtonElement | null>).current = element;
          }} size="sm" variant="outline" type="button" aria-expanded={toolsOpen} aria-controls={`${ids}-tools`} onClick={toggleTools}>Scene tools</Button>
          {askInNav
            ? <Button key="ask" size="sm" type="button" variant={askOpen ? "secondary" : "default"} ref={askButton} aria-expanded={askOpen} aria-controls={`${ids}-ask`} aria-keyshortcuts="C" onClick={() => askOpen ? closeAsk() : openAsk()}>Ask{askFailed ? " · failed" : askWaiting && " · 1 waiting"}</Button>
            : <Button key="next" size="sm" type="button" title={next.reason} ref={nextButton} onClick={runNext}>{next.label}</Button>}
        </nav>
      )}
    </section>
  );
}

function PlaceShortcut({ run, enabled }: { run: () => void; enabled: () => boolean }) {
  useShortcut({ id: "studio-guided-place", label: "Studio: place the selected object, then click the plan", key: "p", run, enabled });
  return null;
}
