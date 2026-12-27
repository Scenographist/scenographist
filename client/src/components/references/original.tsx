import { useState, type ReactNode } from "react";
import type { ProjectFile } from "@shared/files";
import type { EvidenceSourceDetail } from "@shared/project-evidence";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Picture } from "./document-view";
import { PdfPage, type TakenSize } from "./pdf-page";
import type { Region } from "./sheet";
import type { FileKind } from "./statement-form";

export interface FileOfVersion { url: string | null; kind?: FileKind; /** Why it cannot be shown. */ why?: string }

/** The file of one version. The reference itself says what became of its current file; the project's list knows the earlier ones. */
export function fileOfVersion(source: EvidenceSourceDetail, version: number, files: ProjectFile[] | undefined): FileOfVersion {
  const fileId = source.versions.find((one) => one.version === version)?.fileId;
  const file = files?.find((one) => one.id === fileId), current = version === source.version;
  const type = file?.contentType, kind = !type ? undefined : type === "application/pdf" ? "pdf" : type.startsWith("image/") ? "image" : type === "model/gltf-binary" ? "glb" : "other";
  const state = current ? source.state : !files || (file && file.status !== "withdrawn") ? "ready" : file ? "withdrawn" : "missing";
  return state === "ready" ? { url: (current ? source.url : file?.url) ?? null, kind }
    : { url: null, kind, why: state === "missing" ? "This file was deleted, so it cannot be shown." : "The safety check of this file was withdrawn, so it cannot be opened." };
}

/** One version of the original, in the same viewer the saved brief uses. */
export function Original({ title, file, filesFailed, onRetry, page, region, note, onPage, onPages, onMark, onTake, actions }: {
  title: string;
  file: FileOfVersion;
  /** The project's files were read, or not, and what kind this one is stays unknown. */
  filesFailed: boolean;
  /** Reads the reference and the project's files again. */
  onRetry: () => void;
  page: number;
  region?: Region;
  /** What is marked, in words. */
  note?: ReactNode;
  onPage?: (page: number) => void;
  onPages?: (count: number) => void;
  /** There only while a statement is being written. */
  onMark?: (region: Region, page?: number) => void;
  /** Takes a size from a PDF's own text into a new statement. */
  onTake?: (taken: TakenSize) => void;
  actions?: ReactNode;
}) {
  const [dragging, setDragging] = useState(true);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  // A file that cannot be read may have been deleted meanwhile: ask at once.
  const fail = () => { setFailed(true); onRetry(); };
  const mark = onMark && dragging ? onMark : undefined;
  const key = `${file.url}:${tries}`;
  return (
    <section aria-label={title} data-testid="original" className="min-w-0 space-y-2.5 text-sm">
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="flex-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">{title}</h2>
        {onMark && file.url && (file.kind === "pdf" || file.kind === "image") && <Button type="button" variant="outline" aria-pressed={dragging}
          className={cn("min-h-11", dragging && "border-primary bg-primary/10")} onClick={() => setDragging((on) => !on)}>Mark by dragging</Button>}
        {actions}
      </div>
      {note && <p className="text-xs">{note}</p>}
      {file.why ? <p>{file.why}</p>
        : !file.kind || !file.url ? (filesFailed
          ? <div role="alert" className="space-y-2"><p>What kind of file this is could not be read, so it is not shown.</p><Button type="button" variant="outline" className="min-h-11" onClick={onRetry}>Try again</Button></div>
          : <p role="status">Reading the original…</p>)
        : file.kind === "pdf" ? <PdfPage key={key} url={file.url} page={page} region={region} onPage={onPage} onPages={onPages} onMark={mark} onTake={onTake} onFail={fail} />
        : file.kind === "image" ? <Picture key={key} url={file.url} region={region} onMark={mark} onFail={fail} />
        : <p>{file.kind === "glb" ? "A model" : "This kind of file"} cannot be shown on this page.</p>}
      {file.url && file.kind !== "pdf" && <a href={file.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-primary">Open the file</a>}
      {failed && file.url && <Button type="button" variant="outline" className="block min-h-11" onClick={() => { setFailed(false); setTries((n) => n + 1); }}>Open it again</Button>}
    </section>
  );
}

/** The version in use beside an earlier one. The person compares: the app looks for no differences. */
export function CompareVersions({ source, earlier, files, filesFailed, onRetry, onStop }: {
  source: EvidenceSourceDetail; earlier: number; files: ProjectFile[] | undefined; filesFailed: boolean; onRetry: () => void; onStop: () => void;
}) {
  return (
    <section aria-label={`Versions ${earlier} and ${source.version} side by side`} data-testid="compare" className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 basis-60 text-sm">Compare them yourself: the app does not look for differences.</p>
        <Button type="button" variant="outline" className="min-h-11" onClick={onStop}>Stop comparing</Button>
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        {[earlier, source.version].map((version) => <Original key={version} title={version === source.version ? `Version ${version}, in use` : `Version ${version}`} file={fileOfVersion(source, version, files)}
          filesFailed={filesFailed} onRetry={onRetry} page={1} />)}
      </div>
    </section>
  );
}
