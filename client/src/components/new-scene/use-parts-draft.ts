import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { useDebouncedCallback } from "@/hooks/use-debounce";
import { useAssistanceAvailability } from "@/hooks/use-assistance-availability";
import { useShortcut } from "@/lib/shortcuts";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { keptBriefUsed } from "@/lib/kept-brief";
import { shownAccount } from "@/lib/shown-account";
import { createFreeBreakdown, FreeDraftError, freeBreakdownRequestSchema, type FreeBreakdownRequest } from "@/lib/free-breakdown";
import { beginFirstSteps } from "@/components/studio/first-steps-model";
import { deterministicBreakdown } from "@shared/deterministic-breakdown";
import { breakdownSummary, type Breakdown, type BreakdownRow } from "@shared/breakdown";
import { NO_BRIEF_TEXT, type SceneCreation } from "@shared/scene-creation";
import type { Scene } from "@shared/scene";
import type { User } from "@shared/schema";
import { briefReady, checkBrief } from "./brief-check";
import { NEW_PROJECT, refusal } from "./use-scene-creation";
import type { NewSceneInput, SceneForm } from "./new-scene-sheet";
const breakdownTypes = ["set", "prop", "light", "people"] as const;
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
export const written = (brief: string) => brief === NO_BRIEF_TEXT ? "" : brief;
/** Where this tab keeps the last run of a project. */
const runKey = (id: string) => `breakdown-draft:${id}`;
const storedRun = (projectId: string) => { try { return sessionStorage.getItem(runKey(projectId)); } catch { return null; } };
/** The answer when the destination was deleted elsewhere, or is no longer the caller's. */
const projectGone = (reason: string) => reason === "Project not found";
/** The free draft request that has no answer yet, stored so the same one is sent again. */
export function useFreeRequest(user: User | null | undefined) {
  const freeRequestKey = `free-breakdown-request:${user?.id ?? "unknown"}`;
  const [freeRequest, setFreeRequest] = useState<FreeBreakdownRequest | null>(() => {
    try { return freeBreakdownRequestSchema.parse(JSON.parse(sessionStorage.getItem(freeRequestKey) ?? "null")); }
    catch { return null; }
  });
  return {
    freeRequest,
    keepFreeRequest: (request: FreeBreakdownRequest) => {
      sessionStorage.setItem(freeRequestKey,JSON.stringify(request));
      setFreeRequest(request);
    },
    dropFreeRequest: () => { sessionStorage.removeItem(freeRequestKey); setFreeRequest(null); },
  };
}
export type PartsDraft = ReturnType<typeof usePartsDraft>;
/** The parts draft: its price, its start (assisted or free), its edits and saves, and its confirmation. */
export function usePartsDraft(form: SceneForm, { initial, onClose, isCurrent, beforeClose, pendingCreation }: {
  initial: NewSceneInput;
  onClose: () => void;
  isCurrent: () => boolean;
  beforeClose: MutableRefObject<(() => Promise<boolean>) | null>;
  pendingCreation: SceneCreation | null;
}) {
  const {
    mounted, user, navigate, freeRequest, keepFreeRequest, dropFreeRequest, brief, setBrief, keptText, sendBrief, keepWords,
    projectId, setProjectId, destinationId, destinationTouched, destinationRestored, destinationPicks, ensureProject, refreshProjects,
    discipline, setDiscipline, references, setReferences, roomSize, partsSizeRefusal, setTyped,
    view, setView, busy, setBusy, setError, setPrecheck,
  } = form;
  const [breakdown, setBreakdown] = useState<Breakdown | null>(null),
    [saving, setSaving] = useState(false),
    [hover, setHover] = useState<number | null>(null),
    [closeRefused, setCloseRefused] = useState(false);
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
  // Until it is settled whether the brief it was opened with starts by itself, no button offers the same run.
  const [starting, setStarting] = useState(!!initial.startBreakdown);
  const settleStart = () => { started.current = true; setStarting(false); };
  useEffect(() => { if (pendingCreation) settleStart(); }, [pendingCreation]);
  // What an answer that arrives late finds in the form.
  const now = useRef({ words: false, writing: false });
  now.current = { words: !!brief.trim() || references.length > 0, writing: view === "write" && !busy };
  /** The chosen project is gone (#514): say so and ask again, instead of offering it a second time. */
  const chooseAgain = () => {
    setError(refusal(404, ""));
    destinationTouched.current = true;
    setProjectId("");
    setView("write");
    refreshProjects();
  };
  /** Show a stored parts draft. Its own brief fills only an empty form: typed words stay in theirs. */
  const openDraft = (draft: Breakdown) => {
    setTyped({}); // the fields open again with the accepted sizes
    if (!now.current.words) {
      setBrief(written(draft.brief));
      keptText.current = undefined;
      setDiscipline(draft.discipline);
      setReferences(draft.referenceKeys);
    }
    setBreakdown(draft);
    setView("parts");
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
      setView("write");
      return;
    }
    setPrecheck(null);
    if (partsSizeRefusal) { setError(partsSizeRefusal); setView("write"); return; }
    if (!assistanceAvailable) { setError(assistanceReason); return; }
    if (!priceReady) {
      setError("Breakdown price unavailable. Retry the price before starting.");
      return;
    }
    if (!destinationId) {
      setError("Choose a project for the scene");
      setView("write");
      return;
    }
    setBusy(true);
    setError("");
    setView("parts");
    let id: string;
    try {
      id = await ensureProject();
    } catch (e) {
      setError(e instanceof Error ? serverReason(e.message) : "Could not create the project");
      setView("write");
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
        ...(roomSize ? { fixedDimensions: roomSize } : {}),
      }, shownAccount(user?.id));
      const b = (await res.json()) as Breakdown;
      setBreakdown(b);
      remember(runKey(id), b.id);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Breakdown failed";
      if (projectGone(errorText(message))) { chooseAgain(); return; }
      setError(errorText(message));
      // The run is stored as failed; load it so the failed state can retry it.
      const failedId = failedBreakdownId(message);
      if (failedId) remember(runKey(id), failedId);
      if (failedId && isCurrent()) {
        await apiRequest("GET", `/api/breakdowns/${failedId}`)
          .then((r) => r.json())
          .then((b: Breakdown) => setBreakdown(b))
          .catch(() => undefined);
      }
    } finally {
      setBusy(false);
    }
  }, [destinationId, ensureProject, brief, discipline, references, roomSize?.width, roomSize?.depth, roomSize?.height, partsSizeRefusal, priceReady, isCurrent, remember, assistanceAvailable, assistanceReason]);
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
    if (!freeRequest && partsSizeRefusal) { setError(partsSizeRefusal); setView("write"); return; }
    // The user has chosen free authoring. A late availability/quote reply
    // must never revive the earlier assisted-entry intent over this draft.
    settleStart();
    setError(""); setBusy(true);
    try {
      let request = freeRequest;
      if (!request) {
        if (!destinationId) throw new Error("Choose a project for the draft");
        if (method === "deterministic") deterministicBreakdown(brief); // Refuse missing scale before a project write.
        const id = await ensureProject();
        const input = { projectId: id, requestId: crypto.randomUUID(), brief: brief.trim() ? brief : "Manual scene elements", discipline,
          ...(roomSize ? {fixedDimensions: roomSize} : {}) };
        request = method === "deterministic" ? { method, input } : {method, input:{...input,rows:[{
          element:"New element",type:"set",quantity:1,size:{width:1,depth:1,height:1},material:"",sourcePhrase:null,
        }]}};
        keepFreeRequest(request);
      }
      if (request.input.brief === brief) sendBrief(brief);
      const draft = await createFreeBreakdown(request, undefined, user?.id);
      dropFreeRequest();
      remember(runKey(draft.projectId),draft.id);
      if (!mounted.current || !isCurrent()) return;
      if (draft.status === "confirmed" && draft.sceneId) { navigate(`/studio/${draft.sceneId}`); onClose(); return; }
      openDraft(draft); setProjectId(draft.projectId);
    } catch (error) {
      if (error instanceof FreeDraftError && !error.uncertain) dropFreeRequest();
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
      settleStart(); return;
    }
    if ((priceReady && assistanceAvailable) || !briefReady(brief)) {
      settleStart();
      void start();
    }
  }, [initial.startBreakdown, start, priceReady, brief, freeRequest, assistance.isError, assistance.isSuccess, assistanceAvailable]);
  useEffect(() => {
    if (!projectId || projectId === NEW_PROJECT || now.current.words) return;
    // A project the sheet chose by itself opens nothing; an entry's project or
    // the person's choice does.
    if (!destinationTouched.current || destinationRestored.current) return;
    const id = storedRun(projectId);
    if (!id) return;
    let active = true;
    apiRequest("GET", `/api/breakdowns/${id}`)
      .then((r) => r.json())
      .then((b: Breakdown) => {
        // Reopening a pending brief run restores its step (#6, #353): it is
        // never charged twice. Words typed meanwhile stay; the form offers the list.
        if (!active) return;
        if (b.status === "confirmed") sessionStorage.removeItem(runKey(projectId));
        else if (now.current.writing && !now.current.words) openDraft(b);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectId, destinationPicks]);
  // The chosen project's list that is not on screen: the one opened here, or the one this tab last stored.
  const unfinishedId = breakdown?.projectId === projectId ? breakdown.id : projectId && projectId !== NEW_PROJECT ? storedRun(projectId) : null;
  // The tab keeps one list for each project, so another would put this one out of reach. A failed run holds no rows to lose.
  const replacesList = !!unfinishedId && !(breakdown?.id === unfinishedId && breakdown.status === "failed");
  const openUnfinished = async () => {
    if (busy || !unfinishedId) return;
    setError("");
    if (breakdown?.id === unfinishedId) { setView("parts"); return; }
    setBusy(true);
    try {
      const draft = (await (await apiRequest("GET", `/api/breakdowns/${unfinishedId}`)).json()) as Breakdown;
      if (!mounted.current || !isCurrent()) return;
      if (draft.status !== "confirmed") { openDraft(draft); return; }
      sessionStorage.removeItem(runKey(projectId));
      setError("That parts list is a scene already. Find it in its project.");
    } catch (e) {
      if (errorStatus(e) === 404) sessionStorage.removeItem(runKey(projectId));
      if (mounted.current) setError(e instanceof Error ? serverReason(e.message) : "Could not open the parts list");
    } finally { if (mounted.current) setBusy(false); }
  };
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
    // Words this list was not made from stay as this device's draft.
    const lost = brief.trim() === written(latest.current.brief).trim() ? "" : keepWords();
    if (lost) { setError(lost); return; }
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
      sessionStorage.removeItem(runKey(latest.current.projectId));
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
  }, [busy, saveNow, keepWords, navigate, onClose, isCurrent, user?.id]);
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
    enabled: () => view === "confirm" && !busy && breakdown?.status === "draft",
  });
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
  return {
    breakdown, saving, hover, setHover, closeRefused, summary, typeCounts, change, addRow, deleteRow, editRow,
    price, priceQuery, priceReady, assistanceAvailable, assistanceReason, saveNow, starting, start, retry, startFree, confirm, confirmButton,
    unfinished: !!unfinishedId, replacesList, openUnfinished,
  };
}
