import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, Redirect, useLocation, useRoute } from "wouter";
import type { BriefReferenceAssertion } from "@shared/brief-reference-evidence";
import type { ProjectFile } from "@shared/files";
import type { EvidenceSearch, EvidenceSource } from "@shared/project-evidence";
import type { Project } from "@shared/schema";
import { sourceName } from "@/components/dashboard/reference-conflicts";
import { AddReferenceSheet } from "@/components/references/add-reference-sheet";
import { ConflictList } from "@/components/references/conflict-list";
import { fileNote } from "@/components/references/file-note";
import { foldedWords, searchFits, useBriefStatements, useConflicts, useFreeFiles, useProjectFiles, useSources, useStatementSearch } from "@/components/references/use-evidence";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { readLastProject, writeLastProject } from "@/lib/last-project";
import { relativeTime } from "@/lib/relative-time";
import { errorStatus } from "@/lib/request-reason";
import { useShortcut } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";

export const libraryHref = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/references`;
export const sourceHref = (projectId: string, sourceId: string) => `${libraryHref(projectId)}/${encodeURIComponent(sourceId)}`;
export const linkClass = "inline-flex min-h-11 items-center underline underline-offset-4 hover:text-primary";
const headClass = "border-b px-4 py-3 text-left text-xs font-medium text-muted-foreground";
const cellClass = "border-b px-4 py-3.5 align-top";
const OTHERS_SHOWN = 20;

/** 44 px to press: padding on words in a line does not move the lines around them, also when a name wraps. */
function FileLink({ href, children, label }: { href: string; children: ReactNode; label?: string }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label} className="break-words py-3.5 underline underline-offset-4 hover:text-primary">{children}</a>;
}
/** The original file, at the page a statement was read on. */
const placeLink = (url: string, locator: BriefReferenceAssertion["locator"]) =>
  locator.kind === "pdf" ? { href: `${url}#page=${locator.page}`, text: `Open page ${locator.page}` } : { href: url, text: "Open file" };

function stateOf(source: EvidenceSource): { text: string; note?: string; warn?: boolean } {
  if (source.state === "missing") return { text: "File deleted", note: "Add the file again, or a newer version", warn: true };
  if (source.state === "withdrawn") return { text: "Withdrawn", note: "Its safety check was withdrawn", warn: true };
  if (source.needsReview) return { text: `${source.needsReview} to check again`, note: "Read in an earlier version", warn: true };
  return { text: "Ready to open" };
}

export function Failed({ children, onRetry }: { children: ReactNode; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border px-4 py-2 text-sm">
      <p className="flex-1 basis-60">{children}</p>
      <Button type="button" variant="outline" className="min-h-11" onClick={onRetry}>Try again</Button>
    </div>
  );
}

function SourceRow({ projectId, source, file, hits }: { projectId: string; source: EvidenceSource; file?: ProjectFile; hits: EvidenceSearch["results"] }) {
  const href = sourceHref(projectId, source.id), state = stateOf(source), changed = relativeTime(source.updatedAt);
  return (
    <tr data-testid={`source-${source.id}`}>
      <th scope="row" className={`${cellClass} text-left font-normal`}>
        <div className="flex gap-3">
          {source.thumbnailUrl && <img src={source.thumbnailUrl} alt="" loading="lazy" className="h-11 w-11 shrink-0 rounded-sm object-cover" />}
          <div className="min-w-0 break-words">
            <Link href={href} className="break-words py-3.5 underline underline-offset-4 hover:text-primary">{source.name}</Link>
            {file && <span className="block text-xs text-muted-foreground">{fileNote(file)}</span>}
            {source.url && <a href={source.url} target="_blank" rel="noopener noreferrer" aria-label={`Open file: ${source.name}`} className={`${linkClass} mt-1 text-xs`}>Open file</a>}
            <span className="block text-xs text-muted-foreground md:hidden">Version {source.version} · {changed}</span>
          </div>
        </div>
        {hits.length > 0 && <ul className="mt-2 space-y-1.5 text-xs">
          {hits.map(({ item, citation }) => {
            const place = citation.url && placeLink(citation.url, citation.locator);
            return <li key={item.id} className="break-words">
              <Link href={`${href}?statement=${encodeURIComponent(item.id)}`} className="py-3.5 underline underline-offset-4 hover:text-primary">{item.text}</Link> <span className="text-muted-foreground">· {item.status === "confirmed" ? "confirmed" : "not confirmed"}</span>
              {place && <> <FileLink href={place.href} label={`${place.text}: ${source.name}`}>{place.text}</FileLink></>}
            </li>;
          })}
        </ul>}
      </th>
      <td className={cellClass}>
        <span className={state.warn ? "text-amber-700 dark:text-amber-400" : undefined}>{state.text}</span>
        {state.note && <span className="block text-xs text-muted-foreground">{state.note}</span>}
      </td>
      <td className={`${cellClass} max-md:hidden`}>{source.version}</td>
      <td className={`${cellClass} max-md:hidden`}>{changed}</td>
    </tr>
  );
}

