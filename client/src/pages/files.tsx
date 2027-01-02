import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { formatBytes } from "@/lib/format-bytes";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Search,
  Upload,
  Camera,
  FolderOpen,
  FileImage,
  File,
  FileText,
  FileAudio,
  MoreHorizontal,
  Grid,
  List,
  Download,
  Trash2,
  Eye,
  HardDrive,
  RotateCw,
  PenLine,
  X,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FilterBar } from "@/components/ui/filter-bar";
import { FileName } from "@/components/files/file-name";
import { FILE_SORTS, sortFiles, type FileSort } from "@/lib/file-sort";
import { useShortcut } from "@/lib/shortcuts";
import { formatDistanceToNow } from "date-fns";
import { useToast } from "@/hooks/use-toast";
import type { Project } from "@shared/schema";
import { measuredBytes } from "@/lib/file-totals";
import type { ProjectFile, FileReference } from "@shared/files";
import { fileReferenceSchema } from "@shared/files";
import { z } from "zod";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { uploadProjectFile, ProjectFileUploadError, PROJECT_FILE_PICKER_ACCEPT } from "@/lib/project-file-upload";
export { uploadContentType } from "@/lib/project-file-upload";
import { readLastProject, writeLastProject } from "@/lib/last-project";
import { PROJECTS_HREF } from "@/lib/workspaces";
import { readUnconfirmed, writeUnconfirmed, type UnconfirmedUpload } from "@/lib/unconfirmed-uploads";

type FileKind = "image" | "document" | "audio" | "cad";
type ViewMode = "grid" | "list";
type FilterType = "all" | "images" | "documents" | "sounds" | "cad";

const FILTERS: { value: FilterType; label: string; kind?: FileKind }[] = [
  { value: "all", label: "All" },
  { value: "images", label: "Images", kind: "image" },
  { value: "documents", label: "Docs", kind: "document" },
  { value: "sounds", label: "Sounds", kind: "audio" },
  { value: "cad", label: "3D & CAD", kind: "cad" },
];

/** The type in words, as the filter names it, so an icon is never the only sign. */
const kindNames: Record<FileKind, string> = { image: "Image", document: "Document", audio: "Sound", cad: "3D & CAD" };
const kindIcons: Record<FileKind, React.ComponentType<{ className?: string }>> = {
  image: FileImage,
  document: FileText,
  audio: FileAudio,
  cad: File,
};
function kindOf(contentType: string): FileKind {
  if (contentType.startsWith("image/")) return "image";
  if (contentType === "application/pdf") return "document";
  if (contentType.startsWith("audio/")) return "audio";
  return "cad";
}

interface PendingUpload {
  key: string;
  file: File;
  projectId: string;
  loaded: number;
  status: "uploading" | "failed" | "cancelled";
  error?: string;
}

function initialProject(): string | null {
  return new URLSearchParams(window.location.search).get("project") || readLastProject();
}

/** Markup opens in Draw over the photo, in the photo's own project (D9). */
export function markupHref(file: Pick<ProjectFile, "projectId" | "id">): string {
  return `/draw?${new URLSearchParams({ project: file.projectId, file: file.id })}`;
}

const modified = (file: ProjectFile) => {
  const at = new Date(file.createdAt);
  return Number.isNaN(at.getTime()) ? "Date unknown" : formatDistanceToNow(at, { addSuffix: true });
};

/** Each order is also a palette command (⌘K), like every other choice on this page. */
function SortCommand({ sort, run }: { sort: (typeof FILE_SORTS)[number]; run: (value: FileSort) => void }) {
  useShortcut({ id: `files-sort-${sort.value}`, key: "", label: `Sort files: ${sort.hint}`, group: "Files", run: useCallback(() => run(sort.value), [run, sort.value]) });
  return null;
}

const PAGE = 60;
export const USE_NAMES: Record<FileReference["kind"], string> = {
  scene: "Scene", take: "Saved take", publication: "Published take", package: "Export package", breakdown: "Brief breakdown",
  message: "Project message", draft: "Saved brief", file: "File made from it", job: "Generation job", plan: "Saved plan", sound: "Sound version", source: "a source in the project’s evidence", other: "Project details",
};

