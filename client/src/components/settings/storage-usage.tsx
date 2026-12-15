import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { HardDrive } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/pages/files";
import type { ProjectFile } from "@shared/files";
import type { Project } from "@shared/schema";

/** The project Files last showed; Files writes this key (client/src/pages/files.tsx). */
export const FILES_LAST_PROJECT = "scenographist:files:project";

function lastFilesProject(): string | null {
  try {
    return window.localStorage.getItem(FILES_LAST_PROJECT);
  } catch {
    return null;
  }
}

/** The sum of the file sizes, or null when any size is not a whole, non-negative number. */
export function measuredBytes(files: unknown): number | null {
  if (!Array.isArray(files)) return null;
  let total = 0;
  for (const file of files) {
    const size = (file as { size?: unknown } | null)?.size;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return null;
    total += size;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}

/**
 * Settings → Data Controls storage (#355). No account-wide total and no
 * storage limit exist on the server, so neither is shown. The one measured
 * figure is the one Files shows: the uploaded files of one project (the
 * project Files last had open), read through the same queries, so the two
 * pages share a cache and always agree.
 */
export function StorageUsage() {
  const projectsQuery = useQuery<Project[]>({ queryKey: ["/api/projects"] });
  const projects = Array.isArray(projectsQuery.data) ? projectsQuery.data : [];
  const remembered = lastFilesProject();
  const project = projects.find((p) => p.id === remembered) ?? projects[0] ?? null;
  const filesQuery = useQuery<ProjectFile[]>({ queryKey: ["/api/projects", project?.id ?? "", "files"], enabled: !!project });
  const bytes = measuredBytes(filesQuery.data);
  const count = Array.isArray(filesQuery.data) ? filesQuery.data.length : 0;
  const refreshing = projectsQuery.isFetching || filesQuery.isFetching;
  const refresh = async () => {
    const result = await projectsQuery.refetch();
    if (result.isError || !Array.isArray(result.data)) return;
    const current = result.data.find(p => p.id === remembered) ?? result.data[0];
    // A changed/deleted project switches the query normally. Never refetch a
    // stale project's files on behalf of a newly selected owner/project.
    if (current && current.id === project?.id) await filesQuery.refetch();
  };

  let reading: React.ReactNode;
  if (projectsQuery.isError && !projectsQuery.data) {
    reading = <p className="text-sm text-muted-foreground">Your projects could not be loaded, so no storage figure is shown.</p>;
  } else if (!projectsQuery.data) {
    reading = <p role="status" className="text-sm text-muted-foreground">Checking your projects…</p>;
  } else if (!project) {
    reading = <p className="text-sm text-muted-foreground">No projects yet, so there are no uploaded files to count.</p>;
  } else if (filesQuery.isError && !filesQuery.data) {
    reading = (
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">
          File usage for <span className="font-medium text-foreground">{project.title}</span> could not be read.
        </p>
        <Button type="button" size="sm" variant="outline" onClick={() => void filesQuery.refetch()}>
          Try again
        </Button>
      </div>
    );
  } else if (!filesQuery.data) {
    reading = <p role="status" className="text-sm text-muted-foreground">Reading files for {project.title}…</p>;
  } else if (bytes === null) {
    reading = (
      <p className="text-sm text-muted-foreground">
        The file sizes for <span className="font-medium text-foreground">{project.title}</span> could not be totalled, so no figure is shown.
      </p>
    );
  } else {
    reading = (
      <p className="text-sm" data-testid="settings-storage-reading">
        <span className="font-medium">{project.title}</span>
        <span className="text-muted-foreground">: </span>
        {count} {count === 1 ? "file" : "files"} · {formatBytes(bytes)}
      </p>
    );
  }

  return (
    <section aria-labelledby="settings-storage-heading" className="rounded-lg border p-4 space-y-3" data-testid="settings-storage">
      <div className="flex items-center gap-3">
        <HardDrive className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
        <h3 id="settings-storage-heading" className="font-medium">Storage usage</h3>
      </div>
      {reading}
      {projectsQuery.isError && !!projectsQuery.data && <p role="alert" className="text-sm">Project refresh failed. Showing the last successful project selection.</p>}
      {filesQuery.isError && !!filesQuery.data && <p role="alert" className="text-sm">Storage refresh failed. The cached reading above may be out of date.</p>}
      {filesQuery.data && filesQuery.dataUpdatedAt > 0 && <p className="text-xs text-muted-foreground" data-testid="settings-storage-freshness">
        Last successful reading cached at <time dateTime={new Date(filesQuery.dataUpdatedAt).toISOString()}>{new Date(filesQuery.dataUpdatedAt).toLocaleString()}</time>. Refresh to check for changes made elsewhere.
      </p>}
      {refreshing && <p role="status" className="text-xs">Refreshing storage…</p>}
      <p className="text-xs text-muted-foreground" data-testid="settings-storage-scope">
        Counted per project: uploaded files in the project Files last showed, as Files shows them. Uploads still in progress are
        not included. A total for your whole account and a storage limit are not measured yet, so neither is shown.
      </p>
      <Button asChild size="sm" variant="outline">
        <Link href={project ? `/files?project=${encodeURIComponent(project.id)}` : "/files"}>Open Files</Link>
      </Button>
      <Button type="button" size="sm" variant="outline" className="ml-2" disabled={refreshing} onClick={() => void refresh()}>Refresh storage</Button>
    </section>
  );
}
