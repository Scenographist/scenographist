import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { useDebouncedCallback } from "@/hooks/use-debounce";
import { useAssistanceAvailability } from "@/hooks/use-assistance-availability";
import { useShortcut } from "@/lib/shortcuts";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { toast } from "@/hooks/use-toast";
import { keptBriefUsed } from "@/lib/kept-brief";
import { shownAccount } from "@/lib/shown-account";
import { createFreeBreakdown, FreeDraftError, freeBreakdownRequestSchema, type FreeBreakdownRequest } from "@/lib/free-breakdown";
import { beginFirstSteps } from "@/components/studio/first-steps-model";
import { deterministicBreakdown } from "@shared/deterministic-breakdown";
import { breakdownSummary, type Breakdown, type BreakdownRow } from "@shared/breakdown";
import { briefLongEnough } from "@shared/brief-policy";
import { NO_BRIEF_TEXT } from "@shared/scene-creation";
import { withoutRows, type RoomDraft } from "@shared/drawing/rooms";
import type { Scene } from "@shared/scene";
import type { User } from "@shared/schema";
import { NEW_PROJECT, refusal } from "./use-scene-creation";
import { assumedAxes, type PartRow } from "./size-source";
import type { AskFirst } from "./leave-question";
import { paidRequest, priceChanged } from "@/lib/paid-request";
import type { SceneForm } from "./new-scene-sheet";
const breakdownTypes = ["set", "prop", "light", "people"] as const;
/** GET /api/breakdowns/price: one model call, priced from the #9 table. */
export interface BreakdownPrice {
  state: "known";
  provider: string;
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
/** A list already started for the chosen project: from these same words, from others, or still being read. */
export type StartedList = "same" | "other" | "reading";
export type PartsDraft = ReturnType<typeof usePartsDraft>;
/** The parts draft: its price, its start (assisted or free), its edits and saves, and its confirmation. */
export function usePartsDraft(form: SceneForm, { onClose, isCurrent, beforeClose, askFirst }: {
  onClose: () => void;
  isCurrent: () => boolean;
  beforeClose: MutableRefObject<(() => Promise<boolean>) | null>;
  askFirst: MutableRefObject<AskFirst>;
}) {
  const {
    mounted, user, navigate, freeRequest, keepFreeRequest, dropFreeRequest, brief, setBrief, refilled, openedWith, keepWords, lostWords,
    projectId, setProjectId, destinationId, destinationReady, destinationTouched, destinationRestored, destinationPicks, ensureProject, refreshProjects,
    discipline, setDiscipline, references, setReferences, roomSize, partsSizeRefusal, setTyped,
    typedName, view, setView, busy, setBusy, setError,
  } = form;
  const [breakdown, setBreakdown] = useState<Breakdown | null>(null),
    [saving, setSaving] = useState(false),
    // A model is being asked. The other ways of being busy leave the list on screen.
    [reading, setReading] = useState(false),
    [hover, setHover] = useState<number | null>(null),
    // The last save was turned away: its edits are only here.
    [unsaved, setUnsaved] = useState(false),
    // Counted, so that a second Close refused with the same words is still an event.
    [closeRefused, setCloseRefused] = useState(0);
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
    // Sent only when it was changed here: one stored earlier may not be valid, and would hold up every other edit.
    proposalDirty = useRef(false),
    savingPromise = useRef<Promise<boolean> | null>(null);
  // What an answer that arrives late finds in the form.
  const now = useRef({ words: false, writing: false, brief });
  now.current = { brief, words: !!brief.trim() || references.length > 0, writing: view === "write" && !busy };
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
      setDiscipline(draft.discipline);
      setReferences(draft.referenceKeys);
      // The words of an old list are not the draft's.
      if (written(draft.brief).trim() || draft.referenceKeys.length) refilled(written(draft.brief));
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
    const proposal = proposalDirty.current ? current.proposal : null;
    dirty.current = proposalDirty.current = false;
    setSaving(true);
    const task = (async () => {
      try {
        const rows = current.rows.map(({ source, assumed, ...row }) => row);
        const result = await apiRequest(
          "PATCH",
          `/api/breakdowns/${current.id}`,
          // #6: the stamp of the draft as this sheet last saw it from the
          // Worker; another tab's later edit is refused, not overwritten.
          { rows, header: current.header, ...(proposal ? { proposal } : {}), expectedUpdatedAt: current.updatedAt },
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
        setUnsaved(false);
        setCloseRefused(0);
        return true;
      } catch (e) {
        dirty.current = true;
        if (proposal) proposalDirty.current = true;
        setUnsaved(true);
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
  // The parts list and the drawn rooms on screen, whose size fields hold what is typed until they are left.
  const table = useRef<HTMLDivElement>(null), roomsBox = useRef<HTMLDivElement>(null);
  /** Take the size being typed, as leaving its field does. One that cannot be read stops the way on and gets the focus. */
  const takeSizes = useCallback(() => {
    const fields = [table, roomsBox].flatMap(({ current }) => Array.from(current?.querySelectorAll("input") ?? []));
    fields.find((field) => field === document.activeElement)?.blur();
    const unread = fields.find((field) => field.validity.customError);
    unread?.focus();
    return !unread;
  }, []);
  useEffect(() => {
    const close = async () => {
      takeSizes();
      const saved = await saveNow();
      if (!saved) setCloseRefused((times) => times + 1);
      return saved;
    };
    beforeClose.current = close;
    return () => {
      if (beforeClose.current === close) beforeClose.current = null;
      // Another opening can take this sheet's place before the delayed save has run.
      if (dirty.current) void saveNow();
    };
  }, [beforeClose, takeSizes, saveNow]);
  const debounceSave = useDebouncedCallback(
    useCallback(() => {
      void saveNow();
    }, [saveNow]),
    450,
  );
  function change(next: Breakdown) {
    if (next.proposal !== latest.current?.proposal) proposalDirty.current = true;
    latest.current = next;
    setBreakdown(next);
    dirty.current = true;
    debounceSave();
  }
  const ask = (asking: boolean) => { setBusy(asking); setReading(asking); };
  /** The one paid call. Only the button that shows its price starts it. */
  const start = async () => {
    if (busy || !briefLongEnough(brief) || partsSizeRefusal || !assistanceAvailable || !priceReady || !destinationReady) return;
    ask(true);
    setError("");
    setView("parts");
    let id: string;
    try {
      id = await ensureProject();
    } catch (e) {
      setError(e instanceof Error ? serverReason(e.message) : "Could not create the project");
      setView("review");
      ask(false);
      return;
    }
    try {
      const res = await paidRequest("/api/breakdowns", {
        projectId: id,
        brief,
        discipline,
        referenceKeys: references,
        ...(roomSize ? { fixedDimensions: roomSize } : {}),
      }, price, shownAccount(user?.id));
      const b = (await res.json()) as Breakdown;
      setBreakdown(b);
      remember(runKey(id), b.id);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Breakdown failed";
      if (projectGone(errorText(message))) { chooseAgain(); return; }
      setError(errorText(message));
      if (priceChanged(e)) void priceQuery.refetch();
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
      ask(false);
    }
  };
  const retry = useCallback(async () => {
    if (!latest.current || !priceReady || !assistanceAvailable) return;
    ask(true);
    setError("");
    try {
      const res = await paidRequest(`/api/breakdowns/${latest.current.id}/retry`, {}, price);
      setBreakdown((await res.json()) as Breakdown);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Breakdown failed";
      setError(errorText(message));
      if (priceChanged(e)) void priceQuery.refetch();
      await apiRequest("GET", `/api/breakdowns/${latest.current.id}`)
        .then((r) => r.json())
        .then((b: Breakdown) => setBreakdown(b))
        .catch(() => undefined);
    } finally {
      ask(false);
    }
  }, [priceReady, price?.credits, price?.provider, assistanceAvailable]);
  const startFree = async (method: "manual" | "deterministic") => {
    if (busy || (!freeRequest && partsSizeRefusal)) return;
    setError(""); setBusy(true);
    try {
      let request = freeRequest;
      if (!request) {
        if (!destinationId) throw new Error("Choose a project for the draft");
        if (method === "deterministic") deterministicBreakdown(brief); // Refuse missing scale before a project write.
        const id = await ensureProject();
        const input = { projectId: id, requestId: crypto.randomUUID(), brief: brief.trim() ? brief : "Manual scene elements", discipline,
          ...(roomSize ? {fixedDimensions: roomSize} : {}) };
        const size = {width:1,depth:1,height:1};
        request = method === "deterministic" ? { method, input } : {method, input:{...input,rows:[{
          element:"New element",type:"set",quantity:1,size,material:"",sourcePhrase:null,assumedSize:size,
        }]}};
        keepFreeRequest(request);
      }
      const draft = await createFreeBreakdown(request, undefined, user?.id);
      dropFreeRequest();
      remember(runKey(draft.projectId),draft.id);
      if (!mounted.current || !isCurrent()) return;
      if (draft.status === "confirmed" && draft.sceneId) {
        const open = () => { navigate(`/studio/${draft.sceneId}`); onClose(); };
        if (!askFirst.current("open", open)) open();
        return;
      }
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
    if (!projectId || projectId === NEW_PROJECT) return;
    // Opened with words, or to speak or draw on, those come first.
    if (now.current.words && (openedWith.words || (openedWith.input && !destinationPicks))) return;
    // A project the sheet or the kept draft chose by itself opens nothing; an
    // entry's project or the person's choice does.
    if ((!openedWith.project && !destinationPicks) || destinationRestored.current) return;
    const id = storedRun(projectId);
    if (!id) return;
    let active = true;
    apiRequest("GET", `/api/breakdowns/${id}`)
      .then((r) => r.json())
      .then((b: Breakdown) => {
        // Reopening a pending brief run restores its step (#6, #353): it is
        // never charged twice. A list made from other words is offered on the form: the words there stay.
        if (!active) return;
        if (b.status === "confirmed") sessionStorage.removeItem(runKey(projectId));
        else if (now.current.writing && (!now.current.words || written(b.brief).trim() === now.current.brief.trim())) openDraft(b);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectId, destinationPicks]);
  // The chosen project's list that is not on screen: the one opened here, or the one this tab last stored.
  const unfinishedId = breakdown?.projectId === projectId ? breakdown.id : projectId && projectId !== NEW_PROJECT ? storedRun(projectId) : null;
  // The review reads a stored one, to know whose words it was made from.
  const storedList = useQuery<Breakdown>({ queryKey: [`/api/breakdowns/${unfinishedId}`], enabled: view === "review" && !!unfinishedId && breakdown?.id !== unfinishedId, staleTime: 0 });
  const list = breakdown?.id === unfinishedId ? breakdown : storedList.data;
  /**
   * What the review must not put out of reach: the tab keeps one list for each
   * project. A failed run holds no rows to lose, and a list that is a scene or
   * is gone cannot be opened. One that could not be read counts as other words.
   */
  const startedList: StartedList | null = !unfinishedId || list?.status === "failed" || list?.status === "confirmed" || (!list && errorStatus(storedList.error) === 404) ? null
    : list ? written(list.brief).trim() === brief.trim() ? "same" : "other"
    : storedList.isFetching ? "reading" : "other";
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
  // One way on at a time, whether by key, button or Commands: a second press can come before the list is seen to be busy.
  const opening = useRef(false);
  /** Another way out of the list, once every size and edit in it is saved. */
  const leave = async (go: () => void) => {
    if (busy || opening.current || !takeSizes()) return;
    opening.current = true;
    setBusy(true);
    const saved = await saveNow();
    opening.current = false;
    setBusy(false);
    if (saved) go();
  };
  const openScene = useCallback(async (agreed: boolean) => {
    if (!latest.current || busy || opening.current || !takeSizes()) return;
    // Words this list was not made from stay as this device's draft.
    const lost = brief.trim() === written(latest.current.brief).trim() ? "" : keepWords();
    if (lost) { setError(lostWords(lost)); return; }
    if (!agreed && askFirst.current("open", () => void openScene(true))) return;
    opening.current = true;
    // From here the list cannot be edited, so that nothing typed over it is left behind.
    setBusy(true);
    try {
      if (!(await saveNow()) || (dirty.current && !(await saveNow()))) return;
      setError("");
      const res = await apiRequest(
        "POST",
        `/api/breakdowns/${latest.current.id}/confirm`,
        // #6: confirm only the rows the designer reviewed (#338 answers 409
        // draft_changed if another tab edited them since).
        { expectedUpdatedAt: latest.current.updatedAt },
      );
      const scene = (await res.json()) as Scene;
      // The server names the scene itself; a name typed here is given to it afterwards.
      const name = typedName?.trim();
      if (name && name !== scene.title) await apiRequest("PATCH", `/api/scenes/${scene.id}`, { title: name })
        .catch(() => toast({ title: "The scene kept its first name", description: `It is called “${scene.title}”. Use Rename to call it “${name}”.` }));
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
      setError(e instanceof Error ? errorText(e.message) : "The scene could not be opened");
    } finally {
      opening.current = false;
      setBusy(false);
    }
  }, [busy, takeSizes, saveNow, brief, keepWords, typedName, navigate, onClose, isCurrent, user?.id]);
  const confirm = useCallback(() => openScene(false), [openScene]);
  useShortcut({
    id: "breakdown-confirm",
    label: "Open the scene",
    key: "mod+enter",
    run: confirm,
    enabled: () => view === "parts" && !busy && breakdown?.status === "draft",
  });
  let summary;
  try {
    summary = breakdown
      ? breakdownSummary(breakdown.rows, breakdown.fixedDimensions)
      : null;
  } catch {
    summary = null;
  }
  // A row keeps its key when another is deleted, so text still in its fields stays with its part. Never sent.
  const keys = useRef<number[]>([]), nextKey = useRef(0);
  const rowKey = (index: number) => keys.current[index] ??= nextKey.current++;
  const addRow = () => {
    if (!breakdown) return;
    const size = { width: 1, depth: 1, height: 1 };
    // Nobody gave the new box its size. Only a draft that records such marks can hold one.
    const marked = breakdown.rows.some((row: PartRow) => row.assumedSize);
    const row: PartRow = { element: "New element", type: "set", quantity: 1, size, material: "", sourcePhrase: null, source: null, assumed: true, ...(marked ? { assumedSize: size } : {}) };
    change({ ...breakdown, rows: [...breakdown.rows, row] });
  };
  const deleteRow = (index: number) => {
    if (!breakdown || breakdown.rows.length <= 1) return;
    changeRooms(withoutRows(breakdown, [index]));
  };
  /** Rows and proposal together: rows that stay are the same objects, and keep their keys. */
  const changeRooms = (next: RoomDraft) => {
    if (!breakdown) return;
    const had = breakdown.rows.map((_, i) => rowKey(i));
    keys.current = next.rows.map((row) => had[breakdown.rows.indexOf(row)] ?? nextKey.current++);
    setHover(null);
    change({ ...breakdown, ...next });
  };
  const typeCounts = breakdown
    ? breakdownTypes
        .map((t) => [t, breakdown.rows.filter((r) => r.type === t).reduce((n, r) => n + (Number.isFinite(r.quantity) ? r.quantity : 0), 0)] as const)
        .filter(([, n]) => n > 0)
    : [];
  const editRow = (index: number, patch: Partial<PartRow>) => {
    if (!breakdown) return;
    change({
      ...breakdown,
      rows: breakdown.rows.map((row, i) => {
        if (i !== index) return row;
        const next: PartRow = { ...row, ...patch };
        // A new size ends its mark, for good: typing the old number again is then the person's own choice.
        if (next.assumedSize) next.assumedSize = Object.fromEntries(assumedAxes(next).map((axis) => [axis, next.size[axis]]));
        return next;
      }),
    });
  };
  return {
    breakdown, saving, unsaved, reading, hover, setHover, closeRefused, discardEdits: () => { dirty.current = proposalDirty.current = false; }, summary, typeCounts, change, rowKey, addRow, deleteRow, editRow, changeRooms, roomsBox,
    price, priceQuery, priceReady, assistanceAvailable, assistanceReason, assistanceRead: !assistance.isPending || assistance.fetchStatus === "paused", start, retry, startFree, table, leave, confirm,
    unfinished: !!unfinishedId, startedList, openUnfinished,
  };
}
