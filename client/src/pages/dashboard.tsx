// The Studio home (#13, #362, #1089): Resume on the last saved scene, a new
// scene described in one row, what waits, the projects, then all scenes. With no
// scene, Try a sample, Start blank and From brief take the place of Resume.
// Every start opens the one New scene sheet (#353). Each part is read alone, so
// one that fails hides no other. This page creates no scene itself.
// ?show=projects or ?show=scenes opens all of them and brings their heading up.
import { markFirstRun } from "@/components/studio/first-steps-model";
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { Link, useSearch } from "wouter";
import { useId } from "react";
import { useQuery, useQueryClient, type Query, type UseQueryResult } from "@tanstack/react-query";
import { Check, Paperclip, X } from "lucide-react";
import { Notices } from "@/components/notices";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { StatusLabel } from "@/components/ui/status-label";
import { Skeleton } from "@/components/ui/skeleton";
import { CostLine } from "@/components/ui/cost-line";
import { SavedBrief, type DraftBase } from "@/components/dashboard/saved-brief";
import type { BriefDraft, BriefFields } from "@shared/brief-draft";
import { PROJECTS, ProjectGallery } from "@/components/dashboard/project-gallery";
import { SceneCard, takeLabel } from "@/components/dashboard/scene-card";
import { StartRow } from "@/components/dashboard/start-row";
import { PartState, partTitle } from "@/components/project/project-scenes";
import { ItemMenu } from "@/components/lists/item-menu";
import { MatchState, ShowMore } from "@/components/lists/show-more";
import { openNewScene, type BreakdownPrice } from "@/components/new-scene/new-scene-sheet";
import { categoryFor } from "@/lib/project-category";
import { SAMPLE, type CreationStart } from "@/components/new-scene/creation-panel";
import { CreationNotice } from "@/components/new-scene/creation-notice";
import { discardReference } from "@/lib/project-thumbnail";
import { useFreeSceneRecovery } from "@/lib/free-scene-recovery";
import { serverReason } from "@/lib/request-reason";
import { SamplePlan } from "@/components/dashboard/sample-plan";
import { FREE_SAMPLES } from "@shared/scene-creation";
import { formatLength } from "@/lib/units";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { useAssistanceAvailability } from "@/hooks/use-assistance-availability";
import { nothingFocused, onceFocusReturned } from "@/lib/return-focus";
import { useShortcut } from "@/lib/shortcuts";
import { relativeTime } from "@/lib/relative-time";
import { shownAccount } from "@/lib/shown-account";
import { useAsked, usePagedList } from "@/hooks/use-paged-list";
import { useKeptBrief } from "@/hooks/use-kept-brief";
import { holdsWork, ownProject, readKeptBrief, type KeptBrief } from "@/lib/kept-brief";
import { pictureRefusal } from "@/lib/picture-rule";
import { briefDestination, destinationKnown, destinationReason, type BriefDestination } from "@/lib/brief-destination";
import { recentSessions, sessionHref } from "@/lib/sessions";
import { cn } from "@/lib/utils";
import type { ListedSession, SessionList } from "@shared/session-api";
import { REFERENCE_IMAGE_TYPES } from "@shared/breakdown";
import type { Page } from "@shared/paging";
import { disciplineSchema, type Discipline } from "@shared/scene";
import {
  sceneStages,
  stageLabels,
  type DashboardScene,
  type DashboardScenePage,
  type NeedsYou,
  type NeedsYouItem,
  type Project,
  type ProjectListItem,
  type SceneStage,
  type SceneUsage,
  type UsageResponse,
} from "@shared/schema";

const examples = [
  "A bare black-box stage for a two-hander: one table, two chairs, a doorway upstage centre.",
  "Night market alley for a chase: six stalls, hanging lanterns, a camera on a dolly at eye height.",
  "Derelict freighter cargo bay, two levels joined by a ramp, crates for cover.",
  "Skyline terrace lounge: bar counter, eight lounge chairs, planters along the glass edge.",
];
const MAX_REFERENCES = 6;
/** One line per stage for the first-run list, in sceneStages order. */
const stageDescriptions: Record<SceneStage, string> = {
  brief: "Describe the scene; it is broken down into elements you can edit.",
  blockout: "Grey, dimension-true boxes to agree scale and layout.",
  dressed: "Generated or catalogue looks on each object; geometry stays tagged.",
  lit: "Lights, cameras or sightlines for the discipline.",
  handed_off: "Files written for the next tool your department opens.",
};
/** Letter shortcuts stay off while a dialog or sheet is open over the page. */
const noDialogOpen = () => !document.querySelector('[role="dialog"]');

/** What the project line needs to know of a read. */
const pick = ({ error, isFetching, refetch }: UseQueryResult<unknown>) => ({ error, fetching: isFetching, retry: () => void refetch() });

