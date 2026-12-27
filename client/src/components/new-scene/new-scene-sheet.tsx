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
import { useLocation } from "wouter";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { CostLine } from "@/components/ui/cost-line";
import { useWholeSceneParameters } from "@/components/studio/whole-scene-parameters";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useCreationSheetOpen, useFreeSceneRecovery } from "@/lib/free-scene-recovery";
import { keepTypedBrief, keptBriefSent, readKeptBrief } from "@/lib/kept-brief";
import { categoryFor } from "@/lib/project-category";
import { RecoveredCreationRow } from "./creation-notice";
import type { Discipline, Scene } from "@shared/scene";
import type { Project } from "@shared/schema";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { shownAccount } from "@/lib/shown-account";
import { InterruptedCreation, type CreationStart, type DestinationState } from "./creation-panel";
import { MAX_SCENE_SIZE, MIN_SCENE_SIZE, briefLengthRefusal } from "@shared/brief-policy";
import { briefReady, missingItems, type BriefCheck } from "./brief-check";
import { useBriefSpeech } from "./brief-field";
import { PartsTable } from "./parts-table";
import { useReferenceImages } from "./reference-images";
import { SceneFormFields } from "./scene-form";
import { SketchDialog, useSketchBoard } from "./sketch-dialog";
import { useFreeRequest, usePartsDraft, written as writtenBrief } from "./use-parts-draft";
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
export const axes = ["width", "depth", "height"] as const;
export type Axis = (typeof axes)[number];
/** What an empty size field gives a scene when its project names no venue size. */
const DEFAULT_SIZE: Scene["bounds"] = { width: 24, depth: 18, height: 12 };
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
        className="w-full sm:max-w-none overflow-y-auto"
        data-new-scene
        // Opened to speak (#155) it starts on Voice, else on the brief. Here, not in an
        // effect, so the sheet has already noted where focus returns to when it closes.
        // Opened for a start it is on that button. One that cannot be pressed yet, and
        // the start of refused choices, take focus from the form: the sheet holds it till then.
        onOpenAutoFocus={(event) => {
          const sheet = event.currentTarget as HTMLElement, value = input?.value;
          const start = value?.start && sheet.querySelector<HTMLElement>(`[data-start="${value.start === "blank" ? "blank" : "sample"}"]:not(:disabled)`);
          const first = start || (value?.start || value?.refusedRequestId ? sheet : null)
            || sheet.querySelector<HTMLElement>(value?.speak ? '[data-testid="button-brief-speak"]' : "[data-brief]");
          if (!first) return;
          event.preventDefault();
          // On a phone the brief is further down: the form still opens at its top, with Close in view.
          first.focus({ preventScroll: first.hasAttribute("data-brief") });
          // On a phone held sideways Voice goes to the middle: the form still grows while the
          // projects load, and the row of buttons at the bottom would then cover it.
          if (value?.speak && window.matchMedia?.("(max-height: 499px)").matches) first.scrollIntoView?.({ block: "center" });
        }}
      >
        <SheetHeader>
          <SheetTitle>New scene</SheetTitle>
          <SheetDescription>
            Fill in what you know; the rest can stay empty. No scene is made
            until you press Start blank, open the free sample or confirm a
            parts list.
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
  const [newProjectCategory, setNewProjectCategory] = useState(initial.newProject?.category ?? categoryFor[initial.discipline ?? "stage"]);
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
  // One form, then the steps of a parts list. A supplied brief that starts by
  // itself, or an unacknowledged free draft, opens past the form.
  const [view, setView] = useState<"write" | "review" | "parts" | "confirm">(() =>
    initial.startBreakdown || (free.freeRequest && !initial.speak && !initial.sketch) ? "review" : "write");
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
    // Chosen by the opener or the person, not by the default below.
    destinationTouched = useRef(!!initial.projectId || !!initial.newProject),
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
    // Each may stay empty: what is not known is not asked for.
    [sizes, setSizes] = useState<Partial<Scene["bounds"]>>(initial.fixedDimensions ?? {}),
    // The template the size came from, until a size is typed.
    [template, setTemplate] = useState<string | null>(null);
  // The sizes as typed: null while a field does not hold a length in bounds.
  // Every route that uses them reads this, so a value still being typed (no
  // blur yet) is neither ignored nor replaced by the last valid one (#836).
  const [typed, setTyped] = useState<Partial<Record<Axis, number | null | undefined>>>({});
  const sized = { ...sizes, ...typed };
  const invalidSizes = axes.filter((axis) => sized[axis] === null);
  const given = Object.fromEntries(axes.flatMap((axis) => sized[axis] ? [[axis, sized[axis]]] : [])) as Partial<Scene["bounds"]>;
  const roomSize = axes.every((axis) => given[axis]) ? given as Scene["bounds"] : null;
  const sizeRefusal = invalidSizes.length
    ? `Correct the scene ${invalidSizes.join(", ")} first: each must be from ${formatLength(MIN_SCENE_SIZE, units)} to ${formatLength(MAX_SCENE_SIZE, units)}.` : "";
  // A parts list is laid out in a room of three sizes, or in one worked out from its parts.
  const partsSizeRefusal = sizeRefusal || (!roomSize && axes.some((axis) => given[axis])
    ? "Give all three room sizes to list parts, or leave all three empty." : "");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [precheck, setPrecheck] = useState<BriefCheck[] | null>(null);
  const list = projectsQuery.data;
  const destination: DestinationState = projectsMoved && projectsQuery.fetchStatus !== "idle"
    ? { state: "loading" }
    : list && !(projectsMoved && projectsQuery.isError)
    ? list.length ? { state: "chosen", projects: list } : { state: "empty" }
    : projectsQuery.isError
      ? { state: "failed", retry: () => void projectsQuery.refetch(), retrying: projectsQuery.isFetching }
      : { state: "loading" };
  // A confirmed-empty account always creates the project with the scene.
  const destinationId = list?.length === 0 ? NEW_PROJECT : projectId;
  // While the list loads, or after it failed, nothing can be made.
  const destinationReady = destination.state !== "loading" && destination.state !== "failed"
    && (destinationId === NEW_PROJECT ? !!newProjectTitle.trim() : projects.some((p) => p.id === destinationId));
  /** Why nothing can be made yet, for the step that does not show the project fields. */
  const destinationMissing = destinationReady ? "" : destination.state === "loading" ? "Loading projects…"
    : destination.state === "failed" ? "The projects could not be loaded. Go back to the brief and press Retry there."
    : `Go back to the brief and ${destinationId === NEW_PROJECT ? "name the new project" : "choose a project"} first.`;
  /** What an empty size field gives a scene in this project. */
  const emptySize = (axis: Axis, inProject = destinationId) => {
    const venue = projects.find((p) => p.id === inProject)?.spatialConstraints?.[axis];
    return venue && venue > 0 && venue <= MAX_SCENE_SIZE ? { value: venue, fromVenue: true } : { value: DEFAULT_SIZE[axis], fromVenue: false };
  };
  /**
   * Another scene opens and the sheet closes with it: words that scene does not
   * hold stay as this device's draft. Returns why they cannot, or nothing.
   */
  const keepWords = (): string => {
    if (!brief.trim()) return "";
    const kept = readKeptBrief(user?.id);
    if (kept?.brief === brief) return "";
    // The draft this sheet was opened with follows its edit.
    if (kept && kept.brief === keptText.current) { sendBrief(brief); return ""; }
    if (!kept && keepTypedBrief(user?.id, {
      brief, discipline, references: references.map((key, i) => ({ key, name: `Reference ${i + 1}`, ref: { kind: "asset", key } })),
      projectId: destinationId === NEW_PROJECT ? "" : destinationId, newName: destinationId === NEW_PROJECT ? newProjectTitle : null,
      open: true, savedAt: new Date().toISOString(),
    })) { keptText.current = brief; return ""; }
    return `${kept ? "Another draft is kept on this device" : "This browser keeps no drafts"}, so the brief you typed here would be lost. Start blank keeps it with a scene; or clear it first. Nothing was created.`;
  };
  const creating = useRef<Promise<string> | null>(null);
  /** The real project id, creating the described new project once if chosen. */
  const ensureProject = useCallback(async (): Promise<string> => {
    // A project the opener named is used as named: the server says when it is gone.
    if (projectId && projectId !== NEW_PROJECT) return projectId;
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
  useEffect(() => {
    if (destinationTouched.current) return;
    if (list?.length && (projectId === NEW_PROJECT || !list.some(p => p.id === projectId))) setProjectId(list[0].id);
  }, [list, projectId]);
  const refreshProjects = () => {
    setProjectsMoved(true);
    void queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
  };
  return {
    ...free, mounted, user, units, navigate, parameters, brief, setBrief, keptText, sendBrief, keepWords, view, setView,
    projectsQuery, projects, setProjectsMoved, refreshProjects, projectId, setProjectId, ensureProject,
    destination, destinationId, destinationReady, destinationMissing, destinationTouched, destinationRestored, destinationPicks, setDestinationPicks,
    newProjectTitle, setNewProjectTitle, newProjectCategory, setNewProjectCategory, discipline, setDiscipline, references, setReferences,
    sizes, setSizes, setTyped, given, roomSize, template, setTemplate, emptySize, invalidSizes, sizeRefusal, partsSizeRefusal, projectsMoved,
    busy, setBusy, error, setError, precheck, setPrecheck,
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
  const { mounted, units, brief, projectsQuery, view, setView, busy, error, setError, freeRequest, references } = form;
  const briefHelpId = useId();
  const parts = usePartsDraft(form, { initial, onClose, isCurrent, beforeClose, pendingCreation: recovery.pendingCreation });
  const {
    breakdown, saving, closeRefused, summary, typeCounts, saveNow,
    price, priceQuery, priceReady, assistanceAvailable, assistanceReason, starting, start, retry, startFree, confirm, confirmButton,
  } = parts;
  const creation = useSceneCreation(form, { initial, onClose, isCurrent, recovery });
  const { pendingCreation, attempt, creationCheck, firstReplyDue, creationStart, canCreate, empty, startOver } = creation;
  const images = useReferenceImages(form);
  const { uploading, upload } = images;
  const board = useSketchBoard({ open: !!initial.sketch, drawn, mounted, upload });
  // A recording ends whenever its Stop button is not on screen: another step or
  // view, a creation that lost its reply, or the sketch board over the brief.
  const speakShown = view === "write" && !board.sketching && !(pendingCreation && !firstReplyDue);
  const speech = useBriefSpeech(form, speakShown);
  // A list already started is offered alone, until the person asks for another one.
  const [another, setAnother] = useState(false);
  const offerList = parts.replacesList && !another && !freeRequest;
  // The control that led to another step is gone with its step: focus goes on to the new one.
  const heading = useRef<HTMLHeadingElement>(null), shown = useRef(view);
  useEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    setAnother(false);
    (view === "write" ? speech.briefField.current : heading.current)?.focus();
  }, [view]);
  // While the form's own first request is on its way the form stays, busy: it
  // is not unconfirmed until the reply is known to be missing.
  if (pendingCreation && !firstReplyDue) return (
    <InterruptedCreation request={pendingCreation} projects={projectsQuery.data} failure={attempt?.failure ?? null} failures={attempt?.failures ?? 0}
      check={creationCheck} busy={busy} error={busy ? "" : attempt?.error ?? ""} onRetry={() => void empty()} onStartOver={() => void startOver()} />
  );
  // What Start blank does with what was filled in.
  const blankNote = `No model call for an empty scene${brief.trim() ? " · the brief is kept with it" : ""}${references.length ? ` · its ${references.length === 1 ? "reference image is" : `${references.length} reference images are`} not attached` : ""}`;
  const overlays = <>
    {speech.speechNote.note}
    <SketchDialog board={board} error={error} />
  </>;
  if (view === "write") return (
    <>
      <SceneFormFields form={form} creation={creation} parts={parts} images={images} speech={speech} helpId={briefHelpId} blankNote={blankNote}
        error={error && <><ErrorMessage message={error} />{closeRefused && <Button variant="outline" onClick={onClose}>Discard unsaved edits and close</Button>}</>}
        focusStart={!!initial.start || !!initial.refusedRequestId || form.destinationRestored.current}
        onSketch={() => { setError(""); board.setSketching(true); }} />
      {overlays}
    </>
  );
  return (
    <div className="max-w-5xl py-5 space-y-5 text-xs font-mono">
      <nav className="flex gap-6 border-b pb-3" aria-label="New scene steps">
        {(["write", "review", "confirm"] as const).map((step, i) => (
          <span key={step} className={(view === "parts" ? "review" : view) === step ? "text-primary" : "text-muted-foreground"}>
            {i + 1} / {["Brief", "Breakdown", "Confirm"][i]}
          </span>
        ))}
      </nav>
      <h2 ref={heading} tabIndex={-1} className="font-serif text-2xl outline-none">{view === "confirm" ? "Confirm blockout" : "Breakdown"}</h2>
      {priceQuery.isError && assistanceAvailable && view !== "confirm" && (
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
      {(view === "review" || (view === "parts" && !busy && (!breakdown || breakdown.status === "failed"))) && <section aria-label="Free breakdown authoring" className="border p-3 space-y-3">
        <h3 className="font-serif text-xl">Write an editable breakdown · free</h3>
        {!offerList && <p>No model or image analysis. Manual rows begin with assumed 1 m boxes for you to edit. The explicit-lines/v1 recipe reads only named elements and supplied dimensions; its room boxes are proxies, not surveyed geometry.</p>}
        {offerList ? <>
          <p>A parts list was started for this project. This tab keeps one list for each project: after you start another, this one cannot be opened again.</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void parts.openUnfinished()}>Open the unfinished parts list</Button>
            <Button variant="outline" disabled={busy} onClick={() => { setAnother(true); heading.current?.focus(); }}>Start another list</Button>
          </div>
        </> : freeRequest ? <>
          <p role="status">An earlier draft request has no acknowledgement. Recover its original inputs before starting another.</p>
          <Button disabled={busy} onClick={() => void startFree(freeRequest.method)}>Retry original draft</Button>
        </> : <>
          {form.destinationMissing && <p role="status">{form.destinationMissing}</p>}
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || !form.destinationReady} onClick={() => void startFree("manual")}>Write rows manually</Button>
            <Button variant="outline" disabled={busy || !form.destinationReady || !brief.trim()} onClick={() => void startFree("deterministic")}>Parse explicit dimensions</Button>
          </div>
          <p>Recipe: Name | set/prop/light/people | quantity | width x depth x height (each with units) | material. Prefix a room name with “room:”. Missing scale stays unresolved; edit manually instead. These actions do not analyze or attach images. Keep project reference files in Files; existing saved brief drafts are unchanged.</p>
        </>}
        <p className="text-muted-foreground">Hosted assistance remains unavailable under the current execution policy. Free authoring does not require its historical quote.</p>
      </section>}
      {view === "review" && (
        <>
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
          {!briefReady(brief) && <p id={`${briefHelpId}-short`} className="text-muted-foreground">{briefLengthRefusal(brief)}</p>}
          {!starting && !offerList && <Button
            disabled={busy || uploading || !form.destinationReady || !briefReady(brief) || !priceReady || !assistanceAvailable}
            aria-describedby={briefReady(brief) ? undefined : `${briefHelpId}-short`}
            onClick={() => void start()}
          >
            Start breakdown
          </Button>}
        </>
      )}
      {overlays}
      {view === "parts" && (
        <>
          {busy || breakdown?.status === "working" ? (
            <p role="status">Working · extracting scene elements…</p>
          ) : breakdown?.status === "draft" ? (
            <PartsTable parts={parts} breakdown={breakdown} brief={writtenBrief(breakdown.brief)} units={units} onReview={() => setView("confirm")} />
          ) : (
            <div data-testid="breakdown-failed" className="space-y-3">
              <div>No breakdown available. {breakdown?.error && <ErrorMessage message={breakdown.error} />}</div>
              <p className="text-sm text-muted-foreground">
                Nothing was added to a scene. A model or validation failure can be
                retried as is; a brief that is too short needs editing first.
              </p>
              <div className="flex flex-col sm:flex-row gap-3">
                <Button variant="outline" onClick={() => setView("write")}>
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
      {view === "confirm" && breakdown && (
        <>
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
            <Button variant="outline" onClick={() => setView("parts")}>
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
        <Button variant="outline" disabled={busy || saving} onClick={async () => { if (await saveNow()) setView("write"); }}>
          Back to the brief
        </Button>
        <span className="text-muted-foreground sm:ml-auto">{blankNote}</span>
        <Button variant="outline" disabled={!canCreate("blank")} onClick={() => void empty()}>
          {firstReplyDue && creationStart === "blank" ? "Creating…" : "Start blank · free"}
        </Button>
      </div>
    </div>
  );
}
