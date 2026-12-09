import { useEffect, useId, useMemo, useRef, useState } from "react";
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
  MoreHorizontal,
  Grid,
  List,
  Download,
  Trash2,
  Eye,
  HardDrive,
  RotateCw,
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDistanceToNow } from "date-fns";
import { useToast } from "@/hooks/use-toast";
import type { Project } from "@shared/schema";
import { MAX_PROJECT_FILE_BYTES, type ProjectFile } from "@shared/files";

type FileKind = "image" | "document" | "cad";
type ViewMode = "grid" | "list";
type FilterType = "all" | "images" | "documents" | "cad";

const kindIcons: Record<FileKind, React.ComponentType<{ className?: string }>> = {
  image: FileImage,
  document: FileText,
  cad: File,
};

/** The Worker accepts these types; browsers often report "" for .stl and .glb. */
const TYPES_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  pdf: "application/pdf",
  stl: "model/stl",
  glb: "model/gltf-binary",
};
const ACCEPTED = new Set(Object.values(TYPES_BY_EXTENSION));
const PICKER_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,application/pdf,.stl,.glb";

export function uploadContentType(file: { name: string; type: string }): string | null {
  if (ACCEPTED.has(file.type)) return file.type;
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return TYPES_BY_EXTENSION[extension] ?? null;
}

