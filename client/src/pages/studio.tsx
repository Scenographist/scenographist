import { cn } from "@/lib/utils";
import { hasNativeGeometry } from "@/components/studio/native-starters";
import { useIsMobile, useWindowUnder } from "@/hooks/use-mobile";
import { useLowWindow } from "@/hooks/use-screen-keyboard";
import { useAuth } from "@/hooks/use-auth";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { Link, useLocation, useRoute, useSearch } from "wouter";
import { useAppContext } from "@/App";
import { TakesPanel } from "@/components/takes/takes-panel";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { exportTakeNext } from "@/components/export/kept-settings";
import { useScene } from "@/hooks/use-scene";
import { SceneHistoryControls } from "@/components/studio/scene-history-controls";
import { Button } from "@/components/ui/button";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@/components/ui/resizable";
import { Outliner } from "@/components/studio/outliner";
import { Inspector } from "@/components/studio/inspector";
import { Viewport, type ViewportTool } from "@/components/studio/viewport";
import { StudioSound, joinExtras, soundExtras, type SoundView } from "@/components/sound/studio-sound";
import { livePose } from "@/lib/live-pose";
import { refreshEdits } from "@/lib/edit-lists";
import { StageInventory } from "@/components/equipment/inventory";
import { EquipmentPalette } from "@/components/equipment/palette";
import { modePanels, type StudioMode } from "@/components/studio/mode-panels";
import { StudioConsole, type ConsoleRow } from "@/components/studio/console";
import {
  CommandRail,
  type Applied,
  type CommandRailHandle,
  type RailOutcome,
} from "@/components/studio/command-rail";
import { Conversation, SessionNotice } from "@/components/sessions/conversation";
import { useSessionDesk } from "@/lib/session-desk";
import { paidNote, useUndoSource } from "@/components/studio/undo-source";
import { toast } from "@/hooks/use-toast";
import { SceneBrief } from "@/components/studio/scene-brief";
import { useBlankOpensInPlan } from "@/components/studio/blank-view";
import type { ViewportExtras } from "@/components/studio/viewport";
import { newWorldObject } from "@shared/world";
import { takesSettings } from "@shared/takes";
import { StudioOutputs, type OutputRow } from "@/components/studio/outputs";
import { openNewScene } from "@/components/new-scene/new-scene-sheet";
import { registerShortcut } from "@/lib/shortcuts";
import { formatLength, setDisplayUnits, useDisplayUnits } from "@/lib/units";
import { archSettings } from "@shared/lens/arch/schema";
import { displayUnitsFor } from '@shared/units';
import { registerFromImagePanel } from "@/components/studio/from-image";
import { MaterialPalette } from "@/components/studio/material-palette";
import { ExplodeSlider } from "@/components/studio/part-view";
import { ShareSheet, useShareShortcut } from "@/components/review/share-sheet";
import type { ExportDialog as ExportDialogPart } from "@/components/export/ExportDialog";
import { onDemand } from "@/components/on-demand";
import { focusFirstOf } from "@/lib/return-focus";
import { ViewpointEditor } from "@/components/review/viewpoint-editor";
import { viewportBridge } from "@/components/studio/viewport-bridge";
import { RehearsalDock } from "@/components/rehearsal/rehearsal-dock";
import type { JourneyCue } from "@shared/lens/experience/journey-views";
import type { CameraPose } from "@/components/studio/viewport";
import type { BuildSheet as BuildSheetPart } from "@/components/build-sheet/BuildSheet";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useShortcut } from "@/lib/shortcuts";
import { openDelete, openRename } from "@/components/lists/item-dialogs";
import { registerCommandSource } from "@/lib/command-sources";
import { leaveStudio, returnToStudio, type StudioVisit } from "@/lib/studio-visit";
import { blockoutSettings, type Scene, type SceneOp } from "@shared/scene";
import { CAD_KIND } from "@shared/native-cad/saved";
import { BlockoutWorkspace } from "@/components/studio/blockout";
import { useStudioDock } from "@/components/studio/dock-preference";
import {
  BudgetBar,
  chosenJob,
  DressAllSheet,
  DressControls,
  DressedHeader,
  DressEstimateLine,
  progressExtras,
  useSceneJobs,
} from "@/components/studio/dress";
import { FinishCompare, FinishedNote, type PutIn } from "@/components/studio/finish-compare";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import {
  DressEmptyNote,
  EditConflictBanner,
  RefusedEditBanner,
  sceneGone,
  SceneLoadFailed,
} from "@/components/studio/studio-states";
import { rejectedPrimitive } from "@/components/studio/blockout";
import { focusInspector, useStudioShortcuts } from "@/components/studio/studio-shortcuts";
import { savedDetail, useSavedAt, useSourceTake, useToday } from "@/components/studio/saved-time";
import { FieldStudio, type FieldPanel } from "@/components/studio/field-studio";
import { useFieldMeasurement, useFieldNotes } from "@/components/studio/field-notes";
import { measuredLength, type Measured } from "@/components/studio/measure-model";
import { FieldDrafts } from "@/components/studio/field-drafts";
import { describeEdits, GuidedReturnNotice, ReturnNotice, type GuidedReturn } from "@/components/studio/return-notice";
import { usePlanZoom } from "@/components/studio/plan-zoom";
import { useKeptSelection } from "@/components/studio/kept-selection";
import { partParams } from "@/components/studio/part-view";
import { closeSheetEntry } from "@/lib/sheet-history";
import { useFirstSteps } from "@/components/studio/first-steps";
import { useStudioGuidanceCommand } from "@/components/studio/studio-guide";
import { GuidedStudio, VIEW_NAMES, WorkspaceSwitch, type GuidedView } from "@/components/studio/guided-studio";
import type { PrecisionAt } from "@/components/studio/precision-panel";
import { FinishRow, LightsRow } from "@/components/studio/precision-tools";
import { Drafts, DraftsContext } from "@/lib/drafts";
import { useRailFold } from "@/components/app-sidebar";
import { movedToSimple, readStudioWorkspace, requestedStudioWorkspace, storeStudioWorkspace, STUDIO_WORKSPACE_PARAM, type StudioWorkspace } from "@/components/studio/guided-model";
import "@/components/lens";
import type { Project } from "@shared/schema";

const ExportDialog = onDemand<ComponentProps<typeof ExportDialogPart>>({
  part: "Export", load: async () => (await import("@/components/export/ExportDialog")).ExportDialog,
  dialog: { open: (props) => props.open, close: (props) => props.onOpenChange(false) },
});
const BuildSheet = onDemand<ComponentProps<typeof BuildSheetPart>>({ part: "The build sheet", load: async () => (await import("@/components/build-sheet/BuildSheet")).BuildSheet });
// #22: the From image entry point lives in Blockout mode.
registerFromImagePanel();
const modes: StudioMode[] = ["Blockout", "Dress", "Light", "Shoot"];
const tools: ViewportTool[] = ["select", "move", "rotate", "scale", "measure"];
const resolveAsset = (key: string) =>
  `/api/assets/${key.split("/").map(encodeURIComponent).join("/")}`;
