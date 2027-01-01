import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { lookUpCreation, useCreationCheck, type useFreeSceneRecovery } from "@/lib/free-scene-recovery";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { keptBriefUsed, keptProjectMade } from "@/lib/kept-brief";
import { shownAccount } from "@/lib/shown-account";
import { proposedSceneName } from "@/lib/scene-name";
import { beginFirstSteps } from "@/components/studio/first-steps-model";
import { FREE_SAMPLES, MAX_BRIEF_LENGTH, sceneCreationSchema, type SceneCreation } from "@shared/scene-creation";
import { HARBOUR_LIGHT_SIZE } from "@shared/harbour-light";
import type { Scene } from "@shared/scene";
import type { DashboardScene } from "@shared/schema";
import { SAMPLE, type CreationFailure, type CreationStart } from "./creation-panel";
import type { AskFirst } from "./leave-question";
import { axes, type Axis, type NewSceneInput, type SceneForm } from "./new-scene-sheet";
/** Select value for the project that newProject describes, before it exists. */
export const NEW_PROJECT = "new";
/** Answers that may pass later with the same request: signed out, too many requests. */
const waits = (status?: number) => status === 401 || status === 429;
/** The server answered no, and the same request would get the same answer. 408
 * and 425 say nothing certain about an earlier arrival, so they stay unknown. */
const refusedForGood = (status?: number) =>
  status !== undefined && status >= 400 && status < 500 && !waits(status) && status !== 408 && status !== 425;
