import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRoute } from "wouter";
import type { CitedEvidence, EvidenceItem } from "@shared/project-evidence";
import type { Project } from "@shared/schema";
import { SourceRegion } from "@/components/dashboard/source-region";
import { aboutText, conflictHref, ConflictList } from "@/components/references/conflict-list";
import { ConflictPair } from "@/components/references/conflict-pair";
import { stateOfItem } from "@/components/references/statement-list";
import { claimOf, day, metresText, sizesText, whyNotConfirm } from "@/components/references/statement-words";
import { failureOf, loadPair, pairKey, resolvePair, usePair, useRefreshReferences, type Pair, type Resolution } from "@/components/references/use-evidence";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { writeLastProject } from "@/lib/last-project";
import { errorStatus } from "@/lib/request-reason";
import { useDisplayUnits } from "@/lib/units";
import { Failed, libraryHref, linkClass, SectionTitle, sourceHref } from "./references";

const HOW = { width: "wide", depth: "deep", height: "high" } as const;
const statementHref = (projectId: string, cited: CitedEvidence, itemId = cited.item.id) => `${sourceHref(projectId, cited.sourceId)}?statement=${encodeURIComponent(itemId)}`;
const metresOf = ({ item: { decision: { intent } } }: CitedEvidence) => (intent.role === "dimension" ? intent.metres : null);
const isActive = ({ item }: CitedEvidence) => item.status === "confirmed" || item.status === "suggested";
/** The file as the server found it now. The statement itself may have changed as well. */
const fileState = ({ state }: CitedEvidence) => (state === "missing" || state === "withdrawn" ? state : "ready");
/** Exactly this decision was saved, as the server tells a repeated request. */
const isSaved = ({ sides }: Pair, { keep, drop, baseRevisions, rationale }: Resolution) => {
  const kept = sides.find((side) => side?.item.id === keep)?.item, dropped = sides.find((side) => side?.item.id === drop)?.item;
  return kept?.status === "confirmed" && dropped?.status === "dismissed" && dropped.revision === baseRevisions.drop + 1 && dropped.rationale === rationale;
};

/** What one statement says, where, and what became of it. */
function Side({ projectId, cited, twin }: { projectId: string; cited: CitedEvidence; twin: boolean }) {
  const { item } = cited, state = cited.replacedBy ? { text: "Corrected: another statement took its place", warn: false } : stateOfItem(item);
  return (
    <>
      <blockquote className="whitespace-pre-wrap border-l-2 pl-3">{item.text}</blockquote>
      <div className="space-y-1">
        <p>{cited.sourceName}, version {cited.version}{twin && <span className="text-muted-foreground"> · the same reference</span>}</p>
        <p className="text-xs text-muted-foreground">{claimOf(item)} · written down by you, {day(item.createdAt)}</p>
        <p className="text-xs text-muted-foreground">About {item.decision.outputIds.join(", ")}</p>
        <p className="text-xs"><span className={state.warn ? "text-amber-700 dark:text-amber-400" : undefined}>{state.text}</span>
          {item.rationale && <span className="text-muted-foreground"> · Reason: {item.rationale}</span>}</p>
      </div>
      {cited.url
        ? <div className="text-xs"><SourceRegion projectId={projectId} brief="" assertion={{ ...item.decision, id: item.id, digest: cited.digest, draftRevision: item.version, status: item.status }} />
            {item.decision.locator.kind === "glb" && <a href={cited.url} target="_blank" rel="noopener noreferrer" className={linkClass}>Open the file</a>}</div>
        : <p>{fileState(cited) === "missing" ? "Its file was deleted, so the place cannot be shown." : "The safety check of its file was withdrawn, so the place cannot be shown."}</p>}
      <Link href={statementHref(projectId, cited)} className={linkClass}>Open its reference</Link>
    </>
  );
}