/** Once for each load of the page: closed again, Precision stays closed from scene to scene. */
let shownTheWay = false;
export default function Studio() {
  const [, navigate] = useLocation();
  const [, params] = useRoute("/studio/:id"),
    id = params?.id;
  const query = useScene(id),
    client = useQueryClient();
  // A scene that never loaded is asked for again on its own. Each try clears query.error,
  // so the last answer is kept: its page stays, with the focus, until the scene is there.
  const lastFailure = useRef<{ id: string | undefined; error: Error } | null>(null);
  if (query.error) lastFailure.current = { id, error: query.error };
  else if (query.data) lastFailure.current = null;
  const loadError = query.error ?? (lastFailure.current?.id === id ? lastFailure.current?.error ?? null : null);
  const [retrying, setRetrying] = useState(false);
  const mobile = useIsMobile(1024),
    // #156: a phone on its side has no height for stacked toolbars.
    short = useWindowUnder("height", 500) && mobile,
    // The simple Studio has its sheets on a phone, either way up. A tablet has the scene, the ask bar and Precision.
    lowWindow = useLowWindow(500), phone = useWindowUnder("width", 768) || (lowWindow && mobile),
    [mobilePanel, setMobilePanel] = useState("Viewport");
  const [selected, setSelected] = useState<string[]>([]),
    [mode, setMode] = useState<StudioMode>("Blockout"),
    [tool, setTool] = useState<ViewportTool>("select"),
    [dock, setDock] = useState("Scene"),
    [dockOpen, setDockOpen, showDock] = useStudioDock(id),
    [projectId, setProjectId] = useState(""),
    [isolated, setIsolated] = useState<string | null>(null),
    [hovered, setHovered] = useState<string | null>(null),
    [explode, setExplode] = useState(0),
    [shareOpen, setShareOpen] = useState(false),
    [exportOpen, setExportOpen] = useState(false),
    // What Export hands to Share: a take, or null for the scene as it is now.
    [shareFrom, setShareFrom] = useState<string | null>(),
    // null: closed; objectId null: open on the "No piece selected" state.
    [buildSheetFor, setBuildSheetFor] = useState<{ objectId: string | null } | null>(null),
    [goTo, setGoTo] = useState<(CameraPose & { key: string }) | undefined>();
  const pose = useRef<CameraPose | null>(null);
  const trackPose = useCallback((p: CameraPose) => { pose.current = p; livePose.set(p); }, []);
  const [soundView, setSoundView] = useState<SoundView>({ sources: true, coverage: false }), [soundOpen, setSoundOpen] = useState(false);
  const visit = useRef<StudioVisit>();
  useEffect(() => () => { if (visit.current) leaveStudio(visit.current); }, []);
  // #5: new users start in Guided; a stored choice is never reset by Studio.
  // The switch changes only which controls show: selection, tool, mode, camera,
  // take, dock and undo history all stay on this page and carry over.
  const { user: account } = useAuth();
  // A link's ?workspace= opens this visit in that workspace without storing it
  // (see readStudioWorkspace for the order).
  const search = useSearch();
  const requestedWorkspace = requestedStudioWorkspace(search);
  const [workspace,setWorkspace]=useState<StudioWorkspace>(()=>readStudioWorkspace(undefined,account?.createdAt,requestedWorkspace));
  useEffect(()=>{ if(requestedWorkspace) setWorkspace(requestedWorkspace); },[requestedWorkspace, id]);
  const guided=workspace==='guided';
  const [guidedView,setGuidedView]=useState<GuidedView>("perspective");
  // Somebody who had only the full workspace finds it at once: Precision, which has the way there, is open the first time.
  const [moved,setMoved]=useState(()=>workspace==='guided'&&movedToSimple(account?.createdAt));
  // What is open in the simple Studio's Precision: kept through a visit to another layout, and not stored.
  const [precision,placePrecision]=useState<PrecisionAt|null>(()=>moved&&!shownTheWay?{at:"top"}:null);
  // The session's conversation has the same place beside the scene: one of them at a time.
  const [talking,placeTalk]=useState(false);
  // It was opened from the full workspace, and closing it goes back there. Not once something else is used here.
  const fromFull=useRef(false);
  const setPrecision=useCallback((at:PrecisionAt|null)=>{ placePrecision(at); if(at){ placeTalk(false); fromFull.current=false; } },[]);
  const setTalking=useCallback((open:boolean)=>{ placeTalk(open); if(open) placePrecision(null); else fromFull.current=false; },[]);
  useEffect(()=>{ if(moved) shownTheWay=true; },[]);
  // Kept here so a trip through Field mode returns to the same Blockout view.
  const [blockoutView,setBlockoutView]=useState<"plan"|"perspective">("plan");
  const guidedButton=useRef<HTMLButtonElement>(null);
  const modeRef=useRef(mode);
  modeRef.current=mode;
  // A layout switch keeps the camera: the next viewport opens at the last
  // perspective pose (Viewport reads goTo when it mounts). The pose is read
  // in an effect after the layout change commits (see cameraLayout below),
  // once the old viewport's unmount has reported its final pose; the
  // throttled reports during an orbit can miss the last steps.
  const cameraPending=useRef(false);
  const reopenCamera=useCallback(()=>{cameraPending.current=true;},[]);
  /** For this visit: what the person chose stays stored. */
  const showWorkspace=useCallback((next:StudioWorkspace,focus?:(()=>void)|null)=>{
    fromFull.current=false;
    setWorkspace(next);
    reopenCamera();
    if(focus===null)return;
    requestAnimationFrame(()=>{
      if(focus)focus();
      else (next==='guided'?guidedButton.current:modeButtons.current[modeRef.current])?.focus({preventScroll:true});
    });
  },[reopenCamera]);
  const applyWorkspace=useCallback((next:StudioWorkspace,focus?:(()=>void)|null)=>{
    storeStudioWorkspace(next);
    setMoved(false);
    // The person chose: a reload follows that choice, not the link's.
    if(requestedWorkspace&&id){
      const params=new URLSearchParams(search);
      params.delete(STUDIO_WORKSPACE_PARAM);
      navigate(`/studio/${id}${params.size?`?${params}`:""}`,{replace:true});
    }
    showWorkspace(next,focus);
  },[showWorkspace,requestedWorkspace,id,search,navigate]);
  const changeGuidance=useCallback((enabled:boolean)=>applyWorkspace(enabled?'guided':'advanced'),[applyWorkspace]);
  const changeGuidedView=useCallback((view:GuidedView)=>{reopenCamera();setGuidedView(view);},[reopenCamera]);
  const guidedViewRef=useRef(guidedView);
  guidedViewRef.current=guidedView;
  const dockBar = useRef<HTMLDivElement>(null), dockContents = useRef<HTMLDivElement>(null);
  const [rehearsalRequested, setRehearsalRequested] = useState(false);
  const [journeyCue, setJourneyCue] = useState<(JourneyCue & { sceneId: string }) | undefined>();
  const openRehearsal = useCallback(() => {
    setDock("Rehearsal");
    showDock();
    setRehearsalRequested(true);
  }, [showDock]);
  const openJourneyCue = (cue: JourneyCue) => {
    if (!id) return;
    setJourneyCue({ ...cue, sceneId: id });
    openRehearsal();
  };
  useEffect(() => {
    if (dock !== "Rehearsal" || !dockOpen) setJourneyCue(undefined);
    if (rehearsalRequested && dock === "Rehearsal" && dockOpen) {
      dockContents.current?.focus();
      setRehearsalRequested(false);
    }
  }, [rehearsalRequested, dock, dockOpen]);
  const modeButtons = useRef<Partial<Record<StudioMode, HTMLButtonElement | null>>>({});
  const changeMode = useCallback((next: StudioMode) => {
    setMode(next);
    // A shortcut or a "Dress" action can remove the focused mode-specific
    // control. Its persistent mode button is the next keyboard destination.
    modeButtons.current[next]?.focus({ preventScroll: true });
  }, []);
  visit.current = { account: account?.id, sceneId: id, selected, mode, view: guidedView, camera: pose };
  const openShare = useCallback(() => setShareOpen(true), []);
  const openExport = useCallback(() => setExportOpen(true), []);
  useShareShortcut(openShare);
  useShortcut({
    id: "studio-export",
    label: "Export handoff package",
    key: "mod+shift+e",
    run: openExport,
  });
  const projects = useQuery<Project[]>({ queryKey: ["/api/projects"] });
  // A copied take link opens the scene with that take selected (#10).
  const searchParams = new URLSearchParams(search);
  const fieldMode = searchParams.get("field") === "1";
  // Not beside a change that waits for a choice: its own is not in what was saved.
  const settled = !query.pending && !query.unsaved && !query.conflict && query.connection === "live";
  // The take is one more request for each scene opened: only Guided, which always says it, asks.
  const lastSave = useSavedAt(query.data, settled), lastTake = useSourceTake(query.data, guided && !fieldMode), savedAt = settled ? lastSave : undefined, sourceTake = settled ? lastTake : undefined;
  useToday();
  // Runs after the commit that swapped the viewport: unmount cleanups (the old
  // viewport's final pose report) run before this parent effect.
  const cameraLayout=`${workspace}:${guidedView}:${fieldMode}`;
  useEffect(()=>{
    if(!cameraPending.current)return;
    cameraPending.current=false;
    if(pose.current)setGoTo({...pose.current,key:`layout-${cameraLayout}-${Date.now()}`});
  },[cameraLayout]);
  const simple = guided && !fieldMode;
  // Precision and the conversation take the width of the app's rail, and give it back.
  const railFolded = useRailFold(simple && !phone && (!!precision || talking) && !!query.data);
  useStudioGuidanceCommand(guided,changeGuidance,!fieldMode && !!id && !!query.data);
  const [fieldPanel, setFieldPanel] = useState<FieldPanel>(null);
  const [commentObjectId, setCommentObjectId] = useState<string>();
  // #156: Field's measurement and drafts live here, so closing a sheet,
  // rotating or going Back to Studio keeps them. Field shares Guided's Plan/3D.
  const [fieldMeasurement, setFieldMeasurement] = useFieldMeasurement(query.data);
  const [fieldNotes, setFieldNote] = useFieldNotes(id);
  const [fieldReturn, setFieldReturn] = useState(false);
  const fieldNoteTarget = useRef<string | null>(null);
  const [edited, setEdited] = useState<ReadonlySet<string>>(() => new Set());
  // #5: Guided remembers the scene it was left with, so that a return from
  // Advanced can say what was kept and what changed there.
  const [guidedReturn, setGuidedReturn] = useState<GuidedReturn | null>(null);
  const guidedLeft = useRef<Scene>();
  const wasGuided = useRef(guided);
  useEffect(() => {
    if (wasGuided.current === guided) return;
    wasGuided.current = guided;
    const now = query.data, left = guidedLeft.current;
    guidedLeft.current = guided ? undefined : now;
    setGuidedReturn(guided && now && left?.id === now.id
      ? { sceneId: now.id, edits: describeEdits(left.objects, now.objects, selected), objects: JSON.stringify(now.objects) } : null);
    if (guided) setFieldReturn(false);
  }, [guided]);
  const sceneObjects = query.data?.objects;
  // The next edit, or an undo, makes the note untrue.
  useEffect(() => {
    if (guidedReturn && (guidedReturn.sceneId !== id || JSON.stringify(sceneObjects) !== guidedReturn.objects)) setGuidedReturn(null);
  }, [guidedReturn, sceneObjects, id]);
  useEffect(() => { setCommentObjectId(undefined); setFieldPanel(null); setFieldMeasurement(null); setFieldReturn(false); setEdited(new Set()); }, [id]);
  const fieldEntry = useRef<HTMLButtonElement>(null);
  const wasField = useRef(fieldMode);
  const setFieldMode = useCallback((enabled: boolean) => {
    const params = new URLSearchParams(search);
    if (enabled) params.set("field", "1"); else params.delete("field");
    setFieldPanel(null);
    // The camera carries across the layout change, as Guided/Advanced does.
    reopenCamera();
    // An open field sheet's history entry goes first, or Back's restore of
    // it would undo this URL change (#156).
    const url = `/studio/${id}${params.size ? `?${params}` : ""}`;
    void closeSheetEntry().then(() => navigate(url, { replace: true }));
  }, [search, id, navigate, reopenCamera]);
  useEffect(() => {
    if (wasField.current && !fieldMode) {
      setFieldReturn(true);
      // Focus returns to the control that opened Field; Guided's opener sat in
      // the closed Scene tools sheet, so its workspace switch stands in.
      (fieldEntry.current ?? guidedButton.current)?.focus({ preventScroll: true });
    }
    if (fieldMode) setFieldReturn(false);
    wasField.current = fieldMode;
  }, [fieldMode]);
  useShortcut({ id: "studio-field-toggle", label: fieldMode ? "Full Studio" : "Enter viewport-first Field mode", key: "shift+b", run: () => setFieldMode(!fieldMode), enabled: () => !!id && !!query.data });
  const linkedTake = searchParams.get("take");
  // The dashboard's "Open review" (?review=1) and "Share a take" (?share=1)
  // open the share sheet; review also focuses its Review section (#163).
  const linkedReview = searchParams.get("review") === "1",
    linkedShare = searchParams.get("share") === "1";
  useEffect(() => {
    if (id && (linkedReview || linkedShare)) setShareOpen(true);
  }, [id, linkedReview, linkedShare]);
  const [takesOpen, setTakesOpen] = useState(!!linkedTake),
    [railTake, setRailTake] = useState<string | null>(null);
  const { setHeaderActions } = useAppContext();
  const sceneTitle = query.data?.title;
  useEffect(() => {
    if (!id) return;
    setHeaderActions({
      title: sceneTitle,
      rightElement: (
        // At large text a phone's bar has no room for it: Scene tools, Field's More and Commands have it.
        <Button variant="outline" size="sm" className="touch:min-h-11 large-text:max-lg:hidden" onClick={() => setTakesOpen(true)}>
          Takes <kbd className="ml-2">T</kbd>
        </Button>
      ),
      leadingElement: <SceneBrief key={id} sceneId={id} />,
    });
    const off = registerShortcut({
      id: "takes-panel",
      label: "Open Takes",
      key: "t",
      run: () => setTakesOpen(true),
    });
    return () => {
      off();
      setHeaderActions({});
    };
  }, [id, sceneTitle, setHeaderActions]);
  // Command rail (#11): ghosts for checked rows and Console lines with undo.
  const rail = useRef<CommandRailHandle>(null),
    [ghosts, setGhosts] = useState<ViewportExtras | undefined>(undefined),
    [railRows, setRailRows] = useState<(ConsoleRow & { commandId?: string; applied?: Applied })[]>([]),
    [undone, setUndone] = useState<Set<string>>(new Set()),
    [undoing, setUndoing] = useState(false),
    undoRail = useRef<(commandId: string) => Promise<void>>(async () => {}),
    // A prompt, a daylight setting and a cue that are not saved stay when the layout changes.
    [drafts] = useState(() => new Drafts()),
    [railWaiting, setRailWaiting] = useState<boolean | "answer" | "changed">(false),
    [railFailed, setRailFailed] = useState<string | null>(null),
    // Opens Ask where it is a phone's sheet.
    askSheet = useRef<(() => void) | null>(null),
    shownScene = useRef(id);
  shownScene.current = id;
  // The conversation (#1368). Without a session in the address nothing is made: the first question makes one, and the
  // address then names it.
  const linkedSession = searchParams.get("session");
  const { desk, session } = useSessionDesk(account?.id, query.data, linkedSession);
  const sessionId = session?.sessionId;
  useEffect(() => {
    if (!sessionId || sessionId === linkedSession) return;
    const params = new URLSearchParams(search);
    params.set("session", sessionId);
    navigate(`/studio/${id}?${params}`, { replace: true });
  }, [sessionId, linkedSession, search, id, navigate]);
  const setRailOutcome = (outcome: RailOutcome | null) => desk?.tell(outcome);
  const showTalk = useCallback(() => {
    if (fieldMode) setFieldMode(false);
    if (!guided) {
      showWorkspace("guided", null);
      fromFull.current = true;
    }
    setTalking(true);
  }, [fieldMode, setFieldMode, guided, showWorkspace, setTalking]);
  const closeTalk = () => {
    const back = fromFull.current;
    setTalking(false);
    if (back) showWorkspace("advanced");
  };
  useShortcut({ id: "studio-conversation", label: "Studio: open the conversation of this session", key: "", run: showTalk, enabled: () => !!id && !!query.data });
  // Targeted undo of the last rail command, from the palette. ⌘Z reverses it
  // too, while it is the last change made here (undo-source.ts).
  const lastRail = [...railRows].reverse().find((r) => r.commandId && !undone.has(r.commandId))?.commandId;
  useEffect(() => {
    if (!lastRail) return;
    return registerShortcut({
      id: "command-rail-undo",
      label: "Command rail: undo last command only",
      key: "",
      run: () => void undoRail.current(lastRail),
    });
  }, [lastRail]);
  // Only paid work leaves the scene as it was: there is nothing for Undo to put back.
  const applied = [...railRows].reverse().find((r) => r.applied?.command.batchRevision != null)?.applied;
  const lastCommand = applied && { id: applied.command.id, revision: applied.command.batchRevision!, summary: applied.summary, undone: undone.has(applied.command.id), credits: applied.command.creditsCharged, takeId: applied.takeId };
  const history = { ...query, ...useUndoSource(query, { revision: query.data?.revision ?? 0, currentTakeId: query.data ? takesSettings(query.data).currentTakeId : null }, lastCommand ?? null, undoing, (commandId) => undoRail.current(commandId)) };
  const first = useFirstSteps(account?.id, query.data ? id : undefined, { revision: query.data?.revision ?? 0, canUndo: history.canUndo, canRedo: query.canRedo || !!lastCommand?.undone, exporting: exportOpen,
    guided: guided && !fieldMode, saving: !!query.pending || !!query.unsaved || !!query.conflict || !!query.refused });
  useEffect(() => {
    setRailRows([]);
    setComparing(null);
    setRailTake(null);
    setGhosts(undefined);
  }, [id]);
  useEffect(
    () =>
      registerShortcut({
        id: "command-rail",
        label: "Command rail",
        key: "c",
        run: () => askSheet.current ? askSheet.current() : rail.current?.focus(),
        // Field and a walk have no rail to go to.
        enabled: () => !!askSheet.current || !!rail.current?.reachable(),
      }),
    [],
  );
  const sceneJobs = useSceneJobs(id),
    [dressAll, setDressAll] = useState(false),
    finishOpen = useRef(false),
    // The finished result being compared, and what each one put in from here took the place of.
    [comparing, setComparing] = useState<string | null>(null),
    [putIn, setPutIn] = useState<PutIn>({}),
    measuredJobs = useRef(new Set<string>());
  const progress = useMemo(
    () =>
      query.data && sceneJobs.data
        ? progressExtras(query.data, sceneJobs.data.jobs)
        : undefined,
    [query.data, sceneJobs.data],
  );
  useEffect(() => {
    if (!projectId && projects.data?.length) setProjectId(projects.data[0].id);
  }, [projects.data, projectId]);
  const scenes = useQuery<Scene[]>({
    queryKey: ["/api/projects", projectId, "scenes"],
    enabled: !!projectId && !id,
    staleTime: 0,
  });
  const jobs = useQuery<OutputRow[]>({
    queryKey: ["/api/generate/jobs"],
    enabled: dockOpen && dock === "Outputs",
  });
  const scene = query.data;
  // #18: the scene's display units (set in the architecture lens) reach every
  // length shown in Studio: header, Inspector, viewport readouts and panels.
  const sceneUnits = scene ? archSettings(scene).units : "metric";
  useDisplayUnits();
  useEffect(() => {
    setDisplayUnits(sceneUnits);
  }, [sceneUnits]);
  useEffect(() => () => setDisplayUnits("metric"), []);
  useBlankOpensInPlan(scene, guidedView, setGuidedView);
  useEffect(() => {
    // Back from Connect or another page: go on where the person left (#149).
    const kept = returnToStudio(account?.id, id, client.getQueryData<Scene>(["/api/scenes", id]));
    setSelected(kept?.selected ?? []);
    if (kept) { setMode(kept.mode); setGuidedView(kept.view); }
    setIsolated(null);
    setHovered(null);
    setExplode(0);
    setGoTo(kept?.pose ? { ...kept.pose, key: `return-${Date.now()}` } : undefined);
    pose.current = kept?.pose ?? null;
    livePose.set(pose.current);
    measuredJobs.current.clear();
  }, [id]);
  const restored = useRef<string | null>(null);
  useKeptSelection(account?.id, scene, selected, setSelected, guided && !fieldMode ? restored : undefined);
  useEffect(() => {
    if (scene) void refreshEdits(client, scene.id);
  }, [scene?.revision, scene?.id, client]);
  // Objects by name in Commands (#149): read only once a name is typed.
  const objects = scene?.objects;
  useEffect(() => objects && registerCommandSource({
    id: "scene-object",
    heading: "Objects in this scene",
    items: () => objects.map((o) => ({
      id: o.id,
      name: o.kind === "part" ? partParams(o).name : o.name,
      detail: o.kind === "part" ? `Part of ${objects.find((p) => p.id === o.parentId)?.name ?? "an object"}` : o.visible ? undefined : "Hidden",
      run: () => { setIsolated(null); setSelected([o.id]); },
    })),
  }), [objects]);
  const choose = useCallback(
    (objectId: string, extend: boolean) =>
      setSelected((ids) =>
        extend
          ? ids.includes(objectId)
            ? ids.filter((id) => id !== objectId)
            : [...ids, objectId]
          : [objectId],
      ),
    [],
  );
  useEffect(() => {
    const unregister = [
      ...["Outliner", "Inspector", "Viewport"].map((name, i) =>
        registerShortcut({
          id: `studio-panel-${name}`,
          label: `Studio panel: ${name}`,
          key: ["o", "i", "v"][i],
          run: () => {
            // In Field, V switches Plan/3D on its one canvas.
            if (fieldMode) {
              if (name === "Viewport") { changeGuidedView(guidedViewRef.current === "plan" ? "perspective" : "plan"); setFieldPanel(null); }
              else setFieldPanel(name === "Outliner" ? "select" : "inspect");
            }
            else {
              setMobilePanel(name);
              if (simple && name !== "Viewport") setPrecision({ at: name === "Outliner" ? "objects" : "fields" });
              else if (name === "Inspector") requestAnimationFrame(focusInspector);
            }
          },
        }),
      ),
      ...modes.map((value, i) =>
        registerShortcut({
          id: `studio-mode-${value}`,
          label: `Studio: ${value}`,
          key: String(i + 1),
          run: () => {
            if (fieldMode) setFieldMode(false);
            // Modes are the full workspace's controls: the key opens it in that mode.
            if (guided) { setMode(value); applyWorkspace("advanced"); }
            else changeMode(value);
          },
        }),
      ),
      ...tools.map((value, i) =>
        registerShortcut({
          id: `studio-tool-${value}`,
          label: `Studio: ${value}`,
          key: ["q", "w", "e", "r", "m"][i],
          run: () => {
            setTool(value);
            if (fieldMode) {
              if (value === "select") setFieldPanel("select");
              else if (value === "measure") setFieldPanel("measure");
              else setFieldMode(false);
            }
          },
        }),
      ),
      registerShortcut({
        id: "studio-new-scene",
        // Field (#156): N drafts a note on the selected object instead.
        label: fieldMode ? "Field: draft a note on the selection" : "New scene",
        key: "n",
        run: () => {
          if (!fieldMode) openNewScene({ projectId: scene?.projectId ?? projectId });
          else if (fieldNoteTarget.current) setFieldPanel("note");
        },
      }),
      ...(scene ? ([["rename", openRename], ["delete", openDelete]] as const).map(([what, show]) => registerShortcut({
        id: `studio-${what}-scene`,
        label: `${what === "rename" ? "Rename" : "Delete"} this scene…`,
        key: "",
        run: () => show({ kind: "scene", id: scene.id, title: scene.title }),
      })) : []),
      registerShortcut({
        id: "studio-dock",
        label: "Toggle Studio dock",
        key: "`",
        run: () => setDockOpen((v) => !v),
        // Guided, Field and the scene list draw no dock to toggle.
        enabled: () => !!dockBar.current,
      }),
    ];
    return () => unregister.forEach((fn) => fn());
  }, [scene?.id, scene?.title, scene?.projectId, projectId, changeMode, fieldMode, setFieldMode, guided, simple, applyWorkspace, changeGuidedView]);
  useStudioShortcuts({
    scene,
    selected,
    isolated,
    mode,
    setSelected,
    setIsolated,
    setExplode,
    openDressAll: () => setDressAll(true),
    finishOpen,
  });
  const layouts = (
    <>
      <Button ref={fieldEntry} size="sm" variant="outline" aria-keyshortcuts="Shift+B" onClick={() => setFieldMode(true)}>
        Field mode
      </Button>
      {/* #5: Simple/Full workspace sits with Field mode, the other layout
          switch. In the mode toolbar it wrapped that row to two lines at
          1280 px and left the Plan view no height. */}
      <WorkspaceSwitch value="advanced" onChange={(value) => changeGuidance(value === "guided")} />
    </>
  );
  const displayUnits = scene && (
    <label className="text-xs">Display units
      <select aria-label="Display units" className="ml-1 rounded border bg-background p-1" value={sceneUnits} disabled={query.pending}
        onChange={e => void query.edit([{ type: 'set scene setting', key: 'lens-arch', value: { ...archSettings(scene), units: e.target.value } }])}>
        <option value="metric">Metres</option><option value="imperial">Feet &amp; inches</option>
      </select>
    </label>
  );
  const header = (
    <header className={`flex shrink-0 items-center justify-between border-b ${short ? "gap-3 border-l px-3 py-1" : `flex-wrap ${mobile ? "gap-1.5 px-3 py-2" : "gap-3 p-3"}`}`}>
      {/* The name truncates before the actions wrap: a second header or
          toolbar row leaves Blockout's Plan view no height at 1280×800 (#368). */}
      <div className={short ? "max-w-48 shrink-0" : "min-w-0 flex-1 basis-48"}>
        <h1 className="truncate text-sm font-mono" title={scene?.title}>{scene?.title ?? "Studio"}</h1>
        {scene && !short && (
          <p className="truncate text-[11px] text-muted-foreground font-mono">
            {session?.title && `Session ${session.title} · `}{scene.discipline} · {formatLength(scene.bounds.width)} ×{" "}
            {formatLength(scene.bounds.depth)} ×{" "}
            {formatLength(scene.bounds.height)} · revision {scene.revision}
          </p>
        )}
      </div>
      {/* #156: one scrolling row on the smallest phones, like the dock bar.
          Wrapped, it took the height of the scene. */}
      <div className={cn("flex min-w-0 max-w-full items-center gap-2 [&>*]:shrink-0", short ? "p-1" : "flex-wrap max-[359px]:-m-1 max-[359px]:flex-nowrap max-[359px]:overflow-x-auto max-[359px]:p-1")}>
        {id && scene && (
          <>
            {/* The two layouts made for a phone come first in its scrolling row. */}
            {mobile && layouts}
            {displayUnits}
            <Button size="sm" variant="outline" onClick={openShare}>
              Share
            </Button>
            <Button size="sm" variant="outline" onClick={openExport}>
              Export
            </Button>
            {!mobile && layouts}
          </>
        )}
        <Button
          size="sm"
          onClick={() =>
            openNewScene({ projectId: scene?.projectId ?? projectId })
          }
        >
          + New scene <kbd className="ml-2">N</kbd>
        </Button>
      </div>
    </header>
  );
  if (!id)
    return (
      <div className="flex-1 overflow-auto">
        {header}
        <div className="p-6 space-y-5">
          <label className="text-xs font-mono">
            Project
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="border bg-background p-2 ml-3"
            >
              {projects.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </label>
          {projects.isLoading || scenes.isLoading ? (
            <p role="status">Loading scenes…</p>
          ) : projects.error || scenes.error ? (
            <p role="alert">
              {serverReason((projects.error ?? scenes.error)!.message)}
            </p>
          ) : scenes.data?.length ? (
            <div className="grid md:grid-cols-3 gap-4">
              {scenes.data.map((s) => (
                <Link href={`/studio/${s.id}`} key={s.id}>
                  <article className="border p-5 hover:border-primary">
                    <h2 className="font-serif text-xl mb-3">{s.title}</h2>
                    <p className="text-xs font-mono text-muted-foreground">
                      {s.discipline} · {s.objects.length} objects ·{" "}
                      {formatLength(s.bounds.width, displayUnitsFor(s))} ×{" "}
                      {formatLength(s.bounds.depth, displayUnitsFor(s))}
                    </p>
                  </article>
                </Link>
              ))}
            </div>
          ) : (
            <div className="border p-10 text-center space-y-3">
              <h2 className="font-serif text-2xl">No scenes yet</h2>
              <p className="text-muted-foreground text-sm">
                Create an empty scene or break down a brief into measured
                objects.
              </p>
              {!projects.data?.length && (
                <Button onClick={() => openNewScene()}>Create project and scene · 0 credits</Button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  if (query.isLoading && !loadError)
    return (
      <div className="p-8" role="status">
        Loading scene…
      </div>
    );
  if (!scene || sceneGone(query.error))
    return (
      <SceneLoadFailed
        error={loadError}
        retrying={retrying}
        unsaved={!!query.unsaved}
        onRetry={() => {
          setRetrying(true);
          void query.refetch().finally(() => setRetrying(false));
        }}
        onNewScene={() => openNewScene({ projectId })}
      />
    );
  const panels = modePanels(mode, scene.discipline);
  // A refused draw is shown as "Not added" inside the Blockout workspace.
  const drawRefused =
    mode === "Blockout" && !isolated && !!rejectedPrimitive(query.refused);
  const openConsole = () => {
    setDock("Console");
    showDock();
  };
  const toDressMode = () => {
    if (isolated) setSelected([isolated]);
    setIsolated(null);
    changeMode("Dress");
  };
  const openMaterials = () => {
    setDock("Materials");
    showDock();
  };
  const selection = scene.objects.filter((o) => selected.includes(o.id));
  const edit = (ops: SceneOp[], saved?: () => void) => {
    // #137: the Guided list marks what this visit changed.
    const ids = ops.flatMap((op) => op.type === "add" ? [op.object.id] : "id" in op ? [op.id] : []);
    if (ids.some((objectId) => !edited.has(objectId))) setEdited((current) => new Set(Array.from(current).concat(ids)));
    setRailOutcome(null);
    void query.edit(ops, (revision) => { desk?.edited(ops, revision); saved?.(); });
  };
  const objectJobs = sceneJobs.data?.jobs ?? [];
  // Record a loaded model's triangles and box once per job (#9).
  const onMeasured = (
    _objectId: string,
    asset: string,
    measured: { triangleCount: number; bbox: { width: number; depth: number; height: number } },
  ) => {
    const job = objectJobs.find((j) => j.assetKey === asset);
    if (!job || job.triangleCount === measured.triangleCount || measuredJobs.current.has(job.id) || measured.triangleCount < 1 || measured.triangleCount > 100_000_000) return;
    measuredJobs.current.add(job.id);
    void apiRequest("POST", `/api/jobs/${job.id}/measure`, measured)
      .then(() => sceneJobs.refetch())
      .catch(() => measuredJobs.current.delete(job.id));
  };
  const selectedObject = scene.objects.find((o) => o.id === selected[0]);
  // #156: Field's drafts, readable here and opened there.
  const openInField = (panel: FieldPanel, objectId?: string) => {
    if (objectId) setSelected([objectId]);
    setFieldMode(true);
    setFieldPanel(panel);
  };
  const fieldDrafts = (only?: string, className?: string) => (
    <FieldDrafts scene={scene} notes={fieldNotes} measurement={fieldMeasurement} first={selected} only={only} className={className}
      onOpenNote={(objectId) => openInField("note", objectId)} onOpenMeasurement={() => openInField("measure")} />
  );
  fieldNoteTarget.current = selected.length === 1 && selectedObject?.visible ? selectedObject.id : null;
  const canIsolate =
    !isolated && !!selectedObject && selectedObject.kind !== "part" && selected.length === 1;
  const addWorld = () => {
    const worldId = `world-${crypto.randomUUID()}`;
    edit([{ type: "add", object: newWorldObject(worldId, scene.bounds) }]);
    setSelected([worldId]);
  };
  // Build sheets are per piece; parts belong to their parent's sheet.
  const buildSheetPieces = scene.objects.filter((o) => o.kind !== "part");
  const buildSheetCandidate = selected.length === 1 && selectedObject && selectedObject.kind !== "part" ? selectedObject.id : null;
  const dressProgress = mode === "Dress" ? progress : undefined;
  const extras: ViewportExtras | undefined =
    dressProgress && ghosts
      ? (context) => {
          const a = dressProgress(context),
            b = ghosts(context);
          return () => {
            a?.();
            b?.();
          };
        }
      : (dressProgress ?? ghosts);
  // The floor map is drawn only while its "geometric only" label is open beside it.
  const drawnSound = isolated ? undefined : soundExtras(scene, { ...soundView, coverage: soundView.coverage && soundOpen }), sceneExtras = joinExtras(extras, drawnSound), blockoutExtras = joinExtras(ghosts, drawnSound);
  // The Console now shown may be another scene's by the time an undo answers.
  const undoRow = (row: ConsoleRow) => {
    if (shownScene.current === scene.id) setRailRows((rows) => [...rows, row]);
  };
  const undo = async (commandId: string) => {
    setUndoing(true);
    await apiRequest("POST", `/api/commands/${commandId}/undo`, {})
      .then(async (reply) => {
        // It is undone whether or not the rest of the answer can be read.
        const body = await reply.json().catch(() => null) as { command?: { creditsCharged?: number } } | null;
        setUndone((set) => new Set(set).add(commandId));
        undoRow({ time: new Date().toISOString(), message: "Undid rail command", failed: false });
        if (shownScene.current === scene.id) setRailOutcome({ text: `Undone. ${paidNote(body?.command?.creditsCharged) || "Only that request was reversed."}` });
        void client.invalidateQueries({ queryKey: ["/api/scenes", scene.id] });
        desk?.moved();
      })
      .catch((e: Error) => {
        const message = `Undo failed: ${serverReason(e.message)}`;
        undoRow({ time: new Date().toISOString(), message, failed: true });
        if (shownScene.current !== scene.id) return;
        setRailOutcome({ text: message });
        // Without the ask bar in view only the Console would say it, and that is often closed or not there.
        if (!simple || phone) toast({ title: "Undo failed", description: serverReason(e.message), variant: "destructive" });
      })
      .finally(() => setUndoing(false));
  };
  undoRail.current = undo;
  const openTake = (takeId: string) => {
    setRailTake(takeId);
    setTakesOpen(true);
  };
  const onApplied = (applied: Applied) => {
    setRailOutcome({ text: applied.takeId ? `Applied. Saved as a take: “${applied.takeName}”.` : "Applied.", takeId: applied.takeId });
    // An answer can come after the layout, or the scene, was changed.
    if (shownScene.current !== scene.id) return;
    setRailRows((rows) => [
      ...rows.slice(-49),
      {
        time: new Date().toISOString(),
        message: ["rail", applied.summary || "applied", applied.takeName].filter(Boolean).join(" · "),
        failed: false,
        commandId: applied.command.id,
        applied,
        action: {
          label: "undo",
          run: () => void undo(applied.command.id),
          note: "reverts only this command's operations",
        },
        more: applied.takeId
          ? [
              {
                label: `open ${applied.takeName}`,
                run: () => openTake(applied.takeId!),
              },
            ]
          : [],
      },
    ]);
  };
  const consoleRows = [
    ...query.entries,
    ...railRows.map(({ commandId, applied: _, ...r }) =>
      r.action && commandId && undone.has(commandId)
        ? { ...r, action: { ...r.action, label: "undone", disabled: true } }
        : r,
    ),
  ].sort((a, b) => a.time.localeCompare(b.time));
  const dressControls = selectedObject && (
    <DressControls
      scene={scene}
      object={selectedObject}
      measured={chosenJob(selectedObject, objectJobs)?.bbox ?? null}
      putIn={putIn}
      onCompare={setComparing}
    />
  );
  const generate = mode === "Dress" ? dressControls : undefined;
  const outlinerHeader =
    mode === "Dress" ? (
      <div className="flex items-center justify-between">
        <DressedHeader scene={scene} />
        <Button size="sm" variant="outline" onClick={() => setDressAll(true)}>
          Dress all
        </Button>
      </div>
    ) : undefined;
  const project = projects.data?.find((p) => p.id === scene.projectId);
  const told = session?.outcome, outcome = told && { ...told, actions: told.takeId ? [{ label: "Open", run: () => openTake(told.takeId!) }, { label: "Share", run: openShare }] : told.actions };
  const panelTabs = ["Outliner", "Viewport", "Inspector"].map((name) => (
    <Button
      size="sm"
      variant={mobilePanel === name ? "secondary" : "ghost"}
      aria-pressed={mobilePanel === name}
      key={name}
      onClick={() => setMobilePanel(name)}
    >
      {name}
    </Button>
  ));
  // These follow the scene: above it they pushed it out of a short window.
  const dressBar = mode === "Dress" && <BudgetBar scene={scene} onEdit={edit} disabled={query.pending} />;
  const dressNote = mode === "Dress" && !isolated && !query.refused && (
  <DressEmptyNote
    scene={scene}
    onDressAll={() => setDressAll(true)}
    onSelect={(objectId) => setSelected([objectId])}
  />
);
  // #156: the scene keeps a usable height at every window size. The centre is
  // never shorter than its canvas, summary and command field (or the whole
  // column, if that is shorter); what no longer fits scrolls.
  const centre = (
    <div className="relative flex min-h-[min(100%,25rem)] flex-1 flex-col">
      {mode === "Blockout" && !isolated ? (
        <div className="flex-1 min-h-0 flex flex-col" data-testid="blockout-area">
        <BlockoutWorkspace
          scene={scene}
          selected={selected}
          tool={tool}
          onSelect={choose}
          onEdit={edit}
          disabled={query.pending}
          unsaved={!!query.unsaved}
          unsavedReason={query.unsavedReason}
          assetUrl={resolveAsset}
          onDress={() => changeMode("Dress")}
          estimate={<DressEstimateLine scene={scene} />}
          extras={blockoutExtras}
          refused={query.refused}
          onDismissRefused={query.dismissRefused}
          onNewScene={() => openNewScene({ projectId: scene.projectId })}
          goTo={goTo}
          onCamera={trackPose}
          view={blockoutView}
          onView={setBlockoutView}
          onJourneyCue={openJourneyCue}
        />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {/* In the page flow, not over the viewport: an overlay with buttons
            would cover the viewport's own controls at some width. The
            rollback alert takes this place while it shows. */}
        <div className="relative min-h-52 flex-1" data-testid="viewport-area">
        <Viewport
          scene={scene}
          selected={selected}
          tool={tool}
          onSelect={choose}
          onEdit={edit}
          disabled={query.pending}
          assetUrl={resolveAsset}
          transformLocked={blockoutSettings(scene).structureLocked}
          extras={sceneExtras}
          onMeasured={onMeasured}
          goTo={goTo}
          onCamera={trackPose}
          isolatedId={isolated}
          hoveredId={hovered}
          explode={explode}
          onDoubleSelect={setIsolated}
        />
        {scene.objects.length === 0 && !hasNativeGeometry(scene) && mode !== "Blockout" && (
          <p className="absolute top-5 left-5 right-5 p-3 bg-background/90 text-xs pointer-events-none">
            Empty scene · switch to Blockout (1) to draw primitives, or use + New
            scene to break down a brief.
          </p>
        )}
        </div>
        {dressBar}
        {dressNote}
        </div>
      )}
      {/* Room for the command field, which is placed over the bottom edge: the
          Dress action, the cost and the canvas readouts end above it. */}
      <div aria-hidden className="h-14 shrink-0" />
      <CommandRail
        ref={rail}
        scene={scene}
        selected={selected}
        memory={desk?.memory}
        session={desk ?? undefined}
        outcome={outcome}
        onOutcome={setRailOutcome}
        onGhosts={(g) => setGhosts(() => g)}
        onApplied={onApplied}
      />
      {query.refused && !drawRefused && (
        <RefusedEditBanner
          scene={scene}
          refused={query.refused}
          onConsole={openConsole}
          onDismiss={query.dismissRefused}
        />
      )}
    </div>
  );
  const panelArea = (
    // Closed rows share a line, so the scene gets the height. Anything open takes the full width
    // and keeps at least 96 px to be read and used in, as do the two lines of rows on a phone.
    // Closed rows are never cut off: on a tablet they can need two lines as well.
    <div data-testid="studio-panels" className="flex max-h-[45%] min-h-24 md:min-h-fit md:[&:has(>:not(button,details,section),>details[open],>section>:not(h2,[hidden]))]:min-h-24 flex-wrap items-start gap-2 overflow-auto border-t p-2 text-xs text-muted-foreground *:w-full [&>button]:w-auto [&>details:not([open])]:w-auto [&>section:has(>*>button[aria-expanded=false],>button[aria-expanded=false])]:w-auto">
      {isolated && (
        <div className="flex items-center gap-3">
          <ExplodeSlider value={explode} onChange={setExplode} />
          <Button size="sm" variant="ghost" onClick={() => setIsolated(null)}>
            Exit part view
          </Button>
        </div>
      )}
      <Button size="sm" variant="outline" onClick={() => setBuildSheetFor({ objectId: buildSheetCandidate })}>
        Build sheet
      </Button>
      {panels.length
        ? panels.map((p) => (
            <p.component
              key={p.id}
              scene={scene}
              selected={selected}
              onSelect={choose}
              onEdit={edit}
              disabled={query.pending}
            />
          ))
        : `There are no extra ${mode} tools for ${scene.discipline} scenes.`}
      {!isolated && <EquipmentPalette scene={scene} selected={selected} onSelect={choose} onEdit={edit} disabled={query.pending} />}
      {!isolated && <StageInventory scene={scene} onSelect={choose} />}
      {!isolated && <StudioSound scene={scene} view={soundView} onView={setSoundView} open={soundOpen} onOpen={setSoundOpen} onEdit={edit} />}
    </div>
  );
  return (
    <DraftsContext.Provider value={drafts}>
    <div className={`flex flex-col flex-1 min-h-0 font-mono ${mobile && !fieldMode && !guided ? 'overflow-y-auto' : ''}`}>
      {fieldMode ? <FieldStudio key={scene.id} scene={scene} selected={selected} tool={tool} panel={fieldPanel} onPanelChange={setFieldPanel}
        onSelect={choose} onEdit={edit} onTool={setTool} onExit={() => setFieldMode(false)}
        onComment={id => { setCommentObjectId(id); setShareOpen(true); }}
        onTakes={() => setTakesOpen(true)} onShare={openShare} onExport={openExport}
        jobs={objectJobs} disabled={query.pending} assetUrl={resolveAsset}
        history={history} connection={query.connection} refused={query.refused?.message} savedAt={savedAt} take={sourceTake}
        view={guidedView==="front"?"perspective":guidedView} onViewChange={changeGuidedView} measurement={fieldMeasurement} onMeasurement={setFieldMeasurement}
        notes={fieldNotes} onNote={setFieldNote} goTo={goTo} onCamera={trackPose}
        inspector={<Inspector scene={scene} object={selectedObject} selection={selection} mode={mode} onSelect={setSelected} onEdit={edit} disabled={query.pending} />}
      /> : <>{fieldReturn && <FieldReturnNotice scene={scene} selected={selected} view={guided ? guidedView : undefined}
        measurement={fieldMeasurement} drafts={Object.keys(fieldNotes).length} onDismiss={() => { setFieldReturn(false); focusFirstOf([fieldEntry.current, guidedButton.current]); }} />}
      {desk && session?.problem && <SessionNotice desk={desk} problem={session.problem} />}
      {guided ? <GuidedStudio
        scene={scene} selected={selected} tool={tool} mobile={phone}
        onSelect={choose} setSelected={setSelected} onEdit={edit} disabled={query.pending} assetUrl={resolveAsset}
        history={history} connection={query.connection} refusedMessage={query.refused?.message} savedAt={savedAt} take={sourceTake}
        refusedBanner={query.refused ? <RefusedEditBanner scene={scene} refused={query.refused}
          onConsole={() => { applyWorkspace("advanced", null); openConsole(); }} onDismiss={query.dismissRefused} /> : undefined}
        view={guidedView} onViewChange={changeGuidedView} goTo={goTo} onCamera={trackPose}
        onWorkspace={(value) => applyWorkspace(value)}
        onNext={(action) => {
          if (action.id === "export") openExport();
        }}
        tools={{
          onRehearse: () => { applyWorkspace("advanced", null); openRehearsal(); },
          onExport: openExport,
          onShare: openShare,
          onTakes: () => setTakesOpen(true),
          onField: () => setFieldMode(true),
          onMeasure: () => { setTool("measure"); openInField("measure"); },
          onNote: fieldNoteTarget.current ? () => openInField("note") : undefined,
          onNewScene: () => openNewScene({ projectId: scene.projectId }),
          onDraw: () => { setMode("Blockout"); setMobilePanel("Viewport"); applyWorkspace("advanced"); },
          onBuildSheet: () => setBuildSheetFor({ objectId: buildSheetCandidate }),
          onMode: (next) => { setMode(next); applyWorkspace("advanced"); },
          onDock: (name) => { applyWorkspace("advanced"); setDock(name); showDock(); },
        }}
        project={project} precision={precision} onPrecision={setPrecision}
        talk={{ name: session?.title ?? null, open: talking, onOpen: setTalking, onClose: closeTalk,
          content: <Conversation key={desk?.key} desk={desk?.key} sessionId={session?.sessionId ?? null} undone={undone} undoing={undoing} onUndo={(commandId) => void undo(commandId)} /> }}
        onMenu={railFolded ? () => { setPrecision(null); setTalking(false); requestAnimationFrame(() => guidedButton.current?.focus({ preventScroll: true })); } : undefined}
        panels={{
          groups: <Outliner scene={scene} onAddWorld={addWorld} selected={selected} onSelect={choose} onEdit={edit} disabled={query.pending}
            isolated={isolated} onIsolate={setIsolated} hovered={hovered} onHover={setHovered} jobs={objectJobs}
            onOpenMaterials={() => { applyWorkspace("advanced", null); openMaterials(); }} onDressMode={() => { if (isolated) setSelected([isolated]); setIsolated(null); setMode("Dress"); applyWorkspace("advanced"); }} />,
          fields: (active) => <Inspector active={active} scene={scene} object={selectedObject} selection={selection} onSelect={setSelected}
            onIsolate={canIsolate ? setIsolated : undefined} onEdit={edit} disabled={query.pending} />,
          finish: (open) => <FinishRow key={scene.id} open={open} shown={finishOpen} scene={scene} selected={selected} controls={dressControls} onDressAll={() => setDressAll(true)} onEdit={edit} disabled={query.pending} />,
          lights: (open) => <LightsRow key={scene.id} open={open} scene={scene} selected={selected} onSelect={choose} onEdit={edit} disabled={query.pending} />,
          keepFields: selectedObject?.kind === CAD_KIND, units: displayUnits,
          siteCount: Object.keys(fieldNotes).length + (fieldMeasurement ? 1 : 0),
        }}
        parts={{ isolated, hovered, explode, onIsolate: setIsolated, onExplode: setExplode }}
        moved={moved && "Studio opens in this simpler view now. Nothing is gone: open the full workspace, and this browser keeps opening it."}
        placeKeyAvailable={!buildSheetFor}
        guidedRef={guidedButton}
        restored={restored}
        noted={new Set(Object.keys(fieldNotes))}
        fieldDrafts={fieldDrafts}
        finished={selected.length === 1 && selectedObject && <FinishedNote object={selectedObject} jobs={objectJobs} putIn={putIn} onCompare={setComparing} />}
        measured={fieldMeasurement}
        onMeasured={setFieldMeasurement}
        notice={guidedReturn && <GuidedReturnNotice scene={scene} selected={selected} tool={tool} back={guidedReturn} canUndo={history.canUndo} phone={phone}
          onDismiss={() => { setGuidedReturn(null); guidedButton.current?.focus({ preventScroll: true }); }} />}
        edited={edited}
        first={first}
        extras={ghosts}
        askRef={askSheet}
        askWaiting={railWaiting}
        askFailed={railFailed}
        ask={<CommandRail
          ref={rail} variant="bar" sheet={phone} onProposal={setRailWaiting} onFailed={setRailFailed} memory={desk?.memory} session={desk ?? undefined} scene={scene} selected={selected}
          waiting={query.pending || !!query.unsaved} outcome={outcome} onOutcome={setRailOutcome}
          onGhosts={(g) => setGhosts(() => g)} onApplied={onApplied}
        />}
      /> : <>
      {!short && header}
      <div className={`flex shrink-0 items-center gap-1 border-b ${mobile ? "overflow-x-auto p-1 [&>*]:shrink-0" : "flex-wrap p-2"}`} data-testid="studio-toolbar">
        {short && panelTabs}
        {modes.map((m, i) => (
          <Button
            key={m}
            ref={(element) => { modeButtons.current[m] = element; }}
            size="sm"
            variant={mode === m ? "default" : "ghost"}
            onClick={() => changeMode(m)}
          >
            {m} <kbd className="ml-2 text-[10px]">{i + 1}</kbd>
          </Button>
        ))}
        <span className="mx-2 border-l h-5" />
        {tools.map((t, i) => (
          <Button
            size="sm"
            key={t}
            variant={tool === t ? "secondary" : "ghost"}
            aria-pressed={tool === t}
            onClick={() => setTool(t)}
            className="capitalize"
          >
            {t}{" "}
            <kbd className="ml-2 text-[10px]">
              {["Q", "W", "E", "R", "M"][i]}
            </kbd>
          </Button>
        ))}
        <SceneHistoryControls history={history} />
        {id && (query.unsaved || query.connection !== "live") && (
          <span role="status" className="ml-auto text-xs text-muted-foreground">
            {query.unsaved ? "Not saved yet" : query.connection === "connecting" ? "Connecting…" : "Reconnecting · checking for saved changes…"}
          </span>
        )}
        {/* Not a status: Advanced says what is not saved, and this stays quiet. */}
        {scene && savedAt && !query.refused && (
          // In what is left of the row: a row of its own would move the canvas at every edit.
          <span data-testid="studio-saved" title={`Saved ${savedDetail(savedAt, sourceTake).full}`} className="hidden min-w-0 flex-[1_1_0%] truncate text-right text-xs text-muted-foreground lg:block">Saved {savedDetail(savedAt, sourceTake).full}</span>
        )}
        {short && header}
        {query.pending && !query.unsaved && (
          <span role="status" className="ml-auto text-xs">
            Saving…
          </span>
        )}
      </div>
      {/* Wrapped mobile chrome must not collapse the workspace to zero and let
          the dock cover drawing controls. Full Studio scrolls at short sizes;
          opt-in Field mode retains its separate viewport-first layout. */}
      <div className={`flex-1 ${mobile ? 'min-h-[30rem] shrink-0' : 'min-h-0'}`}>
        {mobile ? (
          <div className="h-full min-h-0 flex flex-col">
            {!short && <div className="flex shrink-0 border-b p-1">{panelTabs}</div>}
            <div className="flex-1 min-h-0">
              {mobilePanel === "Outliner" ? (
                <Outliner
                  scene={scene}
                  header={outlinerHeader}
                  onAddWorld={addWorld}
                  selected={selected}
                  onSelect={choose}
                  onEdit={edit}
                  disabled={query.pending}
                  isolated={isolated}
                  onIsolate={setIsolated}
                  hovered={hovered}
                  onHover={setHovered}
                  mode={mode}
                  jobs={objectJobs}
                  onOpenMaterials={openMaterials}
                  onDressMode={toDressMode}
                />
              ) : mobilePanel === "Viewport" ? (
                <div className="flex flex-col h-full overflow-y-auto" role="region" aria-label="Viewport and mode controls" tabIndex={0}>
                  {centre}
                  {panelArea}
                </div>
              ) : null}
              {/* A selected CAD part keeps its comparison while the phone shows the viewport. */}
              {(mobilePanel === "Inspector" || selectedObject?.kind === CAD_KIND) && (
                <div className={mobilePanel === "Inspector" ? "flex h-full flex-col" : "hidden"} hidden={mobilePanel !== "Inspector"}>
                  {fieldDrafts(undefined, "max-h-[40%] shrink-0 overflow-y-auto border-b p-2")}
                  <div className="min-h-0 flex-1">
                  <Inspector
                    active={mobilePanel === "Inspector"}
                    scene={scene}
                    generate={generate}
                    object={selectedObject}
                    selection={selection}
                    mode={mode}
                    onSelect={setSelected}
                    onIsolate={canIsolate ? setIsolated : undefined}
                    onEdit={edit}
                    disabled={query.pending}
                  />
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <ResizablePanelGroup direction="horizontal">
            <ResizablePanel id="studio-outliner" defaultSize={20} minSize={12}>
              <Outliner
                scene={scene}
                header={outlinerHeader}
                onAddWorld={addWorld}
                selected={selected}
                onSelect={choose}
                onEdit={edit}
                disabled={query.pending}
                isolated={isolated}
                onIsolate={setIsolated}
                hovered={hovered}
                onHover={setHovered}
                mode={mode}
                jobs={objectJobs}
                onOpenMaterials={openMaterials}
                onDressMode={toDressMode}
              />
            </ResizablePanel>
            <ResizableHandle withHandle aria-label="Resize outliner and viewport" />
            <ResizablePanel id="studio-viewport" defaultSize={55} minSize={25}>
              <div className="flex flex-col h-full overflow-y-auto" role="region" aria-label="Viewport and mode controls" tabIndex={0}>
                {centre}
                {panelArea}
              </div>
            </ResizablePanel>
            <ResizableHandle withHandle aria-label="Resize viewport and inspector" />
            <ResizablePanel id="studio-inspector" defaultSize={25} minSize={15}>
              <div className="flex h-full flex-col">
              {fieldDrafts(undefined, "max-h-[40%] shrink-0 overflow-y-auto border-b p-2")}
              <div className="min-h-0 flex-1">
              <Inspector
                scene={scene}
                generate={generate}
                object={selectedObject}
                selection={selection}
                mode={mode}
                onSelect={setSelected}
                onIsolate={canIsolate ? setIsolated : undefined}
                onEdit={edit}
                disabled={query.pending}
              />
              </div>
              </div>
            </ResizablePanel>
          </ResizablePanelGroup>
        )}
      </div>
      <div ref={dockBar} className="border-t">
        <div className="flex items-center gap-1 p-1 overflow-x-auto [&>button]:shrink-0">
          {["Console", "Outputs", "Materials", "Viewpoints", "Rehearsal", "Scene"].map((name) => (
            <Button
              size="sm"
              variant={dock === name && dockOpen ? "secondary" : "ghost"}
              key={name}
              onClick={() => {
                setDock(name);
                setDockOpen(true);
              }}
            >
              {name}
            </Button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() => setDockOpen((v) => !v)}
          >
            {dockOpen ? "Collapse" : "Expand"} dock{" "}
            <kbd className="ml-2">`</kbd>
          </Button>
        </div>
        {dockOpen && (
          <div ref={dockContents} role="region" aria-label={`${dock} dock contents`} tabIndex={0} className={`${dock === "Rehearsal" ? "max-h-[min(55dvh,36rem)]" : "max-h-[min(11rem,20dvh)]"} overflow-auto border-t focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring`}>
            {dock === "Console" ? (
              <StudioConsole rows={consoleRows} />
            ) : dock === "Viewpoints" ? (
              <ViewpointEditor
                sceneId={scene.id}
                camera={() => viewportBridge.orbit() ?? pose.current}
                onGoTo={setGoTo}
              />
            ) : dock === "Materials" ? (
              <MaterialPalette
                scene={scene}
                onEdit={edit}
                onSelect={setSelected}
                disabled={query.pending}
                onDressMode={toDressMode}
              />
            ) : dock === "Rehearsal" ? (
              <RehearsalDock scene={scene} visitCue={journeyCue?.sceneId === scene.id ? journeyCue : undefined} />
            ) : dock === "Outputs" ? (
              jobs.error ? (
                <p role="alert">{serverReason(jobs.error.message)}</p>
              ) : (
                <StudioOutputs rows={jobs.data ?? []} />
              )
            ) : (
              <pre className="text-[11px] p-3">
                {JSON.stringify(scene, null, 2)}
              </pre>
            )}
          </div>
        )}
      </div>
      </>}</>}
      <EditConflictBanner scene={scene} conflict={query.conflict} busy={query.pending || !!query.unsaved}
        onSave={() => void query.resolveConflict()} onKeep={query.dismissConflict} />
      <FinishCompare key={`finish-${scene.id}`} scene={scene} job={objectJobs.find((j) => j.id === comparing)} jobs={objectJobs} putIn={putIn}
        onPutIn={(jobId, before) => setPutIn((all) => ({ ...all, [jobId]: before }))} onClose={() => setComparing(null)} assetUrl={resolveAsset} />
      <DressAllSheet key={`dress-${scene.id}`} scene={scene} open={dressAll} onOpenChange={setDressAll} />
      {/* Keyed: a pending restore, a new link or a package belongs to one scene. */}
      <TakesPanel
        key={`takes-${scene.id}`}
        scene={scene}
        open={takesOpen}
        onOpenChange={(next) => {
          setTakesOpen(next);
          // Keep the dialog available from every mobile panel and Studio mode.
          if (!next) setRailTake(null);
        }}
        initialTakeId={railTake ?? linkedTake}
        onExport={(takeId) => {
          exportTakeNext(client, scene.id, takeId);
          openExport();
        }}
        onShowObject={(objectId) => { setTakesOpen(false); setRailTake(null); setFieldPanel(null); setIsolated(null); setExplode(0); setSelected([objectId]); setMobilePanel("Viewport"); }}
      />
      <ShareSheet
        key={`share-${scene.id}`}
        open={shareOpen}
        onOpenChange={open => { setShareOpen(open); if (!open) { setCommentObjectId(undefined); setShareFrom(undefined); } }}
        projectId={scene.projectId}
        sceneId={scene.id}
        live={scene}
        saving={query}
        startOn={shareFrom}
        onExport={(takeId) => {
          if (takeId) exportTakeNext(client, scene.id, takeId);
          openExport();
        }}
        showReview
        focusReview={linkedReview}
        commentObjectId={fieldMode ? commentObjectId : undefined}
        commentDraft={commentObjectId && fieldNotes[commentObjectId]}
      />
      <ExportDialog
        key={`export-${scene.id}`}
        scene={scene}
        open={exportOpen}
        onOpenChange={setExportOpen}
        onShare={(takeId) => {
          setShareFrom(takeId);
          openShare();
        }}
      />
      <Sheet
        open={!!buildSheetFor}
        onOpenChange={(open) => !open && setBuildSheetFor(null)}
      >
        <SheetContent side="right" className="w-full sm:max-w-4xl overflow-auto">
          <SheetHeader>
            <SheetTitle>Build sheet</SheetTitle>
          </SheetHeader>
          {buildSheetFor && (
            <BuildSheet
              sceneId={scene.id}
              objectId={buildSheetFor.objectId}
              pieces={buildSheetPieces}
              onSelectPiece={(objectId) => setBuildSheetFor({ objectId })}
              onSceneChanged={() =>
                void client.invalidateQueries({
                  queryKey: ["/api/scenes", scene.id],
                })
              }
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
    </DraftsContext.Provider>
  );
}

/** #156: after Back from Field, say what was kept; the workspace itself is as it was. */
function FieldReturnNotice({ scene, selected, view, measurement, drafts, onDismiss }: {
  scene: Scene; selected: string[]; view?: GuidedView; measurement: Measured | null; drafts: number; onDismiss: () => void;
}) {
  const object = selected.length === 1 ? scene.objects.find((o) => o.id === selected[0]) : undefined;
  const name = object ? (object.kind === "part" ? partParams(object).name : object.name) : undefined;
  const zoom = usePlanZoom(scene.id);
  const kept = [
    view && VIEW_NAMES[view],
    zoom !== 100 && (!view || view === "plan") ? `${view ? "" : "Plan "}zoom ${zoom}%` : undefined,
    name ? `${name} selected` : selected.length > 1 ? `${selected.length} objects selected` : undefined,
    measurement !== null ? `${measuredLength(measurement.metres)} measurement` : undefined,
    drafts ? `${drafts} draft ${drafts === 1 ? "note" : "notes"}` : undefined,
  ].filter(Boolean);
  return (
    <ReturnNotice testId="field-return-notice" onDismiss={onDismiss}>Back from Field{kept.length ? ` · ${kept.join(", ")} kept` : ""}</ReturnNotice>
  );
}
