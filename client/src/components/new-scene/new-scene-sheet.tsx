import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type MutableRefObject,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { ErrorBoundary, lazyRoute, PartUnavailable } from "@/components/error-boundary";
import { useLocation } from "wouter";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { LengthInput } from "@/components/ui/length-input";
import { Input } from "@/components/ui/input";
import { CostLine } from "@/components/ui/cost-line";
import {
  WholeSceneParameters,
  useWholeSceneParameters,
} from "@/components/studio/whole-scene-parameters";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useCreationSheetOpen, useFreeSceneRecovery } from "@/lib/free-scene-recovery";
import { keptBriefSent } from "@/lib/kept-brief";
import { RecoveredCreationRow } from "./creation-notice";
import { disciplineSchema, type Discipline } from "@shared/scene";
import type { Project } from "@shared/schema";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { THREE_ROOM_BRIEF } from "@shared/deterministic-breakdown";
import { shownAccount } from "@/lib/shown-account";
import { CreationPanel, InterruptedCreation, type CreationStart, type DestinationState } from "./creation-panel";
import { MAX_SCENE_SIZE, MIN_SCENE_SIZE } from "@shared/brief-policy";
import { briefReady, missingItems, type BriefCheck } from "./brief-check";
import { BriefField, useBriefSpeech } from "./brief-field";
import { PartsTable } from "./parts-table";
import { ReferenceImages, useReferenceImages } from "./reference-images";
import { SketchDialog, useSketchBoard } from "./sketch-dialog";
import { useFreeRequest, usePartsDraft } from "./use-parts-draft";
import { NEW_PROJECT, useSceneCreation } from "./use-scene-creation";
export { SAMPLE_BRIEF, spokenAfter } from "./brief-field";
export { errorText, failedBreakdownId, type BreakdownPrice } from "./use-parts-draft";
export { NEW_PROJECT };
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
export type SceneForm = ReturnType<typeof useSceneForm>;
/** What every way of making a scene shares: the brief, the destination, the kind and size, and the sheet's own state. */
function useSceneForm(initial: NewSceneInput) {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [newProjectTitle, setNewProjectTitle] = useState(initial.newProject?.title ?? "My first project");
  const [newProjectCategory, setNewProjectCategory] = useState(initial.newProject?.category ?? "stage-design");
  const units = useDisplayUnits();
  const { user } = useAuth();
  const free = useFreeRequest(user);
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
    initial.brief !== undefined || initial.startBreakdown || free.freeRequest ? "brief" : "create");
  const modeRef = useRef(mode);
  modeRef.current = mode;
  // The brief kept on this device that this sheet was opened with; it follows
  // an edit made here once that text is sent (#514).
  const keptText = useRef(initial.brief);
  const sendBrief = (text: string) => {
    keptBriefSent(user?.id, keptText.current, text);
    if (keptText.current !== undefined && text.trim()) keptText.current = text;
  };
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
    destinationRestored = useRef(!!initial.refusedRequestId),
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
  const [step, setStep] = useState(initial.startBreakdown ? 1 : 0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [precheck, setPrecheck] = useState<BriefCheck[] | null>(null);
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
  const refreshProjects = () => {
    setProjectsMoved(true);
    void queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
  };
  return {
    ...free, mounted, user, units, navigate, parameters, brief, setBrief, keptText, sendBrief, mode, setMode, modeRef,
    projectsQuery, projects, projectsMoved, setProjectsMoved, refreshProjects, projectId, setProjectId, ensureProject,
    destinationTouched, untargeted, defaulted, destinationRestored, destinationPicks, setDestinationPicks,
    newProjectTitle, setNewProjectTitle, newProjectCategory, setNewProjectCategory, discipline, setDiscipline, references, setReferences,
    fixed, setFixed, dimensions, setDimensions, setTyped, invalidSizes, sizeRefusal, fixedSize,
    step, setStep, busy, setBusy, error, setError, precheck, setPrecheck,
  };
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
  const recovery = useFreeSceneRecovery();
  useCreationSheetOpen();
  const form = useSceneForm(initial);
  const {
    mounted, units, parameters, brief, mode, setMode, projectsQuery, projects, projectsMoved, projectId, setProjectId,
    destinationTouched, untargeted, defaulted, destinationRestored, setDestinationPicks, newProjectTitle, setNewProjectTitle,
    discipline, setDiscipline, fixed, setFixed, dimensions, setDimensions, setTyped, invalidSizes, step, setStep, busy, error, setError, freeRequest,
  } = form;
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
  const briefHelpId = useId();
  const parts = usePartsDraft(form, { initial, onClose, isCurrent, beforeClose, pendingCreation: recovery.pendingCreation });
  const {
    breakdown, saving, closeRefused, summary, typeCounts,
    price, priceQuery, priceReady, assistanceAvailable, assistanceReason, start, retry, startFree, confirm, confirmButton,
  } = parts;
  const {
    pendingCreation, attempt, creationCheck, firstReplyDue, destinationId, sceneName, typedName, setTypedName, nameNote,
    creationStart, setCreationStart, choicesBrief, empty, startOver,
  } = useSceneCreation(form, { initial, onClose, isCurrent, recovery, breakdown });
  const images = useReferenceImages(form);
  const { references, uploading, upload } = images;
  const board = useSketchBoard({ open: !!initial.sketch, drawn, mounted, upload });
  // A recording ends whenever its Stop button is not on screen: another step or
  // view, a creation that lost its reply, or the sketch board over the brief.
  const speakShown = mode === "brief" && step === 0 && !board.sketching && !(pendingCreation && !firstReplyDue);
  const speech = useBriefSpeech(form, speakShown);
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
            <Button variant="outline" disabled={busy} onClick={() => {speech.writeBrief(THREE_ROOM_BRIEF);setStep(0);}}>Use three-room recipe</Button>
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
          <BriefField form={form} speech={speech} helpId={briefHelpId} sketchDisabled={uploading || references.length >= 6}
            onSketch={() => { setError(""); board.setSketching(true); }} />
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
          <ReferenceImages {...images} />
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
      {speech.speechNote.note}
      <SketchDialog board={board} error={error} />
      {step === 1 && (
        <>
          {busy || breakdown?.status === "working" ? (
            <p role="status">Working · extracting scene elements…</p>
          ) : breakdown?.status === "draft" ? (
            <PartsTable parts={parts} breakdown={breakdown} brief={brief} units={units} onReview={() => setStep(2)} />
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