/** The brief in its two forms, on one draft: the start row, and the full box while `open`. */
function BriefBox({ projects: newest, briefRef, open, first, toggle }: {
  /** The newest projects. */
  projects: UseQueryResult<Page<Project>>;
  briefRef: RefObject<HTMLTextAreaElement>;
  open: boolean;
  /** No project and no scene yet. */
  first: boolean;
  /** What stands between the two: the way to the full box. */
  toggle: ReactNode;
}) {
  const { toast } = useToast();
  const { user } = useAuth();
  // #514: the draft this account left in this browser. The Dashboard gives each
  // account its own composer, so this is read once.
  const [kept] = useState(() => readKeptBrief(user?.id));
  const [savedDimensions, setSavedDimensions] = useState<KeptBrief["dimensions"]>(kept?.dimensions),
    // The size typed in New scene, any axis of which may be unknown.
    [size, setSize] = useState(kept?.size);
  const [brief, setBrief] = useState(kept?.brief ?? ""),
    [discipline, setDiscipline] = useState<Discipline>(kept?.discipline ?? "stage"),
    [references, setReferences] = useState<KeptBrief["references"]>(kept?.references ?? []),
    [uploading, setUploading] = useState(false),
    [projectId, setProjectId] = useState(kept?.projectId ?? ""),
    [newName, setNewName] = useState<string | null>(kept?.newName ?? null),
    // The details typed with the text, and the saved draft it belongs to (#134).
    [fields, setFields] = useState<BriefFields>(kept?.fields ?? {}),
    [base, setBase] = useState<DraftBase | undefined>(kept?.base),
    // Clear, Undo clear and a scene made from the text start another one: a reply about the earlier text is not for it.
    [textNumber, setTextNumber] = useState(0);
  const form = { brief, discipline, references, projectId, newName, dimensions: savedDimensions, size, fields, base };
  const written = holdsWork(form);
  // The New scene sheet over this page writes the same draft, and this page follows it.
  const draft = useKeptBrief(user?.id, kept, {
    content: form, open, follow: true,
    take: (next, another) => {
      setBrief(next.brief); setDiscipline(next.discipline); setReferences(next.references); setProjectId(next.projectId); setNewName(next.newName);
      setSavedDimensions(next.dimensions); setSize(next.size); setFields(next.fields ?? {}); setBase(next.base);
      if (another) setTextNumber(n => n + 1);
    },
  });
  const clearDraft = () => {
    if (!written || uploading) return;
    draft.clear();
    briefRef.current?.focus({ preventScroll: true });
  };
  const clearRef = useRef(clearDraft);
  clearRef.current = clearDraft;
  // The row that stays in view must not cover what the keyboard reaches: index.css
  // scrolls each control clear of it by its height, which changes with its state.
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = actions.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => row.parentElement?.style.setProperty("--brief-actions", `${row.offsetHeight}px`));
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  const file = useRef<HTMLInputElement>(null);
  const projectControl = useRef<HTMLSelectElement | HTMLInputElement | HTMLButtonElement | null>(null);
  // A saved draft stays with its project when another becomes the most recent one.
  const own = ownProject(form);
  // The newest projects are enough for the short row. To choose one, or to know that the
  // draft's own is gone, the whole list is read, and only when it is longer than that.
  const absent = !!own && !newest.data?.items.some((project) => project.id === own);
  const whole = !!newest.data?.next && (open || absent);
  const every = useQuery<Project[]>({ queryKey: [PROJECTS], staleTime: 0, enabled: whole });
  const projects = whole ? { ...pick(every), data: every.data ?? (absent || every.error ? undefined : newest.data?.items) } : { ...pick(newest), data: newest.data?.items };
  const destination = briefDestination(
    projects,
    own,
    newName,
    brief,
  );
  // Any length can be reviewed: only the paid reading needs more words (#836), and the review says so.
  const reason = destinationReason(destination);
  const existingProject = destination.state === "chosen" ? destination.projectId : undefined;
  // A project's own file stays with that project; an uploaded picture goes with the text.
  const scopedReferences = references.filter(({ ref, projectId }) => ref.kind === "asset" || !projectId || projectId === existingProject);
  const { width, depth, height } = size ?? {};
  const fixedDimensions = existingProject && savedDimensions?.projectId === existingProject ? savedDimensions.dimensions
    : width && depth && height ? { width, depth, height } : undefined;
  function resumeDraft(draft: BriefDraft, base: DraftBase) {
    setBrief(draft.brief);
    setDiscipline(draft.discipline ?? "stage");
    setSavedDimensions({ projectId: draft.projectId, dimensions: draft.fixedDimensions });
    setSize(undefined);
    setFields(draft.fields);
    setBase(base);
    setReferences(draft.references.map(({ ref, key, status }, index) => ({
      ref, key, projectId: draft.projectId,
      name: `Saved reference ${index + 1}${status === "missing" ? " · unavailable" : ""}`,
    })));
  }
  async function upload(files: File[]) {
    const refused = pictureRefusal(files);
    if (refused) return void toast({ title: "Nothing was added", description: refused, variant: "destructive" });
    const room = MAX_REFERENCES - scopedReferences.length;
    if (files.length > room) toast({ title: `Up to ${MAX_REFERENCES} references`, variant: "destructive" });
    setUploading(true);
    try {
      for (const f of files.slice(0, room)) {
        const res = await fetch("/api/assets", {
          method: "POST",
          headers: { "Content-Type": f.type || "application/octet-stream", "X-Filename": f.name, ...shownAccount(user?.id) },
          body: f,
          credentials: "include",
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Upload failed (${res.status})`);
        const { key } = (await res.json()) as { key: string };
        setReferences((r) => [...r, { key, name: f.name, ref: { kind: "asset", key } }]);
      }
    } catch (e) {
      toast({ title: "Upload failed", description: serverReason(e instanceof Error ? e.message : String(e)), variant: "destructive" });
    } finally {
      setUploading(false);
    }
  }
  const canStart = !!brief.trim() && !uploading && destinationKnown(destination);
  // One start per press: while the New scene sheet is open over the page, or
  // in the moment before it renders, a second click or ⌘↵ is ignored, so a
  // rapid double submit opens one flow.
  const starting = useRef(false);
  const startsNow = () => {
    if (starting.current || !noDialogOpen()) return false;
    starting.current = true;
    setTimeout(() => (starting.current = false), 300);
    return true;
  };
  /** What the sheet is given beside the draft, for a browser that could not keep one. */
  const typedHere = {
    brief,
    discipline,
    referenceKeys: scopedReferences.flatMap(r => r.key ? [r.key] : []),
    referenceNames: Object.fromEntries(scopedReferences.flatMap(r => r.key ? [[r.key, r.name]] : [])),
    ...(fixedDimensions ? { fixedDimensions } : {}),
  };
  /** From the row, on to the New scene form with what is here. The form has its own project list, so this waits for none. */
  function goOn(at?: { speak: true } | { sketch: true }) {
    if (uploading || !startsNow()) return;
    const into = destination.state === "chosen" ? destination.projectId : own;
    openNewScene({
      ...(into ? { projectId: into } : newName !== null ? { newProject: { title: newName, category: categoryFor[discipline] } } : {}),
      ...(written ? typedHere : {}),
      ...at,
    });
  }
  function start() {
    if (!canStart || (destination.state !== "chosen" && destination.state !== "new") || !startsNow()) return;
    // Opens the free review and sends nothing. A new project is named here and
    // created by the New scene sheet only when it first sends something (a parts
    // list or an empty scene), so a closed sheet leaves no project.
    openNewScene({
      ...(destination.state === "chosen"
        ? { projectId: destination.projectId }
        : { newProject: { title: destination.name.trim(), category: categoryFor[discipline] } }),
      ...typedHere,
      startBreakdown: true,
    });
  }
  const startRef = useRef(start);
  startRef.current = start;
  const canStartRef = useRef(canStart);
  canStartRef.current = canStart;
  // ⌘↵ is handled in the brief field: the New scene sheet owns the
  // registry's mod+enter while it is open, and a key can be registered once.
  // The field, the button and this command all run start(), one guard.
  useShortcut({
    id: "dashboard-start-breakdown",
    label: "Dashboard: review the brief (⌘ / Ctrl+Enter in the brief)",
    key: "",
    run: useCallback(() => void startRef.current(), []),
    enabled: useCallback(() => canStartRef.current, []),
  });
  useShortcut({
    id: "dashboard-brief-project",
    label: "Dashboard: choose the brief's project",
    key: "p",
    run: useCallback(() => projectControl.current?.focus(), []),
    enabled: useCallback(() => openRef.current && noDialogOpen(), []),
  });
  useShortcut({
    id: "dashboard-clear-brief",
    label: "Dashboard: clear the brief kept on this device",
    key: "",
    run: useCallback(() => clearRef.current(), []),
    enabled: useCallback(() => writtenRef.current && noDialogOpen(), []),
  });
  const writtenRef = useRef(written);
  writtenRef.current = written;
  const openRef = useRef(open);
  openRef.current = open;
  const touch = "h-11 sm:h-9";
  // #362: the brief is one of the starts, not a separate block. Closing it
  // only hides it, so the text and references stay, also across a reload (#514).
  return (
    <div className="space-y-2">
      {!open && (
        <StartRow first={first} brief={brief} onBrief={setBrief} references={scopedReferences} onRemove={(one) => setReferences((all) => all.filter((r) => r !== one))}
          attach={() => file.current?.click()} uploading={uploading} full={scopedReferences.length >= MAX_REFERENCES}
          status={written ? draft.status : null} canReview={canStart} blocked={brief.trim() ? reason : null} onReview={start} onGoOn={goOn} />
      )}
      {toggle}
      <section id="scenes-brief" className="scroll-my-4 border rounded-md p-4 space-y-3" aria-label="Brief" hidden={!open}>
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <h2 className="text-xs uppercase tracking-wider text-muted-foreground">From brief</h2>
          <span className="flex flex-wrap items-center gap-x-3 text-xs font-mono text-muted-foreground">
            {written ? <>
              <span data-testid="brief-kept">
                {draft.status}
              </span>
              <button type="button" className="underline underline-offset-4 min-h-11 sm:min-h-0" disabled={uploading} onClick={clearDraft}>Clear draft</button>
            </> : draft.cleared && (
              <button type="button" className="underline underline-offset-4 min-h-11 sm:min-h-0" onClick={() => { draft.undoClear(); briefRef.current?.focus({ preventScroll: true }); }}>Undo clear</button>
            )}
            <span className="hidden sm:inline" data-testid="brief-keys">
              <kbd>F</kbd> to open · <kbd>⌘⏎</kbd> to review
            </span>
          </span>
        </div>
        <Textarea
          ref={briefRef}
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          // A field that is partly in view is not scrolled on focus or while typing, so its
          // last lines could stay behind the row below. By key only: a press must not move the page.
          onKeyUp={(e) => e.currentTarget.scrollIntoView?.({ block: "nearest" })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void start();
            }
          }}
          placeholder="Paste a design brief or a script page"
          className="min-h-24"
          aria-label="Brief"
          aria-keyshortcuts="Control+Enter Meta+Enter"
          aria-describedby={reason ? "brief-start-reason" : undefined}
          data-testid="input-brief"
        />
        <div className="flex flex-wrap gap-2">
          {examples.map((ex) => (
            <button key={ex} type="button" onClick={() => setBrief(ex)} className="text-xs border rounded-md px-3 py-1 hover:border-primary text-left min-h-11 sm:min-h-0" data-testid="example-chip">
              {ex.split(":")[0]}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {scopedReferences.length > 0 && (
            <ul className="flex flex-wrap gap-2 text-xs font-mono" aria-label="References">
              {scopedReferences.map((r) => (
                <li key={JSON.stringify(r.ref)} className="border rounded px-2 py-0.5 flex items-center gap-1">
                  {r.name}
                  <button aria-label={`Remove ${r.name}`} className="min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center" onClick={() => { setReferences((x) => x.filter(y => y !== r)); if (r.ref.kind === "asset") discardReference(r.ref.key); }}>
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <input ref={file} type="file" multiple accept={REFERENCE_IMAGE_TYPES.join(",")} className="hidden" data-testid="input-reference" onChange={(e) => void upload(Array.from(e.target.files ?? []))} />
          <Button variant="outline" size="sm" className={touch} disabled={uploading || scopedReferences.length >= MAX_REFERENCES} onClick={() => file.current?.click()}>
            <Paperclip className="h-4 w-4 mr-1" /> {uploading ? "Uploading…" : `Attach · ${scopedReferences.length}/${MAX_REFERENCES}`}
          </Button>
        </div>
        {destination.state === "chosen" && <SavedBrief key={`${user?.id}:${destination.projectId}:${textNumber}`} projectId={destination.projectId} projectName={destination.title}
          content={{ brief, discipline, references: scopedReferences.map(ref => ref.ref), fields, fixedDimensions }}
          base={base?.projectId === destination.projectId ? base : undefined} onBase={setBase}
          onDetails={(details, reply) => {
            if (reply) draft.broughtBySave(details.fields);
            setFields(details.fields);
            // The size of another project's draft is not this one's to change.
            if (details.fixedDimensions || fixedDimensions) { setSavedDimensions({ projectId: destination.projectId, dimensions: details.fixedDimensions }); setSize(undefined); }
          }}
          onResume={resumeDraft} disabled={uploading} active={open} />}
        <details className="text-sm" data-testid="brief-options">
          <summary className={`cursor-pointer text-xs font-mono text-muted-foreground inline-flex items-center ${touch}`}>
            Brief options · <span className="capitalize ml-1">{discipline}</span>
          </summary>
          <div className="pt-2">
            <select aria-label="Discipline" className={`border bg-background rounded p-2 text-sm capitalize ${touch}`} value={discipline} onChange={(e) => setDiscipline(e.target.value as Discipline)}>
              {disciplineSchema.options.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>
        </details>
        {/* #514: where the brief goes, why Start waits and Start itself stay in
            view while the text above scrolls. A very short window has no room
            for both, so there the row stays in place. */}
        <div ref={actions} data-testid="brief-actions" className="brief-actions -mx-4 !-mb-4 space-y-2 rounded-b-md border-t bg-background px-4 py-3">
          <BriefProjectLine
            destination={destination}
            projects={projects.data ?? []}
            controlRef={projectControl}
            newName={newName}
            onChoose={setProjectId}
            onName={setNewName}
            onRetry={projects.retry}
            touch={touch}
          />
          <div className="flex flex-wrap items-center justify-end gap-3">
            {destinationKnown(destination) && <BriefPrice references={scopedReferences.filter(reference => reference.key).length} />}
            <Button
              disabled={!canStart}
              className={touch}
              onClick={() => void start()}
              aria-describedby={reason ? "brief-start-reason" : undefined}
              data-testid="button-start-breakdown"
            >
              Review brief · free <kbd aria-hidden className="ml-2 text-xs">⌘⏎</kbd>
            </Button>
          </div>
          {reason && (
            <p id="brief-start-reason" className="text-xs font-mono text-muted-foreground" data-testid="brief-start-reason">
              {reason}
              {brief.trim() || scopedReferences.length
                ? ` Your text${scopedReferences.length ? ` and ${scopedReferences.length} ${scopedReferences.length === 1 ? "reference" : "references"}` : ""} ${scopedReferences.length ? "are" : "is"} kept.`
                : ""}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

/** The Brief's project line: loading, chosen, confirmed empty, failed, or choose again (#514). */
function BriefProjectLine({
  destination,
  projects,
  newName,
  controlRef,
  onChoose,
  onName,
  onRetry,
  touch,
}: {
  destination: BriefDestination;
  projects: Project[];
  /** The new project the draft names, also while another one is chosen. */
  newName: string | null;
  controlRef: MutableRefObject<HTMLSelectElement | HTMLInputElement | HTMLButtonElement | null>;
  onChoose: (id: string) => void;
  onName: (name: string) => void;
  onRetry: () => void;
  touch: string;
}) {
  const ref = (el: HTMLSelectElement | HTMLInputElement | HTMLButtonElement | null) => {
    controlRef.current = el;
  };
  const picker = (
    <select
      ref={ref}
      aria-label="Project"
      className={`border bg-background rounded p-2 text-sm max-w-64 ${touch}`}
      value={destination.state === "chosen" ? destination.projectId : ""}
      onChange={(e) => onChoose(e.target.value)}
      aria-invalid={destination.state === "reselect" || undefined}
    >
      {destination.state === "reselect" && <option value="" disabled>Choose again</option>}
      {projects.map((p) => (
        <option key={p.id} value={p.id}>{p.title}</option>
      ))}
      {newName !== null && destination.state !== "reselect" && <option value="">New project…</option>}
    </select>
  );
  let body: ReactNode;
  switch (destination.state) {
    case "loading":
      body = (
        <StatusLabel intent="working" role="status">
          <span aria-hidden>…</span> Loading projects · no project assumed
        </StatusLabel>
      );
      break;
    case "failed":
      body = (
        <>
          <StatusLabel intent="error" role="alert">
            <X className="h-3 w-3" aria-hidden /> Couldn't load projects
          </StatusLabel>
          <Button ref={ref} variant="outline" size="sm" className={touch} onClick={onRetry} aria-keyshortcuts="R">
            Retry <kbd aria-hidden className="ml-2 text-xs">R</kbd>
          </Button>
          <span className="text-xs text-muted-foreground basis-full">No project is picked for you after an error. Retry reloads in place.</span>
        </>
      );
      break;
    case "new":
      body = (
        <>
          {projects.length ? picker : <StatusLabel intent="neutral">No projects yet · confirmed</StatusLabel>}
          <label className="flex items-center gap-2 text-xs font-mono">
            New project name
            <Input
              ref={projects.length ? undefined : ref}
              value={destination.name}
              maxLength={200}
              onChange={(e) => onName(e.target.value)}
              className={`max-w-64 ${touch}`}
              data-testid="input-new-project-name"
            />
          </label>
          <span className="text-xs text-muted-foreground basis-full">
            The brief starts in this new project. Nothing is created or charged until the New scene flow sends it; closing it leaves nothing.
          </span>
        </>
      );
      break;
    case "chosen":
    case "reselect":
      body = (
        <>
          {picker}
          {destination.state === "chosen" ? (
            <span className="inline-flex items-center gap-1 text-xs font-mono text-muted-foreground">
              <Check className="h-3 w-3" aria-hidden /> {destination.explicit ? "chosen" : "most recent"}
            </span>
          ) : (
            <StatusLabel intent="warning">
              <X className="h-3 w-3" aria-hidden /> Removed or unavailable · choose again
            </StatusLabel>
          )}
        </>
      );
      break;
  }
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="brief-destination" data-state={destination.state}>
      <span className="text-xs uppercase tracking-wider text-muted-foreground">
        Project <kbd aria-hidden className="ml-1 normal-case">P</kbd>
      </span>
      {body}
    </div>
  );
}

export function NeedsYouStrip({ data, error, query }: {
  data?: NeedsYou;
  error: Error | null;
  /** On the page itself: a failed or running read is said here, above what was read before. */
  query?: UseQueryResult<NeedsYou>;
}) {
  type Scenes = { sceneId: string | null; title: string | null; count: number }[];
  // Each entry is a link: one scene opens it; several list each scene.
  const entry = (label: string, count: number | null | undefined, scenes: Scenes | undefined, allHref: string | null) => {
    const linked = (scenes ?? []).filter((s): s is Scenes[number] & { sceneId: string } => !!s.sceneId);
    const href = allHref ?? (linked.length === 1 ? `/studio/${linked[0].sceneId}` : null);
    return (
      <div className="border rounded-md p-3 flex-1 min-w-40" data-testid={`needs-${label.split(" ")[0].toLowerCase()}`}>
        <p className="text-xs text-muted-foreground">{label}</p>
        {count === null ? (
          <p className="text-sm font-mono text-muted-foreground" title="Arrives with review links (#19)">Not available yet</p>
        ) : count && href ? (
          <Link href={href} className="text-2xl font-mono underline-offset-4 hover:underline">{count}</Link>
        ) : (
          <span className="text-2xl font-mono">{count ?? "–"}</span>
        )}
        {count ? (
          <ul className="mt-1 space-y-0.5 text-xs">
            {linked.slice(0, 4).map((s) => (
              <li key={s.sceneId}>
                <Link href={`/studio/${s.sceneId}`} className="hover:underline">{s.title ?? s.sceneId.slice(0, 8)} · {s.count}</Link>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  };
  if (error) return <p role="alert" className="text-sm text-destructive">Needs you: {serverReason(error.message)}</p>;
  return (
    <section aria-label="Needs you" className="space-y-2">
      <h2 tabIndex={-1} className={partTitle}>Needs you</h2>
      {query && <PartState query={query} what="waiting items" />}
      {(data || !query) && <div className="flex flex-wrap gap-3">
        {entry("Review links awaiting a decision", data ? data.reviews?.count ?? null : undefined, data?.reviews?.scenes, null)}
        {entry("Comments unresolved", data ? data.comments?.count ?? null : undefined, data?.comments?.scenes, null)}
        {entry("Jobs failed", data?.failedJobs.count, data?.failedJobs.scenes, data && data.failedJobs.scenes.length > 1 ? "/queue?status=failed" : null)}
        {data && data.decisions !== undefined &&
          entry("Decisions to act on", data.decisions?.count ?? null, data.decisions?.scenes, null)}
        {data && data.proposals !== undefined &&
          entry("Proposals to approve", data.proposals?.count ?? null, data.proposals?.scenes, null)}
      </div>}
      {data?.items && <NeedsYouList items={data.items} truncated={truncatedKinds(data)} />}
    </section>
  );
}

const actionLabel: Record<NeedsYouItem["target"], string> = {
  review: "Open review",
  studio: "Open in Studio",
  queue: "Open queue",
};
const kindLabel: Record<NeedsYouItem["kind"], string> = {
  failed_job: "Failed job",
  review: "Awaiting decision",
  comment: "Comment",
  decision: "Decision",
  proposal: "Proposal",
};
const truncatedLabel: Record<NeedsYouItem["kind"], string> = {
  failed_job: "failed jobs",
  review: "review links awaiting a decision",
  comment: "unresolved comments",
  decision: "decisions",
  proposal: "proposals",
};
/** A kind whose items the server capped: how many came back of how many. */
export interface TruncatedKind {
  kind: NeedsYouItem["kind"];
  shown: number;
  count: number;
}
/** The kinds the server capped (each kind's count is exact; its items stop at the newest itemLimit). */
export function truncatedKinds(data: NeedsYou): TruncatedKind[] {
  const items = data.items ?? [];
  const kinds: [NeedsYouItem["kind"], { count: number; truncated?: boolean } | null | undefined][] = [
    ["failed_job", data.failedJobs],
    ["review", data.reviews],
    ["comment", data.comments],
    ["decision", data.decisions],
    ["proposal", data.proposals],
  ];
  return kinds
    .filter(([, c]) => c?.truncated)
    .map(([kind, c]) => ({ kind, shown: items.filter((i) => i.kind === kind).length, count: c!.count }));
}
const LIST_LIMIT = 8;
/** The itemised Needs you list (#163), newest first. */
export function NeedsYouList({ items, now, truncated = [] }: { items: NeedsYouItem[]; now?: number; truncated?: TruncatedKind[] }) {
  const [all, setAll] = useState(false);
  if (!items.length) return <p className="text-sm text-muted-foreground" data-testid="needs-empty">Nothing waiting on you.</p>;
  const shown = all ? items : items.slice(0, LIST_LIMIT);
  return (
    <div className="space-y-2">
      {truncated.map((t) => (
        <p key={t.kind} className="text-xs text-muted-foreground" data-testid="needs-truncated">
          Only the newest {t.shown} of {t.count} {truncatedLabel[t.kind]} are listed.
        </p>
      ))}
      <ul className="divide-y border rounded-md" aria-label="Waiting on you">
        {shown.map((item) => (
          <li key={item.id} className="p-3 flex flex-wrap items-start justify-between gap-2 text-sm" data-testid="needs-item">
            <div className="min-w-0 space-y-0.5">
              <p className="break-words">{item.text}</p>
              <p className="text-xs font-mono text-muted-foreground">
                {kindLabel[item.kind]}
                {item.sceneTitle ? ` · ${item.sceneTitle}` : ""} ·{" "}
                <time dateTime={item.at} title={new Date(item.at).toLocaleString()}>
                  {relativeTime(item.at, now)}
                </time>
              </p>
            </div>
            <Link href={item.href} className="text-xs underline underline-offset-4 shrink-0">
              {actionLabel[item.target]}
            </Link>
          </li>
        ))}
      </ul>
      {items.length > LIST_LIMIT && (
        <Button variant="outline" size="sm" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${items.length}`}
        </Button>
      )}
    </div>
  );
}