export default function FilesPage() {
  const resultsId = useId();
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [filterType, setFilterType] = useState<FilterType>("all");
  const [sort, setSort] = useState<FileSort>("modified");
  const [chosen, setChosen] = useState<string | null>(initialProject);
  const [uploads, setUploads] = useState<PendingUpload[]>([]);
  // Names (never bytes) of uploads a previous page load did not confirm (D8).
  const [lost, setLost] = useState<UnconfirmedUpload[]>(readUnconfirmed);
  const requests = useRef(new Map<string, AbortController>());
  const mounted = useRef(true);
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const projectsQuery = useQuery<Project[]>({ queryKey: ["/api/projects"] });
  const projects = projectsQuery.data ?? [];
  // A remembered project that no longer exists falls back to the most recent one.
  const projectId = projects.some((p) => p.id === chosen) ? chosen : (projects[0]?.id ?? null);
  const project = projects.find((p) => p.id === projectId);

  useEffect(() => {
    if (!projectId) return;
    writeLastProject(projectId);
    const url = new URL(window.location.href);
    if (url.searchParams.get("project") !== projectId) {
      url.searchParams.set("project", projectId);
      window.history.replaceState(window.history.state, "", url);
    }
  }, [projectId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requests.current.forEach(controller => controller.abort());
      requests.current.clear();
    };
  }, []);

  const filesKey = ["/api/projects", projectId ?? "", "files"];
  const filesQuery = useQuery<ProjectFile[]>({ queryKey: filesKey, enabled: !!projectId });
  const files = filesQuery.data ?? [];

  // D8: every unconfirmed upload belongs to one project. Keep their names for
  // this tab until confirmed or dismissed, and warn before the page unloads.
  useEffect(() => {
    writeUnconfirmed([
      ...lost,
      ...uploads.map(u => ({ projectId: u.projectId, name: u.file.name, size: u.file.size })),
    ]);
  }, [lost, uploads]);
  useEffect(() => {
    if (uploads.length === 0) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploads.length]);
  // A name from a project this account does not own is dropped, never shown.
  useEffect(() => {
    if (!projectsQuery.isSuccess) return;
    setLost(list => {
      const kept = list.filter(item => projects.some(p => p.id === item.projectId));
      return kept.length === list.length ? list : kept;
    });
  }, [projectsQuery.isSuccess, projects]);
  // A lost upload that is now listed (same name and size) did save.
  useEffect(() => {
    if (!projectId || !filesQuery.isSuccess) return;
    setLost(list => {
      const kept = list.filter(item =>
        item.projectId !== projectId || !files.some(f => f.name === item.name && f.size === item.size));
      return kept.length === list.length ? list : kept;
    });
  }, [projectId, filesQuery.isSuccess, files]);
  const lostHere = lost.filter(item => item.projectId === projectId);
  const visibleUploads = uploads.filter(u => u.projectId === projectId);
  const elsewhere = projects
    .filter(p => p.id !== projectId)
    .map(p => ({
      project: p,
      count: uploads.filter(u => u.projectId === p.id).length + lost.filter(l => l.projectId === p.id).length,
    }))
    .filter(entry => entry.count > 0);

  // Counts in the Filters sheet follow the search, so each says what it would show.
  const searched = useMemo(
    () => files.filter((file) => file.name.toLowerCase().includes(searchQuery.toLowerCase())),
    [files, searchQuery],
  );
  const counts = useMemo(() => {
    const result = { all: searched.length, images: 0, documents: 0, sounds: 0, cad: 0 } as Record<FilterType, number>;
    for (const file of searched) {
      const filter = FILTERS.find((f) => f.kind === kindOf(file.contentType));
      if (filter) result[filter.value] += 1;
    }
    return result;
  }, [searched]);
  const filterKind = FILTERS.find((f) => f.value === filterType)?.kind;
  const filteredFiles = useMemo(
    () => sortFiles(filterKind ? searched.filter((file) => kindOf(file.contentType) === filterKind) : searched, sort),
    [searched, filterKind, sort],
  );
  // Draw long lists in steps; the totals still count every file.
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [projectId, filterType, searchQuery, sort]);
  const shownFiles = filteredFiles.slice(0, shown);
  const filterLabel = FILTERS.find((f) => f.value === filterType)?.label ?? "All";
  const narrowed = filterType !== "all" || searchQuery.trim() !== "";
  // #355: a total is shown only when it was measured. Loading, a failed first
  // read and malformed sizes say so; none of them reads as "0 files · 0 B".
  const totalBytes = measuredBytes(filesQuery.data);
  const summary = projectsQuery.isError && !projectsQuery.data ? "Your projects could not be loaded"
    : projectsQuery.isLoading ? "Checking your projects…"
    : !project ? "No project chosen"
    : filesQuery.isError && !filesQuery.data ? "File total unavailable"
    : !filesQuery.data ? "Reading files…"
    : `${files.length} ${files.length === 1 ? "file" : "files"} · ${totalBytes === null ? "total size unavailable" : formatBytes(totalBytes)}`;

  // A project's first listing may still be in flight after an upload commits,
  // and it may have read the bucket before the commit. Invalidation alone joins
  // a first fetch (there is no data to keep), so cancel it and fetch afresh.
  const refreshFiles = async (id: string) => {
    const queryKey = ["/api/projects", id, "files"];
    await queryClient.cancelQueries({ queryKey });
    await queryClient.invalidateQueries({ queryKey });
  };
  const patch = (key: string, change: Partial<PendingUpload>) => {
    if (mounted.current) setUploads(list => list.map(u => u.key === key ? { ...u, ...change } : u));
  };
  const start = (pending: PendingUpload) => {
    if (!mounted.current || requests.current.has(pending.key)) return;
    const controller = new AbortController();
    requests.current.set(pending.key, controller);
    patch(pending.key, { status: "uploading", loaded: 0, error: undefined });
    void uploadProjectFile(pending.projectId, pending.file, {
      signal: controller.signal,
      onProgress: loaded => patch(pending.key, { loaded }),
    }).then(receipt => {
      if (!mounted.current) return;
      setUploads(list => list.filter(u => u.key !== pending.key));
      void refreshFiles(pending.projectId);
      if (receipt.duplicate) toast({ title: "Already in this project", description: receipt.file.name });
    }).catch(error => {
      if (!mounted.current) return;
      const cancelled = error instanceof ProjectFileUploadError && error.kind === "cancelled";
      patch(pending.key, {
        status: cancelled ? "cancelled" : "failed",
        error: error instanceof Error ? error.message : "Upload failed. Retry is safe.",
      });
      if (error instanceof ProjectFileUploadError && error.mayHaveCommitted)
        void refreshFiles(pending.projectId);
    }).finally(() => {
      if (requests.current.get(pending.key) === controller) requests.current.delete(pending.key);
    });
  };

  const addFiles = (list: FileList | null) => {
    if (!list || !projectId) return;
    const added = Array.from(list).map((file) => ({
      key: crypto.randomUUID(),
      file,
      projectId,
      loaded: 0,
      status: "uploading" as const,
    }));
    setUploads((current) => [...current, ...added]);
    // Each upload starts after it is in state, so progress patches find it.
    queueMicrotask(() => added.forEach(start));
  };

  const cancel = (key: string) => requests.current.get(key)?.abort();
  const retry = (upload: PendingUpload) => start(upload);
  const dismiss = (key: string) => setUploads((list) => list.filter((u) => u.key !== key));

  // What still uses the file somebody asked to delete. Deleting it is their second, informed choice.
  const [inUse, setInUse] = useState<{ file: ProjectFile; usedBy: FileReference[] } | null>(null);
  const remove = async (file: ProjectFile) => {
    const confirmed = inUse?.file.id === file.id;
    if (!confirmed && !window.confirm(`Delete ${file.name}? This can't be undone.`)) return;
    const res = await fetch(`${file.url}${confirmed ? "?confirm=used" : ""}`, { method: "DELETE", credentials: "include" });
    if (res.status === 409) {
      const usedBy = z.array(fileReferenceSchema).safeParse((await res.json().catch(() => null))?.details?.usedBy);
      if (usedBy.success && usedBy.data.length) return setInUse({ file, usedBy: usedBy.data });
    }
    setInUse(null);
    if (res.ok || res.status === 404) {
      void refreshFiles(file.projectId);
      toast({ title: "File deleted", description: file.name });
    } else {
      toast({ title: "Could not delete the file", description: `${res.status}. Try again.`, variant: "destructive" });
    }
  };

  const actions = (file: ProjectFile) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-11 w-11 sm:h-9 sm:w-9 rounded-full shrink-0"
          aria-label={`Actions for ${file.name}`}
          data-testid={`button-file-actions-${file.id}`}
        >
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem asChild className="gap-2 min-h-11 sm:min-h-0">
          <a href={file.url} target="_blank" rel="noopener noreferrer">
            <Eye className="h-4 w-4" />
            Open
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem asChild className="gap-2 min-h-11 sm:min-h-0">
          <a href={`${file.url}?download=1`} download={file.name}>
            <Download className="h-4 w-4" />
            Download
          </a>
        </DropdownMenuItem>
        {kindOf(file.contentType) === "image" && (
          <DropdownMenuItem asChild className="gap-2 min-h-11 sm:min-h-0">
            <Link href={markupHref(file)} data-testid={`link-markup-${file.id}`}>
              <PenLine className="h-4 w-4" />
              Mark up
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="gap-2 min-h-11 sm:min-h-0 text-destructive"
          onSelect={() => void remove(file)}
          data-testid={`button-delete-file-${file.id}`}
        >
          <Trash2 className="h-4 w-4" />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const noProjects = projectsQuery.isSuccess && projects.length === 0;

  return (
    <div className="flex flex-col h-full bg-background overflow-auto">
      <div className="p-4 sm:p-6 max-w-6xl mx-auto w-full space-y-4 sm:space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight">Files</h1>
            <p className="text-sm text-muted-foreground">Photographs, plans and models for a project</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              className="gap-2 rounded-full h-11 sm:h-10"
              disabled={!projectId}
              onClick={() => cameraInput.current?.click()}
              data-testid="button-take-photo"
            >
              <Camera className="h-4 w-4" />
              Take photo
            </Button>
            <Button
              className="gap-2 rounded-full h-11 sm:h-10"
              disabled={!projectId}
              onClick={() => fileInput.current?.click()}
              data-testid="button-upload"
            >
              <Upload className="h-4 w-4" />
              Upload
            </Button>
          </div>
          <input
            ref={fileInput}
            type="file"
            multiple
            accept={PROJECT_FILE_PICKER_ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            data-testid="input-upload-files"
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <input
            ref={cameraInput}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            data-testid="input-take-photo"
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </div>

        {noProjects ? (
          <div className="py-16 text-center space-y-3" data-testid="files-no-projects">
            <FolderOpen className="h-8 w-8 text-muted-foreground mx-auto" />
            <p className="font-medium">Files belong to a project</p>
            <p className="text-sm text-muted-foreground">Create a project, then add its photographs and plans here.</p>
            <Button asChild variant="outline" className="min-h-11 sm:min-h-9 rounded-full">
              <Link href={PROJECTS_HREF}>Go to projects</Link>
            </Button>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-xs text-muted-foreground sm:max-w-xs">
                Project
                <Select value={projectId ?? undefined} onValueChange={setChosen}>
                  <SelectTrigger className="h-11 sm:h-10" data-testid="select-files-project" aria-label="Project">
                    <SelectValue placeholder={projectsQuery.isLoading ? "Loading projects…" : "Choose a project"} />
                  </SelectTrigger>
                  <SelectContent>
                    {projects.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              {/* Search keeps its own full-width row on phones; filters, chips and
                  the view toggle wrap below it, so nothing runs past 320 px (#154). */}
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start">
                <div className="relative w-full sm:w-72 shrink-0">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search files"
                    aria-label="Search files"
                    className="pl-9 rounded-full h-11 sm:h-10"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    data-testid="input-search-files"
                  />
                </div>
                <div className="flex-1 min-w-0">
                  <FilterBar
                    groups={[{
                      id: "type",
                      label: "Type",
                      groupLabel: "File type",
                      options: FILTERS.map(({ value, label }) => ({ value, label, count: project && filesQuery.isSuccess ? counts[value] : undefined })),
                      value: filterType,
                      defaultValue: "all",
                      onChange: (value) => setFilterType(value as FilterType),
                      controls: resultsId,
                    }]}
                    applyLabel={`Show ${filteredFiles.length} ${filteredFiles.length === 1 ? "file" : "files"}`}
                    shortcutId="files-filters"
                    shortcutGroup="Files"
                    testId="files-filters"
                    trailing={
                    <>
                    {FILE_SORTS.map((option) => <SortCommand key={option.value} sort={option} run={setSort} />)}
                    <Select value={sort} onValueChange={(value) => setSort(value as FileSort)}>
                      <SelectTrigger
                        className="h-11 sm:h-10 w-auto max-w-full gap-1 px-2 sm:gap-2 sm:px-3 font-mono text-xs"
                        aria-label={`Sort: ${FILE_SORTS.find((option) => option.value === sort)!.label}`}
                        aria-controls={resultsId}
                        data-testid="select-files-sort"
                      >
                        <span>Sort: {FILE_SORTS.find((option) => option.value === sort)!.label}</span>
                      </SelectTrigger>
                      <SelectContent align="end">
                        {FILE_SORTS.map((option) => (
                          <SelectItem key={option.value} value={option.value} className="min-h-11 sm:min-h-0">{option.hint}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <div className="flex items-center border rounded-full p-0.5 shrink-0" role="group" aria-label="View">
                      <Button
                        variant={viewMode === "grid" ? "secondary" : "ghost"}
                        size="icon"
                        className="h-11 w-11 sm:h-9 sm:w-9 rounded-full"
                        aria-label="Grid view"
                        aria-pressed={viewMode === "grid"}
                        onClick={() => setViewMode("grid")}
                        data-testid="button-view-grid"
                      >
                        <Grid className="h-4 w-4" />
                      </Button>
                      <Button
                        variant={viewMode === "list" ? "secondary" : "ghost"}
                        size="icon"
                        className="h-11 w-11 sm:h-9 sm:w-9 rounded-full"
                        aria-label="List view"
                        aria-pressed={viewMode === "list"}
                        onClick={() => setViewMode("list")}
                        data-testid="button-view-list"
                      >
                        <List className="h-4 w-4" />
                      </Button>
                    </div>
                    </>
                    }
                  />
                </div>
              </div>
            </div>

            {lostHere.length > 0 && (
              <div className="flex items-start gap-3 border rounded-2xl p-3" role="status" data-testid="unconfirmed-notice">
                <p className="flex-1 min-w-0 text-sm">
                  Not confirmed before the page closed: {lostHere.map(item => `${item.name} (${formatBytes(item.size)})`).join(", ")}. Upload{" "}
                  {lostHere.length === 1 ? "it" : "them"} again; a file that did save is not added twice.
                </p>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-11 w-11 sm:h-9 sm:w-9 shrink-0"
                  aria-label="Dismiss unconfirmed uploads"
                  onClick={() => setLost(list => list.filter(item => item.projectId !== projectId))}
                  data-testid="button-dismiss-unconfirmed"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            )}

            {elsewhere.length > 0 && (
              <ul className="text-sm text-muted-foreground space-y-1" data-testid="uploads-elsewhere">
                {elsewhere.map(({ project: other, count }) => (
                  <li key={other.id} className="flex flex-wrap items-center gap-2">
                    <span>
                      {count} unconfirmed {count === 1 ? "upload" : "uploads"} in {other.title}
                    </span>
                    <Button variant="ghost" size="sm" className="h-11 sm:h-9 underline" onClick={() => setChosen(other.id)}>
                      Open {other.title}
                    </Button>
                  </li>
                ))}
              </ul>
            )}

            {visibleUploads.length > 0 && (
              <ul className="border rounded-2xl divide-y" aria-label="Uploads" data-testid="upload-queue">
                {visibleUploads.map((u) => (
                  <li key={u.key} className="flex items-center gap-3 p-3" data-testid="upload-item" data-status={u.status}>
                    <div className="flex-1 min-w-0 space-y-1">
                      <p className="text-sm truncate">{u.file.name}</p>
                      {u.status === "uploading" ? (
                        <>
                          <Progress
                            value={u.file.size ? Math.round((u.loaded / u.file.size) * 100) : 0}
                            aria-label={`Uploading ${u.file.name}`}
                            className="h-1.5"
                          />
                          <p className="text-xs text-muted-foreground" aria-live="polite">
                            {formatBytes(u.loaded)} of {formatBytes(u.file.size)}
                          </p>
                        </>
                      ) : (
                        <p className="text-xs text-destructive" role="status">{u.error}</p>
                      )}
                    </div>
                    {u.status === "uploading" ? (
                      <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={() => cancel(u.key)} data-testid="button-cancel-upload">
                        Cancel
                      </Button>
                    ) : (
                      <>
                        <Button variant="outline" size="sm" className="h-11 sm:h-9 gap-1" onClick={() => retry(u)} data-testid="button-retry-upload">
                          <RotateCw className="h-3.5 w-3.5" />
                          Retry
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-11 w-11 sm:h-9 sm:w-9"
                          aria-label={`Dismiss ${u.file.name}`}
                          onClick={() => dismiss(u.key)}
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <div className="flex items-center gap-2 py-2 border-b text-sm text-muted-foreground" data-testid="files-summary">
              <HardDrive className="h-4 w-4" />
              <span>
                {summary}
              </span>
            </div>
            {project && filesQuery.data && filesQuery.dataUpdatedAt > 0 && (
              // The same reading and time Settings → Storage usage shows.
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <p data-testid="files-freshness">
                  Last successful reading <time dateTime={new Date(filesQuery.dataUpdatedAt).toISOString()}>{new Date(filesQuery.dataUpdatedAt).toLocaleString()}</time>
                </p>
                <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-8" aria-disabled={filesQuery.isFetching} onClick={() => { if (!filesQuery.isFetching) void filesQuery.refetch(); }}>
                  Refresh files
                </Button>
              </div>
            )}
            {project && filesQuery.isError && filesQuery.data && (
              <p role="alert" className="text-sm">Files could not be refreshed. The list and total here are from the last successful reading and may be out of date.</p>
            )}
            {project && filesQuery.isSuccess && files.length > 0 && narrowed && (
              // Status in words, never colour alone: what the filter and search leave.
              <p className="font-mono text-xs text-muted-foreground" role="status" data-testid="files-result-count">
                {filterType !== "all" ? "1 filter · " : ""}
                {filteredFiles.length} of {files.length} files
              </p>
            )}

            {/* Filters update one results region. Every choice controls it;
                its accessible name follows the current type filter. */}
            <div
              role="region"
              id={resultsId}
              aria-label={`Results: ${filterLabel}`}
              tabIndex={0}
              className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
            {filesQuery.isLoading || projectsQuery.isLoading ? (
              <div className="space-y-2" aria-busy="true">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : projectsQuery.isError && !projectsQuery.data ? (
              <div className="py-12 text-center space-y-3" role="alert">
                <p className="font-medium">Your projects could not be loaded</p>
                <Button variant="outline" className="min-h-11 sm:min-h-9 rounded-full" onClick={() => projectsQuery.refetch()}>
                  Try again
                </Button>
              </div>
            ) : filesQuery.isError && !filesQuery.data ? (
              <div className="py-12 text-center space-y-3" role="alert">
                <p className="font-medium">Files could not be loaded</p>
                <Button variant="outline" className="min-h-11 sm:min-h-9 rounded-full" onClick={() => filesQuery.refetch()}>
                  Try again
                </Button>
              </div>
            ) : files.length === 0 ? (
              <div className="py-16 text-center space-y-3" data-testid="files-empty">
                <div className="w-16 h-16 rounded-2xl bg-muted mx-auto flex items-center justify-center">
                  <FolderOpen className="h-8 w-8 text-muted-foreground" />
                </div>
                <p className="font-medium">No files in this project yet</p>
                <p className="text-xs text-muted-foreground">Upload a site photograph, a plan or a model.</p>
              </div>
            ) : filteredFiles.length === 0 ? (
              <div className="py-16 text-center space-y-2">
                <p className="font-medium">No matching files</p>
                <p className="text-xs text-muted-foreground">Try another search or filter.</p>
              </div>
            ) : viewMode === "grid" ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
                {shownFiles.map((file) => {
                  const Icon = kindIcons[kindOf(file.contentType)];
                  return (
                    <div key={file.id} className="relative border rounded-2xl p-3 sm:p-4" data-testid={`file-card-${file.id}`}>
                      <div className="absolute top-1 right-1">{actions(file)}</div>
                      <div className="flex flex-col items-center text-center space-y-3">
                        {file.thumbnailUrl ? (
                          <img src={file.thumbnailUrl} alt="" loading="lazy" className="w-16 h-16 rounded-xl object-cover bg-muted" />
                        ) : (
                          <div className="w-12 h-12 rounded-xl bg-muted flex items-center justify-center text-muted-foreground">
                            <Icon className="h-6 w-6" />
                          </div>
                        )}
                        <div className="w-full min-w-0 space-y-1">
                          <FileName name={file.name} className="text-center" />
                          <p className="text-xs text-muted-foreground">{kindNames[kindOf(file.contentType)]} · <span>{formatBytes(file.size)}</span></p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              // One table: below 1024 px the type, size and date sit under the name,
              // because the columns would leave a tablet no room for the name.
              <table className="w-full table-fixed border rounded-2xl border-separate border-spacing-0 text-left text-xs">
                <colgroup>
                  <col />
                  <col className="hidden w-24 lg:table-column" />
                  <col className="hidden w-24 lg:table-column" />
                  <col className="hidden w-40 lg:table-column" />
                  <col className="w-16" />
                </colgroup>
                <thead className="sr-only lg:not-sr-only lg:table-header-group">
                  <tr className="text-muted-foreground [&>th]:p-3 [&>th]:font-normal">
                    <th scope="col">Name</th>
                    <th scope="col" className="hidden lg:table-cell">Type</th>
                    <th scope="col" className="hidden lg:table-cell">Size</th>
                    <th scope="col" className="hidden lg:table-cell">Modified</th>
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {shownFiles.map((file) => {
                    const kind = kindOf(file.contentType);
                    const Icon = kindIcons[kind];
                    return (
                      <tr key={file.id} className="[&>td]:border-t max-lg:[&:first-child>td]:border-t-0 [&>td]:p-3 [&>td]:align-middle [&>td]:text-muted-foreground" data-testid={`file-row-${file.id}`}>
                        <td>
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-xl bg-muted flex items-center justify-center shrink-0">
                              <Icon className="h-5 w-5" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <FileName name={file.name} />
                              <p className="lg:hidden" data-testid={`file-meta-${file.id}`}>
                                {kindNames[kind]} · {formatBytes(file.size)} · {modified(file)}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="hidden lg:table-cell">{kindNames[kind]}</td>
                        <td className="hidden lg:table-cell">{formatBytes(file.size)}</td>
                        <td className="hidden lg:table-cell">
                          <time dateTime={file.createdAt} title={file.createdAt}>{modified(file)}</time>
                        </td>
                        <td className="!pl-0 text-right">{actions(file)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {shownFiles.length < filteredFiles.length && (
              <div className="pt-4 text-center space-y-2">
                <p className="text-xs text-muted-foreground" role="status">Showing {shownFiles.length} of {filteredFiles.length}</p>
                <Button variant="outline" className="min-h-11 sm:min-h-9 rounded-full" onClick={() => setShown((n) => n + PAGE)}>Show more</Button>
              </div>
            )}
            </div>
            <AlertDialog open={!!inUse} onOpenChange={(open) => { if (!open) setInUse(null); }}>
              <AlertDialogContent data-testid="file-in-use">
                <AlertDialogHeader>
                  <AlertDialogTitle>{inUse?.file.name} is still used</AlertDialogTitle>
                  <AlertDialogDescription>These places will be left without it. Deleting can't be undone.</AlertDialogDescription>
                </AlertDialogHeader>
                <ul className="max-h-60 overflow-y-auto text-sm space-y-1">
                  {inUse?.usedBy.map((use) => (
                    <li key={`${use.kind}:${use.id}`}>{USE_NAMES[use.kind]}{use.name ? `: ${use.name}` : ""}{use.deleted ? " (recently deleted)" : ""}</li>
                  ))}
                </ul>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep the file</AlertDialogCancel>
                  <AlertDialogAction onClick={(event) => { event.preventDefault(); if (inUse) void remove(inUse.file); }}>Delete anyway</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </>
        )}
      </div>
    </div>
  );
}