function Conflict({ account, projectId, project, a, b, pair, sides, arrived }: {
  account: string; projectId: string; project?: Project; a: string; b: string; pair: Pair; sides: CitedEvidence[];
  /** From another pair on this page: the pressed link is gone. */
  arrived: boolean;
}) {
  const client = useQueryClient(), refresh = useRefreshReferences(projectId), units = useDisplayUnits(), { recheck } = useAuth(), id = useId();
  const [reason, setReason] = useState(""), [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReactNode>(null);
  /** What was asked for here, newest first. One whose answer was lost may be the one that was saved. */
  const [sent, setSent] = useState<Resolution[]>([]), saved = sent.find((body) => isSaved(pair, body));
  const heading = useRef<HTMLHeadingElement>(null), newsLine = useRef<HTMLParagraphElement>(null), failed = useRef<HTMLDivElement>(null), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (arrived) heading.current?.focus(); }, [arrived]);
  // The pressed button leaves with the decision, or when there is nothing left to decide.
  useEffect(() => { if (saved) { setFailure(null); newsLine.current?.focus(); } }, [saved]);
  useEffect(() => { if (failure && document.activeElement === document.body) failed.current?.focus(); }, [failure]);

  // In the order they were written down, so that they stay in place when one is confirmed.
  const [left, right] = [...sides].sort((x, y) => x.item.createdAt.localeCompare(y.item.createdAt) || x.item.id.localeCompare(y.item.id));
  const metres = [left, right].map((side) => metresOf(side) ?? 0), [leftSize, rightSize] = sizesText(metres, units), sizeOf = (side: CitedEvidence) => (side === left ? leftSize : rightSize);
  const named = pair.conflicts.find(({ evidence }) => evidence.includes(a) && evidence.includes(b));
  const open = !!named && isActive(left) && isActive(right);
  const others = pair.conflicts.filter(({ evidence }) => sides.some((side) => isActive(side) && evidence.includes(side.item.id)) && evidence.some((one) => one !== a && one !== b));
  const intent = left.item.decision.intent, axis = intent.role === "dimension" ? intent.axis : undefined;
  const names = named?.outputs ?? left.item.decision.outputIds.filter((name) => right.item.decision.outputIds.includes(name));
  /** What else a statement gives its size for: that goes with it when it is dismissed. */
  const alsoAbout = (side: CitedEvidence) => side.item.decision.outputIds.filter((name) => !names.includes(name));
  // Only while the two are as this page left them: they can be changed again in another tab.
  const kept = saved?.keep === left.item.id ? left : right, dropped = kept === left ? right : left;
  const news = saved && `${sizeOf(kept)} from ${kept.sourceName} is confirmed. ${sizeOf(dropped)} is dismissed and kept in the history${alsoAbout(dropped).length ? `, also for ${aboutText(alsoAbout(dropped))}` : ""}. The scene does not change.${
    saved === sent[0] ? "" : " This is your earlier choice: it had been saved with the reason it had then, so your last press changed nothing."}`;

  const decide = async (keep: CitedEvidence, drop: CitedEvidence) => {
    if (busy) return;
    // Repeated as it is after a lost answer, so nothing in it may depend on the moment or the units.
    const body: Resolution = {
      keep: keep.item.id, drop: drop.item.id, baseRevisions: { keep: keep.item.revision, drop: drop.item.revision },
      rationale: reason.trim() || `Kept ${metresText(metresOf(keep)!)} instead of ${metresText(metresOf(drop)!)}`,
    };
    const store = (now: Pair) => client.setQueryData<Pair>(pairKey(projectId, a, b), now);
    const done = () => {
      void refresh();
      if (!mounted.current) return;
      setBusy(false);
    };
    const stop = (what: ReactNode) => { if (mounted.current) { setBusy(false); setFailure(what); } };
    const tried = [body, ...sent];
    setSent(tried);
    setBusy(true);
    setFailure(null);
    try {
      const saved = await resolvePair(account, projectId, body);
      const put = (side: CitedEvidence | null, item: EvidenceItem): CitedEvidence | null => side && side.item.id === item.id ? { ...side, item, state: item.status === "confirmed" ? "current" : "not-confirmed" } : side;
      store({ ...pair, sides: pair.sides.map((side) => put(put(side, saved.keep), saved.drop)) });
      done();
    } catch (error) {
      const found = failureOf(error);
      if (found.kind === "account") {
        if (!/another account/.test(found.message)) recheck();
        return stop(<p>{found.message} <a href="/login" target="_blank" rel="noopener" className={linkClass}>Sign in in a new tab</a></p>);
      }
      if (found.kind === "early") return stop(<p>{found.message}</p>);
      const now = await loadPair(projectId, a, b).then((read) => { store(read); return read; }, () => undefined);
      // Saved after all: only the answer was lost, to this press or to an earlier one.
      if (now && tried.some((one) => isSaved(now, one))) return done();
      if (found.kind === "lost" && !now) return stop(<p>The answer did not arrive, so it may be saved. Choose again: nothing is saved twice.</p>);
      const same = now?.sides.every((side) => !side || side.item.revision === (side.item.id === body.keep ? body.baseRevisions.keep : body.baseRevisions.drop));
      if (found.kind === "lost" && same) return stop(<p>The answer did not arrive, and nothing is saved so far. Your reason stays here: choose again.</p>);
      if (found.kind === "lost" || found.kind === "changed") return stop(<p>One of the two changed meanwhile, so nothing was decided here. Look at both again.</p>);
      const third = found.conflicts.flatMap(({ evidence }) => evidence).find((one) => one !== body.keep);
      stop(<p>{found.kind === "gone" ? "One of the two was not found any more. Nothing was saved." : <>{found.message} Nothing was saved.</>}
        {third && <> <Link href={conflictHref(projectId, body.keep, third)} className={linkClass}>Compare {sizeOf(keep)} with the confirmed size</Link></>}</p>);
    }
  };

  const button = (keep: CitedEvidence, drop: CitedEvidence) => {
    const stays = left.item.status === "confirmed" || right.item.status === "confirmed" ? keep.item.status === "confirmed" : keep === left;
    const blocked = !!whyNotConfirm(keep.item, { state: fileState(keep), version: keep.version });
    return <Button key={keep.item.id} type="button" variant="outline" className="min-h-11 aria-disabled:opacity-50" aria-disabled={busy || blocked} aria-describedby={blocked ? `${id}-${keep.item.id}` : `${id}-then${alsoAbout(drop).length ? ` ${id}-also-${drop.item.id}` : ""}`}
      onClick={() => { if (!blocked) void decide(keep, drop); }}>{stays ? "Keep" : "Use"} {sizeOf(keep)}</Button>;
  };
  const blocks = [left, right].map((side) => ({ side, why: whyNotConfirm(side.item, { state: fileState(side), version: side.version }) })).filter(({ why }) => why);

  return (
    <div className="space-y-5">
      <div>
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"><Link href={libraryHref(projectId)} className={linkClass}>Knowledge</Link><span className="min-w-0 break-words">/ {project?.title ?? "this project"}</span></p>
        <h1 ref={heading} tabIndex={-1} className="break-words font-serif text-3xl leading-tight focus:outline-none sm:text-[2.4rem]">{axis && names.length ? `How ${HOW[axis]} is ${aboutText(names)}?` : "Two statements"}</h1>
        {open && <p className="mt-1 text-sm text-muted-foreground">Two statements give a different {axis}. The app does not choose for you.</p>}
      </div>
      <p ref={newsLine} tabIndex={-1} role="status" className={news ? "rounded-md border border-primary px-4 py-2.5 text-sm focus:outline-none" : "sr-only"}>{news}{news && others.length > 0 && " It is not settled yet: another size still disagrees, below."}</p>
      {!open && !news && <NotOpen projectId={projectId} left={left} right={right} sizeOf={sizeOf} />}

      <ConflictPair roomy
        sides={[left, right].map((side) => ({ id: side.item.id, title: metresOf(side) === null ? "No size" : sizeOf(side),
          children: <Side projectId={projectId} cited={side} twin={side === right && left.sourceId === right.sourceId} /> }))}
        decision={open ? {
          reason, onReason: setReason, readOnly: busy,
          buttons: <>{button(left, right)}{button(right, left)}
            <Button asChild variant="ghost" className="min-h-11 underline underline-offset-4"><Link href={libraryHref(projectId)}>Decide later</Link></Button></>,
          note: <div className="space-y-1 text-sm">
            <p id={`${id}-then`}>The other one is dismissed and kept in the history. The scene does not change.</p>
            {[left, right].map((side) => alsoAbout(side).length > 0 && <p key={side.item.id} id={`${id}-also-${side.item.id}`} className="text-foreground">
              {sizeOf(side)} is also the {axis} of {aboutText(alsoAbout(side))}. If you choose {sizeOf(side === left ? right : left)}, that is dismissed too. To keep it, correct {sizeOf(side)} on the page of its reference instead, so that it is only about {aboutText(alsoAbout(side))}.</p>)}
            <p>“Decide later” saves nothing: both stay as they are.</p>
            {blocks.map(({ side, why }) => <p key={side.item.id} id={`${id}-${side.item.id}`} className="text-foreground">{sizeOf(side)}: {why}</p>)}
            {blocks.length === 2 && <p className="text-foreground">So neither can be chosen here. Correct or dismiss one on the page of its reference.</p>}
          </div>,
        } : undefined} />
      <div ref={failed} tabIndex={-1} role="alert" className={failure ? "rounded-md border border-status-draft px-4 py-2 text-sm focus:outline-none" : undefined}>{failure}</div>

      {others.length > 0 && <section aria-labelledby={`${id}-others`} className="space-y-3">
        <SectionTitle id={`${id}-others`}>{open ? "More sizes disagree with these" : "Not settled yet"} · {others.length}</SectionTitle>
        <p className="text-sm">{open ? "This choice settles one pair. Look at the others after it." : "Another statement still gives a different size. Settle one pair at a time."}</p>
        <ConflictList projectId={projectId} conflicts={others} label="Other sizes that disagree" />
      </section>}
      <p className="text-xs text-muted-foreground">Only you can see this page.</p>
    </div>
  );
}

