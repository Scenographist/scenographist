import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type MutableRefObject,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { AudioLines, PenTool, Square } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { LengthInput } from "@/components/ui/length-input";
import { Input } from "@/components/ui/input";
import { CostLine } from "@/components/ui/cost-line";
import {
  WholeSceneParameters,
  useWholeSceneParameters,
} from "@/components/studio/whole-scene-parameters";
import { useDebouncedCallback } from "@/hooks/use-debounce";
import { uploadFailure } from "@/lib/upload-failure";
import { useShortcut } from "@/lib/shortcuts";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { lookUpCreation, useCreationCheck, useCreationSheetOpen, useFreeSceneRecovery } from "@/lib/free-scene-recovery";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { keptBriefSent, keptBriefUsed } from "@/lib/kept-brief";
import { proposedSceneName } from "@/lib/scene-name";
import { RecoveredCreationRow } from "./creation-notice";
import type { CreationFailure } from "./creation-panel";
import { FREE_SAMPLES, MAX_BRIEF_LENGTH, NO_BRIEF_TEXT, sceneCreationSchema, type SceneCreation } from "@shared/scene-creation";
import { HARBOUR_LIGHT_SIZE } from "@shared/harbour-light";
import {
  breakdownSummary,
  REFERENCE_IMAGE_TYPES, MAX_REFERENCE_IMAGE_BYTES, MAX_REFERENCE_TOTAL_BYTES,
  type Breakdown,
  type BreakdownRow,
} from "@shared/breakdown";
import { boundsSchema, disciplineSchema, type Discipline, type Scene } from "@shared/scene";
import type { DashboardScene, Project } from "@shared/schema";
import { beginFirstSteps } from "@/components/studio/first-steps-model";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { useDictation } from "@/hooks/use-dictation";
import { useAssistanceAvailability } from "@/hooks/use-assistance-availability";
import { deterministicBreakdown, THREE_ROOM_BRIEF } from "@shared/deterministic-breakdown";
import { shownAccount } from "@/lib/shown-account";
import { createFreeBreakdown, FreeDraftError, freeBreakdownRequestSchema, type FreeBreakdownRequest } from "@/lib/free-breakdown";
import { CreationPanel, InterruptedCreation, SAMPLE, type CreationStart, type DestinationState } from "./creation-panel";
import { MAX_SCENE_SIZE, MIN_SCENE_SIZE } from "@shared/brief-policy";
import { MIN_BRIEF_WORDS, briefReady, checkBrief, countWords, missingItems, type BriefCheck } from "./brief-check";
/** A sample brief for "Use sample": illustrative text only, not a saved scene. */
export const SAMPLE_BRIEF =
  "INT. ORBITAL OPERA HOUSE, NIGHT. A circular stage about 14 m across sits under a floating ring truss. Three stepped platforms rise upstage for a chorus of twelve, with a single spiral stair to the top step and two follow-spot towers at the edges.";
const breakdownTypes = ["set", "prop", "light", "people"] as const;
/** An error message, with a server "Brief is missing: …" shown as a list. */
function ErrorMessage({ message }: { message: string }) {
  const items = missingItems(message);
  if (!items) return <>{message}</>;
  return (
    <>
      Brief is missing:
      <ul className="list-disc pl-5 mt-1" aria-label="Missing from the brief">
        {items.map((item) => <li key={item}>{item}</li>)}
      </ul>
    </>
  );
}
/** GET /api/breakdowns/price: one model call, priced from the #9 table. */
export interface BreakdownPrice {
  state: "known";
  credits: number;
  usd: number;
  unit: string;
  minutes: number;
  model: string;
  readsImages: boolean;
  imagesNote: string | null;
}
/** The failed breakdown id an error response carries, if any. */
export function failedBreakdownId(message: string): string | null {
  const body = message.replace(/^\d{3}:\s*/, "");
  try {
    const parsed = JSON.parse(body) as { details?: { breakdownId?: unknown } };
    return typeof parsed.details?.breakdownId === "string" ? parsed.details.breakdownId : null;
  } catch {
    return null;
  }
}
/** The readable part of an API error ("502: {json}" → its error text). */
export const errorText = serverReason;
/** A breakdown's brief as the person wrote it: nothing where a placeholder stands in for none. */
const written = (brief: string) => brief === NO_BRIEF_TEXT ? "" : brief;
/** Answers that may pass later with the same request: signed out, too many requests. */
const waits = (status?: number) => status === 401 || status === 429;
/** The server answered no, and the same request would get the same answer. 408
 * and 425 say nothing certain about an earlier arrival, so they stay unknown. */
const refusedForGood = (status?: number) =>
  status !== undefined && status >= 400 && status < 500 && !waits(status) && status !== 408 && status !== 425;
/** The answer when the destination was deleted elsewhere, or is no longer the caller's. */
const projectGone = (reason: string) => reason === "Project not found";
/** Why a creation was refused, in plain words. */
function refusal(status: number | undefined, message: string): string {
  if (status === 401 && message.includes("another account")) return "This browser is now signed in to another account, so nothing was created there. Sign in to this account again, then retry. Your choices are kept.";
  if (status === 401) return "Your session has ended. Sign in again, then retry. Your choices are kept.";
  if (status === 429) return "Too many requests. Wait a minute, then retry. Your choices are kept.";
  if (status === 403) return "Scenographist does not allow this account to create the scene. Nothing was created. Your choices are kept.";
  if (status === 404) return "The project for this scene was not found; it may have been deleted. Nothing was created. Choose another destination.";
  if (status === 409) return "This did not match the request already sent. Nothing was created. Your choices are kept; create again.";
  return `${serverReason(message).replace(/[.\s]+$/, "")}. Nothing was created. Your choices are kept.`;
}
const SketchBoard = lazy(() => import("@/pages/draw"));
/** What is said goes after what is written: on the same line, unless the text ends one. */
export const spokenAfter = (written: string, said: string) =>
  !said ? written : !written || /\s$/.test(written) ? written + said : `${written} ${said}`;
/** The account that agreed to the speech note since this page loaded. Another account on the same page is told too. */
let speechNoteReadBy: string | null | undefined;