/**
 * What a scene's credits cell can say truthfully (#841). No job at all is a
 * known zero; a job without a recorded cost is not zero, and an older or
 * unprepared server leaves it unknown.
 */
export function creditsLabel(row: SceneUsage, available: boolean, unit: string | null): string {
  const amount = (n: number) => `${n} ${unit ?? "credits"}`;
  if (!available || row.jobs === undefined) return row.credits === null ? "Unavailable" : amount(row.credits);
  if (row.jobs === 0) return `${amount(0)} · no jobs`;
  if (row.credits === null) return "Not recorded";
  return row.unpricedJobs ? `${amount(row.credits)} + ${row.unpricedJobs} not recorded` : amount(row.credits);
}
export function UsagePanel({ data, error }: { data?: UsageResponse; error: Error | null }) {
  return (
    <section aria-label="Usage" className="border rounded-md p-4 space-y-2">
      <h2 className="text-xs uppercase tracking-wider text-muted-foreground">Cost per scene</h2>
      {error ? (
        <p role="alert" className="text-sm text-destructive">{serverReason(error.message)}</p>
      ) : !data ? (
        <Skeleton className="h-16 w-full" />
      ) : (
        <>
          <p className="text-xs text-muted-foreground" id="usage-notes">
            {data.available
              ? "Objects in scene counts everything placed, including free blockout boxes. Generated counts what a job made. Credits are the quotes on every job, including failed and cancelled ones; they are not your balance or a charge."
              : "Job costs can't be read here, so credits and generated counts are unavailable, not zero."}
          </p>
          <table className="w-full text-xs sm:text-sm font-mono" aria-label="Cost per scene" aria-describedby="usage-notes">
            <thead className="text-xs text-muted-foreground text-left">
              <tr className="align-bottom">
                <th scope="col" className="font-normal">Scene</th>
                {["Objects in scene", "Generated objects", "Generated worlds", "Credits quoted"].map((name) => (
                  <th key={name} scope="col" className="font-normal text-right pl-2">{name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.sceneId} className="border-t">
                  <td className="py-1 break-words">{r.title}</td>
                  {[r.sceneObjects, r.generatedObjects, r.generatedWorlds].map((n, i) => (
                    <td key={i} className="text-right pl-2">{n ?? "Unavailable"}</td>
                  ))}
                  <td className="text-right pl-2">{creditsLabel(r, data.available, data.unit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

/** The scene this device last saw at the top of Scenes, for a failed list (#362). */
interface LastScene {
  id: string;
  title: string;
  updatedAt: string;
}
/** Scoped to the account, so another account on this device never sees it. */
const lastSceneKey = (accountId: string) => `scenographist:scenes:last:${accountId}`;
export function readLastScene(accountId: string | null | undefined): LastScene | null {
  if (!accountId) return null;
  try {
    const value = JSON.parse(localStorage.getItem(lastSceneKey(accountId)) ?? "null") as LastScene | null;
    return value && typeof value.id === "string" && typeof value.title === "string" ? value : null;
  } catch {
    return null;
  }
}
export function rememberLastScene(accountId: string | null | undefined, scene: DashboardScene) {
  if (!accountId) return;
  try {
    localStorage.setItem(lastSceneKey(accountId), JSON.stringify({ id: scene.id, title: scene.title, updatedAt: scene.updatedAt }));
  } catch {
    /* private window or blocked storage: the failed state just omits it */
  }
}
/** Most recently saved first; scenes without a time keep their API order. */
export function bySavedTime(scenes: DashboardScene[]) {
  const time = (s: DashboardScene) => {
    const t = Date.parse(s.updatedAt);
    return Number.isNaN(t) ? -Infinity : t;
  };
  return scenes.map((s, i) => [s, i] as const).sort((a, b) => time(b[0]) - time(a[0]) || a[1] - b[1]).map(([s]) => s);
}
const savedLabel = (iso: string) => (Number.isNaN(Date.parse(iso)) ? "Saved" : `Saved ${relativeTime(iso)}`);
const SCENES = "/api/dashboard/scenes";
/** A list of projects that failed with nothing to show for it: the first page, a search or the brief's whole list. */
const failedProjects = ({ queryKey: [path, part], state }: Query) => path === PROJECTS && (part === undefined || part === "pages") && state.status === "error" && state.data === undefined;
const RECENT = 4;
const touch = "h-11 sm:h-9";

/** The scene's real footprint and its objects seen from above, drawn to scale with two plan dimensions. */
function FootprintPreview({ scene }: { scene: DashboardScene }) {
  const { width, depth } = scene.footprint;
  const scale = 100 / Math.max(width, depth, 0.001);
  const w = Math.max(width * scale, 4),
    d = Math.max(depth * scale, 4);
  const clip = useId();
  const plan = scene.plan ?? [];
  return (
    <figure className="border rounded-md p-3 bg-muted/20 shrink-0 w-full sm:w-56" data-testid="resume-preview">
      <svg viewBox="-14 -14 128 128" className="w-full h-36 sm:h-40" role="img" aria-label={`Plan footprint ${formatLength(width)} by ${formatLength(depth)}`}>
        {plan.length > 0 && (
          <g clipPath={`url(#${clip})`} fill="currentColor" fillOpacity={0.15} stroke="currentColor" strokeWidth={0.75} className="text-foreground">
            <clipPath id={clip}><rect x={(100 - w) / 2} y={(100 - d) / 2} width={w} height={d} /></clipPath>
            {plan.map((corners, i) => (
              <polygon key={i} points={corners.map(([x, z]) => `${50 + x * scale},${50 + z * scale}`).join(" ")} />
            ))}
          </g>
        )}
        <rect x={(100 - w) / 2} y={(100 - d) / 2} width={w} height={d} fill="none" stroke="currentColor" strokeWidth={1} className="text-muted-foreground" />
        <text x={50} y={(100 - d) / 2 - 4} textAnchor="middle" fontSize={8} fill="currentColor" className="font-mono text-muted-foreground">{formatLength(width)}</text>
        <text x={(100 - w) / 2 - 4} y={50} textAnchor="middle" fontSize={8} fill="currentColor" className="font-mono text-muted-foreground" transform={`rotate(-90 ${(100 - w) / 2 - 4} 50)`}>{formatLength(depth)}</text>
      </svg>
      <figcaption className="text-xs font-mono text-muted-foreground">Plan · {scene.objectCount} {scene.objectCount === 1 ? "object" : "objects"}</figcaption>
    </figure>
  );
}

/** What waits in one scene, counted by the same read as Needs you. */
function waitingIn(sceneId: string, needs: NeedsYou | undefined) {
  const kinds: [{ scenes: { sceneId: string | null; count: number }[] } | null | undefined, string, string][] = [
    [needs?.reviews, "review link awaiting a decision", "review links awaiting a decision"],
    [needs?.comments, "unresolved comment", "unresolved comments"],
    [needs?.decisions, "decision to act on", "decisions to act on"],
    [needs?.failedJobs, "failed job", "failed jobs"],
  ];
  return kinds.flatMap(([kind, one, many]) => {
    const count = kind?.scenes.find((s) => s.sceneId === sceneId)?.count;
    return count ? [`${count} ${count === 1 ? one : many}`] : [];
  });
}

/** Returning artist: the last saved scene first (#362), with its project and what waits in it. */
function ResumeCard({ scene, project, waiting, proposal, primaryRef }: {
  scene: DashboardScene;
  project?: string;
  waiting: string[];
  /** A session about this scene with a change that waits for an answer. */
  proposal?: ListedSession;
  primaryRef: RefObject<HTMLAnchorElement>;
}) {
  const { width, depth, height } = scene.footprint;
  const place = [project, scene.revision === undefined ? undefined : `revision ${scene.revision}`].filter(Boolean).join(" · ");
  return (
    <section className="border rounded-md p-4 md:p-6 flex flex-col sm:flex-row gap-4" aria-labelledby="resume-title" data-testid="resume">
      <FootprintPreview scene={scene} />
      <div className="flex-1 min-w-0 space-y-3">
        <p className="text-xs uppercase tracking-wider text-muted-foreground">Pick up where you left off</p>
        <h2 id="resume-title" className="font-serif text-2xl leading-tight break-words">{scene.title}</h2>
        {place && <p className="text-muted-foreground [overflow-wrap:anywhere]" data-testid="resume-place">{place}</p>}
        <p className="text-xs font-mono text-muted-foreground">
          {formatLength(width)} × {formatLength(depth)} × {formatLength(height)} · <span className="capitalize">{scene.discipline}</span> · {stageLabels[scene.stage]}
          {scene.latestTake ? ` · ${takeLabel(scene.latestTake)}` : ""}
        </p>
        <p className="text-xs font-mono" data-testid="resume-saved">
          <Check className="inline h-3 w-3 mr-1" aria-hidden />
          {Number.isNaN(Date.parse(scene.updatedAt)) ? "Saved" : (
            <>Saved <time dateTime={scene.updatedAt} title={new Date(scene.updatedAt).toLocaleString()}>{relativeTime(scene.updatedAt)}</time></>
          )}{" "}· Studio
        </p>
        {(proposal || waiting.length > 0) && (
          <p className="text-primary [overflow-wrap:anywhere]" data-testid="resume-waiting">
            Waiting for you: {proposal && <Link href={sessionHref(proposal)} className="underline underline-offset-4 touch:inline-flex touch:min-h-11 touch:items-center">1 proposal in “{proposal.title}”</Link>}
            {proposal && waiting.length > 0 && " · "}{waiting.join(" · ")}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild className={touch}>
            <Link href={`/studio/${scene.id}`} ref={primaryRef} data-testid="button-resume">
              Resume <kbd aria-hidden className="ml-2 text-xs">↵</kbd>
            </Link>
          </Button>
          <Button asChild variant="outline" className={touch}>
            <Link href={`/projects/${scene.projectId}`}>Open the project</Link>
          </Button>
          <ItemMenu item={{ kind: "scene", id: scene.id, title: scene.title }} />
        </div>
      </div>
    </section>
  );
}

/** Up to four more scenes by saved time; status is text plus a mark. */
function RecentRows({ scenes }: { scenes: DashboardScene[] }) {
  if (!scenes.length) return null;
  return (
    <section aria-labelledby="recent-title" className="space-y-2">
      <h2 id="recent-title" className="text-xs uppercase tracking-wider text-muted-foreground">Recent · by saved time</h2>
      <ul className="divide-y border rounded-md" data-testid="recent-scenes">
        {scenes.map((s) => (
          <li key={s.id} className="flex items-center gap-1 pr-1 hover:bg-accent">
            <Link href={`/studio/${s.id}`} className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 p-3 min-h-11">
              <span className="break-words">{s.title}</span>
              <span className="flex items-center gap-2 text-xs font-mono text-muted-foreground">
                {s.stage === "handed_off" ? (
                  <StatusLabel intent="neutral"><Check className="h-3 w-3" aria-hidden /> Handed off</StatusLabel>
                ) : (
                  <StatusLabel intent="warning"><span aria-hidden>◐</span> {stageLabels[s.stage]} · not handed off</StatusLabel>
                )}
                {savedLabel(s.updatedAt)}
              </span>
            </Link>
            <ItemMenu item={{ kind: "scene", id: s.id, title: s.title }} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One of the three newcomer starts. */
function StartChoice({ title, detail, children, testId }: { title: string; detail: ReactNode; children: ReactNode; testId: string }) {
  return (
    <div className="border rounded-md p-4 flex flex-col gap-3" data-testid={testId}>
      <h3 className="font-mono text-sm">{title}</h3>
      <div className="text-sm text-muted-foreground flex-1 space-y-1">{detail}</div>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

/** From brief's price: shown before it runs, with the free way on when it is unavailable. */
function BriefStartPrice() {
  const assistance = useAssistanceAvailability();
  const { data } = useQuery<BreakdownPrice>({ queryKey: ["/api/breakdowns/price?references=0"], enabled: assistance.available });
  if (!assistance.query.isFetched && !assistance.query.isError) return <CostLine state="estimating" />;
  if (!assistance.available)
    return (
      <span data-testid="brief-start-price">
        <span className="block font-mono text-xs"><X className="inline h-3 w-3 mr-1" aria-hidden />Assisted breakdown unavailable here</span>
        <span className="block text-xs">Continue free: the brief is kept and you write its rows by hand · 0 credits</span>
      </span>
    );
  if (!data) return <CostLine state="estimating" />;
  return (
    <span data-testid="brief-start-price" className="block text-xs">
      Assisted breakdown <CostLine state="known" amount={data.credits} unit={data.unit} /> · asked before it runs
    </span>
  );
}

/** Newcomer: Try a sample first, then Start blank and From brief (#362). */
function FirstScene({ briefToggle, primaryRef, onStart }: { briefToggle: ReactNode; primaryRef: RefObject<HTMLButtonElement>; onStart: (start: CreationStart) => void }) {
  const sample = FREE_SAMPLES[SAMPLE];
  return (
    <section className="space-y-4" aria-labelledby="first-scene-title">
      <div>
        <h2 id="first-scene-title" className="font-serif text-2xl">Start your first scene</h2>
        <p className="text-sm text-muted-foreground">Or one of these three starts. Each opens the New scene sheet, then the same Studio.</p>
      </div>
      <div className="border rounded-md p-4 md:p-6 md:[@media(max-height:499px)]:p-3 flex flex-col md:flex-row gap-4" data-testid="start-sample">
        <SamplePlan />
        <div className="flex-1 min-w-0 space-y-2 md:[@media(max-height:499px)]:grid md:[@media(max-height:499px)]:grid-cols-[minmax(0,1fr)_auto] md:[@media(max-height:499px)]:gap-x-4">
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Suggested for a first scene</p>
          <h3 className="font-serif text-xl">{sample.label}</h3>
          <p className="text-sm text-muted-foreground">A copy that is yours to edit: {sample.summary}. Closing it never deletes or charges.</p>
          <p className="text-xs font-mono">Free · 0 credits · Undo kept in Studio</p>
          <Button ref={primaryRef} className={cn(touch, "touch:min-h-11 md:[@media(max-height:499px)]:col-start-2 md:[@media(max-height:499px)]:row-span-4 md:[@media(max-height:499px)]:row-start-1 md:[@media(max-height:499px)]:self-start")} onClick={() => onStart(SAMPLE)} data-testid="button-try-sample">
            Try a sample <kbd aria-hidden className="ml-2 text-xs">↵</kbd>
          </Button>
        </div>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <StartChoice title="Start blank" testId="start-blank" detail={<p>Empty plan, no rooms. Add rooms from the plan toolbar. Free · 0 credits.</p>}>
          <Button variant="outline" className={touch} onClick={() => onStart("blank")} aria-keyshortcuts="B">
            Start blank <kbd aria-hidden className="ml-2 text-xs">B</kbd>
          </Button>
        </StartChoice>
        <StartChoice
          title="From brief"
          testId="start-brief"
          detail={
            <>
              <p>Write or paste the brief. The text stays with the scene.</p>
              <BriefStartPrice />
            </>
          }
        >
          {briefToggle}
        </StartChoice>
      </div>
    </section>
  );
}

/** Tool education beside the current task, not a separate tour (#362). */
function BesideThisStep() {
  return (
    <aside className="border rounded-md p-4 space-y-4 text-sm" aria-labelledby="beside-title" data-testid="beside-this-step">
      <div>
        <h2 id="beside-title" className="text-xs uppercase tracking-wider text-muted-foreground">Beside this step</h2>
        <p className="text-muted-foreground">After Try a sample. Each step names the tool you use.</p>
      </div>
      <ol className="space-y-2 font-mono text-xs" aria-label="First scene steps">
        {[
          ["Open the sample", "Try a sample · ↵"],
          ["One edit: widen Opening B to 2.20 m", "Pick it · Width"],
          ["Undo it", "Undo scene edit · ⌘Z"],
          ["Saved as you go", "Studio header"],
          ["Reopen from Studio", "Resume"],
          ["Hand off a revision", "Studio · Export"],
        ].map(([step, tool], i) => (
          <li key={step} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2">
            <span className="text-muted-foreground">{i + 1}</span>
            <span>
              {step} <span className="text-muted-foreground">· {tool}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="border-t pt-3 text-xs font-mono" data-testid="beside-spend">
        Spend on this path · 0 credits
        <span className="block text-muted-foreground font-sans">A paid step shows its price and asks first. Nothing is charged without a confirm.</span>
      </p>
      <details className="border-t pt-3">
        <summary className="cursor-pointer text-xs font-mono text-muted-foreground min-h-11 sm:min-h-0 flex items-center">Every scene moves through five stages</summary>
        <ol className="space-y-2 pt-2" aria-label="Scene stages">
          {sceneStages.map((s, i) => (
            <li key={s} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2 text-sm">
              <span className="font-mono text-muted-foreground">{i + 1}</span>
              <span>
                <span className="font-mono">{stageLabels[s]}</span>
                <span className="block text-muted-foreground break-words">{stageDescriptions[s]}</span>
              </span>
            </li>
          ))}
        </ol>
      </details>
      <p className="text-xs text-muted-foreground">
        Every tool's purpose, inputs and cost: <Link href="/help" className="inline-flex min-h-11 items-center underline underline-offset-4 text-foreground sm:min-h-0">Studio tool guide</Link>
      </p>
    </aside>
  );
}

export default function Dashboard() {
  const accountId = useAuth().user?.id ?? null;
  // The first page of each long list, without a filter: Resume, Recent, the projects and every count are read from these two.
  const { query: scenes, ...moreScenes } = usePagedList<DashboardScene, DashboardScenePage>(SCENES);
  const needs = useQuery<NeedsYou>({ queryKey: ["/api/dashboard/needs-you"], staleTime: 0, refetchOnWindowFocus: true });
  const usage = useQuery<UsageResponse>({ queryKey: ["/api/usage/scenes"], staleTime: 0 });
  const allProjects = usePagedList<ProjectListItem>(PROJECTS), projects = allProjects.query;
  // The rail's own list, so beside the rail nothing more is asked for; a phone has no rail and reads it here.
  const sessions = useQuery<SessionList>(recentSessions);
  // Another account can take this tab over without a reload. The rail drops the lists it reads; these are this page's own.
  const client = useQueryClient(), seen = useRef(accountId);
  useEffect(() => {
    if (seen.current && accountId && seen.current !== accountId)
      for (const url of ["/api/projects", "/api/dashboard/needs-you", "/api/usage/scenes"]) void client.resetQueries({ queryKey: [url] });
    seen.current = accountId ?? seen.current;
  }, [accountId, client]);
  // New scene, Files and Tasks keep the whole list of projects. A visit here has always made them read it anew
  // after a change on another device; it still does, once one of them needs it.
  useEffect(() => { void client.invalidateQueries({ queryKey: [PROJECTS], exact: true, refetchType: "none" }); }, [client]);
  const assistance = useAssistanceAvailability();
  const [search, setSearch] = useState("");
  const [discipline, setDiscipline] = useState<Discipline | "all">("all"),
    [stage, setStage] = useState<SceneStage | "all">("all"),
    [format, setFormat] = useState("all"),
    [briefOpen, setBriefOpen] = useState(() => !!readKeptBrief(accountId)?.open),
    [allOpen, setAllOpen] = useState(false);
  const formats = scenes.data?.formats ?? [];
  const needle = search.trim(), asked = useAsked(search);
  const filtersOn = !!needle || discipline !== "all" || stage !== "all" || format !== "all";
  const one = (value: string) => (value === "all" ? "" : value);
  const matches = usePagedList<DashboardScene, DashboardScenePage>(SCENES, { q: asked, discipline: one(discipline), stage: one(stage), format: one(format) });
  const settled = asked === needle && !matches.query.isPlaceholderData;
  const visible = filtersOn ? matches.query.data : scenes.data;
  const sorted = useMemo(() => bySavedTime(scenes.data?.items ?? []), [scenes.data]);
  const latest = sorted[0];
  // The newest scene's project is among the newest projects, unless many were edited since.
  const projectOf = latest && projects.data?.items.find((p) => p.id === latest.projectId)?.title;
  const resumeProject = useQuery<Project>({ queryKey: [PROJECTS, latest?.projectId], enabled: !!latest && !!projects.data?.next && projectOf === undefined });
  // A brief that was showing when the page was left shows again with its kept text (#514).
  useEffect(() => setBriefOpen(!!readKeptBrief(accountId)?.open), [accountId]);
  const { pendingCreation, refusedCreations } = useFreeSceneRecovery();
  // Only what the list says now: a cached empty list, on the way back from the first scene, is not a first run.
  const noScenes = scenes.isSuccess && !scenes.isFetching ? scenes.data.total === 0 : null;
  useEffect(() => { if (noScenes !== null) markFirstRun(accountId, noScenes); }, [accountId, noScenes]);
  useEffect(() => {
    if (latest) rememberLastScene(accountId, latest);
  }, [latest, accountId]);
  const lastScene = useMemo(() => (scenes.error ? readLastScene(accountId) : null), [scenes.error, accountId]);
  // An earlier empty list may miss something just made, so it is read again before it is believed. By the time
  // of its answer: React Query's own count starts again when the lists are dropped for another account.
  const [readBefore] = useState({ scenes: scenes.dataUpdatedAt, projects: projects.dataUpdatedAt });
  const believed = <T,>(query: UseQueryResult<Page<T>>, before: number) => query.data?.total === 0 && query.dataUpdatedAt === before ? undefined : query.data;
  const sceneList = believed(scenes, readBefore.scenes), projectList = believed(projects, readBefore.projects);
  const loading = scenes.isLoading || (!sceneList && scenes.isFetching);
  const firstRun = !scenes.error && sceneList?.total === 0;
  // Only what both lists say: a list that failed or is still read never makes this a first visit.
  const firstVisit = firstRun && !projects.error && projectList?.total === 0;
  const activity = !!needs.data?.items?.length || !!needs.data?.failedJobs?.count;
  // Once it failed, Needs you stays in its place: Retry leaves the focus on its heading, and the answer comes below it.
  const [needsFailedFor, setNeedsFailedFor] = useState<string | null>(null);
  if (needs.isError && needsFailedFor !== accountId) setNeedsFailedFor(accountId);
  const needsInView = activity || needs.isError || (!!accountId && needsFailedFor === accountId);
  const filter = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setAllOpen(true); // the list a filter narrows comes into view
  };
  // The projects' own filters, held where their list is.
  const clearProjects = useRef<(() => void) | null>(null);
  const clearFilters = useCallback(() => {
    setSearch("");
    setDiscipline("all");
    setStage("all");
    setFormat("all");
  }, []);
  const briefRef = useRef<HTMLTextAreaElement>(null);
  const primaryButton = useRef<HTMLButtonElement>(null),
    primaryLink = useRef<HTMLAnchorElement>(null);
  // Initial focus on the primary start (Try a sample, or Resume) once the
  // list arrives, so Enter opens it; never taken from a control in use
  // or from one an open dialog will return focus to.
  const focused = useRef(false);
  useEffect(() => {
    if (focused.current || (!latest && !firstRun)) return;
    return onceFocusReturned(() => {
      focused.current = true;
      if (!nothingFocused()) return;
      const sample = primaryButton.current, at = sample?.getBoundingClientRect();
      // On a small phone the first question fills the window: focus does not go to a button below it.
      if (!at || (at.top >= 0 && at.bottom <= window.innerHeight)) (sample ?? primaryLink.current)?.focus({ preventScroll: true });
    });
  }, [!latest, firstRun]);
  const filtersOnRef = useRef(filtersOn);
  filtersOnRef.current = filtersOn;
  const failedRef = useRef(false);
  failedRef.current = !!scenes.error;
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const show = new URLSearchParams(useSearch()).get("show");
  useEffect(() => { if (show === "projects" || show === "scenes") setAllOpen(show === "scenes"); }, [show]);
  const shown = show === "projects" ? "home-projects" : show === "scenes" && latest ? "home-scenes" : null;
  const parts = useRef<HTMLDivElement>(null), brought = useRef<string | null>(null);
  // Watched from the moment the address asks for a list: a scene list can take long to arrive, and by then the
  // person may be typing. What they did stands: the heading comes up, and stays up, only until then.
  const acted = useRef(false);
  useEffect(() => {
    acted.current = false;
    if (!show) return;
    const act = () => { acted.current = true; };
    const acts = ["wheel", "touchmove", "pointerdown", "keydown"];
    for (const name of acts) window.addEventListener(name, act, { capture: true, passive: true });
    return () => { for (const name of acts) window.removeEventListener(name, act, { capture: true }); };
  }, [show]);
  useEffect(() => {
    if (!show) brought.current = null;
    const heading = shown && document.getElementById(shown);
    // Once for each visit: a scene list that fails and comes back does not take the focus again.
    if (!heading || brought.current === shown) return;
    // Again while the parts above it and the list below it are read.
    const bring = () => { if (!acted.current) heading.scrollIntoView?.({ block: "start" }); };
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(bring);
    const cancel = onceFocusReturned(() => {
      brought.current = shown;
      if (!acted.current) heading.focus({ preventScroll: true });
      bring();
      if (parts.current) sizes?.observe(parts.current);
    });
    return () => {
      cancel();
      sizes?.disconnect();
    };
  }, [show, shown]);
  const refetch = scenes.refetch;
  /** Asks for the scenes anew, so where the address asks for them their heading comes up with the answer. */
  const refetchScenes = useCallback(() => { if (!latestRef.current) acted.current = false; void refetch(); }, [refetch]);
  // Every start opens the one sheet with the most recent project (as Scenes
  // always has), so a pending brief run of that project is restored, never
  // charged twice; with no project the sheet proposes one with the scene.
  const recentProject = useRef<string | undefined>(undefined);
  recentProject.current = projects.data?.items[0]?.id;
  const startScene = useCallback((start?: CreationStart) => {
    // A kept draft opens in the form with its own project; one that names a new project says so itself.
    const kept = readKeptBrief(accountId);
    const projectId = ownProject(kept) || (kept && kept.newName !== null ? undefined : recentProject.current);
    openNewScene({ ...(projectId ? { projectId } : {}), ...(start ? { start } : {}) });
  }, [accountId]);
  const newScene = useCallback(() => startScene(), [startScene]);
  const openBrief = useCallback(() => {
    setBriefOpen(true);
    // Shown in the same render pass; once it is visible, bring the whole
    // composer into view (its text first where it is taller), then focus it.
    requestAnimationFrame(() => {
      briefRef.current?.closest("section")?.scrollIntoView?.({ block: "nearest" });
      briefRef.current?.focus({ preventScroll: true });
    });
  }, []);
  useShortcut({ id: "dashboard-new-scene", label: "Scenes: new scene (free)", key: "n", run: newScene, enabled: noDialogOpen });
  useShortcut({
    id: "dashboard-start-blank",
    label: "Scenes: start blank (free)",
    key: "b",
    run: useCallback(() => startScene("blank"), [startScene]),
    enabled: noDialogOpen,
  });
  useShortcut({ id: "dashboard-focus-brief", label: "Scenes: from brief", key: "f", run: openBrief, enabled: noDialogOpen });
  useShortcut({
    id: "dashboard-try-sample",
    label: "Scenes: try a sample (free)",
    key: "",
    run: useCallback(() => startScene(SAMPLE), [startScene]),
  });
  useShortcut({
    id: "dashboard-resume",
    label: "Scenes: resume the last saved scene",
    key: "",
    run: useCallback(() => primaryLink.current?.click(), []),
    enabled: useCallback(() => !!latestRef.current, []),
  });
  // The field is folded in All scenes: open that, then type.
  const searchField = useRef<HTMLInputElement>(null);
  useShortcut({
    id: "dashboard-search-scenes",
    label: "Scenes: search by name",
    key: "/",
    run: useCallback(() => {
      const list = searchField.current?.closest("details");
      if (list) list.open = true;
      // At once from the page, so the next key is text and not a shortcut.
      if (noDialogOpen()) return searchField.current?.focus();
      // From Commands: only once that dialog has gone and given focus back.
      let clear = 0;
      const focus = () => {
        clear = noDialogOpen() ? clear + 1 : 0;
        if (clear > 2) searchField.current?.focus();
        else requestAnimationFrame(focus);
      };
      requestAnimationFrame(focus);
    }, []),
    enabled: useCallback(() => !!searchField.current && noDialogOpen(), []),
  });
  useShortcut({
    id: "dashboard-clear-filters",
    label: "Dashboard: clear filters",
    key: "x",
    run: useCallback(() => { clearFilters(); clearProjects.current?.(); }, [clearFilters]),
    enabled: useCallback(() => (filtersOnRef.current || !!clearProjects.current) && noDialogOpen(), []),
  });
  useShortcut({
    id: "dashboard-retry-scenes",
    label: "Dashboard: retry loading scenes or projects",
    key: "r",
    run: useCallback(() => {
      if (failedRef.current) refetchScenes();
      void client.refetchQueries({ type: "active", predicate: failedProjects });
    }, [client, refetchScenes]),
    enabled: useCallback(() => (failedRef.current || client.getQueryCache().findAll({ type: "active", predicate: failedProjects }).length > 0) && noDialogOpen(), [client]),
  });
  const briefToggle = (
    <Button
      variant={firstRun ? "outline" : "ghost"}
      className={firstRun ? touch : "min-h-11 px-2 underline underline-offset-4"}
      aria-expanded={briefOpen}
      aria-controls="scenes-brief"
      aria-keyshortcuts="F"
      onClick={() => (briefOpen ? setBriefOpen(false) : openBrief())}
      data-testid="button-from-brief"
    >
      {briefOpen ? "Close brief" : !firstRun ? "More brief options" : assistance.available ? "From brief" : "Continue free from brief"} <kbd aria-hidden className="ml-2 text-xs">F</kbd>
    </Button>
  );
  const status = loading
    ? "Loading scenes"
    : scenes.error && !latest
      ? "List not loaded"
      : firstRun
        ? pendingCreation ? "No scenes yet · one not confirmed" : refusedCreations.length ? `No scenes yet · ${refusedCreations.length === 1 ? "one" : refusedCreations.length} not created` : "No scenes yet · nothing unsaved"
        : !sceneList ? "Scenes not read yet"
        : `${sceneList.total} ${sceneList.total === 1 ? "scene" : "scenes"}${latest ? ` · last ${savedLabel(latest.updatedAt).toLowerCase()}` : ""}`;
  return (
    <div className="flex-1 overflow-auto">
      <div ref={parts} className="max-w-6xl mx-auto p-4 md:p-8 space-y-6 md:[@media(max-height:499px)]:p-4 md:[@media(max-height:499px)]:space-y-3">
        <header className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 tabIndex={-1} className="font-serif text-4xl leading-none focus:outline-none sm:text-[2.75rem]">Studio</h1>
          <p className="text-xs font-mono text-muted-foreground" data-testid="scenes-status">{status}</p>
          {firstVisit && <p className="basis-full text-sm [@media(max-height:499px)]:hidden">Describe a space, check its parts, and get a scene with sizes you can change by hand.</p>}
          {/* The scenes read before stay below; the full message is for a page that has none. */}
          {scenes.isError && latest && <div className="basis-full text-sm" data-testid="scenes-failed"><PartState query={scenes} what="scenes" /></div>}
        </header>
        <CreationNotice />
        <div className={firstRun ? "grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]" : undefined} data-testid={firstRun ? "first-run" : undefined}>
          <div className="space-y-4 min-w-0">
            {loading ? (
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3" role="status" aria-label="Loading scenes">
                {[0, 1, 2].map((i) => <Skeleton key={i} className="h-36 w-full" />)}
              </div>
            ) : scenes.error && !latest ? (
              <section role="alert" className="border rounded-md p-4 md:p-6 space-y-3" data-testid="scenes-failed">
                <p className="flex flex-wrap items-center gap-2">
                  <StatusLabel intent="error"><X className="h-3 w-3" aria-hidden /> Scenes did not load</StatusLabel>
                  <span className="text-sm">No scene was deleted. Retry reloads the list in place.</span>
                </p>
                <p className="text-xs font-mono text-muted-foreground">{serverReason(scenes.error.message)}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" className={touch} onClick={refetchScenes} aria-keyshortcuts="R">
                    Retry <kbd aria-hidden className="ml-2 text-xs">R</kbd>
                  </Button>
                  {lastScene && (
                    <Button asChild variant="outline" className={touch}>
                      <Link href={`/studio/${lastScene.id}`} data-testid="button-open-last-scene">
                        Open {lastScene.title}
                      </Link>
                    </Button>
                  )}
                  <Button variant="outline" className={touch} onClick={newScene}>
                    New scene <kbd aria-hidden className="ml-2 text-xs">N</kbd>
                  </Button>
                </div>
                {lastScene && (
                  <p className="text-xs text-muted-foreground">
                    {lastScene.title} was the last scene this device listed ({savedLabel(lastScene.updatedAt).toLowerCase()}). It opens from Studio while the list is down.
                  </p>
                )}
              </section>
            ) : latest ? (
              <ResumeCard scene={latest} primaryRef={primaryLink} project={projectOf ?? resumeProject.data?.title}
                waiting={waitingIn(latest.id, needs.data)}
                proposal={sessions.data?.items.find((s) => s.waiting && !s.sceneDeleted && s.sceneId === latest.id)} />
            ) : sceneList ? null : <PartState query={scenes} what="scenes" again />}
            {/* One position in the tree for every state, so the brief's text survives a reload of the list. */}
            <BriefBox key={accountId} projects={projects} briefRef={briefRef} open={briefOpen} first={firstVisit}
              toggle={!firstRun && !loading && (
                <div className="flex flex-wrap items-center gap-x-3 px-2 text-xs text-muted-foreground">
                  <span>Reviewing a brief is free.</span>
                  {briefToggle}
                  <Button variant="ghost" className="min-h-11 px-2 underline underline-offset-4" onClick={() => startScene(SAMPLE)}>Try a sample</Button>
                </div>
              )} />
            {firstRun && <FirstScene briefToggle={briefToggle} primaryRef={primaryButton} onStart={startScene} />}
            <Notices />
            {/* Zero activity folds into Scene options; anything waiting stays in view, and so does a failed read. */}
            {needsInView && <NeedsYouStrip data={needs.data} error={null} query={needs} />}
            <ProjectGallery projects={allProjects} read={projectList} all={show === "projects"} scenes={!!latest} clearFilters={clearProjects} />
            {latest && (
              <>
                <RecentRows scenes={sorted.slice(1, 1 + RECENT)} />
                <details
                  open={allOpen}
                  onToggle={(e) => setAllOpen((e.currentTarget as HTMLDetailsElement).open)}
                  className="border rounded-md"
                  data-testid="all-scenes"
                >
                  <summary id="home-scenes" className="scroll-mt-4 cursor-pointer p-3 min-h-11 flex items-center font-mono text-sm">
                    All scenes ({scenes.data?.total ?? 0})
                    {filtersOn && <span className="ml-2 text-xs text-muted-foreground">· filtered{settled && visible ? `, ${visible.total} found` : ""}</span>}
                  </summary>
                  {/* Above the list it narrows, so it stays put while the person types. The
                      floor stops a short result from pulling the page down with it. */}
                  <div className={`p-3 pt-0 space-y-3 ${needle ? "min-h-[60vh]" : ""}`}>
                    <input
                      ref={searchField}
                      type="search"
                      aria-label="Search scenes by name"
                      aria-keyshortcuts="/"
                      placeholder="Search by name  /"
                      maxLength={200}
                      className={`border bg-background rounded p-2 text-sm w-full sm:w-56 ${touch}`}
                      value={search}
                      onChange={(e) => filter(setSearch)(e.target.value)}
                    />
                    <div className="flex flex-wrap gap-2 items-center text-sm">
                      <select aria-label="Filter by discipline" className={`max-w-full border bg-background rounded p-2 capitalize ${touch}`} value={discipline} onChange={(e) => filter(setDiscipline)(e.target.value as Discipline | "all")}>
                        <option value="all">All disciplines</option>
                        {disciplineSchema.options.map((d) => <option key={d} value={d}>{d}</option>)}
                      </select>
                      <select aria-label="Filter by stage" className={`max-w-full border bg-background rounded p-2 ${touch}`} value={stage} onChange={(e) => filter(setStage)(e.target.value as SceneStage | "all")}>
                        <option value="all">All stages</option>
                        {sceneStages.map((s) => <option key={s} value={s}>{stageLabels[s]}</option>)}
                      </select>
                      <select aria-label="Handoff formats" className={`max-w-full border bg-background rounded p-2 ${touch}`} value={format} onChange={(e) => filter(setFormat)(e.target.value)} disabled={!formats.length}>
                        <option value="all">{formats.length ? "All handoff formats" : "Handoff formats · none written yet"}</option>
                        {formats.map((f) => <option key={f} value={f}>{f}</option>)}
                      </select>
                      {scenes.data && visible && (
                        <span className="ml-auto text-xs font-mono text-muted-foreground" data-testid="scene-count" aria-live="polite">
                          {visible.total} of {scenes.data.total} {scenes.data.total === 1 ? "scene" : "scenes"}
                        </span>
                      )}
                      {filtersOn && (
                        <Button variant="outline" size="sm" className={touch} onClick={clearFilters} aria-keyshortcuts="X">
                          Clear <kbd aria-hidden className="ml-2 text-xs">X</kbd>
                        </Button>
                      )}
                    </div>
                    {filtersOn && (
                      <MatchState query={matches.query} what="scenes" settled={settled}>
                        <p className="text-sm text-muted-foreground flex flex-wrap items-center gap-2">
                          {needle ? <>No scenes match “{needle}”{discipline !== "all" || stage !== "all" || format !== "all" ? " and these filters" : ""}.</> : "No scenes match these filters."}
                          <Button variant="outline" size="sm" onClick={() => { clearFilters(); searchField.current?.focus(); }}>Clear filters</Button>
                        </p>
                      </MatchState>
                    )}
                    {!!visible?.items.length && (
                      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                        {visible.items.map((s) => <SceneCard key={s.id} scene={s} />)}
                      </div>
                    )}
                    <ShowMore list={filtersOn ? matches : { query: scenes, ...moreScenes }} what="scenes" matching={filtersOn && settled} />
                  </div>
                </details>
              </>
            )}
          </div>
          {firstRun ? <BesideThisStep /> : null}
        </div>
        <details className="border rounded-md" data-testid="scene-options">
          <summary className="cursor-pointer p-3 min-h-11 flex flex-wrap items-center gap-2 font-mono text-sm">
            Scene options
            <span className="text-xs text-muted-foreground">
              {firstRun ? "usage, activity · folded while empty" : "needs you, usage"}
            </span>
          </summary>
          <div className="p-3 pt-0 space-y-4">
            {firstRun ? (
              <p className="text-sm text-muted-foreground">Nothing to count yet. Needs you and cost per scene appear here once a scene exists.</p>
            ) : (
              <>
                {!needsInView && <NeedsYouStrip data={needs.data} error={null} />}
                <UsagePanel data={usage.data} error={usage.error} />
              </>
            )}
          </div>
        </details>
        <p className="text-sm">
          <Link href="/recently-deleted" className="inline-flex min-h-11 items-center underline underline-offset-4 sm:min-h-0">Recently deleted</Link>
        </p>
      </div>
    </div>
  );
}

/** What having the brief read costs, from the price table. The review that opens first is free. */
function BriefPrice({ references }: { references: number }) {
  const assistance=useAssistanceAvailability();
  const { data } = useQuery<BreakdownPrice>({ queryKey: [`/api/breakdowns/price?references=${references}`] });
  if (!assistance.available) return <span className="text-xs text-muted-foreground">Manual authoring is free · assistance unavailable</span>;
  if (!data) return <CostLine state="estimating" />;
  return (
    <span title={data.imagesNote ?? undefined} data-testid="brief-price">
      <span className="text-xs text-muted-foreground">Having it read, after the review</span>
      <CostLine state="known" amount={data.credits} unit={data.unit} />
    </span>
  );
}
