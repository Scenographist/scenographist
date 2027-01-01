import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useRoute, useSearch } from "wouter";
import type { EvidenceItem, EvidenceSourceDetail } from "@shared/project-evidence";
import type { Project } from "@shared/schema";
import { AddReferenceSheet } from "@/components/references/add-reference-sheet";
import { conflictHref, DisagreesWith } from "@/components/references/conflict-list";
import { fileNote } from "@/components/references/file-note";
import { CompareVersions, fileOfVersion, Original } from "@/components/references/original";
import type { TakenSize } from "@/components/references/pdf-page";
import { RemoveSource } from "@/components/references/remove-source";
import type { Region } from "@/components/references/sheet";
import { forgetSourceDrafts, isKept, placeText, readSourceDrafts, regionOf, typedTexts, useSourceDrafts, type ReasonDraft, type SourceDrafts, type StatementDraft } from "@/components/references/source-draft";
import { draftFrom, emptyDraft, labelClass, StatementForm, type StatementContent } from "@/components/references/statement-form";
import { actionId, actionsOf, replacementOf, stateOfItem, StatementRow, type ItemAction } from "@/components/references/statement-list";
import { claimOf, day, metresText, shortened, whyNotConfirm } from "@/components/references/statement-words";
import { emptyUse, Uses } from "@/components/references/uses";
import {
  addStatement, correctStatement, failureOf, loadCitation, loadSource, recordUse, reviewStatement, sourceKey, useConflicts, useFreeFiles, useProjectFiles, useProjectNames,
  useRefreshReferences, useSource, useSources, type Failure, type UseDecision,
} from "@/components/references/use-evidence";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { writeLastProject } from "@/lib/last-project";
import { errorStatus } from "@/lib/request-reason";
import { useShortcut } from "@/lib/shortcuts";
import { Failed, libraryHref, linkClass, SectionTitle, sourceHref } from "./references";

/** The server gives this many of a reference's statements, the last changed first. */
const ITEMS_SHOWN = 200;

/** The Add sheet, opened for a newer version. It reads the project's other files itself. */
function AddVersion({ projectId, projectName, source, onClose, onMissed, onAddedFocus }: {
  projectId: string; projectName: string; source: EvidenceSourceDetail; onClose: () => void; onMissed: (message: string) => void; onAddedFocus: () => void;
}) {
  const free = useFreeFiles(projectId, useSources(projectId), useProjectFiles(projectId));
  return <AddReferenceSheet projectId={projectId} projectName={projectName} sources={[source]} initialSource={source.id} files={free.files} earlier={free.earlier}
    filesFailed={free.failed} onRetryFiles={free.retry} onClose={onClose} onMissed={({ message }) => onMissed(message)} onAddedFocus={onAddedFocus} />;
}

/** What a size picked from a PDF's text fills in. Which size it is and what it is about are for the person to say. */
const TAKEN = ["text", "role", "size", "unit", "left", "top", "right", "bottom"] as const;