/** Why there is nothing to choose between now. */
function NotOpen({ projectId, left, right, sizeOf }: { projectId: string; left: CitedEvidence; right: CitedEvidence; sizeOf: (side: CitedEvidence) => string }) {
  const both = [left, right], kept = both.find(({ item }) => item.status === "confirmed"), corrected = both.find((side) => side.replacedBy), dismissed = both.find(({ item }) => item.status === "dismissed");
  const lost = both.filter((side) => fileState(side) !== "ready"), gone = lost.find((side) => side === kept) ?? lost[0], waiting = both.find(({ item }) => item.status === "needs-review");
  return (
    <p className="rounded-md border px-4 py-2.5 text-sm">{
      corrected ? <>The statement “{corrected.item.text}” was corrected, so these two are not compared any more. <Link href={statementHref(projectId, corrected, corrected.replacedBy!)} className={linkClass}>Open the correction</Link></>
      : dismissed && kept ? `This is decided: ${sizeOf(kept)} is confirmed, and ${sizeOf(dismissed)} is dismissed and kept in the history.`
      : dismissed ? "A dismissed statement counts for nothing, so there is nothing to choose between."
      // The server still refuses to confirm another size beside a confirmed one, with or without its file.
      : gone && gone === kept ? <>The file of {gone.sourceName} was {fileState(gone) === "missing" ? "deleted" : "withdrawn"}, so its {sizeOf(gone)} cannot be compared here. It is still confirmed, and until you dismiss it, no different size for the same thing can be confirmed. <Link href={statementHref(projectId, gone)} className={linkClass}>Dismiss it on the page of its reference</Link></>
      : gone ? `The file of ${gone.sourceName} was ${fileState(gone) === "missing" ? "deleted" : "withdrawn"}. What was read in it does not count now, so there is nothing to choose between.`
      : waiting ? `The file of ${waiting.sourceName} was replaced. What was read in the earlier version is not compared until you check it again on the page of its reference.`
      : "These two statements do not disagree."}</p>
  );
}