/** Why a creation was refused, in plain words. */
export function refusal(status: number | undefined, message: string): string {
  if (status === 401 && message.includes("another account")) return "This browser is now signed in to another account, so nothing was created there. Sign in to this account again, then retry. Your choices are kept.";
  if (status === 401) return "Your session has ended. Sign in again, then retry. Your choices are kept.";
  if (status === 429) return "Too many requests. Wait a minute, then retry. Your choices are kept.";
  if (status === 403) return "Scenographist does not allow this account to create the scene. Nothing was created. Your choices are kept.";
  if (status === 404) return "The project for this scene was not found; it may have been deleted. Nothing was created. Choose another destination.";
  if (status === 409) return "This did not match the request already sent. Nothing was created. Your choices are kept; create again.";
  return `${serverReason(message).replace(/[.\s]+$/, "")}. Nothing was created. Your choices are kept.`;
}
/** The free creation of a scene (#353): its name, its one request, and what became of that request. */
export function useSceneCreation(form: SceneForm, { initial, onClose, isCurrent, recovery, askFirst }: {
  initial: NewSceneInput;
  onClose: () => void;
  isCurrent: () => boolean;
  recovery: ReturnType<typeof useFreeSceneRecovery>;
  askFirst: MutableRefObject<AskFirst>;
}) {
  const {
    mounted, user, navigate, projectsQuery, brief, setBrief, refilled, keepWords, lostWords, view, setView, setProjectsMoved, refreshProjects,
    destinationId, destinationReady, setProjectId, destinationTouched, destinationRestored, newProjectTitle, setNewProjectTitle, newProjectCategory, setNewProjectCategory,
    discipline, setDiscipline, given, setSizes, setTyped, setAsShown, setTemplate, emptySize, invalidSizes, sizeRefusal, busy, setBusy, setError, typedName, setTypedName,
  } = form;
  const {pendingCreation,setPendingCreation,isCreationPending,clearCreation,isCreationOwner,settleCreation,recoveredCreation,refusedCreations,refuseCreation,openedCreation,beginAttempt,attemptsOf}=recovery;
  // #543: a request found unconfirmed when the sheet opens is looked up once;
  // after that, Retry in this sheet is what settles it.
  const [checkStored, setCheckStored] = useState(!!pendingCreation);
  const creationCheck = useCreationCheck(checkStored);
  // The request whose choices the form still holds.
  const held = useRef<string>();
  const holds = (requestId?: string) => !!requestId && held.current === requestId;
  // The start the form was opened for, or was last pressed or refused.
  const [creationStart, setCreationStart] = useState<CreationStart>(initial.start ?? "blank");
  // What this sheet's own attempts of one request came to. It is read only
  // while that request is the stored one, so whatever settles the request,
  // here or behind the sheet, also ends what was said about it (#543).
  const [attempted, setAttempted] = useState<{ requestId: string; failures: number; failure: CreationFailure; error: string } | null>(null);
  const attempt = attempted && attempted.requestId === pendingCreation?.requestId ? attempted : null;
  // The stored request this sheet speaks for. An earlier refusal is one only
  // when the person continues it: any other opening keeps the project and
  // start it was opened with, and the refused choices stay on the page.
  const shownRequest = useRef(initial.refusedRequestId);
  const named = !!typedName?.trim();
  const scenesQuery = useQuery<DashboardScene[]>({ queryKey: ["/api/dashboard/scenes"], enabled: view === "write" || !brief.trim(), staleTime: 0 });
  // A proposed name waits for the names in use, so it is not one of them and
  // does not change under the person. A typed name never waits.
  const readingNames = !named && scenesQuery.isFetching && projectsQuery.data?.length !== 0;
  const proposed = (base?: string) => readingNames ? "" : proposedSceneName(
    (scenesQuery.data ?? []).filter(scene => scene.projectId === destinationId).map(scene => scene.title), base);
  /** A blank scene is named by its brief. The sample never is: it carries none of the person's words. */
  const nameFor = (start: CreationStart) => typedName?.trim()
    || (start === "blank" ? brief.trim().replace(/\s+/g, " ").slice(0, 80).trim() || proposed() : proposed(FREE_SAMPLES[start].label));
  const sceneName = typedName ?? nameFor("blank");
  const nameNote = readingNames
    ? `Reading the names in use… ${brief.trim() ? "The sample waits for them." : `Start blank waits for a name; ${view === "review" ? "go back to the brief and type one" : "type one"} under More options to go on.`}`
    : !named && !brief.trim() && scenesQuery.isError && !scenesQuery.data && destinationId !== NEW_PROJECT
      ? "The names in use could not be read, so this one may already be taken."
      : undefined;
  const canCreate = (start: CreationStart) => !busy && destinationReady && !invalidSizes.length && !!nameFor(start);
  // One guard for click, key and a rapid double submit: one request at a time.
  const sending = useRef(false);
  /** Put a refused request's choices back in the form when no form here has them. */
  const restoreChoices = (request: SceneCreation, projectExists: boolean) => {
    if (!holds(request.requestId)) {
      // A typed brief stays. The refused one then stays with its notice, also once these choices are sent again.
      const otherBrief = !!request.brief && !!brief.trim() && request.brief !== brief;
      held.current = otherBrief ? undefined : request.requestId;
      if (request.brief && !brief.trim()) setBrief(request.brief);
      refilled(brief.trim() ? brief : request.brief ?? "");
      setView("write");
      destinationRestored.current = true;
      // The form offers one sample: an earlier one starts from it instead, under its name and at a size it fits.
      const replaced = !!request.sample && request.sample !== SAMPLE;
      setTypedName(replaced && request.title === FREE_SAMPLES[request.sample!].label ? FREE_SAMPLES[SAMPLE].label : request.title);
      setDiscipline(request.discipline);
      setCreationStart(request.sample ? SAMPLE : "blank");
      const { bounds } = request;
      const least = replaced ? HARBOUR_LIGHT_SIZE : { width: 0, depth: 0, height: 0 };
      // A size the request names as assumed was an empty field, and one from the project's venue may as well be:
      // it is sent the same again. That is known for a new project, or once the list is read. A request from
      // before the names holds a default size without saying who gave it: that comes back empty too.
      const known = request.project.kind === "new" || !!projectsQuery.data;
      const project = request.project.kind === "new" ? NEW_PROJECT : request.project.id;
      const sizes: Partial<Scene["bounds"]> = Object.fromEntries(axes.map((axis) => [axis, Math.max(bounds[axis], least[axis])])
        .filter(([axis, value]) => {
          const empty = emptySize(axis as Axis, project);
          return !request.assumedBounds?.includes(axis as Axis)
            && !(known && value === empty.value && (empty.fromVenue || !request.assumedBounds));
        }));
      setSizes(sizes);
      // Beside the draft's own words these choices are shown, not written: the draft keeps its own.
      setAsShown((was) => ({ sizes, kind: request.discipline, title: request.project.kind === "new" ? request.project.title : was.title }));
      setTyped({}); setTemplate(null);
      destinationTouched.current = true;
      setProjectId(request.project.kind === "new" ? NEW_PROJECT : request.project.id);
      if (request.project.kind === "new") { setNewProjectTitle(request.project.title); setNewProjectCategory(request.project.category); }
    }
    // Its new project was saved with it: the list offers that one, not a second.
    if (projectExists && request.project.kind === "new") destinationTouched.current = false;
  };
  /** Why it was refused and, when a typed brief kept its place, where the refused one is. */
  const refusedText = (request: SceneCreation, reason: string) => holds(request.requestId) || !request.brief ? reason
    : `${reason} The brief you typed stays here. The refused scene's own brief stays with its notice on Scenes.`;
  // The request this sheet shows can also be settled from outside it.
  useEffect(() => {
    if (pendingCreation) { shownRequest.current = pendingCreation.requestId; return; }
    const shown = shownRequest.current;
    if (!shown) return;
    const refused = refusedCreations.find(({ request }) => request.requestId === shown);
    if (refused) {
      restoreChoices(refused.request, false);
      setError(refusedText(refused.request, refused.reason));
    } else if (recoveredCreation?.requestId === shown) setProjectsMoved(true);
    shownRequest.current = undefined;
  }, [pendingCreation, refusedCreations, recoveredCreation]);
  /**
   * The one free creation operation (#353): Start blank and the free sample,
   * from every page, send POST /api/scenes/create. The request is stored
   * before it is sent, so a lost acknowledgement retries the same request id
   * (no duplicate) and Cancel before sending writes nothing.
   */
  const empty = async (start: CreationStart = "blank", agreed = false) => {
    if (sending.current) return;
    if (!pendingCreation) {
      // The whole brief stays with the scene (#362), so one that is too long is refused, never cut.
      if (start === "blank" && brief.length > MAX_BRIEF_LENGTH) {
        setError(`This brief has ${brief.length} characters and a scene keeps at most ${MAX_BRIEF_LENGTH}. Shorten it, then create again. Nothing was created.`);
        return;
      }
      if (!destinationId || (destinationId === NEW_PROJECT && !newProjectTitle.trim())) {
        setError(destinationId === NEW_PROJECT ? "Enter a project name" : "Choose a project for the scene");
        return;
      }
      if (sizeRefusal) { setError(sizeRefusal); return; }
      // The sample takes none of the person's words, so they stay as this device's draft.
      const lost = start === "blank" ? "" : keepWords();
      if (lost) { setError(lostWords(lost)); return; }
      if (!agreed && askFirst.current(start === "blank" ? "blank" : "sample", () => void empty(start, true))) return;
      setCreationStart(start);
    }
    sending.current = true;
    setBusy(true);
    setError("");
    setCheckStored(false);
    let sent: string | null = null;
    let ended: ReturnType<typeof beginAttempt> | undefined;
    try {
      const request = pendingCreation ?? sceneCreationSchema.parse({
        requestId: crypto.randomUUID(),
        project: destinationId === NEW_PROJECT
          ? { kind: "new", title: newProjectTitle.trim(), category: newProjectCategory }
          : { kind: "existing", id: destinationId },
        title: nameFor(start) || "Untitled scene",
        discipline,
        // The sample's rooms do not fit a smaller size, such as a template's: it gets the least one that holds them.
        bounds: Object.fromEntries(axes.map((axis) => [axis, Math.max(given[axis] ?? emptySize(axis).value, start === "blank" ? 0 : HARBOUR_LIGHT_SIZE[axis])])),
        ...(start !== "blank" ? { sample: start } : {
          ...(brief.trim() ? { brief } : {}),
          assumedBounds: axes.filter((axis) => given[axis] === undefined && !emptySize(axis).fromVenue),
        }),
      });
      // Persist before dispatch. Closing the sheet or losing its acknowledgement
      // must retry the same operation, including its original inputs.
      if (!pendingCreation) {
        setPendingCreation(request, held.current);
        held.current = request.requestId;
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
            // Asked again on the form, never replaced by the next project in the list.
            if (status === 404) { destinationTouched.current = true; setProjectId(""); setView("write"); }
            setError(outcome.state === "deleted"
              ? "This scene was saved earlier and has been deleted since. Your choices are kept in this form; create again to start a new scene."
              : refusedText(request, refusal(status, (e as Error).message)));
            return;
          }
        }
        throw e;
      }
      const scene = (await res.json()) as Scene;
      ended(true);
      keptBriefUsed(user?.id, request.brief);
      if (request.project.kind === "new") keptProjectMade(user?.id, request.project.title, scene.projectId);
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
    if (holds(pendingCreation.requestId)) held.current = undefined;
    setBusy(false); setError("");
    refreshProjects();
  };
  // The first reply of a creation this sheet just sent is still due: the brief stays on screen meanwhile.
  const firstReplyDue = busy && !attempt && holds(pendingCreation?.requestId);
  return {
    pendingCreation, attempt, creationCheck, firstReplyDue, sceneName, nameFor, nameNote,
    creationStart, canCreate, empty, startOver,
  };
}