/** One reason for one decision about one statement. */
function ReasonForm({ action, item, source, draft, blocked, busy, notice, onChange, onSave, onCancel }: {
  action: "confirm" | "dismiss"; item: EvidenceItem; source: EvidenceSourceDetail; draft: ReasonDraft; blocked: string | null; busy: boolean; notice: ReactNode;
  onChange: (rationale: string) => void; onSave: () => void; onCancel: () => void;
}) {
  const id = useId(), [pressed, setPressed] = useState(false), empty = !draft.rationale.trim();
  const label = action === "confirm" ? "Confirm" : "Dismiss";
  return (
    <form aria-label={`${label} this statement`} noValidate className="space-y-3 rounded-md border border-primary bg-card p-4 text-sm"
      onSubmit={(event) => { event.preventDefault(); setPressed(true); if (!busy && !empty && !blocked) onSave(); }}>
      <p className="break-words">“{item.text}” <span className="block text-xs text-muted-foreground">{claimOf(item)}</span></p>
      {action === "confirm" && item.version !== source.version && !blocked && <p className="text-xs">It was read in version {item.version}. The original shows the same place in version {source.version}: confirm only when it still says this there.</p>}
      <div className="space-y-1">
        <label className={labelClass}>{action === "confirm" ? "How you know it is right" : "Why you dismiss it"}
          <Input maxLength={300} autoComplete="off" readOnly={busy} className="mt-1 h-11 text-foreground" value={draft.rationale} aria-invalid={pressed && empty} aria-describedby={pressed && empty ? id : undefined} onChange={(event) => onChange(event.target.value)} />
        </label>
        {pressed && empty && <p id={id} className="text-xs text-destructive">Give a short reason.</p>}
      </div>
      <p className="text-xs text-muted-foreground">{action === "confirm" ? "It is recorded as confirmed by you." : "It stays in the history with your reason."} The scene does not change.</p>
      <div role="alert">{blocked}{notice}</div>
      <div className="flex flex-wrap gap-2.5">
        <Button type="submit" className="min-h-11 aria-disabled:opacity-50" aria-disabled={busy || !!blocked}>{busy ? "Saving…" : label}</Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

type OpenForm = { form: "add" | "use"; itemId?: undefined } | { form: ItemAction; itemId: string };

function Reference({ account, projectId, project, source }: { account: string; projectId: string; project?: Project; source: EvidenceSourceDetail }) {
  const client = useQueryClient(), [, navigate] = useLocation(), { recheck } = useAuth(), id = useId();
  const asked = new URLSearchParams(useSearch()).get("statement");
  const refresh = useRefreshReferences(projectId), filesQuery = useProjectFiles(projectId), files = filesQuery.data;
  const { drafts, change, held } = useSourceDrafts(account, source.id);
  // A reload in the middle of a new statement, or of an answer, comes back to it.
  const [open, setOpen] = useState<OpenForm | null>(() => {
    if (drafts.add) return { form: "add" };
    const correcting = Object.entries(drafts.correct).find(([, draft]) => draft.sent || draft.touched);
    return correcting ? { form: "correct", itemId: correcting[0] } : null;
  });
  const [picked, setPicked] = useState<string | null>(asked);
  const [comparing, setComparing] = useState<number | null>(null);
  const [pages, setPages] = useState<{ fileId: string; count: number }>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReactNode>(null);
  /** What was last done, in words. It takes the focus, because the pressed button is gone. */
  const [news, setNews] = useState<{ text: string }>();
  /** A picked size that waits for a yes, because the new statement already holds something, and the file it was read in. */
  const [taken, setTaken] = useState<TakenSize & { fileId: string }>();
  const [adding, setAdding] = useState(false), [missed, setMissed] = useState("");
  const heading = useRef<HTMLHeadingElement>(null), newsLine = useRef<HTMLParagraphElement>(null), work = useRef<HTMLDivElement>(null), original = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // A newer file: show it, and not the place of a statement read in the one before.
  const version = useRef(source.version);
  useEffect(() => { if (version.current !== source.version) { version.current = source.version; setPicked(null); } }, [source.version]);
  /** Moves the focus with the change it belongs to, before anything else can be pressed or typed. */
  const then = useRef<(() => void) | null>(null);
  useLayoutEffect(() => { const run = then.current; then.current = null; run?.(); });
  useEffect(() => { if (news) newsLine.current?.focus(); }, [news]);

  const items = source.items, current = fileOfVersion(source, source.version, files);
  const active = items.filter((item) => item.status !== "dismissed"), past = items.filter((item) => item.status === "dismissed");
  const disagreeing = useConflicts(projectId, active.some((item) => item.decision.intent.role === "dimension")), conflicts = disagreeing.data ?? [];
  const itemId = open?.itemId, openItem = items.find((item) => item.id === itemId);
  const writing = open?.form === "add" ? drafts.add : open?.form === "correct" ? drafts.correct[open.itemId] : undefined;
  const reasoning = open?.form === "confirm" || open?.form === "dismiss" ? drafts[open.form][open.itemId] : undefined;
  const projectNames = useProjectNames(projectId, !!writing);
  const known = useMemo(() => Array.from(new Set([...items.flatMap((item) => item.decision.outputIds), ...projectNames.data ?? []])).sort(), [items, projectNames.data]);

  // What the original shows: the place being marked, else the statement chosen, else the first one read in this version.
  const shownItem = reasoning ? openItem : writing ? undefined : items.find((item) => item.id === picked) ?? active.find((item) => item.version === source.version);
  const shownVersion = !shownItem || open?.form === "confirm" ? source.version : shownItem.version;
  const shownPlace = shownItem?.decision.locator;
  const region = useMemo<Region | undefined>(() => (writing ? regionOf(writing) ?? undefined : shownPlace && "region" in shownPlace ? shownPlace.region : undefined),
    [writing?.left, writing?.top, writing?.right, writing?.bottom, !writing, shownItem?.id, shownItem?.revision]);
  const typedPage = Number(writing?.page), page = writing ? (Number.isInteger(typedPage) && typedPage > 0 ? typedPage : 1) : shownPlace?.kind === "pdf" ? shownPlace.page : 1;
  const shownFile = fileOfVersion(source, shownVersion, files);

  const patchWriting = (now: Partial<StatementDraft>) => change((all) => open?.form === "correct"
    ? { ...all, correct: { ...all.correct, [open.itemId]: { ...all.correct[open.itemId], touched: true, ...now } } }
    : { ...all, add: { ...all.add!, touched: true, ...now } });
  const without = (all: SourceDrafts, form: OpenForm): SourceDrafts => {
    if (form.itemId === undefined) return { ...all, [form.form]: undefined };
    const { [form.itemId]: _, ...left } = all[form.form];
    return { ...all, [form.form]: left };
  };
  const show = (form: OpenForm | null) => { setOpen(form); setFailure(null); setNews(undefined); };
  /** A form keeps its words when another one opens; only Cancel drops them. */
  const start = (form: OpenForm) => {
    if (busy) return;
    const item = items.find((one) => one.id === form.itemId);
    change((all) => form.form === "add" ? { ...all, add: all.add ?? emptyDraft(source.fileId) }
      : form.form === "use" ? { ...all, use: all.use ?? emptyUse }
      : !item || !form.itemId ? all
      : form.form === "correct" ? { ...all, correct: { ...all.correct, [item.id]: all.correct[item.id] ?? draftFrom(item) } }
      : { ...all, [form.form]: { ...all[form.form], [item.id]: { rationale: all[form.form][item.id]?.rationale ?? "", base: item.revision, version: source.version } } });
    if (item) setPicked(item.id);
    setComparing(null);
    show(form);
    if (form.form !== "use") then.current = () => work.current?.focus();
  };
  const cancel = () => {
    if (!open) return;
    const form = open;
    change((all) => without(all, form));
    show(null);
    then.current = () => (document.getElementById(form.itemId !== undefined ? actionId(form.form, form.itemId) : form.form === "add" ? "add-statement" : "record-use") ?? work.current)?.focus();
  };
  /** Puts one picked size in the new statement. Only the form saves it. */
  const fill = (size: TakenSize, fileId: string, draft: StatementDraft) => {
    change((all) => ({ ...all, add: { ...draft, ...placeText(size.region), page: String(size.page), fileId, text: size.text, role: "dimension", size: size.size, unit: size.unit, touched: true } }));
    start({ form: "add" });
    setNews({ text: `The line from page ${size.page} is in the form.${size.size ? "" : " Its number can be read in two ways, so type the size."}${size.unit ? "" : " It writes no unit with this size, so choose one."} Say which size it is and what it is about, then save it.` });
  };
  const take = (size: TakenSize) => {
    if (busy) return;
    const draft = drafts.add ?? emptyDraft(source.fileId);
    if (draft.sent) {
      start({ form: "add" });
      setFailure(<p>The picked line was not taken over. Finish this statement first.</p>);
    } else if (TAKEN.some((name) => draft[name].trim())) setTaken({ ...size, fileId: source.fileId });
    else fill(size, source.fileId, draft);
  };
  // After the palette has closed and given the focus back.
  const openAdd = useCallback(() => void setTimeout(() => start({ form: "add" })), [source.fileId, busy]);
  useShortcut({ id: "reference-statement", label: "Write a statement about this reference", key: "", run: openAdd, enabled: useCallback(() => source.state === "ready" && current.kind !== "other", [source.state, current.kind]), group: "Knowledge" });

  const store = (next: (now: EvidenceSourceDetail) => EvidenceSourceDetail) =>
    client.setQueryData<EvidenceSourceDetail>(sourceKey(projectId, source.id), (now) => now && next(now));
  const reread = () => loadSource(projectId, source.id).then((now) => { store(() => now); return now; }, () => undefined);
  const done = (form: OpenForm | null, text: string) => {
    if (form) change((all) => without(all, form));
    if (!mounted.current) return;
    setBusy(false);
    if (form) setOpen(null);
    setFailure(null);
    setNews({ text });
    void refresh();
  };
  const failed = (what: ReactNode) => { if (mounted.current) { setBusy(false); setFailure(what); } };
  /** A size that disagrees with a confirmed one: name it, also when it belongs to another reference. */
  const explain = async ({ kind, message, conflicts }: Failure): Promise<ReactNode> => {
    if (kind === "account") {
      if (!/another account/.test(message)) recheck();
      return <p>{message} <a href="/login" target="_blank" rel="noopener" className={linkClass}>Sign in in a new tab</a></p>;
    }
    const other = conflicts.flatMap((one) => one.evidence).find((one) => one !== itemId);
    if (!other) return <p>{message}</p>;
    const cited = await loadCitation(projectId, other).catch(() => undefined), here = items.find((item) => item.id === other);
    return <p>{message} The sizes are {conflicts[0].valuesMetres.map(metresText).join(" and ")}.{" "}
      {here ? <>The confirmed one is “{here.text}”, below.</> : cited && <>The confirmed one is in <Link href={`${sourceHref(projectId, cited.sourceId)}?statement=${encodeURIComponent(other)}`} className={linkClass}>{cited.sourceName}</Link>. What you typed stays here.</>}
      {/* A correction being written is not stored yet, so there is no pair to open for it. */}
      {itemId && open?.form === "confirm" && <> <Link href={conflictHref(projectId, itemId, other)} className={linkClass}>Compare the two</Link></>}</p>;
  };

  const saveStatement = async (content?: StatementContent) => {
    if (busy || !writing || !open || (open.form !== "add" && open.form !== "correct")) return;
    const form = open, before = writing.sent, correcting = form.form === "correct" ? form.itemId : undefined;
    const sent: StatementDraft["sent"] = before ?? (correcting
      ? { correct: { operationId: crypto.randomUUID(), baseRevision: writing.base, version: source.version, rationale: writing.rationale.trim(), ...content! } }
      : { add: { operationId: crypto.randomUUID(), sourceId: source.id, version: source.version, ...content! } });
    setBusy(true);
    setFailure(null);
    patchWriting({ sent });
    try {
      const item = "correct" in sent ? await correctStatement(account, projectId, correcting!, sent.correct) : await addStatement(account, projectId, sent.add);
      store((now) => ({ ...now, items: [item, ...now.items.filter((one) => one.id !== item.id).map((one) => (one.id === correcting ? { ...one, status: "dismissed" as const, revision: one.revision + 1 } : one))] }));
      setPicked(item.id);
      done(form, correcting ? "The correction is saved as confirmed by you." : "Saved as a suggestion. It is not confirmed yet.");
    } catch (error) {
      const found = failureOf(error);
      // The words stay locked together with their operation id until the server has answered for them.
      if (found.kind === "lost") return failed(null);
      // Refused before anything looked at the earlier try, so that one is still not answered.
      if (before && (found.kind === "account" || found.kind === "early")) return failed(await explain(found));
      const now = await reread(), item = now?.items.find((one) => one.id === correcting), newer = item && replacementOf(item, now!.items);
      const version = found.kind === "changed" && now && now.version !== source.version;
      patchWriting({ sent: undefined, ...(item ? { base: item.revision } : {}) });
      failed(newer ? <p>This statement was corrected in another tab. It now says “{newer.text}”. <Button type="button" variant="outline" className="min-h-11" onClick={() => {
          change((all) => ({ ...without(all, form), correct: { ...without(all, form).correct, [newer.id]: { ...writing, sent: undefined, touched: true, base: newer.revision } } }));
          setPicked(newer.id);
          show({ form: "correct", itemId: newer.id });
          then.current = () => work.current?.focus();
        }}>Correct that one with my words</Button></p>
        : version ? <p>Version {now.version} replaced the file while you were writing. What you typed is kept: look at the place in it, then save again.</p>
        : found.kind === "changed" ? <p>This changed in another tab{item ? `. It says now: ${stateOfItem(item).text}` : ""}. What you typed is kept: check it, then save again.</p>
        : await explain(found));
    }
  };

  const review = async () => {
    if (busy || !open || !reasoning || !openItem || (open.form !== "confirm" && open.form !== "dismiss")) return;
    const form = open, action = open.form, rationale = reasoning.rationale.trim(), status = action === "confirm" ? "confirmed" as const : "dismissed" as const;
    const text = action === "confirm" ? "Confirmed by you." : "Dismissed. It stays in the history.";
    setBusy(true);
    setFailure(null);
    try {
      const item = await reviewStatement(account, projectId, openItem.id, { baseRevision: reasoning.base, version: reasoning.version, decision: action, rationale });
      store((now) => ({ ...now, items: now.items.map((one) => (one.id === item.id ? item : one)) }));
      done(form, text);
    } catch (error) {
      const found = failureOf(error), now = found.kind === "lost" || found.kind === "changed" ? await reread() : undefined, item = now?.items.find((one) => one.id === openItem.id);
      // Saved after all: only the answer was lost.
      if (item && item.revision === reasoning.base + 1 && item.status === status && item.rationale === rationale) return done(form, text);
      if (found.kind === "lost") return failed(<p>The answer did not arrive{item?.revision === reasoning.base ? ", and nothing was saved" : ""}. Your reason stays here: try again.</p>);
      if (found.kind !== "changed") return failed(await explain(found));
      if (now && item) change((all) => ({ ...all, [action]: { ...all[action], [item.id]: { rationale: reasoning.rationale, base: item.revision, version: now.version } } }));
      failed(<p>This changed in another tab{item ? `. It says now: ${stateOfItem(item, replacementOf(item, now!.items)).text}` : ""}. Your reason stays here: check it, then try again.</p>);
    }
  };

  const [useFailure, setUseFailure] = useState<ReactNode>(null);
  const record = async (decision: UseDecision, written: boolean) => {
    if (busy) return;
    const matches = (now: EvidenceSourceDetail) => now.approvals.filter((one) => one.version === decision.version && one.purpose === decision.purpose && one.audience === decision.audience
      && one.venue === decision.venue && one.outcome === decision.outcome && one.expiresAt === decision.expiresAt && one.note === (decision.note ?? null));
    const text = `${decision.outcome === "withdrawn" ? "Withdrawn" : "Recorded"}. Nothing was sent.`, form: OpenForm | null = written ? { form: "use" } : null, seen = matches(source)[0]?.createdAt;
    setBusy(true);
    setUseFailure(null);
    try {
      const now = await recordUse(account, projectId, source.id, decision);
      store(() => now);
      done(form, text);
    } catch (error) {
      const found = failureOf(error), now = found.kind === "lost" || found.kind === "changed" ? await reread() : undefined;
      if (found.kind === "lost" && now && matches(now).length && matches(now)[0].createdAt !== seen) return done(form, text);
      setBusy(false);
      setUseFailure(found.kind === "lost" ? <p>The answer did not arrive{now ? ", and nothing was recorded" : ""}. Try again.</p>
        : found.kind === "changed" ? <p>Version {now?.version ?? "a newer one"} is in use now, and a decision counts for one version. Check it, then record again.</p> : await explain(found));
    }
  };

  const pick = (item: EvidenceItem) => {
    if (busy) return;
    if (open) show(null);
    setComparing(null);
    setPicked(item.id);
    // Side by side it is in view already. In one column, bring it there; the button under it leads back.
    const top = original.current?.getBoundingClientRect();
    if (top && (top.top < 0 || top.top > window.innerHeight - 80)) original.current?.scrollIntoView({ block: "start" });
  };
  const retryFiles = () => { void filesQuery.refetch(); void reread(); };
  const rows = (list: EvidenceItem[]) => list.map((item) => <StatementRow key={item.id} item={item} items={items} source={source} shown={!writing && shownItem?.id === item.id}
    note={<DisagreesWith projectId={projectId} itemId={item.id} conflicts={conflicts} />} onShow={() => pick(item)} onAct={(action) => start({ form: action, itemId: item.id })} />);
  // Words whose statement was changed elsewhere, so that its row no longer has the button that leads back to them.
  const astray = (["correct", "confirm", "dismiss"] as const).flatMap((form) => Object.entries(drafts[form]).flatMap(([itemId, draft]) => {
    const item = items.find((one) => one.id === itemId);
    return !isKept(draft) || (open?.form === form && open.itemId === itemId) || (item ? actionsOf(item, items, source).includes(form) : form !== "correct") ? [] : [{ form, itemId, item }];
  }));
  const file = files?.find((one) => one.id === source.fileId), filesFailed = !filesQuery.isFetching && (!files || !file);
  // A version added in another tab brings a file that the list read earlier does not name.
  const unlisted = source.state === "ready" && !!files && !file;
  useEffect(() => { if (unlisted) void filesQuery.refetch(); }, [unlisted, source.fileId]);
  const title = project?.title ?? "this project", unmarkable = source.state === "ready" && !!file && current.kind === "other";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div className="min-w-0 flex-[1_1_20rem]">
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"><Link href={libraryHref(projectId)} className={linkClass}>Knowledge</Link><span className="min-w-0 break-words">/ {title}</span></p>
          <h1 ref={heading} tabIndex={-1} className="break-words font-serif text-3xl leading-tight focus:outline-none sm:text-[2.4rem]">{source.name}</h1>
          <p className="mt-1 text-xs text-muted-foreground">{file && `${fileNote(file)} · `}Version {source.version} · Only you can see it</p>
        </div>
        <Button type="button" variant="outline" className="min-h-11" onClick={() => { setMissed(""); setAdding(true); }}>Add a new version</Button>
      </div>
      {source.state !== "ready" && <div role="alert" className="space-y-2 rounded-md border border-status-draft px-4 py-3 text-sm">
        <p>{source.state === "missing" ? "The file was deleted." : "The safety check of the file was withdrawn, so it cannot be opened."} What was read in it stays here, but it does not count while there is no file to check. {source.state === "missing" ? "Add the same file again, or a newer version." : "Add another file as a newer version."}</p>
      </div>}
      {missed && <Failed onRetry={() => { setMissed(""); setAdding(true); }}>{missed}</Failed>}

      <div className={comparing ? "space-y-8" : "grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-start"}>
        <div ref={original} className={comparing ? "scroll-mt-4" : "scroll-mt-4 lg:sticky lg:top-0"}>
          {comparing ? <CompareVersions source={source} earlier={comparing} files={files} filesFailed={filesFailed} onRetry={retryFiles} onStop={() => { const was = comparing; setComparing(null); then.current = () => document.getElementById(`compare-${was}`)?.focus(); }} />
            : <Original title={shownVersion === source.version ? "The original" : `The original, version ${shownVersion}`} file={shownFile} filesFailed={filesFailed} onRetry={retryFiles} page={page} region={region}
                actions={shownVersion !== source.version && !open && <Button type="button" variant="outline" className="min-h-11" onClick={() => setPicked(null)}>Show version {source.version}</Button>}
                note={writing ? "Marking a place for the statement you are writing." : shownItem ? <>Marked: “{shownItem.text}”{" "}
                  <button type="button" className={`${linkClass} lg:hidden`} onClick={() => document.getElementById(actionId("show", shownItem.id))?.focus()}>Back to the statement</button></> : undefined}
                onPages={(count) => setPages({ fileId: source.versions.find((one) => one.version === shownVersion)!.fileId, count })}
                onPage={writing && !region && !writing.sent ? (next) => patchWriting({ page: String(next) }) : undefined}
                onMark={writing && !writing.sent && !busy ? (made, on) => patchWriting({ ...placeText(made), fileId: source.fileId, ...(on ? { page: String(on) } : {}) }) : undefined}
                onTake={shownVersion === source.version ? take : undefined} />}
        </div>

        <div className="min-w-0 space-y-5">
          <section aria-labelledby={`${id}-statements`} className="space-y-3">
            <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-2">
              <SectionTitle id={`${id}-statements`}>Statements · {active.length}</SectionTitle>
              {!writing && (drafts.add || (source.state === "ready" && !unmarkable)) && <Button type="button" id="add-statement" className="min-h-11" onClick={() => start({ form: "add" })}>{drafts.add ? "Continue the new statement" : "+ New statement"}</Button>}
            </div>
            <p ref={newsLine} tabIndex={-1} role="status" className={news ? "rounded-md border border-primary px-4 py-2.5 text-sm focus:outline-none" : "sr-only"}>{news?.text}</p>
            <div ref={work} tabIndex={-1} className="scroll-mt-4 focus:outline-none">
              {writing && open?.form === "correct" && openItem && <p className="mb-2 break-words text-sm">Correcting “{openItem.text}”</p>}
              {writing && <StatementForm key={itemId ?? "add"} draft={writing} onChange={patchWriting} projectId={projectId} source={source} kind={current.kind ?? "other"}
                pages={pages?.fileId === source.fileId ? pages.count : undefined} known={known} correcting={open?.form === "correct"} busy={busy} notice={failure}
                onSave={(content) => void saveStatement(content)}
                onCancel={() => {
                  if (!writing.sent) return cancel();
                  patchWriting({ sent: undefined });
                  setFailure(<p>It may have been saved. Look for it in the list before you save it again.</p>);
                  void refresh();
                }} />}
              {reasoning && openItem && (open?.form === "confirm" || open?.form === "dismiss") && <ReasonForm key={`${open.form}-${openItem.id}`} action={open.form} item={openItem} source={source} draft={reasoning} busy={busy} notice={failure}
                blocked={replacementOf(openItem, items) ? "This statement was corrected in another tab. Look at the correction in the list instead." : open.form === "confirm" ? whyNotConfirm(openItem, source) : null}
                onChange={(rationale) => { const { form, itemId } = open; change((all) => ({ ...all, [form]: { ...all[form], [itemId]: { ...all[form][itemId], rationale } } })); }}
                onSave={() => void review()} onCancel={cancel} />}
            </div>
            {astray.map(({ form, itemId, item }) => <div key={`${form}-${itemId}`} className="flex flex-wrap items-center gap-3 rounded-md border border-status-draft px-3 py-2 text-sm">
              <p className="min-w-0 flex-1 basis-48 break-words">What you typed about {item ? `“${shortened(item.text)}”` : "a statement that is not shown here"} is kept.</p>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => start({ form, itemId })}>{form === "correct" ? "Continue your correction" : "Open your reason"}</Button>
            </div>)}
            {unmarkable ? <p className="text-sm">A statement needs a place in a PDF, a picture or a GLB model, and this file is none of these.</p>
              : !items.length && !writing && <p className="text-sm text-muted-foreground">Nothing is written down yet. {current.kind === "pdf" ? "Mark a place and say what it says. “Sizes in the text” lists lines of a page you can start from." : "Nothing reads the file for you: mark a place and say what it says."}</p>}
            {active.length > 0 && <ul aria-label="Statements" className="space-y-2.5">{rows(active)}</ul>}
            {past.length > 0 && <details><summary className="min-h-11 cursor-pointer py-3 text-sm">Dismissed and corrected · {past.length}</summary><ul aria-label="Dismissed and corrected" className="space-y-2.5">{rows(past)}</ul></details>}
            {active.length > 0 && (disagreeing.isError || disagreeing.isPaused) && <Failed onRetry={() => void disagreeing.refetch()}>Whether another statement gives a different size could not be read.</Failed>}
            {items.length >= ITEMS_SHOWN && <p className="text-xs text-muted-foreground">Only the {ITEMS_SHOWN} statements changed last are shown. Search in Knowledge finds others that were read in the version in use. Others that need another check, and dismissed ones, cannot be shown yet.</p>}
          </section>

          <Uses source={source} draft={open?.form === "use" ? drafts.use : undefined} onChange={(now) => change((all) => ({ ...all, use: { ...all.use!, ...now } }))}
            onOpen={() => { setUseFailure(null); start({ form: "use" }); }} onCancel={cancel} busy={busy} notice={useFailure} onRecord={(decision, written) => void record(decision, written)} />

          <section aria-labelledby={`${id}-versions`} className="space-y-1 border-t pt-5 text-sm">
            <SectionTitle id={`${id}-versions`}>Versions</SectionTitle>
            <ul>{source.versions.map(({ version, createdAt }) => {
              const { url, why } = fileOfVersion(source, version, files), now = version === source.version;
              return <li key={version} className="flex min-h-11 flex-wrap items-center gap-x-3 border-b last:border-b-0">
                <span className="flex-1 basis-40">Version {version} · {day(createdAt)}{why && <span className="block text-xs text-muted-foreground">{why}</span>}</span>
                {now ? <span className="text-xs">In use</span> : <>
                  {url && <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open file of version ${version}`} className={`${linkClass} text-xs`}>Open file</a>}
                  <Button type="button" variant="ghost" id={`compare-${version}`} className="min-h-11 px-2 underline underline-offset-4" aria-label={`Compare version ${version} with version ${source.version}`}
                    onClick={() => { if (busy) return; show(null); setComparing(version); then.current = () => { original.current?.scrollIntoView({ block: "start" }); original.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true }); }; }}>Compare</Button>
                </>}
              </li>;
            })}</ul>
          </section>

          <RemoveSource account={account} projectId={projectId} source={source} typing={held}
            onRemoved={() => { forgetSourceDrafts(account, source.id); navigate(libraryHref(projectId), { replace: true }); void refresh(); }}
            onFileDeleted={(fileId) => { store((now) => (now.fileId === fileId ? { ...now, state: "missing", url: null, thumbnailUrl: null } : now)); done(null, "The file is deleted. The reference and its statements are still here."); }} />
        </div>
      </div>
      <AlertDialog open={!!taken} onOpenChange={(next) => { if (!next) setTaken(undefined); }}>
        <AlertDialogContent className="max-h-[92dvh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>Replace what is in the new statement?</AlertDialogTitle>
            <AlertDialogDescription className="break-words">The new statement is not empty. All that is in it goes, and “{taken?.text}” takes its place.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Keep what is there</AlertDialogCancel>
            <AlertDialogAction className="min-h-11" onClick={() => fill(taken!, taken!.fileId, emptyDraft(taken!.fileId))}>Replace it</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {adding && <AddVersion projectId={projectId} projectName={title} source={source} onClose={() => setAdding(false)} onMissed={setMissed} onAddedFocus={() => heading.current?.focus()} />}
    </div>
  );
}

/** No such reference for this account. What somebody typed about it can still be copied. */
function NoReference({ account, projectId, sourceId }: { account: string; projectId: string; sourceId: string }) {
  const [texts, setTexts] = useState(() => typedTexts(readSourceDrafts(account, sourceId)));
  return (
    <div className="space-y-3">
      <h1 className="font-serif text-3xl">Reference not found</h1>
      <p className="text-sm text-muted-foreground">It may have been removed, or it belongs to another account.</p>
      {texts.length > 0 && <section aria-label="What you typed" className="space-y-2 rounded-md border p-4 text-sm">
        <p>What you typed about it is still in this tab. Copy what you need.</p>
        {texts.map((text, n) => <blockquote key={n} className="whitespace-pre-wrap break-words border-l-2 pl-3">{text}</blockquote>)}
        <Button type="button" variant="outline" className="min-h-11" onClick={() => { forgetSourceDrafts(account, sourceId); setTexts([]); }}>Forget it</Button>
      </section>}
      <Button asChild variant="outline" className="min-h-11"><Link href={libraryHref(projectId)}>Back to Knowledge</Link></Button>
    </div>
  );
}

/** One reference of a project's private Knowledge: its original beside what was read in it (#551). */
export default function ReferencePage() {
  const [, params] = useRoute("/projects/:id/references/:sourceId");
  const projectId = params?.id ?? "", sourceId = params?.sourceId ?? "", account = useAuth().user?.id;
  const projects = useQuery<Project[]>({ queryKey: ["/api/projects"] }), project = projects.data?.find((one) => one.id === projectId);
  const query = useSource(projectId, sourceId), gone = errorStatus(query.error) === 404;
  useEffect(() => { if (project) writeLastProject(project.id); }, [project]);
  return (
    <section aria-label="Reference" data-testid="reference-page" className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-7xl space-y-4 p-4 sm:px-8 sm:py-5">
        {query.data && account ? <>
          {(query.isRefetchError || query.isPaused) && <Failed onRetry={() => void query.refetch()}>{gone
            ? "This reference is not found any more. It may have been removed, or this browser is signed in to another account now. What you see was loaded earlier, and what you typed stays here."
            : "This page could not be refreshed. It may be out of date."}</Failed>}
          <Reference key={`${account}:${sourceId}`} account={account} projectId={projectId} project={project} source={query.data} />
        </> : gone && account ? <NoReference key={sourceId} account={account} projectId={projectId} sourceId={sourceId} />
        : query.isError || query.isPaused ? <>
          <Link href={libraryHref(projectId)} className={`${linkClass} text-sm`}>Back to Knowledge</Link>
          <Failed onRetry={() => void query.refetch()}>This reference could not be loaded. Nothing was changed.</Failed>
        </> : <p role="status" className="text-sm text-muted-foreground">Reading the reference…</p>}
      </div>
    </section>
  );
}