/** Two statements of a project's private Knowledge that give one thing two sizes (#551). */
export default function ReferenceConflictPage() {
  const [, params] = useRoute("/projects/:id/references/conflict/:a/:b");
  const projectId = params?.id ?? "", a = params?.a ?? "", b = params?.b ?? "", account = useAuth().user?.id;
  const projects = useQuery<Project[]>({ queryKey: ["/api/projects"] }), project = projects.data?.find((one) => one.id === projectId);
  const query = usePair(projectId, a, b), pair = query.data, gone = errorStatus(query.error) === 404;
  const first = useRef(`${a}/${b}`);
  useEffect(() => { if (project) writeLastProject(project.id); }, [project]);
  const sides = pair?.sides.filter((side) => side !== null) ?? [];
  const retry = () => void query.refetch();
  return (
    <section aria-label="Two sources disagree" data-testid="reference-conflict-page" className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl space-y-4 p-4 sm:px-8 sm:py-5">
        {pair && account && (query.isRefetchError || query.isPaused) && <Failed onRetry={retry}>{gone
          ? "This project is not found any more. It may have been deleted, or this browser is signed in to another account now. What you see was loaded earlier."
          : "This page could not be refreshed. It may be out of date."}</Failed>}
        {pair && account && sides.length === 2 && a !== b ? <Conflict key={`${account}:${a}:${b}`} account={account} projectId={projectId} project={project} a={a} b={b} pair={pair} sides={sides} arrived={first.current !== `${a}/${b}`} />
        : pair && account && sides.length === 1 && a !== b ? <div className="space-y-3">
          <h1 className="font-serif text-3xl">Nothing left to compare</h1>
          <p className="text-sm text-muted-foreground">One of the two statements is not found any more. Its reference may have been removed. The other one is still here, as it was:</p>
          <blockquote className="break-words border-l-2 pl-3 text-sm">{sides[0].item.text} <span className="block text-xs text-muted-foreground">{claimOf(sides[0].item)} · {sides[0].sourceName}, version {sides[0].version} · {stateOfItem(sides[0].item).text}</span></blockquote>
          <div className="flex flex-wrap gap-3">
            <Button asChild variant="outline" className="min-h-11"><Link href={statementHref(projectId, sides[0])}>Open its reference</Link></Button>
            <Button asChild variant="outline" className="min-h-11"><Link href={libraryHref(projectId)}>Back to Knowledge</Link></Button>
          </div>
        </div>
        : (pair || gone) && account ? <div className="space-y-3">
          <h1 className="font-serif text-3xl">Statements not found</h1>
          <p className="text-sm text-muted-foreground">They may have been removed, or they belong to another account.</p>
          <Button asChild variant="outline" className="min-h-11"><Link href={libraryHref(projectId)}>Back to Knowledge</Link></Button>
        </div>
        : query.isError || query.isPaused ? <>
          <Link href={libraryHref(projectId)} className={`${linkClass} text-sm`}>Back to Knowledge</Link>
          <Failed onRetry={retry}>The two statements could not be loaded. Nothing was changed.</Failed>
        </> : <p role="status" className="text-sm text-muted-foreground">Reading the two statements…</p>}
      </div>
    </section>
  );
}