function kindOf(contentType: string): FileKind {
  if (contentType.startsWith("image/")) return "image";
  if (contentType === "application/pdf") return "document";
  return "cad";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

interface PendingUpload {
  key: string;
  file: File;
  projectId: string;
  loaded: number;
  status: "uploading" | "failed" | "cancelled";
  error?: string;
}

const LAST_PROJECT = "scenographist:files:project";

function initialProject(): string | null {
  const fromUrl = new URLSearchParams(window.location.search).get("project");
  if (fromUrl) return fromUrl;
  try {
    return window.localStorage.getItem(LAST_PROJECT);
  } catch {
    return null;
  }
}

export default function FilesPage() {
  const filterPanelId = useId();
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [filterType, setFilterType] = useState<FilterType>("all");
  const [chosen, setChosen] = useState<string | null>(initialProject);
  const [uploads, setUploads] = useState<PendingUpload[]>([]);
  const requests = useRef(new Map<string, XMLHttpRequest>());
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
    try {
      window.localStorage.setItem(LAST_PROJECT, projectId);
    } catch {
      // Private browsing: the choice just isn't remembered.
    }
    const url = new URL(window.location.href);
    if (url.searchParams.get("project") !== projectId) {
      url.searchParams.set("project", projectId);
      window.history.replaceState(window.history.state, "", url);
    }
  }, [projectId]);

  useEffect(() => () => requests.current.forEach((xhr) => xhr.abort()), []);

  const filesKey = ["/api/projects", projectId ?? "", "files"];
  const filesQuery = useQuery<ProjectFile[]>({ queryKey: filesKey, enabled: !!projectId });
  const files = filesQuery.data ?? [];

  const filteredFiles = useMemo(
    () =>
      files.filter((file) => {
        const kind = kindOf(file.contentType);
        const matchesSearch = file.name.toLowerCase().includes(searchQuery.toLowerCase());
        const matchesFilter =
          filterType === "all" ||
          (filterType === "images" && kind === "image") ||
          (filterType === "documents" && kind === "document") ||
          (filterType === "cad" && kind === "cad");
        return matchesSearch && matchesFilter;
      }),
    [files, searchQuery, filterType],
  );
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);

  const patch = (key: string, change: Partial<PendingUpload>) =>
    setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...change } : u)));

  const start = (pending: PendingUpload) => {
    const { file, key } = pending;
    const contentType = uploadContentType(file);
    if (!contentType) {
      patch(key, { status: "failed", error: "This type can't be uploaded. Use PNG, JPEG, WebP, GIF, PDF, STL or GLB." });
      return;
    }
    if (file.size > MAX_PROJECT_FILE_BYTES) {
      patch(key, { status: "failed", error: `Larger than ${MAX_PROJECT_FILE_BYTES / 1024 / 1024} MB.` });
      return;
    }
    if (file.size === 0) {
      patch(key, { status: "failed", error: "The file is empty." });
      return;
    }
    const xhr = new XMLHttpRequest();
    requests.current.set(key, xhr);
    patch(key, { status: "uploading", loaded: 0, error: undefined });
    xhr.open("POST", `/api/projects/${pending.projectId}/files`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => patch(key, { loaded: e.loaded });
    xhr.onload = () => {
      requests.current.delete(key);
      if (xhr.status === 200 || xhr.status === 201) {
        setUploads((list) => list.filter((u) => u.key !== key));
        queryClient.invalidateQueries({ queryKey: ["/api/projects", pending.projectId, "files"] });
        if (xhr.status === 200) toast({ title: "Already in this project", description: file.name });
        return;
      }
      let message = `Upload failed (${xhr.status}).`;
      try {
        message = (JSON.parse(xhr.responseText) as { message?: string }).message ?? message;
      } catch {
        // Keep the status message.
      }
      patch(key, { status: "failed", error: message });
    };
    xhr.onerror = () => {
      requests.current.delete(key);
      patch(key, { status: "failed", error: "Connection lost. Nothing was saved; retry to send it again." });
    };
    xhr.onabort = () => {
      requests.current.delete(key);
      patch(key, { status: "cancelled", error: "Cancelled. Nothing was saved." });
    };
    xhr.send(file);
  };

  const addFiles = (list: FileList | null) => {
    if (!list || !projectId) return;
    const added = Array.from(list).map((file) => ({
      key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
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

  const remove = async (file: ProjectFile) => {
    if (!window.confirm(`Delete ${file.name}? This can't be undone.`)) return;
    const res = await fetch(file.url, { method: "DELETE", credentials: "include" });
    if (res.ok || res.status === 404) {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", file.projectId, "files"] });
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
          className="h-9 w-9 rounded-full shrink-0"
          aria-label={`Actions for ${file.name}`}
          data-testid={`button-file-actions-${file.id}`}
        >
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem asChild className="gap-2">
          <a href={file.url} target="_blank" rel="noopener noreferrer">
            <Eye className="h-4 w-4" />
            Open
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem asChild className="gap-2">
          <a href={`${file.url}?download=1`} download={file.name}>
            <Download className="h-4 w-4" />
            Download
          </a>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="gap-2 text-destructive"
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
              className="gap-2 rounded-full h-10"
              disabled={!projectId}
              onClick={() => cameraInput.current?.click()}
              data-testid="button-take-photo"
            >
              <Camera className="h-4 w-4" />
              Take photo
            </Button>
            <Button
              className="gap-2 rounded-full h-10"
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
            accept={PICKER_ACCEPT}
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
            <Button asChild variant="outline" className="rounded-full">
              <Link href="/projects">Go to projects</Link>
            </Button>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-xs text-muted-foreground sm:max-w-xs">
                Project
                <Select value={projectId ?? undefined} onValueChange={setChosen}>
                  <SelectTrigger className="h-10" data-testid="select-files-project" aria-label="Project">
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
              <div className="flex items-center gap-2">
                <div className="relative flex-1 min-w-0 sm:max-w-72">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search files"
                    aria-label="Search files"
                    className="pl-9 rounded-full h-10"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    data-testid="input-search-files"
                  />
                </div>
                <div className="flex items-center border rounded-full p-0.5 shrink-0" role="group" aria-label="View">
                  <Button
                    variant={viewMode === "grid" ? "secondary" : "ghost"}
                    size="icon"
                    className="h-9 w-9 rounded-full"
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
                    className="h-9 w-9 rounded-full"
                    aria-label="List view"
                    aria-pressed={viewMode === "list"}
                    onClick={() => setViewMode("list")}
                    data-testid="button-view-list"
                  >
                    <List className="h-4 w-4" />
                  </Button>
                </div>
              </div>
              <Tabs value={filterType} onValueChange={(v) => setFilterType(v as FilterType)}>
                {/* Four equal columns fit a 320 px screen, so no filter is ever off-screen (#154). */}
                <TabsList aria-label="File type" className="grid w-full grid-cols-4 h-10 rounded-full sm:inline-grid sm:w-auto">
                  <TabsTrigger value="all" id={`${filterPanelId}-all`} aria-controls={filterPanelId} className="rounded-full text-xs h-8" data-testid="tab-all">All</TabsTrigger>
                  <TabsTrigger value="images" id={`${filterPanelId}-images`} aria-controls={filterPanelId} className="rounded-full text-xs h-8" data-testid="tab-images">Images</TabsTrigger>
                  <TabsTrigger value="documents" id={`${filterPanelId}-documents`} aria-controls={filterPanelId} className="rounded-full text-xs h-8" data-testid="tab-documents">Docs</TabsTrigger>
                  <TabsTrigger value="cad" id={`${filterPanelId}-cad`} aria-controls={filterPanelId} className="rounded-full text-xs h-8" data-testid="tab-cad">3D & CAD</TabsTrigger>
                </TabsList>
              </Tabs>
            </div>

            {uploads.length > 0 && (
              <ul className="border rounded-2xl divide-y" aria-label="Uploads" data-testid="upload-queue">
                {uploads.map((u) => (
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
                      <Button variant="outline" size="sm" className="h-9" onClick={() => cancel(u.key)} data-testid="button-cancel-upload">
                        Cancel
                      </Button>
                    ) : (
                      <>
                        <Button variant="outline" size="sm" className="h-9 gap-1" onClick={() => retry(u)} data-testid="button-retry-upload">
                          <RotateCw className="h-3.5 w-3.5" />
                          Retry
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-9 w-9"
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
                {project ? `${files.length} ${files.length === 1 ? "file" : "files"} · ${formatBytes(totalBytes)}` : "No project chosen"}
              </span>
            </div>

            {/* Filters update one results panel. Every controller resolves to it;
                its accessible name follows the currently selected filter. */}
            <div
              role="tabpanel"
              id={filterPanelId}
              aria-labelledby={`${filterPanelId}-${filterType}`}
              tabIndex={0}
              className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
            {filesQuery.isLoading || projectsQuery.isLoading ? (
              <div className="space-y-2" aria-busy="true">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : filesQuery.isError ? (
              <div className="py-12 text-center space-y-3" role="alert">
                <p className="font-medium">Files could not be loaded</p>
                <Button variant="outline" className="rounded-full" onClick={() => filesQuery.refetch()}>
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
                {filteredFiles.map((file) => {
                  const Icon = kindIcons[kindOf(file.contentType)];
                  return (
                    <div key={file.id} className="relative border rounded-2xl p-3 sm:p-4" data-testid={`file-card-${file.id}`}>
                      <div className="absolute top-1 right-1">{actions(file)}</div>
                      <div className="flex flex-col items-center text-center space-y-3">
                        {kindOf(file.contentType) === "image" ? (
                          <img src={file.url} alt="" loading="lazy" className="w-16 h-16 rounded-xl object-cover bg-muted" />
                        ) : (
                          <div className="w-12 h-12 rounded-xl bg-muted flex items-center justify-center text-muted-foreground">
                            <Icon className="h-6 w-6" />
                          </div>
                        )}
                        <div className="w-full space-y-1">
                          <p className="text-sm font-medium truncate" title={file.name}>{file.name}</p>
                          <p className="text-xs text-muted-foreground">{formatBytes(file.size)}</p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="border rounded-2xl divide-y">
                {filteredFiles.map((file) => {
                  const Icon = kindIcons[kindOf(file.contentType)];
                  return (
                    <div key={file.id} className="flex items-center gap-3 p-3" data-testid={`file-row-${file.id}`}>
                      <div className="w-10 h-10 rounded-xl bg-muted flex items-center justify-center shrink-0 text-muted-foreground">
                        <Icon className="h-5 w-5" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{file.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {formatBytes(file.size)} · {formatDistanceToNow(new Date(file.createdAt), { addSuffix: true })}
                        </p>
                      </div>
                      {actions(file)}
                    </div>
                  );
                })}
              </div>
            )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