const briefWords = ({ intent }: BriefReferenceAssertion) =>
  intent.role === "dimension" ? `${intent.axis} ${formatLength(intent.metres, undefined, 2)}` : intent.description;
const BRIEF_STATES: Record<BriefReferenceAssertion["status"], string> = {
  confirmed: "confirmed", suggested: "not confirmed", "needs-review": "to check again", dismissed: "dismissed",
};

export function SectionTitle({ id, children }: { id: string; children: ReactNode }) {
  return <h2 id={id} className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{children}</h2>;
}

function Library({ projectId, project, projects }: { projectId: string; project?: Project; projects: Project[] }) {
  const [, navigate] = useLocation();
  const id = useId();
  const [text, setText] = useState("");
  /** Open with nothing chosen, or with a file the project already holds. */
  const [adding, setAdding] = useState<{ file?: ProjectFile } | null>(null);
  const [missed, setMissed] = useState<{ message: string; file?: ProjectFile } | null>(null);
  const [allOthers, setAllOthers] = useState(false);
  const search = useRef<HTMLInputElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const sourcesQuery = useSources(projectId), filesQuery = useProjectFiles(projectId), brief = useBriefStatements(projectId);
  const found = useStatementSearch(projectId, text);
  const free = useFreeFiles(projectId, sourcesQuery, filesQuery);
  const disagreeing = useConflicts(projectId, !!sourcesQuery.data?.length), conflicts = disagreeing.data;
  const openAdd = useCallback((file?: ProjectFile) => { setMissed(null); setAdding({ file }); }, []);
  useShortcut({ id: "references-add", label: "Add a reference", key: "", run: useCallback(() => openAdd(), [openAdd]), enabled: useCallback(() => sourcesQuery.isSuccess, [sourcesQuery.isSuccess]), group: "Knowledge" });
  useEffect(() => { if (project) writeLastProject(project.id); }, [project]);

  const sources = sourcesQuery.data;
  if (errorStatus(sourcesQuery.error) === 404) return <NotFound />;

  const files = filesQuery.data, byFile = new Map(files?.map((file) => [file.id, file]));
  // An earlier version belongs to its reference, so only the sheet still offers it, and says so.
  const others = free.files?.filter((file) => !free.earlier?.has(file.id));
  const words = foldedWords(text), fits = searchFits(text);
  const named = (name: string) => { const folded = name.normalize("NFKC").toLowerCase(); return words.every((word) => folded.includes(word)); };
  // Until the answer for these words is here, only names count. An old answer never shows under new words.
  const results = words.length && found.current ? found.data?.results ?? [] : [];
  const hitsOf = (source: EvidenceSource) => results.filter(({ item }) => item.sourceId === source.id);
  const rows = (sources ?? []).filter((source) => named(source.name) || hitsOf(source).length > 0);
  const statements = (brief.data ?? []).filter((item) => named(`${briefWords(item)} ${sourceName(item)}`));
  const searching = words.length > 0 && fits && (!found.current || (found.isPending && found.fetchStatus === "fetching"));
  const searchLost = words.length > 0 && fits && found.current && !found.data && !searching;
  const unsearched = sources?.some((source) => source.needsReview > 0 || source.state !== "ready");
  const title = project?.title ?? "this project";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-0 flex-[1_1_20rem] space-y-2">
          <h1 ref={heading} tabIndex={-1} className="font-serif text-[2.75rem] leading-none focus:outline-none">Knowledge</h1>
          <p className="text-sm text-muted-foreground">Plans, photos and models this project refers to.</p>
        </div>
        {!!sources?.length && <Button type="button" className="min-h-11 px-5" onClick={() => openAdd()}>+ Add a reference</Button>}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 max-w-full flex-[1_1_12rem] space-y-1 text-xs text-muted-foreground sm:max-w-64">Project
          <Select value={project ? projectId : ""} onValueChange={(next) => navigate(libraryHref(next))}>
            <SelectTrigger className="h-11 text-foreground" aria-label="Project"><SelectValue placeholder="This project" /></SelectTrigger>
            <SelectContent>{projects.map((p) => <SelectItem key={p.id} value={p.id} className="min-h-11 sm:min-h-0">{p.title}</SelectItem>)}</SelectContent>
          </Select>
        </label>
        {!!sources?.length && <Input ref={search} type="search" autoComplete="off" value={text} onChange={(event) => setText(event.target.value)}
          aria-label="Search names and what was read" aria-describedby={`${id}-search`} placeholder="Search names and what was read" className="h-11 flex-[999_1_16rem]" />}
      </div>
      {!!sources?.length && <div className="!mt-2 flex min-h-11 flex-wrap items-center gap-x-4 text-xs text-muted-foreground">
        <p id={`${id}-search`} role="status" className="flex-1 basis-60">
          {!words.length ? "It does not look inside the files."
            : !fits ? "Search for up to 8 words."
            : searching ? "Searching…"
            : searchLost ? "What was read could not be searched. Only names are shown."
            : `${rows.length ? `Found in ${rows.length} ${rows.length === 1 ? "reference" : "references"}.` : "No reference found."} It does not look inside the files.${found.data?.more ? " There are more matches: add a word." : ""}${unsearched ? " Statements to check again, or from a file that cannot be opened, are not searched." : ""}`}
        </p>
        {searchLost && <Button type="button" variant="outline" className="min-h-11" onClick={() => void found.refetch()}>Search again</Button>}
        {text && <Button type="button" variant="ghost" className="min-h-11" onClick={() => { setText(""); search.current?.focus(); }}>Clear the search</Button>}
      </div>}

      {!!conflicts?.length && <section aria-labelledby={`${id}-conflicts`} className="space-y-3">
        <SectionTitle id={`${id}-conflicts`}>Sizes that disagree · {conflicts.length}</SectionTitle>
        <ConflictList projectId={projectId} conflicts={conflicts} label="Sizes that disagree" />
      </section>}
      {!!sources?.length && (disagreeing.isError || disagreeing.isPaused) && <Failed onRetry={() => void disagreeing.refetch()}>{conflicts ? "Which sizes disagree could not be read again. It may be out of date." : "Which sizes disagree could not be read."}</Failed>}
      {missed && !adding && <Failed onRetry={() => openAdd(missed.file)}>{missed.message}</Failed>}
      {sources && (sourcesQuery.isRefetchError || sourcesQuery.isPaused) && <Failed onRetry={() => void sourcesQuery.refetch()}>This list could not be refreshed. It may be out of date.</Failed>}
      {!sources ? (sourcesQuery.isError || sourcesQuery.isPaused
        ? <Failed onRetry={() => void sourcesQuery.refetch()}>This project’s references could not be loaded. Nothing was changed.</Failed>
        : <p role="status" className="text-sm text-muted-foreground">Reading the references…</p>
      ) : sources.length === 0 ? (
        <section aria-labelledby={`${id}-none`} data-testid="references-empty" className="space-y-3.5 rounded-md border border-dashed p-6 sm:p-8">
          <h2 id={`${id}-none`} className="font-serif text-[1.75rem] leading-tight">Nothing here yet</h2>
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">Add a plan, a photo or a model, and everything this project refers to is in one place, with its versions. No file is read on its own: you open them here and check them yourself.</p>
          <Button type="button" className="min-h-11 px-5" onClick={() => openAdd()}>+ Add a reference</Button>
        </section>
      ) : rows.length > 0 && <div className="overflow-hidden rounded-md border bg-card">
        <table aria-label="References" className="w-full table-fixed border-separate border-spacing-0 text-sm [&_tbody_tr:last-child>*]:border-b-0">
          <thead><tr>
            <th scope="col" className={`${headClass} w-[60%] md:w-[48%]`}>Reference</th>
            <th scope="col" className={headClass}>State</th>
            <th scope="col" className={`${headClass} w-[10%] max-md:hidden`}>Version</th>
            <th scope="col" className={`${headClass} w-[16%] max-md:hidden`}>Last changed</th>
          </tr></thead>
          <tbody>{rows.map((source) => <SourceRow key={source.id} projectId={projectId} source={source} file={byFile.get(source.fileId)} hits={hitsOf(source)} />)}</tbody>
        </table>
      </div>}

      {statements.length > 0 && <section aria-labelledby={`${id}-brief`} className="space-y-3">
        <SectionTitle id={`${id}-brief`}>Read in the saved brief · {statements.length}</SectionTitle>
        <ul className="rounded-md border bg-card px-4 text-sm">
          {statements.map((item) => <li key={item.id} className="border-b py-3 last:border-b-0 break-words">
            {briefWords(item)} <span className="text-muted-foreground">· {sourceName(item)} · {BRIEF_STATES[item.status]}</span>
          </li>)}
        </ul>
        <p className="text-xs text-muted-foreground">These belong to the brief and have their own history. To open the brief, go to <Link href="/dashboard" className={linkClass}>Scenes</Link>, choose {title}, then “Saved draft and experience details” and “Resume saved draft”.</p>
      </section>}
      {brief.isError && <Failed onRetry={() => void brief.refetch()}>What was read in the saved brief could not be loaded.</Failed>}

      {!words.length && sources && (free.failed
        ? <Failed onRetry={free.retry}>The project’s other files could not be loaded.</Failed>
        : !!others?.length && <section aria-labelledby={`${id}-others`} className="space-y-3">
          <SectionTitle id={`${id}-others`}>Other files in this project · {others.length}</SectionTitle>
          <ul className="rounded-md border bg-card px-4 text-sm">
            {others.slice(0, allOthers ? undefined : OTHERS_SHOWN).map((file) => <li key={file.id} className="flex flex-wrap items-center gap-x-4 border-b last:border-b-0">
              <span className="min-w-0 flex-[1_1_16rem] break-words py-2"><FileLink href={file.url}>{file.name}</FileLink>
                <span className="block text-xs text-muted-foreground">{fileNote(file)} · {relativeTime(file.createdAt)}</span></span>
              <Button type="button" variant="ghost" className="min-h-11 px-2 underline underline-offset-4" aria-label={`Use as a reference: ${file.name}`} onClick={() => openAdd(file)}>Use as a reference</Button>
            </li>)}
          </ul>
          {!allOthers && others.length > OTHERS_SHOWN && <Button type="button" variant="outline" className="min-h-11" onClick={() => setAllOthers(true)}>Show all {others.length}</Button>}
        </section>)}

      <p className="flex flex-wrap items-center gap-x-5 text-xs text-muted-foreground">
        <span>Only you can see this page. No answer uses a reference yet.</span>
        <Link href="/help" className={linkClass}>Tutorials and shortcuts are in Help</Link>
      </p>
      {adding && sources && <AddReferenceSheet projectId={projectId} projectName={title} sources={sources} files={free.files} earlier={free.earlier} filesFailed={free.failed}
        onRetryFiles={free.retry} onMissed={setMissed} initialFile={adding.file} onClose={() => setAdding(null)}
        onAddedFocus={() => heading.current?.focus()} />}
    </div>
  );
}

