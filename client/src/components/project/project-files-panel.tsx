import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, PenTool, Upload } from "lucide-react";
import type { ProjectFile } from "@shared/files";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { uploadProjectFile } from "@/lib/project-file-upload";

const DRAWN = new Set(["markup", "sketch"]);
export const projectFilesKey = (projectId: string) => ["/api/projects", projectId, "files"] as const;

/** Earlier versions kept attachments, with their bytes, in this browser only. */
const oldKey = (projectId: string) => `project_${projectId}_uploaded_files`;
function readOld(projectId: string): { name: string; url: string }[] {
  try {
    const list = JSON.parse(localStorage.getItem(oldKey(projectId)) ?? "[]");
    return Array.isArray(list) ? list.filter((f) => typeof f?.name === "string" && typeof f?.url === "string" && f.url.startsWith("data:")) : [];
  } catch {
    return [];
  }
}

function OldFiles({ projectId, onAdded }: { projectId: string; onAdded: () => void }) {
  const [old, setOld] = useState(() => readOld(projectId)), [state, setState] = useState<"idle" | "busy" | string>("idle");
  if (!old.length) return null;
  const add = async () => {
    setState("busy");
    const left = [...old];
    let reason = "";
    for (const file of old) {
      try {
        const kept = await fetch(file.url);
        await uploadProjectFile(projectId, new File([await kept.arrayBuffer()], file.name, { type: kept.headers.get("Content-Type") ?? "" }), { origin: "chat-attachment" });
        left.splice(left.indexOf(file), 1);
      } catch (error) {
        reason = error instanceof Error ? error.message : "Try again.";
      }
    }
    // Only what the project now holds is dropped from this browser.
    if (left.length) localStorage.setItem(oldKey(projectId), JSON.stringify(left));
    else localStorage.removeItem(oldKey(projectId));
    setOld(left);
    setState(left.length ? `${left.length} could not be added. ${reason}` : "idle");
    onAdded();
  };
  return (
    <div className="text-sm space-y-1" data-testid="old-browser-files">
      <p className="text-muted-foreground">{old.length === 1 ? "1 older file is" : `${old.length} older files are`} kept in this browser only.</p>
      <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" disabled={state === "busy"} onClick={() => void add()}>
        {state === "busy" ? "Adding…" : "Add to this project"}
      </Button>
      {state !== "idle" && state !== "busy" && <p role="alert">{state}</p>}
    </div>
  );
}

/** The project's own files, read from the server, so every device shows the same list (#1084). */
export function ProjectFilesPanel({ projectId, onOpen }: { projectId: string; onOpen: (item: { url: string; name: string; type: string }) => void }) {
  const queryClient = useQueryClient();
  const query = useQuery<ProjectFile[]>({ queryKey: projectFilesKey(projectId), enabled: !!projectId });
  const files = (query.data ?? []).filter((file) => file.status !== "withdrawn");
  const section = (title: string, empty: string, items: ProjectFile[], testId: string, Icon: typeof Upload) => (
    <div className="space-y-2">
      <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{title}</h4>
      {query.isError && !query.data ? (
        <div className="text-sm" role="alert">
          <p>Files could not be loaded.</p>
          <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" onClick={() => void query.refetch()}>Try again</Button>
        </div>
      ) : !query.data ? <p className="text-sm text-muted-foreground">Reading files…</p>
        : items.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : (
          <ul className="space-y-1">
            {items.map((file) => (
              <li key={file.id} className="group flex items-center gap-2 px-2 py-1.5 rounded-md hover-elevate min-w-0" data-testid={`${testId}-${file.id}`}>
                {file.thumbnailUrl ? <img src={file.thumbnailUrl} alt="" loading="lazy" className="h-6 w-6 rounded object-cover shrink-0" />
                  : <Icon className="h-4 w-4 text-muted-foreground shrink-0" />}
                <button type="button" className="flex-1 text-left text-sm truncate min-w-0"
                  onClick={() => onOpen({ url: file.url, name: file.name, type: file.contentType.startsWith("image/") ? "image" : "other" })}>{file.name}</button>
                <Button asChild size="icon" variant="ghost" className="h-6 w-6 shrink-0">
                  <a href={`${file.url}?download=1`} download={file.name} aria-label={`Download ${file.name}`}><Download className="h-3 w-3" /></a>
                </Button>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
  return (
    <>
      {section("Human Outputs", "No sketches yet", files.filter((f) => DRAWN.has(f.origin ?? "upload")), "human-output", PenTool)}
      <Separator />
      {section("Uploaded Files", "No files uploaded", files.filter((f) => !DRAWN.has(f.origin ?? "upload") && f.origin !== "generated"), "uploaded-file", Upload)}
      <OldFiles key={projectId} projectId={projectId} onAdded={() => void queryClient.invalidateQueries({ queryKey: projectFilesKey(projectId) })} />
    </>
  );
}