export interface NewSceneInput {
  projectId?: string;
  /**
   * A project to create for the scene when the user has none. It is created
   * only when the flow first sends something (the breakdown or an empty
   * scene), so a brief that fails its check or a closed sheet leaves nothing.
   */
  newProject?: { title: string; category: string };
  brief?: string;
  discipline?: Discipline;
  referenceKeys?: string[];
  fixedDimensions?: { width: number; depth: number; height: number };
  startBreakdown?: boolean;
  /** #362: the start the Scenes page chose (Try a sample or Start blank). */
  start?: CreationStart;
  /** Open on the brief with Voice ready, or with the sketch board up. */
  speak?: boolean;
  sketch?: boolean;
  /** #543: the refused request to continue. */
  refusedRequestId?: string;
}
/** Select value for the project that newProject describes, before it exists. */
export const NEW_PROJECT = "new";
export function openNewScene(input: NewSceneInput = {}) {
  window.dispatchEvent(
    new CustomEvent("scenographist:new-scene", { detail: input }),
  );
}
export function NewSceneSheet({ children }: { children?: ReactNode }) {
  const {user}=useAuth();
  const accountId=user?.id??null;
  const activeAccount=useRef(accountId);activeAccount.current=accountId;
  const previousAccount=useRef(accountId);
  const sequence = useRef(0);
  const beforeClose = useRef<(() => Promise<boolean>) | null>(null);
  const [input, setInput] = useState<{ value: NewSceneInput; id: number; accountId:string|null } | null>(null);
  useEffect(()=>{
    if(previousAccount.current!==accountId){
      previousAccount.current=accountId;
      sequence.current++;
      setInput(null);
    }
  },[accountId]);
  // Asked for again over a drawing that is not in the brief yet, the sheet stays as it
  // is: starting again would drop it. Commands, Help and keys all come through here.
  const drawn = useRef(false);
  const { toast } = useToast();
  useEffect(() => {
    const open = (e: Event) => {
      const value = (e as CustomEvent<NewSceneInput>).detail;
      if (drawn.current) {
        toast({ title: "Your sketch is still open", description: "Add it to the brief or discard it, then start something else." });
        return;
      }
      setInput({ value, id: ++sequence.current,accountId:activeAccount.current });
    };
    window.addEventListener("scenographist:new-scene", open);
    return () => window.removeEventListener("scenographist:new-scene", open);
  }, [toast]);
  return (
    <Sheet
      open={input !== null && input.accountId===accountId}
      onOpenChange={(open) => {
        if (!open) {
          const closingId = input?.id;
          void (beforeClose.current?.() ?? Promise.resolve(true)).then(saved => {
            if (saved) setInput(current => current?.id === closingId ? null : current);
          });
        }
      }}
    >
      <SheetContent
        className="w-full sm:max-w-5xl overflow-y-auto"
        data-new-scene
        // Opened to speak (#155): start on Speak. Here, not in an effect, so the
        // sheet has already noted where focus returns to when it closes.
        onOpenAutoFocus={(event) => {
          const speak = input?.value.speak ? (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-testid="button-brief-speak"]') : null;
          if (!speak) return;
          event.preventDefault();
          speak.focus();
        }}
      >
        <SheetHeader>
          <SheetTitle>New scene</SheetTitle>
          <SheetDescription>
            One sheet from Projects, Scenes and Studio. Start blank or try a
            sample, both free, or write a brief. Nothing is saved until you
            create or confirm.
          </SheetDescription>
        </SheetHeader>
        <RecoveredCreationRow onOpen={() => setInput(null)} />
        {input && input.accountId===accountId &&
          (children ?? (
            <BreakdownFlow key={input.id} initial={input.value}
              beforeClose={beforeClose} drawn={drawn}
              isCurrent={() => sequence.current === input.id && activeAccount.current===input.accountId}
              onClose={() => setInput(current => current?.id === input.id ? null : current)} />
          ))}
      </SheetContent>
    </Sheet>
  );
}
function BreakdownFlow({
  initial,
  onClose,
  isCurrent,
  beforeClose,
  drawn,
}: {
  initial: NewSceneInput;
  onClose: () => void;
  isCurrent: () => boolean;
  beforeClose: MutableRefObject<(() => Promise<boolean>) | null>;
  /** Whether the sketch board holds a drawing that is not in the brief. A ref: Escape right after a stroke must already see it. */
  drawn: MutableRefObject<boolean>;
}) {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const {pendingCreation,setPendingCreation,isCreationPending,clearCreation,isCreationOwner,settleCreation,recoveredCreation,refusedCreations,refuseCreation,openedCreation,beginAttempt,attemptsOf}=useFreeSceneRecovery();
  useCreationSheetOpen();
  // #543: a request found unconfirmed when the sheet opens is looked up once;
  // after that, Retry in this sheet is what settles it.
  const [checkStored, setCheckStored] = useState(!!pendingCreation);
  const creationCheck = useCreationCheck(checkStored);
  // The request whose choices each of this sheet's forms still holds.
  const held = useRef<{ create?: string; brief?: string }>({});
  const holds = (requestId?: string) => !!requestId && Object.values(held.current).includes(requestId);
  const [newProjectTitle, setNewProjectTitle] = useState(initial.newProject?.title ?? "My first project");
  const [newProjectCategory, setNewProjectCategory] = useState(initial.newProject?.category ?? "stage-design");
  const units = useDisplayUnits();
  const { user } = useAuth();
  const freeRequestKey = `free-breakdown-request:${user?.id ?? "unknown"}`;
  const [freeRequest, setFreeRequest] = useState<FreeBreakdownRequest | null>(() => {
    try { return freeBreakdownRequestSchema.parse(JSON.parse(sessionStorage.getItem(freeRequestKey) ?? "null")); }
    catch { return null; }
  });
  const [, navigate] = useLocation(),
    parameters = useWholeSceneParameters(initial.brief ?? "");
  const { message: brief, setMessage: setBrief } = parameters;
  const projectsQuery = useQuery<Project[]>({
    queryKey: ["/api/projects"],
  });
  const projects = projectsQuery.data ?? [];
  // #353: without a brief the sheet opens on the shared creation view (Start
  // blank / Try a sample). A supplied brief, or an unacknowledged free draft,
  // keeps the Brief → Breakdown → Confirm flow.
  const [mode, setMode] = useState<"create" | "brief">(() =>
    initial.brief !== undefined || initial.startBreakdown || freeRequest ? "brief" : "create");
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [creationStart, setCreationStart] = useState<CreationStart>(initial.start ?? "blank");
  // Null until the person names the scene: until then the sheet proposes a
  // name the destination does not already hold.
  const [typedName, setTypedName] = useState<string | null>(null);
  // The brief that came with a refused request's choices (#362).
  const [choicesBrief, setChoicesBrief] = useState<string>();
  // The brief kept on this device that this sheet was opened with; it follows
  // an edit made here once that text is sent (#514).
  const keptText = useRef(initial.brief);
  const sendBrief = (text: string) => {
    keptBriefSent(user?.id, keptText.current, text);
    if (keptText.current !== undefined && text.trim()) keptText.current = text;
  };
  // What this sheet's own attempts of one request came to. It is read only
  // while that request is the stored one, so whatever settles the request,
  // here or behind the sheet, also ends what was said about it (#543).
  const [attempted, setAttempted] = useState<{ requestId: string; failures: number; failure: CreationFailure; error: string } | null>(null);
  const attempt = attempted && attempted.requestId === pendingCreation?.requestId ? attempted : null;
  // Set once a creation may have added or lost a project: the destination then
  // waits for the fresh list, so a second project is never proposed by mistake.
  const [projectsMoved, setProjectsMoved] = useState(false);
  const [projectId, setProjectId] = useState(
      initial.projectId ?? NEW_PROJECT,
    ),
    destinationTouched = useRef(!!initial.projectId || !!initial.newProject),
    // Opened on Speak or Sketch without a project: the default destination applies on the brief too.
    untargeted = useRef((!!initial.speak || !!initial.sketch) && !initial.projectId && !initial.newProject),
    // The project that default chose, which must not pull its saved brief run over an empty brief.
    defaulted = useRef<string | null>(null),
    // The destination came back with a refused request, so its saved brief run
    // must not take the place of the choices beside the refusal (#543).
    // The stored request this sheet speaks for. An earlier refusal is one only
    // when the person continues it: any other opening keeps the project and
    // start it was opened with, and the refused choices stay on the page.
    shownRequest = useRef(initial.refusedRequestId),
    destinationRestored = useRef(!!shownRequest.current),
    // Bumped on every explicit destination pick, so choosing the project that
    // is already the default still restores its saved brief run.
    [destinationPicks, setDestinationPicks] = useState(0),
    [discipline, setDiscipline] = useState<Discipline>(
      initial.discipline ?? "stage",
    ),
    [references, setReferences] = useState(initial.referenceKeys ?? []),
    [fixed, setFixed] = useState(!!initial.fixedDimensions),
    [dimensions, setDimensions] = useState(initial.fixedDimensions ?? {
      width: 24,
      depth: 18,
      height: 12,
    });
  // The sizes as typed: null while a field does not hold a length in bounds.
  // Every route that uses them reads this, so a value still being typed (no
  // blur yet) is neither ignored nor replaced by the last valid one (#836).
  const [typed, setTyped] = useState<Partial<Record<"width" | "depth" | "height", number | null>>>({});
  const sized = { ...dimensions, ...typed };
  const invalidSizes = fixed ? (["width", "depth", "height"] as const).filter((axis) => sized[axis] === null) : [];
  const sizeRefusal = invalidSizes.length
    ? `Correct the scene ${invalidSizes.join(", ")} first: each must be from ${formatLength(MIN_SCENE_SIZE, units)} to ${formatLength(MAX_SCENE_SIZE, units)}.` : "";
  const fixedSize = sized as { width: number; depth: number; height: number };
  const dimensionFields = (
    <div className="grid grid-cols-3 gap-3">
      {(["width", "depth", "height"] as const).map((axis) => (
        <label key={axis}>
          {axis} ({units === "imperial" ? "ft & in" : "m"})
          <LengthInput aria-label={`Scene ${axis}`} min={MIN_SCENE_SIZE} max={MAX_SCENE_SIZE} value={dimensions[axis]}
            onDraft={(v) => setTyped((now) => ({ ...now, [axis]: v }))}
            onCommit={(v) => { setDimensions((now) => ({ ...now, [axis]: v })); setTyped((now) => ({ ...now, [axis]: v })); }} />
        </label>
      ))}
    </div>
  );
  const [step, setStep] = useState(initial.startBreakdown ? 1 : 0),
    [breakdown, setBreakdown] = useState<Breakdown | null>(null),
    [busy, setBusy] = useState(false),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    [hover, setHover] = useState<number | null>(null),
    [uploading, setUploading] = useState(false),
    [closeRefused, setCloseRefused] = useState(false),
    [precheck, setPrecheck] = useState<BriefCheck[] | null>(null);
  const briefHelpId = useId();
  const latest = useRef(breakdown);
  latest.current = breakdown;
  const {query:assistance,available:assistanceAvailable,reason:assistanceReason}=useAssistanceAvailability();
  const priceQuery = useQuery<BreakdownPrice>({
    queryKey: [`/api/breakdowns/price?references=${references.length}`],
    staleTime: 0,
  });
  const price = priceQuery.data;
  const priceReady = !!price && !priceQuery.isError && !priceQuery.isFetching;
  const dirty = useRef(false),
    savingPromise = useRef<Promise<boolean> | null>(null),
    started = useRef(false);
  useEffect(() => { if (pendingCreation) started.current = true; }, [pendingCreation]);
  const creating = useRef<Promise<string> | null>(null);
  /** The real project id, creating the described new project once if chosen. */
  const ensureProject = useCallback(async (): Promise<string> => {
    if (projectId !== NEW_PROJECT) return projectId;
    creating.current ??= apiRequest("POST", "/api/projects", {
      title: newProjectTitle.trim(),
      category: newProjectCategory,
      chatType: "concept",
    }, shownAccount(user?.id))
      .then((r) => r.json())
      .then((p: Project) => p.id);
    try {
      const id = await creating.current;
      if (mounted.current) setProjectId(id);
      void queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      return id;
    } catch (e) {
      creating.current = null;
      throw e;
    }
  }, [projectId, newProjectCategory, newProjectTitle]);
  // #353: with several projects the most recent one is the selected
  // destination until the user changes it; a zero-project account gets a new
  // project proposed together with the scene.
  // Speak and Sketch open on the brief with no destination of their own (they
  // were pages, not a project's actions), so they get the same default.
  useEffect(() => {
    if (destinationTouched.current || (mode !== "create" && !untargeted.current)) return;
    const list = projectsQuery.data;
    if (list?.length && (projectId === NEW_PROJECT || !list.some(p => p.id === projectId))) {
      if (mode !== "create") defaulted.current = list[0].id;
      setProjectId(list[0].id);
    }
  }, [mode, projectsQuery.data, projectId]);
  // A confirmed-empty account always creates the project with the scene.
  const destinationId = mode === "create" && projectsQuery.data?.length === 0 ? NEW_PROJECT : projectId;
  const storageKey = `breakdown-draft:${projectId}`;
  const scenesQuery = useQuery<DashboardScene[]>({ queryKey: ["/api/dashboard/scenes"], enabled: mode === "create", staleTime: 0 });
  // The proposed name waits for the names in use, so it is not one of them and
  // does not change under the person. A typed name never waits.
  const readingNames = typedName === null && scenesQuery.isFetching && projectsQuery.data?.length !== 0;
  const sceneName = typedName ?? (readingNames ? "" : proposedSceneName(
    (scenesQuery.data ?? []).filter(scene => scene.projectId === destinationId).map(scene => scene.title),
    creationStart === "blank" ? undefined : FREE_SAMPLES[creationStart].label,
  ));
  const nameNote = readingNames
    ? "Reading the names in use… Create waits for a name; type one to go on."
    : typedName === null && scenesQuery.isError && !scenesQuery.data && destinationId !== NEW_PROJECT
      ? "The names in use could not be read, so this one may already be taken."
      : undefined;
  /** The chosen project is gone (#514): say so and ask again, instead of offering it a second time. */
  const chooseAgain = () => {
    setError(refusal(404, ""));
    setProjectId("");
    setStep(0);
    refreshProjects();
  };
  // A create that lands after the sheet was closed or moved on is still a
  // quoted run of its project: record it so choosing that project restores it
  // instead of charging a second call (#6). A stale flow never replaces a run
  // a newer flow already recorded for the same project.
  const remember = useCallback((key: string, breakdownId: string) => {
    if (isCurrent() || !sessionStorage.getItem(key)) sessionStorage.setItem(key, breakdownId);
  }, [isCurrent]);
  const saveNow = useCallback(async (): Promise<boolean> => {
    if (savingPromise.current) {
      if (!(await savingPromise.current)) return false;
    }
    const current = latest.current;
    if (!dirty.current || !current) return true;
    dirty.current = false;
    setSaving(true);
    const task = (async () => {
      try {
        const rows = current.rows.map(({ source, assumed, ...row }) => row);
        const result = await apiRequest(
          "PATCH",
          `/api/breakdowns/${current.id}`,
          // #6: the stamp of the draft as this sheet last saw it from the
          // Worker; another tab's later edit is refused, not overwritten.
          { rows, header: current.header, expectedUpdatedAt: current.updatedAt },
        );
        const saved = (await result.json()) as Breakdown;
        if (!dirty.current) {
          latest.current = saved;
          setBreakdown(saved);
        } else if (latest.current?.id === saved.id) {
          // Edits typed while this save was in flight stay local, but they now
          // build on this save: the next save or confirm must name its stamp,
          // or the Worker refuses the sheet's own edit as draft_changed (#338).
          const next = { ...latest.current, updatedAt: saved.updatedAt };
          latest.current = next;
          setBreakdown(next);
        }
        setError("");
        return true;
      } catch (e) {
        dirty.current = true;
        setError(e instanceof Error ? errorText(e.message) : "Could not save edits");
        return false;
      } finally {
        setSaving(false);
        savingPromise.current = null;
      }
    })();
    savingPromise.current = task;
    return task;
  }, []);
  useEffect(() => {
    const close = async () => {
      const saved = await saveNow();
      setCloseRefused(!saved);
      return saved;
    };
    beforeClose.current = close;
    return () => { if (beforeClose.current === close) beforeClose.current = null; };
  }, [beforeClose, saveNow]);
  const debounceSave = useDebouncedCallback(
    useCallback(() => {
      void saveNow();
    }, [saveNow]),
    450,
  );
  function change(next: Breakdown) {
    latest.current = next;
    setBreakdown(next);
    dirty.current = true;
    debounceSave();
  }
  const start = useCallback(async () => {
    // Checked locally before any priced call: nothing is sent or charged.
    if (!briefReady(brief)) {
      setPrecheck(checkBrief(brief));
      setStep(0);
      return;
    }
    setPrecheck(null);
    if (sizeRefusal) { setError(sizeRefusal); setStep(0); return; }
    if (!assistanceAvailable) {setError(assistanceReason);setStep(0);return;}
    if (!priceReady) {
      setError("Breakdown price unavailable. Retry the price before starting.");
      return;
    }
    if (!projectId) {
      setError(projectId === NEW_PROJECT ? "Enter a project name" : "Choose a project for the scene");
      return;
    }
    setBusy(true);
    setError("");
    setStep(1);
    let id: string;
    try {
      id = await ensureProject();
    } catch (e) {
      setError(e instanceof Error ? serverReason(e.message) : "Could not create the project");
      setStep(0);
      setBusy(false);
      return;
    }
    sendBrief(brief);
    try {
      const res = await apiRequest("POST", "/api/breakdowns", {
        projectId: id,
        brief,
        discipline,
        referenceKeys: references,
        ...(fixed ? { fixedDimensions: fixedSize } : {}),
      }, shownAccount(user?.id));
      const b = (await res.json()) as Breakdown;
      setBreakdown(b);
      remember(`breakdown-draft:${id}`, b.id);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Breakdown failed";
      if (projectGone(errorText(message))) { chooseAgain(); return; }
      setError(errorText(message));
      // The run is stored as failed; load it so the failed state can retry it.
      const failedId = failedBreakdownId(message);
      if (failedId) remember(`breakdown-draft:${id}`, failedId);
      if (failedId && isCurrent()) {
        await apiRequest("GET", `/api/breakdowns/${failedId}`)
          .then((r) => r.json())
          .then((b: Breakdown) => setBreakdown(b))
          .catch(() => undefined);
      }
    } finally {
      setBusy(false);
    }
  }, [projectId, ensureProject, brief, discipline, references, fixed, fixedSize.width, fixedSize.depth, fixedSize.height, sizeRefusal, priceReady, isCurrent, remember, assistanceAvailable, assistanceReason]);
  const retry = useCallback(async () => {
    if (!latest.current || !priceReady || !assistanceAvailable) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiRequest("POST", `/api/breakdowns/${latest.current.id}/retry`, {});
      setBreakdown((await res.json()) as Breakdown);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Breakdown failed";
      setError(errorText(message));
      await apiRequest("GET", `/api/breakdowns/${latest.current.id}`)
        .then((r) => r.json())
        .then((b: Breakdown) => setBreakdown(b))
        .catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }, [priceReady, assistanceAvailable]);
  const startFree = async (method: "manual" | "deterministic") => {
    if (busy) return;
    // The user has chosen free authoring. A late availability/quote reply
    // must never revive the earlier assisted-entry intent over this draft.
    started.current = true;
    setError(""); setBusy(true);
    try {
      let request = freeRequest;
      if (!request) {
        if (!projectId) throw new Error("Choose a project for the draft");
        if (sizeRefusal) throw new Error(sizeRefusal);
        if (method === "deterministic") deterministicBreakdown(brief); // Refuse missing scale before a project write.
        const id = await ensureProject();
        const input = { projectId: id, requestId: crypto.randomUUID(), brief: brief.trim() ? brief : "Manual scene elements", discipline,
          ...(fixed ? {fixedDimensions: fixedSize} : {}) };
        request = method === "deterministic" ? { method, input } : {method, input:{...input,rows:[{
          element:"New element",type:"set",quantity:1,size:{width:1,depth:1,height:1},material:"",sourcePhrase:null,
        }]}};
        sessionStorage.setItem(freeRequestKey,JSON.stringify(request));
        setFreeRequest(request);
      }
      if (request.input.brief === brief) sendBrief(brief);
      else keptText.current = undefined; // An earlier draft, not this text.
      const draft = await createFreeBreakdown(request, undefined, user?.id);
      sessionStorage.removeItem(freeRequestKey); setFreeRequest(null);
      remember(`breakdown-draft:${draft.projectId}`,draft.id);
      if (!mounted.current || !isCurrent()) return;
      if (draft.status === "confirmed" && draft.sceneId) { navigate(`/studio/${draft.sceneId}`); onClose(); return; }
      setBrief(written(draft.brief)); setDiscipline(draft.discipline);
      setBreakdown(draft); setStep(1); setProjectId(draft.projectId);
    } catch (error) {
      if (error instanceof FreeDraftError && !error.uncertain) { sessionStorage.removeItem(freeRequestKey); setFreeRequest(null); }
      if (mounted.current && isCurrent()) {
        if (error instanceof Error && projectGone(serverReason(error.message))) chooseAgain();
        else setError(error instanceof Error ? serverReason(error.message) : "Could not start a free draft");
      }
    } finally { if (mounted.current) setBusy(false); }
  };
  useEffect(() => {
    if (!initial.startBreakdown || started.current || freeRequest) return;
    // A short supplied brief fails the precheck at once, without a quote.
    if (briefReady(brief) && (assistance.isError || (assistance.isSuccess && !assistanceAvailable))) {
      started.current = true; setStep(0); return;
    }
    if ((priceReady && assistanceAvailable) || !briefReady(brief)) {
      started.current = true;
      void start();
    }
  }, [initial.startBreakdown, start, priceReady, brief, freeRequest, assistance.isError, assistance.isSuccess, assistanceAvailable]);
  useEffect(() => {
    if (initial.startBreakdown || !projectId || projectId === NEW_PROJECT) return;
    // The creation view's own default destination never pulls the user into a
    // brief run; an entry's project or the user's choice does.
    if (modeRef.current === "create" && (!destinationTouched.current || destinationRestored.current)) return;
    if (defaulted.current === projectId) return;
    const id = sessionStorage.getItem(storageKey);
    if (!id) return;
    let active = true;
    apiRequest("GET", `/api/breakdowns/${id}`)
      .then((r) => r.json())
      .then((b: Breakdown) => {
        if (active && b.status !== "confirmed") {
          // Reopening a pending brief run restores its step (#6, #353),
          // even from the creation view: it is never charged twice.
          setTyped({}); // the fields open again with the accepted sizes
          setMode("brief");
          setBreakdown(b);
          setBrief(written(b.brief));
          keptText.current = undefined;
          setDiscipline(b.discipline);
          setReferences(b.referenceKeys);
          setStep(1);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectId, storageKey, initial.startBreakdown, destinationPicks]);
  useEffect(() => {
    if (breakdown?.status !== "working") return;
    const timer = setInterval(() => {
      apiRequest("GET", `/api/breakdowns/${breakdown.id}`)
        .then((r) => r.json())
        .then(setBreakdown)
        .catch((e) => setError(serverReason(e.message)));
    }, 1200);
    return () => clearInterval(timer);
  }, [breakdown?.id, breakdown?.status]);
  const confirm = useCallback(async () => {
    if (!latest.current || busy) return;
    if (!(await saveNow())) return;
    if (dirty.current && !(await saveNow())) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiRequest(
        "POST",
        `/api/breakdowns/${latest.current.id}/confirm`,
        // #6: confirm only the rows the designer reviewed (#338 answers 409
        // draft_changed if another tab edited them since).
        { expectedUpdatedAt: latest.current.updatedAt },
      );
      const scene = (await res.json()) as Scene;
      keptBriefUsed(user?.id, latest.current?.brief, latest.current?.referenceKeys);
      if (!mounted.current || !isCurrent()) return;
      sessionStorage.removeItem(storageKey);
      beginFirstSteps(user?.id, scene.id);
      navigate(`/studio/${scene.id}`);
      onClose();
    } catch (e) {
      // The server's own sentence, e.g. the 409 for a blockout whose scene was
      // deleted ("… It is not rebuilt; start a new breakdown from the brief."),
      // not the raw "409: {json}" body.
      setError(e instanceof Error ? errorText(e.message) : "Confirmation refused");
      refusedConfirm.current = true;
    } finally {
      setBusy(false);
    }
  }, [busy, saveNow, storageKey, navigate, onClose, isCurrent, user?.id]);
  // Disabling Draft blockout while it saved dropped focus to the page; after a
  // refusal, put it back on the control the designer used, beside the alert.
  const confirmButton = useRef<HTMLButtonElement>(null), refusedConfirm = useRef(false);
  useEffect(() => {
    if (busy || !refusedConfirm.current) return;
    refusedConfirm.current = false;
    const at = document.activeElement;
    if (!at || at === document.body) confirmButton.current?.focus();
  }, [busy]);
  useShortcut({
    id: "breakdown-confirm",
    label: "Draft blockout",
    key: "mod+enter",
    run: confirm,
    enabled: () => step === 2 && !busy && breakdown?.status === "draft",
  });
  // One guard for click, Enter and a rapid double submit: one request at a time.
  const sending = useRef(false);
  const refreshProjects = () => {
    setProjectsMoved(true);
    void queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
  };
  /** Put a refused request's choices back in the form when no form here has them. */
  const restoreChoices = (request: SceneCreation, projectExists: boolean) => {
    if (!holds(request.requestId)) {
      held.current.create = request.requestId;
      // Also when the sheet was opened for a brief: that form cannot show them.
      // Its brief stays behind "Write a brief instead".
      setMode("create");
      setStep(breakdown ? step : 0);
      destinationRestored.current = true;
      // The form offers one sample: an earlier one starts from it instead, under its name and at a size it fits.
      const replaced = !!request.sample && request.sample !== SAMPLE;
      setTypedName(replaced && request.title === FREE_SAMPLES[request.sample!].label ? FREE_SAMPLES[SAMPLE].label : request.title);
      setChoicesBrief(request.brief);
      if (request.brief && !brief.trim()) setBrief(request.brief);
      setDiscipline(request.discipline);
      setCreationStart(request.sample ? SAMPLE : "blank");
      setFixed(true);
      const { bounds } = request;
      setDimensions(replaced ? {
        width: Math.max(bounds.width, HARBOUR_LIGHT_SIZE.width), depth: Math.max(bounds.depth, HARBOUR_LIGHT_SIZE.depth), height: Math.max(bounds.height, HARBOUR_LIGHT_SIZE.height),
      } : bounds);
      destinationTouched.current = true;
      setProjectId(request.project.kind === "new" ? NEW_PROJECT : request.project.id);
      if (request.project.kind === "new") { setNewProjectTitle(request.project.title); setNewProjectCategory(request.project.category); }
    }
    // Its new project was saved with it: the list offers that one, not a second.
    if (projectExists && request.project.kind === "new") destinationTouched.current = false;
  };
  // The request this sheet shows can also be settled from outside it.
  useEffect(() => {
    if (pendingCreation) { shownRequest.current = pendingCreation.requestId; return; }
    const shown = shownRequest.current;
    if (!shown) return;
    const refused = refusedCreations.find(({ request }) => request.requestId === shown);
    if (refused) {
      restoreChoices(refused.request, false);
      setError(refused.reason);
    } else if (recoveredCreation?.requestId === shown) setProjectsMoved(true);
    shownRequest.current = undefined;
  }, [pendingCreation, refusedCreations, recoveredCreation]);
  /**
   * The one free creation operation (#353): Projects, Scenes, Studio and the
   * Brief footer all send POST /api/scenes/create. The request is stored
   * before it is sent, so a lost acknowledgement retries the same request id
   * (no duplicate) and Cancel before sending writes nothing.
   */
  const empty = async (start: CreationStart = "blank") => {
    if (sending.current) return;
    // The whole brief stays with the scene (#362), so one that is too long is refused, never cut.
    const text = mode === "brief" ? brief : choicesBrief;
    if (!pendingCreation && (text?.length ?? 0) > MAX_BRIEF_LENGTH) {
      setError(`This brief has ${text!.length} characters and a scene keeps at most ${MAX_BRIEF_LENGTH}. Shorten it, then create again. Nothing was created.`);
      return;
    }
    if (!pendingCreation && (!destinationId || (destinationId === NEW_PROJECT && !newProjectTitle.trim()))) {
      setError(destinationId === NEW_PROJECT ? "Enter a project name" : "Choose a project for the scene");
      return;
    }
    if (!pendingCreation && sizeRefusal) { setError(sizeRefusal); return; }
    sending.current = true;
    setBusy(true);
    setError("");
    setCheckStored(false);
    let sent: string | null = null;
    let ended: ReturnType<typeof beginAttempt> | undefined;
    try {
      const spatial = projects.find(project => project.id === destinationId)?.spatialConstraints;
      const venue = boundsSchema.safeParse({width:spatial?.width,depth:spatial?.depth,height:spatial?.height});
      const title = mode === "create" ? sceneName.trim() : brief.trim().slice(0, 80);
      const request = pendingCreation ?? sceneCreationSchema.parse({
        requestId: crypto.randomUUID(),
        project: destinationId === NEW_PROJECT
          ? { kind: "new", title: newProjectTitle.trim(), category: newProjectCategory }
          : { kind: "existing", id: destinationId },
        title: title || "Untitled scene",
        discipline,
        bounds: fixed ? fixedSize : venue.success ? venue.data : { width: 24, depth: 18, height: 12 },
        ...(start !== "blank" ? { sample: start } : {}),
        ...(text?.trim() ? { brief: text } : {}),
      });
      // Persist before dispatch. Closing the sheet or losing its acknowledgement
      // must retry the same operation, including its original inputs.
      if (!pendingCreation) {
        if (mode === "brief") sendBrief(brief);
        setPendingCreation(request, held.current[mode]);
        held.current[mode] = request.requestId;
      }
      sent = request.requestId;
      ended = beginAttempt(sent, !!pendingCreation);
      let res: Response;
      try {
        res = await apiRequest("POST", "/api/scenes/create", request, shownAccount(user?.id));
      } catch (e) {
        // A refusal the server answered for certain never committed: drop the
        // stored request and keep the choices in the form, instead of offering
        // a retry that cannot pass. An earlier attempt may still have
        // committed, and a 409 means this request is on record: ask first.
        const status = errorStatus(e);
        ended(refusedForGood(status) || waits(status));
        if (refusedForGood(status)) {
          const others = attemptsOf(sent);
          const outcome = others.sending || others.lost || status === 409
            ? await lookUpCreation(request.requestId, user?.id).catch(() => null)
            : { state: "none" as const };
          if (outcome?.state === "saved") {
            settleCreation(outcome, request);
            if (isCreationOwner() && mounted.current) refreshProjects();
            return;
          }
          // Not found while another attempt is on its way: that one may still save it.
          if (outcome && !(outcome.state === "none" && attemptsOf(sent).sending)) {
            const here = isCreationOwner() && mounted.current;
            if (here && !isCreationPending(sent)) throw e;
            // Kept for the page as well: this sheet can be closed at any time.
            if (outcome.state === "none") refuseCreation(request, refusal(status, (e as Error).message));
            else if (!here) settleCreation(outcome, request);
            if (!here) return;
            clearCreation(request.requestId);
            restoreChoices(request, outcome.state === "deleted");
            if (status === 404 || status === 409) refreshProjects();
            if (status === 404 && held.current.brief === request.requestId) setProjectId("");
            setError(outcome.state === "deleted"
              ? "This scene was saved earlier and has been deleted since. Your choices are kept in this form; create again to start a new scene."
              : refusal(status, (e as Error).message));
            return;
          }
        }
        throw e;
      }
      const scene = (await res.json()) as Scene;
      ended(true);
      keptBriefUsed(user?.id, request.brief);
      if (!isCreationOwner()) clearCreation(request.requestId);
      else if (mounted.current && isCurrent()) openedCreation(request.requestId);
      // The sheet was closed before the reply: the page behind it says so.
      else settleCreation({ state: "saved", scene: { id: scene.id, projectId: scene.projectId, title: scene.title ?? request.title } }, request);
      if (!isCreationOwner()) return;
      void queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      void queryClient.invalidateQueries({ queryKey: [`/api/projects/${scene.projectId}/scenes`] });
      if (!mounted.current || !isCurrent()) return;
      beginFirstSteps(user?.id, scene.id);
      navigate(`/studio/${scene.id}`);
      onClose();
    } catch (e) {
      ended?.(false);
      if (!mounted.current) return;
      if (!sent) {
        setError("These choices could not be sent. Check the names and the scene size, then create again. Nothing was created.");
        return;
      }
      // An earlier attempt's reply arrived meanwhile: the scene is saved, and
      // this answer changes nothing.
      if (!isCreationPending(sent)) {
        refreshProjects();
        return;
      }
      const failures = attempt?.failures ?? 0;
      const reason = e instanceof Error ? serverReason(e.message) : "Could not create scene";
      const status = errorStatus(e);
      if (waits(status)) {
        // Turned away before the request was read. It can pass later as it is,
        // so this does not use up Retry once.
        const others = attemptsOf(sent);
        setAttempted({ requestId: sent, failures, failure: { at: new Date(), lost: others.sending || others.lost, status }, error: refusal(status, (e as Error).message) });
        return;
      }
      // No reply, or a 5xx (a gateway can answer after the Worker committed):
      // the scene may exist.
      setAttempted({ requestId: sent, failures: failures + 1, failure: { at: new Date(), lost: true }, error: refusedForGood(status)
        ? `This request was refused: ${reason.replace(/[.\s]+$/, "")}. Whether an earlier attempt was saved is still not known.`
        : `Creation was not acknowledged. Retry the same request to recover its scene. ${reason}` });
    } finally {
      sending.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  // Speaking adds to what is written; a refusal leaves the field to type in.
  const spokenOnto = useRef("");
  const briefField = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation(
    (said) => { setBrief(spokenAfter(spokenOnto.current, said)); setPrecheck(null); },
    () => briefField.current?.focus(),
  );
  const [speechNote, setSpeechNote] = useState(false);
  const startListening = useRef<HTMLButtonElement>(null);
  const speechReader = user?.id ?? null;
  const speak = () => {
    // The first press in a visit says where speech goes; only Start listening goes on from there.
    if (speechNoteReadBy !== speechReader) return setSpeechNote(true);
    if (!dictation.recording) spokenOnto.current = brief;
    dictation.toggle();
  };
  const speechStatus = dictation.problem ?? (dictation.recording ? "Listening… your words are added to the brief. Typing or Stop ends it."
    : dictation.stopped ? "Stopped. Your words are in the brief to edit." : "");
  // A change made by hand ends the recording first, so what is heard next cannot take its place.
  const writeBrief = (text: string) => { dictation.stop(); setBrief(text); setPrecheck(null); };
  const [sketching, setSketching] = useState(!!initial.sketch);
  // The board keeps its drawing nowhere else, so leaving one that holds a drawing asks first.
  const [discarding, setDiscarding] = useState(false);
  const setDrawn = useCallback((now: boolean) => { drawn.current = now; }, [drawn]);
  // Counts the boards that were left, so a sketch still being added when it is discarded stays out of the brief.
  const boardsLeft = useRef(0);
  const closeBoard = () => { boardsLeft.current += 1; drawn.current = false; setDiscarding(false); setSketching(false); };
  const leaveBoard = () => (drawn.current ? setDiscarding(true) : closeBoard());
  const addSketch = async (file: File) => {
    const board = boardsLeft.current, wanted = () => mounted.current && boardsLeft.current === board;
    if (await upload([file], wanted) && wanted()) closeBoard();
  };
  // The first reply of a creation this sheet just sent is still due: the brief stays on screen meanwhile.
  const firstReplyDue = busy && !attempt && holds(pendingCreation?.requestId);
  // A recording ends whenever its Stop button is not on screen: another step or
  // view, a creation that lost its reply, or the sketch board over the brief.
  const speakShown = mode === "brief" && step === 0 && !sketching && !(pendingCreation && !firstReplyDue);
  useEffect(() => { if (!speakShown) { dictation.stop(); setSpeechNote(false); } }, [speakShown]);
  const upload = async (files: File[], wanted = () => true) => {
    if (files.length + references.length > 6) {
      setError("Choose up to six reference images");
      return false;
    }
    setUploading(true);
    setError("");
    try {
      if (files.reduce((total, file) => total + file.size, 0) > MAX_REFERENCE_TOTAL_BYTES)
        throw new Error("Reference images must total at most 15 MB");
      for (const file of files) {
        if (!(REFERENCE_IMAGE_TYPES as readonly string[]).includes(file.type))
          throw new Error("Use PNG, JPEG or WebP images");
        if (!file.size || file.size > MAX_REFERENCE_IMAGE_BYTES)
          throw new Error("Each reference image must be non-empty and at most 5 MB");
      }
      for (const file of files) {
        const res = await fetch("/api/assets", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": file.type, ...shownAccount(user?.id) },
          body: file,
        });
        if (!res.ok) throw await uploadFailure(res);
        const receipt = await res.json();
        if (typeof receipt?.key !== "string" || !receipt.key.trim())
          throw new Error("Upload failed: missing asset receipt");
        // Keep each acknowledged upload if a later file is interrupted, so
        // retrying that file does not discard or upload its siblings again.
        if (wanted()) setReferences((values) => [...values, receipt.key]);
      }
      return true;
    } catch (e) {
      if (wanted()) setError(e instanceof Error ? serverReason(e.message) : "Upload failed");
      return false;
    } finally {
      setUploading(false);
    }
  };
  const active = hover === null ? null : breakdown?.rows[hover]?.source;
  // Every attributed phrase, numbered like its row; the active row wins overlaps.
  const sourceMarks = (() => {
    const all = (breakdown?.rows ?? [])
      .map((row, i) => ({ index: i, source: row.source }))
      .filter((m): m is { index: number; source: NonNullable<BreakdownRow["source"]> } => !!m.source && m.source.end <= brief.length);
    const ordered = [...all.filter((m) => m.index === hover), ...all.filter((m) => m.index !== hover)];
    const kept: typeof all = [];
    for (const m of ordered)
      if (!kept.some((k) => m.source.start < k.source.end && k.source.start < m.source.end)) kept.push(m);
    return kept.sort((a, b) => a.source.start - b.source.start);
  })();
  let summary;
  try {
    summary = breakdown
      ? breakdownSummary(breakdown.rows, breakdown.fixedDimensions)
      : null;
  } catch {
    summary = null;
  }
  const addRow = () => {
    if (!breakdown) return;
    change({
      ...breakdown,
      rows: [
        ...breakdown.rows,
        { element: "New element", type: "set", quantity: 1, size: { width: 1, depth: 1, height: 1 }, material: "", sourcePhrase: null, source: null, assumed: true },
      ],
    });
  };
  const deleteRow = (index: number) => {
    if (!breakdown || breakdown.rows.length <= 1) return;
    setHover(null);
    change({ ...breakdown, rows: breakdown.rows.filter((_, i) => i !== index) });
  };
  const typeCounts = breakdown
    ? breakdownTypes
        .map((t) => [t, breakdown.rows.filter((r) => r.type === t).reduce((n, r) => n + (Number.isFinite(r.quantity) ? r.quantity : 0), 0)] as const)
        .filter(([, n]) => n > 0)
    : [];
  const editRow = (index: number, patch: Partial<BreakdownRow>) => {
    if (!breakdown) return;
    change({
      ...breakdown,
      rows: breakdown.rows.map((row, i) =>
        i === index ? { ...row, ...patch } : row,
      ),
    });
  };
  /** Leave the unconfirmed request behind. If it did save a scene, name it; if
   * the server cannot say, name what is still unknown. */
  const startOver = async () => {
    if (!pendingCreation || sending.current) return;
    sending.current = true;
    setBusy(true);
    const outcome = await lookUpCreation(pendingCreation.requestId, user?.id).catch(() => null);
    sending.current = false;
    // Its own reply can have settled it meanwhile.
    if (isCreationPending(pendingCreation.requestId)) {
      if (outcome?.state === "saved") settleCreation(outcome, pendingCreation);
      // An attempt still on its way may yet save it.
      else if (!outcome || attemptsOf(pendingCreation.requestId).sending) settleCreation({ state: "unknown" }, pendingCreation);
      else clearCreation(pendingCreation.requestId);
    }
    if (!mounted.current) return;
    // What the form makes next is another scene, not this one again.
    if (held.current.create === pendingCreation.requestId) delete held.current.create;
    if (held.current.brief === pendingCreation.requestId) delete held.current.brief;
    setBusy(false); setError("");
    refreshProjects();
  };
  // While the form's own first request is on its way the form stays, busy: it
  // is not unconfirmed until the reply is known to be missing.
  if (pendingCreation && !firstReplyDue) return (
    <InterruptedCreation request={pendingCreation} projects={projectsQuery.data} failure={attempt?.failure ?? null} failures={attempt?.failures ?? 0}
      check={creationCheck} busy={busy} error={busy ? "" : attempt?.error ?? ""} onRetry={() => void empty()} onStartOver={() => void startOver()} />
  );
  if (mode === "create") {
    const destination: DestinationState = projectsMoved && projectsQuery.fetchStatus !== "idle"
      ? { state: "loading" }
      : projectsQuery.data && !(projectsMoved && projectsQuery.isError)
      ? projectsQuery.data.length ? { state: "chosen", projects: projectsQuery.data } : { state: "empty" }
      : projectsQuery.isError
        ? { state: "failed", retry: () => void projectsQuery.refetch(), retrying: projectsQuery.isFetching }
        : { state: "loading" };
    return (
      <CreationPanel
        destination={destination}
        projectId={destinationId}
        onProjectChange={(id) => { destinationTouched.current = true; destinationRestored.current = false; setProjectId(id); setDestinationPicks(n => n + 1); }}
        projectName={newProjectTitle}
        onProjectNameChange={setNewProjectTitle}
        sceneName={sceneName}
        onSceneNameChange={setTypedName}
        nameProposed={typedName === null}
        nameNote={nameNote}
        start={creationStart}
        onStartChange={setCreationStart}
        brief={choicesBrief}
        discipline={discipline}
        onDisciplineChange={setDiscipline}
        unitsLabel={units === "imperial" ? "feet and inches" : "metres"}
        sizeFields={<>
          <label className="flex gap-2 items-center min-h-11 sm:min-h-0">
            <input type="checkbox" checked={fixed} onChange={(e) => { setFixed(e.target.checked); setTyped({}); }} />
            Set scene size
          </label>
          {fixed && (
            dimensionFields
          )}
          {!fixed && <p className="text-muted-foreground text-xs">Size · {formatLength(24, units)} × {formatLength(18, units)} × {formatLength(12, units)}, or the project venue when it has one.</p>}
          {discipline === "stage" && <p className="text-muted-foreground text-xs">For a stage, this is the playing area that scenery must fit in. Audience seating and lighting may sit outside it.</p>}
        </>}
        busy={busy}
        error={error}
        onCreate={() => void empty(creationStart)}
        onCancel={onClose}
        onWriteBrief={() => { setError(""); setTyped({}); setMode("brief"); }}
      />
    );
  }
  return (
    <div className="py-5 space-y-5 text-xs font-mono">
      <nav className="flex gap-6 border-b pb-3" aria-label="New scene steps">
        {["Brief", "Breakdown", "Confirm"].map((name, i) => (
          <span
            key={name}
            className={step === i ? "text-primary" : "text-muted-foreground"}
          >
            {i + 1} / {name}
          </span>
        ))}
      </nav>
      {priceQuery.isError && assistanceAvailable && step !== 2 && (
        <div role="alert" className="border border-destructive p-3">
          Breakdown price unavailable. Retry before starting a model call.
          <Button variant="outline" disabled={priceQuery.isFetching} onClick={() => void priceQuery.refetch()}>Retry price</Button>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="border border-destructive p-3 whitespace-pre-wrap break-words"
        >
          <ErrorMessage message={error} />
          {closeRefused && <Button variant="outline" onClick={onClose}>Discard unsaved edits and close</Button>}
        </div>
      )}
      {(!breakdown || breakdown.status === "failed") && <section aria-label="Free breakdown authoring" className="border p-3 space-y-3">
        <h2 className="font-serif text-xl">Write an editable breakdown · free</h2>
        <p>No model or image analysis. Manual rows begin with assumed 1 m boxes for you to edit. The explicit-lines/v1 recipe reads only named elements and supplied dimensions; its room boxes are proxies, not surveyed geometry.</p>
        {freeRequest ? <>
          <p role="status">An earlier draft request has no acknowledgement. Recover its original inputs before starting another.</p>
          <Button disabled={busy} onClick={() => void startFree(freeRequest.method)}>Retry original draft</Button>
        </> : <>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void startFree("manual")}>Write rows manually</Button>
            <Button variant="outline" disabled={busy || !brief.trim()} onClick={() => void startFree("deterministic")}>Parse explicit dimensions</Button>
            <Button variant="outline" disabled={busy} onClick={() => {writeBrief(THREE_ROOM_BRIEF);setStep(0);}}>Use three-room recipe</Button>
          </div>
          <p>Recipe: Name | set/prop/light/people | quantity | width x depth x height (each with units) | material. Prefix a room name with “room:”. Missing scale stays unresolved; edit manually instead. These actions do not analyze or attach images. Keep project reference files in Files; existing saved brief drafts are unchanged.</p>
        </>}
        <p className="text-muted-foreground">Hosted assistance remains unavailable under the current execution policy. Free authoring does not require its historical quote.</p>
      </section>}
      {step === 0 && (
        <>
          <label className="block">
            Project
            <select
              className="block w-full border bg-background p-2"
              value={projectId}
              onChange={(e) => {
                // A choice made here stands, also "Create a new project" over the default.
                if (untargeted.current) { destinationTouched.current = true; defaulted.current = null; }
                setProjectId(e.target.value);
              }}
            >
              <option value="">{projectsMoved ? "Choose again" : "Choose a project"}</option>
              <option value={NEW_PROJECT}>{initial.newProject ? `New project: ${newProjectTitle}` : "Create a new project"}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </label>
          {projectId === NEW_PROJECT && <label className="block">Project name
            <Input value={newProjectTitle} maxLength={200} onChange={e => setNewProjectTitle(e.target.value)} />
          </label>}
          <p className="text-muted-foreground">Create an empty scene below: 0 credits, no model call. Choose its discipline and optional dimensions before creating.</p>
          {precheck && (
            <div role="alert" className="border border-destructive p-3 space-y-2" data-testid="brief-precheck">
              <p>
                Too short to break down: {countWords(brief)} word{countWords(brief) === 1 ? "" : "s"}
                {countWords(brief) < MIN_BRIEF_WORDS ? `, and at least ${MIN_BRIEF_WORDS} are needed` : ""}.
              </p>
              <ul className="space-y-1" aria-label="Brief checks">
                {precheck.map((c) => (
                  <li key={c.key} className="grid grid-cols-[1rem_1fr] gap-2">
                    <span aria-hidden className={c.ok ? "text-primary" : c.blocking ? "text-destructive" : "text-amber-500"}>
                      {c.ok ? "✓" : "✕"}
                    </span>
                    <span>
                      <span className="sr-only">{c.ok ? "Passed: " : c.blocking ? "Failed: " : "Advisory: "}</span>
                      {c.label} · {c.hint}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground">Nothing was generated and no credits were used.</p>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={`${briefHelpId}-brief`}>Design brief or script page</label>
            <span className="flex flex-wrap justify-end gap-2" data-testid="brief-tools">
              {/* Speaking and sketching were pages of their own (Voice, Draw). The name is the
                  next action, Voice or Stop, so the button carries no pressed state beside it. */}
              <Button type="button" variant={dictation.recording ? "secondary" : "outline"} size="sm" className="min-h-11 gap-1.5 sm:min-h-8"
                aria-describedby={`${briefHelpId}-speech`} data-testid="button-brief-speak" onClick={speak}>
                {dictation.recording ? <Square className="h-3.5 w-3.5" aria-hidden /> : <AudioLines className="h-3.5 w-3.5" aria-hidden />}
                {dictation.recording ? "Stop" : "Voice"}
              </Button>
              <Button type="button" variant="outline" size="sm" className="min-h-11 gap-1.5 sm:min-h-8" disabled={uploading || references.length >= 6}
                aria-haspopup="dialog" data-testid="button-brief-sketch" onClick={() => { setError(""); setSketching(true); }}>
                <PenTool className="h-3.5 w-3.5" aria-hidden />Draw
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => writeBrief(SAMPLE_BRIEF)}>
                Use sample
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={!brief} onClick={() => writeBrief("")}>
                Clear
              </Button>
            </span>
          </div>
          <Textarea
            id={`${briefHelpId}-brief`}
            ref={briefField}
            className="min-h-40"
            value={brief}
            onChange={(e) => writeBrief(e.target.value)}
            aria-describedby={briefHelpId}
            aria-invalid={precheck ? true : undefined}
            placeholder="INT. ORBITAL OPERA HOUSE, NIGHT. A circular stage under a floating ring truss…"
          />
          {/* Always in the page, so the first message is announced too; out of sight while it says nothing. */}
          <p id={`${briefHelpId}-speech`} role="status" className={speechStatus ? "text-muted-foreground" : "sr-only"} data-testid="brief-speech">{speechStatus}</p>
          <p id={briefHelpId} className="flex flex-wrap justify-between gap-2 text-muted-foreground" data-testid="brief-readiness">
            <span>
              {countWords(brief)} word{countWords(brief) === 1 ? "" : "s"} · {brief.length} characters ·{" "}
              {!brief.trim()
                ? `at least ${MIN_BRIEF_WORDS} words`
                : countWords(brief) < MIN_BRIEF_WORDS
                  ? `${MIN_BRIEF_WORDS - countWords(brief)} more word${MIN_BRIEF_WORDS - countWords(brief) === 1 ? "" : "s"} needed`
                  : "ready to break down"}
            </span>
            <span>Scene headings (INT. / EXT.) set the location</span>
          </p>
          <label className="block">
            Discipline
            <select
              className="block w-full border bg-background p-2"
              value={discipline}
              onChange={(e) => setDiscipline(e.target.value as Discipline)}
            >
              {disciplineSchema.options.map((d) => (
                <option key={d} value={d}>
                  {d[0].toUpperCase() + d.slice(1)}
                </option>
              ))}
            </select>
          </label>
          <div
            className="border border-dashed p-4"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void upload(Array.from(e.dataTransfer.files));
            }}
          >
            <label>
              Reference images · {references.length}/6
              <input
                className="block my-2"
                type="file"
                multiple
                accept={REFERENCE_IMAGE_TYPES.join(",")}
                disabled={uploading || references.length >= 6}
                onChange={(e) => void upload(Array.from(e.target.files ?? []))}
              />
            </label>
            {uploading && <p role="status">Uploading images…</p>}
            {references.map((key, i) => (
              <div key={key} className="flex items-center gap-3">
                <img
                  alt={`Reference ${i + 1}`}
                  className="h-12 w-12 object-cover"
                  src={`/api/assets/${key}`}
                />
                <span>Reference {i + 1}</span>
                <button
                  className="underline"
                  onClick={() =>
                    setReferences((keys) => keys.filter((k) => k !== key))
                  }
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={fixed}
              onChange={(e) => { setFixed(e.target.checked); setTyped({}); }}
            />
            Fixed dimensions
          </label>
          {fixed && (
            dimensionFields
          )}
          <details className="border p-3">
            <summary>Advanced · whole-scene parameters</summary>
            <WholeSceneParameters value={parameters} />
          </details>
          {!assistanceAvailable ? <p role="status">{assistanceReason} No assisted run will start here.</p> : price && !priceQuery.isError ? (
            <div data-testid="breakdown-price">
              <CostLine state="known" amount={price.credits} unit={price.unit} />
              <p className="text-xs text-muted-foreground">
                ${price.usd.toFixed(2)} · one model call ({price.model.split("/").pop()}) · about{" "}
                {price.minutes} min
              </p>
              {price.imagesNote && (
                <p className="text-xs text-muted-foreground" data-testid="images-note">
                  {price.imagesNote}
                </p>
              )}
            </div>
          ) : (
            <CostLine state={priceQuery.isError ? "unavailable" : "estimating"} unavailableReason="price could not be read" />
          )}
          <Button
            disabled={busy || uploading || !briefReady(brief) || invalidSizes.length > 0 || !priceReady || !assistanceAvailable}
            aria-describedby={briefHelpId}
            onClick={() => void start()}
          >
            Start breakdown
          </Button>
        </>
      )}
      <AlertDialog open={speechNote} onOpenChange={setSpeechNote}>
        {/* Listening starts once the note has closed: until then the sheet is hidden from
            screen readers, and a status or refusal written there would not be read out. */}
        <AlertDialogContent
          onOpenAutoFocus={(event) => { event.preventDefault(); startListening.current?.focus(); }}
          onCloseAutoFocus={() => { if (speechNoteReadBy === speechReader && mounted.current && speakShown) speak(); }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Where your speech goes</AlertDialogTitle>
            <AlertDialogDescription>Your browser turns speech into text and may send what you say to the company that makes the browser. Scenographist keeps only the words.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Cancel</AlertDialogCancel>
            <AlertDialogAction ref={startListening} className="min-h-11" onClick={() => { speechNoteReadBy = speechReader; }}>Start listening</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* The board fills the window, as its own page did; the brief waits underneath. */}
      <Dialog open={sketching} onOpenChange={(next) => !next && leaveBoard()}>
        <DialogContent className="flex h-dvh max-h-none w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 p-0 left-0 top-0 sm:rounded-none [&>button]:hidden" data-testid="brief-sketch">
          <DialogTitle className="sr-only">Draw a reference</DialogTitle>
          <DialogDescription className="sr-only">Draw a plan or an idea. Add to brief puts it with the reference images; nothing is generated here.</DialogDescription>
          {error && <p role="alert" className="border-b border-destructive px-4 py-2 text-xs text-destructive">{error}</p>}
          <div className="min-h-0 flex-1">
            <Suspense fallback={<p role="status" className="p-4 text-sm">Opening the board…</p>}>
              <SketchBoard sketch={{ onDrawn: setDrawn, onCancel: leaveBoard, onUse: addSketch }} />
            </Suspense>
          </div>
          <AlertDialog open={discarding} onOpenChange={setDiscarding}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Discard this sketch?</AlertDialogTitle>
                <AlertDialogDescription>It has not been added to the brief, and it is not saved anywhere else.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep drawing</AlertDialogCancel>
                <AlertDialogAction onClick={closeBoard}>Discard sketch</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </DialogContent>
      </Dialog>
      {step === 1 && (
        <>
          {busy || breakdown?.status === "working" ? (
            <p role="status">Working · extracting scene elements…</p>
          ) : breakdown?.status === "draft" ? (
            <>
              <div className="flex items-center justify-between">
                <span>
                  {saving
                    ? "Saving edits…"
                    : "Draft breakdown · every cell is editable"}
                </span>
                <span>{summary?.elementCount ?? 0} elements</span>
              </div>
              <div className="grid sm:grid-cols-4 gap-3">
                {(["period", "mood"] as const).map((key) => (
                  <label key={key}>
                    {key}
                    <Input
                      value={breakdown.header[key]}
                      onChange={(e) =>
                        change({
                          ...breakdown,
                          header: {
                            ...breakdown.header,
                            [key]: e.target.value,
                          },
                        })
                      }
                    />
                  </label>
                ))}
                <label>
                  Palette
                  <Input
                    value={breakdown.header.palette.join(", ")}
                    onChange={(e) =>
                      change({
                        ...breakdown,
                        header: {
                          ...breakdown.header,
                          palette: e.target.value
                            .split(",")
                            .map((v) => v.trim())
                            .filter(Boolean),
                        },
                      })
                    }
                  />
                  <div className="flex gap-1 mt-1">
                    {breakdown.header.palette.map((colour, i) => (
                      <span
                        key={i}
                        className="h-3 w-3 border"
                        style={{ backgroundColor: colour }}
                      />
                    ))}
                  </div>
                </label>
                <label>
                  Performers
                  <Input
                    type="number"
                    min="0"
                    value={breakdown.header.performerCount}
                    onChange={(e) =>
                      change({
                        ...breakdown,
                        header: {
                          ...breakdown.header,
                          performerCount: e.target.valueAsNumber,
                        },
                      })
                    }
                  />
                </label>
              </div>
              <div className="grid lg:grid-cols-[1fr_3fr] gap-4">
                <div role="region" aria-label="Brief source" className="border p-3 whitespace-pre-wrap leading-6">
                  {sourceMarks.length
                    ? sourceMarks.map((m, k) => {
                        const from = k === 0 ? 0 : sourceMarks[k - 1].source.end;
                        const text = brief.slice(m.source.start, m.source.end);
                        const isActive = active && m.index === hover;
                        return (
                          <span key={m.index}>
                            {brief.slice(from, m.source.start)}
                            <sup aria-hidden className={isActive ? "text-primary" : "text-muted-foreground"}>{m.index + 1}</sup>
                            {isActive ? (
                              <mark className="bg-primary/15 text-foreground">{text}</mark>
                            ) : (
                              <span className="underline decoration-dotted underline-offset-4" data-source-row={m.index + 1}>{text}</span>
                            )}
                            {k === sourceMarks.length - 1 && brief.slice(m.source.end)}
                          </span>
                        );
                      })
                    : brief}
                </div>
                <div role="region" aria-label="Breakdown elements" tabIndex={0} className="overflow-x-auto">
                  <table className="w-full min-w-[56rem] border-collapse text-left">
                    <thead>
                      <tr>
                        {[
                          "#",
                          "Element",
                          "Type",
                          "Qty",
                          units === "imperial" ? "Size (ft & in)" : "Size (metres)",
                          "Material",
                          "Source",
                          "",
                        ].map((h, k) => (
                          <th className="border-b p-2" key={k}>
                            {h || <span className="sr-only">Actions</span>}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {breakdown.rows.map((row, i) => (
                        <tr
                          key={i}
                          className="border-b"
                          onMouseEnter={() => setHover(i)}
                          onMouseLeave={(event) => { if (!event.currentTarget.contains(document.activeElement)) setHover(null); }}
                          onFocus={() => setHover(i)}
                          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setHover(null); }}
                        >
                          <td className="p-2 text-muted-foreground">{i + 1}</td>
                          <td>
                            <Input
                              aria-label={`Element ${i + 1}`}
                              className="min-w-32"
                              value={row.element}
                              onChange={(e) =>
                                editRow(i, { element: e.target.value })
                              }
                            />
                          </td>
                          <td>
                            <select
                              aria-label={`Type ${i + 1}`}
                              className="bg-background border p-1"
                              value={row.type}
                              onChange={(e) =>
                                editRow(i, {
                                  type: e.target.value as BreakdownRow["type"],
                                })
                              }
                            >
                              {["set", "prop", "light", "people"].map((t) => (
                                <option key={t}>{t}</option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <Input
                              aria-label={`Quantity ${i + 1}`}
                              className="w-16"
                              type="number"
                              min="1"
                              value={row.quantity}
                              onChange={(e) =>
                                editRow(i, { quantity: e.target.valueAsNumber })
                              }
                            />
                          </td>
                          <td>
                            {(["width", "depth", "height"] as const).map(
                              (axis) => (
                                <label
                                  key={axis}
                                  className="inline-flex items-center"
                                >
                                  <span className="sr-only">{axis}</span>
                                  <LengthInput aria-label={`${axis} ${i + 1}`} className="w-32" min={0.01} value={row.size[axis]} onCommit={v => editRow(i, {size:{...row.size,[axis]:v}})} />
                                  <span className="text-muted-foreground mr-1 whitespace-nowrap">
                                    {formatLength(row.size[axis])}
                                  </span>
                                </label>
                              ),
                            )}
                          </td>
                          <td>
                            <Input
                              aria-label={`Material ${i + 1}`}
                              className="min-w-28"
                              value={row.material}
                              onChange={(e) =>
                                editRow(i, { material: e.target.value })
                              }
                            />
                          </td>
                          <td>
                            <Input
                              aria-label={`Source ${i + 1}`}
                              className="min-w-40"
                              value={row.sourcePhrase ?? ""}
                              onChange={(e) =>
                                editRow(i, {
                                  sourcePhrase: e.target.value || null,
                                })
                              }
                            />
                            {row.assumed && (
                              <span className="text-amber-500">assumed</span>
                            )}
                          </td>
                          <td>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={`Delete element ${i + 1}`}
                              title={breakdown.rows.length <= 1 ? "A breakdown needs at least one element" : undefined}
                              disabled={saving || breakdown.rows.length <= 1}
                              onClick={() => deleteRow(i)}
                            >
                              ×
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-3">
                <Button type="button" variant="outline" disabled={saving} onClick={addRow}>
                  + Add element
                </Button>
                <Button
                  disabled={saving}
                  onClick={async () => {
                    if (await saveNow()) setStep(2);
                  }}
                >
                  Review confirmation
                </Button>
              </div>
            </>
          ) : (
            <div data-testid="breakdown-failed" className="space-y-3">
              <div>No breakdown available. {breakdown?.error && <ErrorMessage message={breakdown.error} />}</div>
              <p className="text-sm text-muted-foreground">
                Nothing was added to a scene. A model or validation failure can be
                retried as is; a brief that is too short needs editing first.
              </p>
              <div className="flex flex-col sm:flex-row gap-3">
                <Button variant="outline" onClick={() => setStep(0)}>
                  Edit brief and retry
                </Button>
                {breakdown?.status === "failed" && (
                  <Button disabled={busy || !priceReady || !assistanceAvailable} onClick={() => void retry()} data-testid="button-retry-breakdown">
                    Retry this brief
                    {price ? ` · ${price.credits} ${price.unit}` : ""}
                  </Button>
                )}
              </div>
            </div>
          )}
        </>
      )}
      {step === 2 && breakdown && (
        <>
          <h2 className="font-serif text-2xl">Confirm blockout</h2>
          <p>
            {summary?.elementCount ?? 0} elements · footprint{" "}
            {formatLength(summary?.width ?? 0)} ×{" "}
            {formatLength(summary?.depth ?? 0)} · height{" "}
            {formatLength(summary?.height ?? 0)}
          </p>
          <ul className="flex flex-wrap gap-2" aria-label="Blockout summary">
            <li className="border px-2 py-0.5" data-testid="confirm-type-counts">
              {typeCounts.map(([t, n]) => `${n} ${t}`).join(" · ") || "no units"}
            </li>
            <li className="border px-2 py-0.5 capitalize">{breakdown.discipline}</li>
            <li className="border px-2 py-0.5">
              {breakdown.fixedDimensions
                ? `fixed ${formatLength(breakdown.fixedDimensions.width)} × ${formatLength(breakdown.fixedDimensions.depth)} × ${formatLength(breakdown.fixedDimensions.height)}`
                : "footprint from brief"}
            </li>
          </ul>
          {(breakdown.header.period || breakdown.header.mood || breakdown.header.palette.length > 0 || breakdown.header.performerCount > 0) && (
            <p className="flex flex-wrap items-center gap-2 text-muted-foreground" data-testid="confirm-header">
              {[breakdown.header.period, breakdown.header.mood].filter(Boolean).join(" · ")}
              {breakdown.header.palette.length > 0 && (
                <span className="flex gap-1" aria-hidden>
                  {breakdown.header.palette.map((colour, i) => (
                    <span key={i} className="h-3 w-3 border" style={{ backgroundColor: colour }} />
                  ))}
                </span>
              )}
              {breakdown.header.palette.length > 0 && <span className="sr-only">Palette: {breakdown.header.palette.join(", ")}</span>}
              {breakdown.header.performerCount > 0 && (
                <span>· {breakdown.header.performerCount} performer{breakdown.header.performerCount === 1 ? "" : "s"}</span>
              )}
            </p>
          )}
          <p className="text-muted-foreground">
            One measured box per unit. Materials and confirmed dimensions are
            retained. No meshes are generated.
          </p>
          {/* Confirm makes no model call: boxes are validated and saved. */}
          <CostLine state="known" amount={0} unit={price?.unit ?? "credits"} />
          <p>Time estimate · under a minute · validation and save only, no model call</p>
          <div className="flex flex-col sm:flex-row gap-3">
            <Button variant="outline" onClick={() => setStep(1)}>
              Back to breakdown
            </Button>
            <Button ref={confirmButton} disabled={busy || saving} onClick={() => void confirm()}>
              {busy ? "Saving blockout…" : "Draft blockout"}{" "}
              <kbd className="ml-3">⌘↵</kbd>
            </Button>
          </div>
        </>
      )}
      <div className="border-t pt-4 flex flex-col sm:flex-row gap-3 sm:justify-between sm:items-center">
        <span className="text-muted-foreground">
          No model call for an empty scene{brief.trim() ? " · the brief is kept with it" : ""}{references.length ? ` · its ${references.length === 1 ? "reference image is" : `${references.length} reference images are`} not attached` : ""}
        </span>
        <Button variant="outline" disabled={busy || (!pendingCreation && invalidSizes.length > 0)} onClick={() => void empty()}>
          Create empty scene
        </Button>
      </div>
    </div>
  );
}
