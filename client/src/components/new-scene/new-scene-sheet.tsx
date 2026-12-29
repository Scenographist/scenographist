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
import { useWholeSceneParameters } from "@/components/studio/whole-scene-parameters";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useCreationSheetOpen, useFreeSceneRecovery } from "@/lib/free-scene-recovery";
import { holdsWork, keptProjectMade, ownProject, readKeptBrief, type BriefContent } from "@/lib/kept-brief";
import { useKeptBrief } from "@/hooks/use-kept-brief";
import { categoryFor } from "@/lib/project-category";
import { RecoveredCreationRow } from "./creation-notice";
import type { Discipline, Scene } from "@shared/scene";
import type { Project } from "@shared/schema";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { shownAccount } from "@/lib/shown-account";
import { useLeaveQuestion, type AskFirst } from "./leave-question";
import { InterruptedCreation, type CreationStart, type DestinationState } from "./creation-panel";
import { MAX_SCENE_SIZE, MIN_SCENE_SIZE } from "@shared/brief-policy";
import { missingItems } from "./brief-check";
import { useBriefSpeech } from "./brief-field";
import { PartsStep } from "./parts-step";
import { useReferenceImages } from "./reference-images";
import { PriceAlert, ReviewStep } from "./review-step";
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
  /** What the person calls each of them, by key. */
  referenceNames?: Record<string, string>;
  fixedDimensions?: { width: number; depth: number; height: number };
  /** Open on the review of this brief. It starts nothing: the paid reading is a button there. */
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
  // Whatever else would go with the form is asked about by the form itself.
  const askFirst = useRef<AskFirst>(() => false);
  const { toast } = useToast();
  useEffect(() => {
    const open = (e: Event) => {
      const value = (e as CustomEvent<NewSceneInput>).detail;
      if (drawn.current) {
        toast({ title: "Your sketch is still open", description: "Add it to the brief or discard it, then start something else." });
        return;
      }
      const start = () => setInput({ value, id: ++sequence.current,accountId:activeAccount.current });
      if (!askFirst.current("again", start)) start();
    };
    window.addEventListener("scenographist:new-scene", open);
    return () => window.removeEventListener("scenographist:new-scene", open);
  }, [toast]);
  return (
    <Sheet
      open={input !== null && input.accountId===accountId}
      onOpenChange={(open) => {
        if (open) return;
        const closingId = input?.id;
        const close = () => void (beforeClose.current?.() ?? Promise.resolve(true)).then(saved => {
          if (saved) setInput(current => current?.id === closingId ? null : current);
        });
        if (!askFirst.current("close", close)) close();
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
            || sheet.querySelector<HTMLElement>(value?.speak ? '[data-testid="button-brief-speak"]' : "[data-brief],[data-step]");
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
            until you press Start blank, open the free sample or open the
            scene from a parts list.
          </SheetDescription>
        </SheetHeader>
        <RecoveredCreationRow onOpen={() => setInput(null)} askFirst={(way, go) => askFirst.current(way, go)} />
        {input && input.accountId===accountId &&
          (children ?? (
            <BreakdownFlow key={input.id} initial={input.value}
              beforeClose={beforeClose} drawn={drawn} askFirst={askFirst}
              isCurrent={() => sequence.current === input.id && activeAccount.current===input.accountId}
              onClose={() => setInput(current => current?.id === input.id ? null : current)} />
          ))}
      </SheetContent>
    </Sheet>
  );
}
export type SceneForm = ReturnType<typeof useSceneForm>;
/** The pictures of a draft that this form shows. A missing one, and another project's own file, stay in the draft unseen. */
const picturesOf = (draft: BriefContent, projectId: string) => draft.references.flatMap(({ key, ref, projectId: of }) =>
  key && (ref.kind === "asset" || !of || of === projectId) ? [key] : []);
const namesOf = (draft: BriefContent) => Object.fromEntries(draft.references.flatMap(({ key, name }) => key ? [[key, name]] : []));
const sizeOf = (draft: BriefContent | null | undefined, projectId: string): Partial<Scene["bounds"]> => (draft?.dimensions?.projectId === projectId && draft.dimensions.dimensions) || draft?.size || {};
const sameSizes = (one: Partial<Scene["bounds"]>, other: Partial<Scene["bounds"]>) => axes.every((axis) => one[axis] === other[axis]);
/** What every way of making a scene shares: the brief, the destination, the kind and size, and the sheet's own state. */
function useSceneForm(initial: NewSceneInput) {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const { user } = useAuth();
  // The draft kept on this device: this form goes on with it when it was opened with the
  // draft's own words, or with none. Any other opening leaves the draft as it is.
  const [opening] = useState(() => {
    const kept = readKeptBrief(user?.id), given = !!initial.brief?.trim();
    const apart = !!initial.refusedRequestId || (given && (kept ? kept.brief !== initial.brief : !initial.startBreakdown));
    const draft = apart ? null : kept, own = ownProject(draft);
    // The draft names a new project: it was chosen in this form, or typed where there was none.
    const newName = initial.projectId || initial.newProject || own ? null : draft?.newName ?? null;
    return { apart, draft, projectId: initial.projectId ?? (initial.newProject ? "" : own), newName };
  });
  const { draft } = opening;
  /** The draft as it was taken up, and which of its pictures this form shows. */
  const [held, setHeld] = useState(() => draft && { draft: draft as BriefContent, shown: picturesOf(draft, opening.projectId) });
  // Null until the person names the scene. The parts list shows the same name.
  const [typedName, setTypedName] = useState<string | null>(null);
  const [newProjectTitle, setNewProjectTitle] = useState(initial.newProject?.title ?? draft?.newName ?? "My first project");
  const [newProjectCategory, setNewProjectCategory] = useState(initial.newProject?.category ?? categoryFor[initial.discipline ?? draft?.discipline ?? "stage"]);
  const units = useDisplayUnits();
  const free = useFreeRequest(user);
  const [, navigate] = useLocation(),
    parameters = useWholeSceneParameters(initial.brief?.trim() ? initial.brief : draft?.brief ?? "");
  const { message: brief, setMessage: setBrief } = parameters;
  const projectsQuery = useQuery<Project[]>({
    queryKey: ["/api/projects"],
  });
  const projects = projectsQuery.data ?? [];
  // One form, its review, then its parts list. A brief written on the
  // Scenes page, or an unacknowledged free draft, opens past the form.
  const [view, setView] = useState<"write" | "review" | "parts">(() =>
    initial.startBreakdown || (free.freeRequest && !initial.speak && !initial.sketch) ? "review" : "write");
  // Set once a creation may have added or lost a project: the destination then
  // waits for the fresh list, so a second project is never proposed by mistake.
  const [projectsMoved, setProjectsMoved] = useState(false);
  const [projectId, setProjectId] = useState(
      opening.projectId || NEW_PROJECT,
    ),
    // Chosen by the opener or the person, not by the default below.
    destinationTouched = useRef(!!opening.projectId || !!initial.newProject || opening.newName !== null),
    // The destination came back with a refused request, so its saved brief run
    // must not take the place of the choices beside the refusal (#543).
    destinationRestored = useRef(!!initial.refusedRequestId),
    // Bumped on every explicit destination pick, so choosing the project that
    // is already the default still restores its saved brief run.
    [destinationPicks, setDestinationPicks] = useState(0),
    [discipline, setDiscipline] = useState<Discipline>(
      initial.discipline ?? draft?.discipline ?? "stage",
    ),
    [references, setReferences] = useState(initial.referenceKeys ?? held?.shown ?? []),
    // What the person wrote that a picture shows. On this device only.
    [pictureNames, setPictureNames] = useState<Record<string, string>>(() => initial.referenceNames ?? (draft ? namesOf(draft) : {})),
    // Each may stay empty: what is not known is not asked for.
    [sizes, setSizes] = useState<Partial<Scene["bounds"]>>(() => initial.fixedDimensions ?? sizeOf(draft, opening.projectId)),
    // What these fields showed before the person changed them: only a changed one is written to the draft.
    [asShown, setAsShown] = useState({ sizes, kind: discipline, title: newProjectTitle }),
    // The template the size came from, until a size is typed.
    [template, setTemplate] = useState<string | null>(null);
  // The sizes as typed: null while a field does not hold a length in bounds.
  // Every route that uses them reads this, so a value still being typed (no
  // blur yet) is neither ignored nor replaced by the last valid one (#836).
  const [typed, setTyped] = useState<Partial<Record<Axis, number | null | undefined>>>({});
  const [dropped, setDropped] = useState<Axis[]>([]);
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
    [error, setError] = useState("");
  const list = projectsQuery.data;
  const destination: DestinationState = projectsMoved && projectsQuery.fetchStatus !== "idle"
    ? { state: "loading" }
    : list && !(projectsMoved && projectsQuery.isError)
    ? list.length ? { state: "chosen", projects: list } : { state: "empty" }
    : projectsQuery.isError
      ? { state: "failed", retry: () => void projectsQuery.refetch(), retrying: projectsQuery.isFetching }
      : { state: "loading" };
  // A confirmed-empty account always creates the project with the scene.
  // The one just made counts before the list is read again.
  const [made, setMade] = useState<string>();
  const destinationId = list?.length === 0 && projectId !== made ? NEW_PROJECT : projectId;
  // While the list loads, or after it failed, nothing can be made.
  const destinationReady = destination.state !== "loading" && destination.state !== "failed"
    && (destinationId === NEW_PROJECT ? !!newProjectTitle.trim() : projects.some((p) => p.id === destinationId));
  /** Why nothing can be made yet, for the step that does not show the project fields. */
  const destinationMissing = destinationReady ? "" : destination.state === "loading" ? "Loading projects…"
    : destination.state === "failed" ? "The projects could not be loaded. Go back to the brief and press Retry there."
    : `Go back to the brief and ${destinationId === NEW_PROJECT ? "name the new project" : "choose a project"} first.`;
  const setSize = (axis: Axis, value: number | undefined) => {
    setSizes((now) => ({ ...now, [axis]: value }));
    setTyped((now) => ({ ...now, [axis]: value }));
  };
  /** The size fields close with their step: keep a size that was typed and never left. */
  const keepSizes = () => { setSizes(given); setTyped({}); setDropped(invalidSizes); };
  /** Sizes that could not be kept, until something takes their place. */
  const droppedSizes = dropped.filter((axis) => sized[axis] === undefined);
  /** What an empty size field gives a scene in this project. */
  const emptySize = (axis: Axis, inProject = destinationId) => {
    const venue = projects.find((p) => p.id === inProject)?.spatialConstraints?.[axis];
    return venue && venue > 0 && venue <= MAX_SCENE_SIZE ? { value: venue, fromVenue: true } : { value: DEFAULT_SIZE[axis], fromVenue: false };
  };
  /** Its name and its alt text. */
  const pictureName = (key: string) => pictureNames[key] || `Reference ${references.indexOf(key) + 1}`;
  const someSize = axes.some((axis) => given[axis]);
  // A size of the draft that stays on screen while another project is picked is that project's too: said for the
  // first one alone, it would be gone there the next time.
  const moved = destinationPicks > 0 && someSize && !sameSizes(given, sizeOf(held?.draft, destinationId))
    && [held?.draft.size, held?.draft.dimensions?.dimensions].some((one) => one && sameSizes(given, one));
  const sameSize = !!held && !moved && sameSizes(given, asShown.sizes);
  const newName = destinationId === NEW_PROJECT && (destinationPicks > 0 || newProjectTitle !== asShown.title || (!held && !!initial.newProject));
  // In the order they are shown, with those it does not show where they were.
  const pictures = references.map((key) => ({ ...(held?.draft.references.find((one) => one.key === key) ?? { key, ref: { kind: "asset" as const, key } }), name: pictureName(key) }));
  /** The draft with what was changed here, and all that this form does not show as it was. */
  const content: BriefContent = {
    ...held?.draft, brief, discipline: held && discipline === asShown.kind ? held.draft.discipline : discipline,
    references: [...(held?.draft.references ?? []).flatMap((one) => one.key && held!.shown.includes(one.key) ? pictures.splice(0, 1) : [one]), ...pictures],
    // Only a project picked here is the draft's own; the one this form was opened for is not.
    projectId: destinationPicks > 0 || newName || !held ? destinationId === NEW_PROJECT ? "" : destinationId : held.draft.projectId,
    newName: newName ? newProjectTitle : held?.draft.newName ?? null,
    size: sameSize ? held.draft.size : someSize ? given : undefined,
    dimensions: sameSize || held?.draft.dimensions?.projectId !== destinationId ? held?.draft.dimensions : undefined,
  };
  // New size fields each time the draft is shown again: one that keeps its value would keep showing what was typed over it.
  const [showings, setShowings] = useState(0);
  const take = (next: BriefContent, another: boolean, own = false) => {
    // The project shown stays with this form's own text and with the project it was opened for: a scene must not
    // go to another one unseen. A new project that has been made takes the place of its name.
    const follows = !own && (!initial.projectId || destinationId === NEW_PROJECT);
    const id = (follows && ownProject(next)) || (projectId === NEW_PROJECT ? "" : projectId), shown = picturesOf(next, id), size = sizeOf(next, id);
    setHeld(holdsWork(next) ? { draft: next, shown } : null);
    if (follows && destinationId === NEW_PROJECT && next.projectId) setMade(next.projectId);
    if (id && id !== projectId) { destinationTouched.current = true; setProjectId(id); }
    // A draft saved with a project, by the page under this form or by another tab: nothing shown here changes.
    const same = !another && next.brief === brief && shown.join() === references.join();
    // This form's own text without a change of kind or size, such as its words alone cleared: those on screen stay.
    // Clear draft names no size, so that one goes.
    const kind = same || (own && next.discipline === content.discipline) ? discipline : next.discipline;
    const sizeStays = same || (own && "size" in next && next.size === content.size && next.dimensions === content.dimensions);
    const named = follows && !same && !ownProject(next) ? next.newName : null;
    setAsShown((was) => ({ kind, sizes: sizeStays ? given : size, title: named ?? (next.newName === newProjectTitle ? newProjectTitle : was.title) }));
    if (same) return;
    setBrief(next.brief); setDiscipline(kind);
    setReferences(shown); setPictureNames((names) => ({ ...names, ...namesOf(next) }));
    if (!sizeStays) {
      setSizes(size); setTyped({}); setShowings((n) => n + 1);
      if (!sameSizes(size, given)) setTemplate(null);
    }
    if (named !== null) { destinationTouched.current = true; setProjectId(NEW_PROJECT); setNewProjectTitle(named); }
  };
  const kept = useKeptBrief(user?.id, draft, { content, apart: opening.apart, take });
  /** The words alone: pictures, size and project stay. */
  const clearBrief = () => kept.clear({ ...content, brief: "" });
  /** A refused request or an old parts list has filled the form, and these are its words now. */
  const refilled = (words: string) => {
    const there = kept.refilled(words);
    if (there === undefined) return;
    const shown = there ? picturesOf(there, opening.projectId) : [];
    setHeld(there && { draft: there, shown });
    if (there) { setReferences(shown); setPictureNames(namesOf(there)); }
  };
  /**
   * The sheet closes, or another scene opens: words no scene holds stay as
   * this device's draft, where there is room for them. Returns why they cannot, or nothing.
   */
  const keepWords = (): string => {
    if (!brief.trim()) return "";
    const there = readKeptBrief(user?.id);
    if (there?.brief === brief || (!there && kept.keep())) return "";
    return there && kept.another ? "Another draft is kept on this device" : "This browser keeps no drafts";
  };
  const lostWords = (why: string) => `${why}, so the brief you typed here would be lost. Start blank keeps it with a scene; or clear it first. Nothing was created.`;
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
      keptProjectMade(user?.id, newProjectTitle, id);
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
    ...free, mounted, user, units, navigate, parameters, brief, setBrief, keepWords, lostWords, view, setView,
    kept, clearBrief, showings, refilled, openedWith: { project: !!initial.projectId || !!initial.newProject, words: !!initial.brief?.trim(), input: !!initial.speak || !!initial.sketch },
    projectsQuery, projects, setProjectsMoved, refreshProjects, projectId, setProjectId, ensureProject,
    typedName, setTypedName, destination, destinationId, destinationReady, destinationMissing, destinationTouched, destinationRestored, destinationPicks, setDestinationPicks,
    newProjectTitle, setNewProjectTitle, newProjectCategory, setNewProjectCategory, discipline, setDiscipline, references, setReferences, pictureName, setPictureNames,
    sizes, setSizes, setSize, setTyped, setAsShown, keepSizes, given, roomSize, template, setTemplate, emptySize, invalidSizes, droppedSizes, sizeRefusal, partsSizeRefusal, projectsMoved,
    busy, setBusy, error, setError,
  };
}
function BreakdownFlow({
  initial,
  onClose,
  isCurrent,
  beforeClose,
  drawn,
  askFirst,
}: {
  initial: NewSceneInput;
  onClose: () => void;
  isCurrent: () => boolean;
  beforeClose: MutableRefObject<(() => Promise<boolean>) | null>;
  /** Whether the sketch board holds a drawing that is not in the brief. A ref: Escape right after a stroke must already see it. */
  drawn: MutableRefObject<boolean>;
  /** Set here: asks before anything that is only in this form goes with it. */
  askFirst: MutableRefObject<AskFirst>;
}) {
  const recovery = useFreeSceneRecovery();
  useCreationSheetOpen();
  const form = useSceneForm(initial);
  const { mounted, units, brief, projectsQuery, view, setView, busy, error, setError, references } = form;
  const briefHelpId = useId();
  const parts = usePartsDraft(form, { onClose, isCurrent, beforeClose, askFirst });
  const {
    breakdown, reading, closeRefused, discardEdits, price, priceQuery, priceReady, assistanceAvailable, assistanceReason, retry,
  } = parts;
  const creation = useSceneCreation(form, { initial, onClose, isCurrent, recovery, askFirst });
  const { pendingCreation, attempt, creationCheck, firstReplyDue, creationStart, canCreate, empty, startOver } = creation;
  const images = useReferenceImages(form);
  const { uploading } = images;
  const board = useSketchBoard({ open: !!initial.sketch, drawn, mounted, images, onWords: (words, told) => speech.addWords(words, told) });
  // A recording ends whenever its Stop button cannot be pressed: another step or
  // view, a request on its way or without a reply, or the sketch board over the brief.
  const speakShown = view === "write" && !board.sketching && !busy && !pendingCreation;
  const speech = useBriefSpeech(form, speakShown);
  const leaveQuestion = useLeaveQuestion(askFirst, {
    form, speech, drawn, uploading,
    held: [initial.brief, breakdown?.brief, form.freeRequest?.input.brief, pendingCreation?.brief, ...recovery.refusedCreations.map(({ request }) => request.brief)],
    heldPictures: [...(initial.referenceKeys ?? []), ...(breakdown?.referenceKeys ?? [])],
  });
  // The control that led to another step is gone with its step: focus goes on to the new one.
  const heading = useRef<HTMLHeadingElement>(null), shown = useRef(view);
  useEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    (view === "write" ? speech.briefField.current : heading.current)?.focus();
  }, [view]);
  // While the form's own first request is on its way the form stays, busy: it
  // is not unconfirmed until the reply is known to be missing.
  if (pendingCreation && !firstReplyDue) return <>
    <InterruptedCreation request={pendingCreation} projects={projectsQuery.data} failure={attempt?.failure ?? null} failures={attempt?.failures ?? 0}
      check={creationCheck} busy={busy} error={busy ? "" : attempt?.error ?? ""} onRetry={() => void empty()} onStartOver={() => void startOver()} />
    {leaveQuestion}
  </>;
  // What Start blank does with what was filled in.
  const blankNote = `No model call for an empty scene${brief.trim() ? " · the brief is kept with it" : ""}${references.length ? ` · its ${references.length === 1 ? "reference image is" : `${references.length} reference images are`} not attached` : ""}`;
  const overlays = <>
    {speech.speechNote.note}
    <SketchDialog board={board} error={error} />
    {leaveQuestion}
  </>;
  const refused = error && <><ErrorMessage message={error} />{closeRefused > 0 && <Button variant="outline" onClick={() => { discardEdits(); onClose(); }}>Discard unsaved edits and close</Button>}</>;
  if (view === "write") return (
    <>
      <SceneFormFields form={form} creation={creation} parts={parts} images={images} speech={speech} helpId={briefHelpId} blankNote={blankNote}
        error={refused}
        focusStart={!!initial.start || !!initial.refusedRequestId || form.destinationRestored.current}
        onSketch={(key) => { setError(""); board.openBoard(key); }} />
      {overlays}
    </>
  );
  const steps = (
    <nav className="flex flex-wrap gap-x-6 gap-y-1 border-b pb-3" aria-label="New scene steps">
      {(["write", "review", "parts"] as const).map((step, i) => (
        <span key={step} aria-current={view === step ? "step" : undefined} className={view === step ? "text-primary" : "text-muted-foreground"}>
          {i + 1} / {["Brief", "Review", "Parts and sizes"][i]}
        </span>
      ))}
    </nav>
  );
  if (view === "review") return (
    <div className="py-5 space-y-5 text-xs font-mono">
      {steps}
      <h2 ref={heading} data-step tabIndex={-1} className="font-serif text-2xl outline-none">Check your brief</h2>
      <ReviewStep form={form} creation={creation} parts={parts} uploading={uploading} heard={speech.heard?.trim()} heading={heading} blankNote={blankNote} error={refused}
        onBack={() => { form.keepSizes(); setView("write"); }} />
      {overlays}
    </div>
  );
  return (
    <div className="py-5 space-y-5 text-xs font-mono">
      {steps}
      <h2 ref={heading} tabIndex={-1} className="font-serif text-2xl outline-none">Parts and sizes</h2>
      {overlays}
      {!reading && breakdown?.status === "draft" ? (
        <PartsStep form={form} creation={creation} parts={parts} images={images} breakdown={breakdown} brief={writtenBrief(breakdown.brief)} blankNote={blankNote} error={refused} />
      ) : <>
        <PriceAlert parts={parts} />
        {refused && <div role="alert" className="border border-destructive p-3 whitespace-pre-wrap break-words">{refused}</div>}
        {reading || breakdown?.status === "working" ? (
          <p role="status">Working · extracting scene elements…</p>
        ) : (
          <div data-testid="breakdown-failed" className="space-y-3">
            <div>No breakdown available. {breakdown?.error && <ErrorMessage message={breakdown.error} />}</div>
            <p className="text-sm text-muted-foreground">
              Nothing was added to a scene. {assistanceAvailable
                ? "A model or validation failure can be retried as is; a brief that is too short needs editing first."
                : assistanceReason} The review has the free ways to go on.
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <Button variant="outline" onClick={() => setView("write")}>
                Edit brief and retry
              </Button>
              <Button variant="outline" onClick={() => setView("review")}>Back to the review</Button>
              {breakdown?.status === "failed" && assistanceAvailable && price && !priceQuery.isError && (
                <Button disabled={busy || !priceReady} onClick={() => void retry()} data-testid="button-retry-breakdown">
                  Retry this brief · {price.credits} {price.unit}
                </Button>
              )}
            </div>
          </div>
        )}
        <div className="border-t pt-4 flex flex-col sm:flex-row gap-3 sm:justify-between sm:items-center">
          <Button variant="outline" disabled={busy} onClick={() => setView("write")}>
            Back to the brief
          </Button>
          <span className="text-muted-foreground sm:ml-auto">{blankNote}</span>
          <Button variant="outline" disabled={!canCreate("blank")} onClick={() => void empty()}>
            {firstReplyDue && creationStart === "blank" ? "Creating…" : "Start blank · free"}
          </Button>
        </div>
      </>}
    </div>
  );
}
