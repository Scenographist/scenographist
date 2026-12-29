import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { lookUpCreation, useCreationCheck, type useFreeSceneRecovery } from "@/lib/free-scene-recovery";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { keptBriefUsed } from "@/lib/kept-brief";
import { shownAccount } from "@/lib/shown-account";
import { proposedSceneName } from "@/lib/scene-name";
import { beginFirstSteps } from "@/components/studio/first-steps-model";
import { FREE_SAMPLES, MAX_BRIEF_LENGTH, sceneCreationSchema, type SceneCreation } from "@shared/scene-creation";
import { HARBOUR_LIGHT_SIZE } from "@shared/harbour-light";
import type { Breakdown } from "@shared/breakdown";
import { boundsSchema, type Scene } from "@shared/scene";
import type { DashboardScene } from "@shared/schema";
import { SAMPLE, type CreationFailure, type CreationStart } from "./creation-panel";
import type { NewSceneInput, SceneForm } from "./new-scene-sheet";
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
export function useSceneCreation(form: SceneForm, { initial, onClose, isCurrent, recovery, breakdown }: {
  initial: NewSceneInput;
  onClose: () => void;
  isCurrent: () => boolean;
  recovery: ReturnType<typeof useFreeSceneRecovery>;
  breakdown: Breakdown | null;
}) {
  const {
    mounted, user, navigate, projectsQuery, projects, brief, setBrief, sendBrief, mode, setMode, setProjectsMoved, refreshProjects,
    projectId, setProjectId, destinationTouched, destinationRestored, newProjectTitle, setNewProjectTitle, newProjectCategory, setNewProjectCategory,
    discipline, setDiscipline, fixed, setFixed, setDimensions, fixedSize, sizeRefusal,
    step, setStep, busy, setBusy, setError,
  } = form;
  const {pendingCreation,setPendingCreation,isCreationPending,clearCreation,isCreationOwner,settleCreation,recoveredCreation,refusedCreations,refuseCreation,openedCreation,beginAttempt,attemptsOf}=recovery;
  // #543: a request found unconfirmed when the sheet opens is looked up once;
  // after that, Retry in this sheet is what settles it.
  const [checkStored, setCheckStored] = useState(!!pendingCreation);
  const creationCheck = useCreationCheck(checkStored);
  // The request whose choices each of this sheet's forms still holds.
  const held = useRef<{ create?: string; brief?: string }>({});
  const holds = (requestId?: string) => !!requestId && Object.values(held.current).includes(requestId);
  const [creationStart, setCreationStart] = useState<CreationStart>(initial.start ?? "blank");
  // Null until the person names the scene: until then the sheet proposes a
  // name the destination does not already hold.
  const [typedName, setTypedName] = useState<string | null>(null);
  // The brief that came with a refused request's choices (#362).
  const [choicesBrief, setChoicesBrief] = useState<string>();
  // What this sheet's own attempts of one request came to. It is read only
  // while that request is the stored one, so whatever settles the request,
  // here or behind the sheet, also ends what was said about it (#543).
  const [attempted, setAttempted] = useState<{ requestId: string; failures: number; failure: CreationFailure; error: string } | null>(null);
  const attempt = attempted && attempted.requestId === pendingCreation?.requestId ? attempted : null;
  // The stored request this sheet speaks for. An earlier refusal is one only
  // when the person continues it: any other opening keeps the project and
  // start it was opened with, and the refused choices stay on the page.
  const shownRequest = useRef(initial.refusedRequestId);
  // A confirmed-empty account always creates the project with the scene.
  const destinationId = mode === "create" && projectsQuery.data?.length === 0 ? NEW_PROJECT : projectId;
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
  // One guard for click, Enter and a rapid double submit: one request at a time.
  const sending = useRef(false);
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
  // The first reply of a creation this sheet just sent is still due: the brief stays on screen meanwhile.
  const firstReplyDue = busy && !attempt && holds(pendingCreation?.requestId);
  return {
    pendingCreation, attempt, creationCheck, firstReplyDue, destinationId, sceneName, typedName, setTypedName, nameNote,
    creationStart, setCreationStart, choicesBrief, empty, startOver,
  };
}