function NotFound() {
  return (
    <div className="space-y-3">
      <h1 className="font-serif text-3xl">Project not found</h1>
      <p className="text-sm text-muted-foreground">It may have been deleted, or it belongs to another account.</p>
      <Button asChild variant="outline" className="min-h-11"><Link href="/projects">Go to projects</Link></Button>
    </div>
  );
}

/** `/references`: the last project's Knowledge, or a choice when none is remembered. */
function ChooseProject({ projects }: { projects: Project[] }) {
  const last = readLastProject();
  const known = projects.find((project) => project.id === last) ?? (projects.length === 1 ? projects[0] : undefined);
  if (known) return <Redirect to={libraryHref(known.id)} replace />;
  return (
    <div className="space-y-4">
      <h1 className="font-serif text-[2.75rem] leading-none">Knowledge</h1>
      {projects.length ? <>
        <p className="text-sm text-muted-foreground">Each project keeps its own references. Choose one.</p>
        <ul className="rounded-md border bg-card px-4 text-sm">
          {projects.map((project) => <li key={project.id} className="border-b last:border-b-0"><Link href={libraryHref(project.id)} className={`${linkClass} w-full break-words`}>{project.title}</Link></li>)}
        </ul>
      </> : <>
        <p className="text-sm text-muted-foreground">References belong to a project, and there is none yet.</p>
        <Button asChild variant="outline" className="min-h-11"><Link href="/projects">Go to projects</Link></Button>
      </>}
    </div>
  );
}

export default function ReferencesPage() {
  const [, params] = useRoute("/projects/:id/references");
  const projects = useQuery<Project[]>({ queryKey: ["/api/projects"] });
  const project = projects.data?.find((p) => p.id === params?.id);
  return (
    <section aria-label="Knowledge" data-testid="references-page" className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl space-y-4 p-4 sm:p-8">
        {params?.id ? <>
          <Link href={`/projects/${encodeURIComponent(params.id)}`} className={`${linkClass} text-sm`}>Back to project</Link>
          <Library key={params.id} projectId={params.id} project={project} projects={projects.data ?? []} />
        </> : projects.data ? <ChooseProject projects={projects.data} />
        : projects.isError || projects.isPaused ? <Failed onRetry={() => void projects.refetch()}>Your projects could not be loaded.</Failed>
        : <p role="status" className="text-sm text-muted-foreground">Reading your projects…</p>}
      </div>
    </section>
  );
}
