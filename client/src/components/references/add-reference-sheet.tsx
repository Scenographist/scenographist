import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ProjectFile } from "@shared/files";
import { MAX_PROJECT_FILE_BYTES } from "@shared/files";
import type { EvidenceSource } from "@shared/project-evidence";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { PROJECT_FILE_PICKER_ACCEPT, ProjectFileUploadError, uploadProjectFile } from "@/lib/project-file-upload";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { readUnconfirmed, writeUnconfirmed } from "@/lib/unconfirmed-uploads";
import { cn } from "@/lib/utils";
import { fileNote } from "./file-note";
import { addSource, addVersion, loadSource, useRefreshReferences } from "./use-evidence";

type Step =
  | { at: "form" }
  | { at: "uploading"; loaded: number }
  | { at: "adding" }
  /** `unsure`: the bytes may or may not have arrived, so the chosen file must not be dropped without a word. */
  | { at: "failed"; message: string; unsure?: boolean }
  /** Nothing to repeat: the person stopped, or dropped several files. */
  | { at: "note"; message: string }
  | { at: "done"; lead: string; text: string; url: string | null };

const choice = "flex min-h-11 cursor-pointer items-start gap-3 rounded-md border bg-card px-3.5 py-3 text-sm";
function Choice({ name, checked, onPick, title, note }: { name: string; checked: boolean; onPick: () => void; title: string; note: ReactNode }) {
  return (
    <label className={cn(choice, checked && "border-primary")}>
      <input type="radio" name={name} checked={checked} onChange={onPick} className="mt-0.5 h-4 w-4 shrink-0 accent-primary" />
      <span className="min-w-0 break-words">{title}<span className="block text-xs text-muted-foreground">{note}</span></span>
    </label>
  );
}

/** Keep the name (never the bytes) for this tab, so after a reload Files can say what was not confirmed (D8). */
function rememberUpload(projectId: string, file: File, unconfirmed: boolean) {
  const others = readUnconfirmed().filter((u) => u.projectId !== projectId || u.name !== file.name || u.size !== file.size);
  writeUnconfirmed(unconfirmed ? [...others, { projectId, name: file.name, size: file.size }] : others);
}

/** Add one file as a reference, or as a newer version of one (#546). Two steps, and both are safe to repeat. */
export function AddReferenceSheet({ projectId, projectName, sources, files, earlier, filesFailed, onRetryFiles, initialFile, initialSource, onClose, onMissed, onAddedFocus }: {
  projectId: string;
  projectName: string;
  sources: EvidenceSource[];
  /** Files of the project that are not a reference now; undefined until they are read. */
  files: ProjectFile[] | undefined;
  /** Files of earlier versions, with the name of their reference. */
  earlier: Map<string, string> | undefined;
  filesFailed: boolean;
  onRetryFiles: () => void;
  /** Opened from a file the project already holds. */
  initialFile?: ProjectFile;
  /** Opened from a reference, to add a newer version of it. */
  initialSource?: string;
  onClose: () => void;
  /** The addition failed after the sheet was closed. `file` is there when it can be tried again. */
  onMissed: (missed: { message: string; file?: ProjectFile }) => void;
  /** Takes the focus after an addition: the button that opened the sheet goes when the lists change. */
  onAddedFocus: () => void;
}) {
  const [place, setPlace] = useState<"computer" | "project">(initialFile ? "project" : "computer");
  const [chosen, setChosen] = useState<File | null>(null);
  const [held, setHeld] = useState<ProjectFile | null>(initialFile ?? null);
  const [replaces, setReplaces] = useState<string | null>(initialSource ?? null);
  const [step, setStep] = useState<Step>({ at: "form" });
  const picker = useRef<HTMLInputElement>(null), state = useRef<HTMLDivElement>(null);
  const transfer = useRef<AbortController>();
  /** What the server confirmed for the chosen file, so a retry does not send it again. */
  const uploaded = useRef<{ file: File; record: ProjectFile }>();
  /** A version whose answer was lost is repeated from the same base, or it would count as another change. */
  const pendingVersion = useRef<{ sourceId: string; fileId: string; baseVersion: number }>();
  const closed = useRef(false);
  const refresh = useRefreshReferences(projectId);

  const busy = step.at === "uploading" || step.at === "adding";
  const file = place === "computer" ? chosen : held;
  const target = sources.find((source) => source.id === replaces);
  const ready = !!file && (replaces === null || !!target);

  // A file being added leaves the lists as soon as the server has it, but it is still the chosen one.
  const offered = files && held && !files.some((item) => item.id === held.id) ? [held, ...files] : files;

  useEffect(() => {
    closed.current = false;
    return () => { closed.current = true; transfer.current?.abort(); };
  }, []);
  // The pressed button changes or goes, so the news takes the focus.
  useEffect(() => { if (step.at !== "form") state.current?.focus(); }, [step.at]);
  const unsure = step.at === "uploading" || (step.at === "failed" && !!step.unsure);
  useEffect(() => {
    if (!unsure) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsure]);

  const pickTarget = (sourceId: string | null) => { setReplaces(sourceId); setStep({ at: "form" }); };
  const choose = (list: FileList | null) => {
    if (busy || !list?.length) return;
    setPlace("computer");
    if (list.length > 1) return setStep({ at: "note", message: "Add one file at a time. None of these was added." });
    setChosen(list[0]);
    setStep({ at: "form" });
  };

  const upload = async (picked: File): Promise<ProjectFile | null> => {
    if (uploaded.current?.file === picked) return uploaded.current.record;
    const controller = transfer.current = new AbortController();
    setStep({ at: "uploading", loaded: 0 });
    rememberUpload(projectId, picked, true);
    try {
      const { file: record } = await uploadProjectFile(projectId, picked, {
        signal: controller.signal, onProgress: (loaded) => setStep({ at: "uploading", loaded }),
      });
      uploaded.current = { file: picked, record };
      rememberUpload(projectId, picked, false);
      if (controller.signal.aborted) {
        // Stopped after the file was stored: it stays a project file and goes no further.
        setStep({ at: "note", message: `Stopped. ${record.name} is kept in the project’s files, but it was not added to Knowledge.` });
        void refresh();
        return null;
      }
      return record;
    } catch (error) {
      const mayBeThere = error instanceof ProjectFileUploadError && error.mayHaveCommitted;
      if (!mayBeThere) rememberUpload(projectId, picked, false);
      else void refresh();
      setStep({ at: "failed", message: error instanceof Error ? error.message : "The upload failed. Try again.", unsure: mayBeThere });
      return null;
    }
  };

  const add = async () => {
    if (busy || !file || !ready) return;
    const record = file instanceof File ? await upload(file) : file;
    if (!record) return;
    setStep({ at: "adding" });
    const otherName = file.name === record.name ? "" : ` This project already had the same file under the name ${record.name}.`;
    try {
      if (target) {
        const last = pendingVersion.current, again = last?.sourceId === target.id && last.fileId === record.id ? last : undefined;
        // Adding a deleted file again brings it back by itself, and the server refuses it as a new version.
        if (target.fileId === record.id && !again) {
          const now = await loadSource(projectId, target.id);
          if (now.fileId === record.id) {
            setStep({
              at: "done", lead: `This is the file ${now.name} already has, so it is still version ${now.version}.`, url: now.url,
              text: `${now.url ? "It can be opened." : "It cannot be opened."}${otherName}`,
            });
            return void refresh();
          }
        }
        const { baseVersion } = pendingVersion.current = again ?? { sourceId: target.id, fileId: record.id, baseVersion: target.version };
        const saved = await addVersion(projectId, target.id, baseVersion, record.id);
        setStep({
          at: "done", lead: `${record.name} is now version ${saved.version} of ${saved.name}.`, url: saved.url,
          text: `Version ${saved.version - 1} stays in the history.${saved.needsReview ? " What was read in it needs another check." : ""}${otherName}`,
        });
      } else {
        const { source, added } = await addSource(projectId, record.id);
        setStep({
          at: "done", lead: `${source.name} is a reference in ${projectName}.`, url: source.url,
          text: `${added ? "Nothing reads it for you: open it and check it yourself." : "It was there already, so it was not added twice."}${otherName}`,
        });
      }
      pendingVersion.current = undefined;
    } catch (error) {
      const status = errorStatus(error);
      const lost = status === undefined || status >= 500;
      if (!lost) pendingVersion.current = undefined;
      const message = lost ? "The answer did not arrive. Try again: nothing is added twice."
        : status === 409 && target ? "This reference changed in another tab. Check its version, then try again."
        : serverReason((error as Error).message);
      // Not found: the file may have been deleted meanwhile, so it is sent again and nothing is said about it.
      if (status === 404) uploaded.current = undefined;
      const news = status === 404 ? message : `${message} ${record.name} is kept in the project’s files.`;
      setStep({ at: "failed", message: news });
      if (closed.current) onMissed({ message: `${record.name}: ${news}`, file: status === 404 ? undefined : record });
    }
    // Also after a refusal or a lost answer: the lists then say what the server holds.
    void refresh();
  };

  const stop = () => transfer.current?.abort();
  return (
    <Dialog open onOpenChange={(open) => { if (!open) step.at === "uploading" ? stop() : onClose(); }}>
      <DialogContent
        className="flex max-h-[100dvh] max-w-[760px] flex-col gap-4 overflow-y-auto p-4 sm:max-h-[calc(100dvh-2rem)] sm:p-8"
        data-testid="add-reference"
        onCloseAutoFocus={(event) => { if (step.at === "done" || step.at === "adding") { event.preventDefault(); onAddedFocus(); } }}
        // A click beside the sheet would drop the file somebody just chose.
        onInteractOutside={(event) => { if (file && step.at !== "done") event.preventDefault(); }}
        // Anywhere in the sheet: a file dropped beside a small target would replace the page.
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => { event.preventDefault(); if (step.at !== "done") choose(event.dataTransfer.files); }}
      >
        <DialogHeader className="space-y-2 pr-8 text-left">
          <DialogTitle className="break-words font-serif text-3xl font-normal sm:text-4xl">Add to {projectName}</DialogTitle>
          <DialogDescription>A plan, a photo or a model this project refers to. It is kept for you to open: nothing reads the file on its own.</DialogDescription>
        </DialogHeader>

        {step.at !== "done" && <fieldset disabled={busy} className="min-w-0 space-y-4 disabled:opacity-60">
          <legend className="sr-only">What to add</legend>
          <div role="group" aria-label="Where the file is" className="inline-flex max-w-full flex-wrap overflow-hidden rounded-md border">
            {([["computer", "From this device"], ["project", "Already in this project"]] as const).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={place === id} onClick={() => { setPlace(id); setStep({ at: "form" }); }}
                className={cn("min-h-11 px-4 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring", place === id ? "bg-primary/10 shadow-[inset_0_-2px_0_hsl(var(--primary))]" : "text-muted-foreground")}>{label}</button>
            ))}
          </div>

          {place === "computer" ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-dashed bg-card px-4 py-3.5">
              <p className="min-w-0 flex-[1_1_16rem] break-words text-sm">
                {chosen ? chosen.name : "Drop a file here, or choose one"}
                <span className="block text-xs text-muted-foreground">
                  {chosen ? fileNote(chosen) : `PDF, picture or 3D file, up to ${MAX_PROJECT_FILE_BYTES / 1024 / 1024} MB`}
                </span>
              </p>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => picker.current?.click()}>{chosen ? "Choose another" : "Choose a file"}</Button>
              <input ref={picker} type="file" accept={PROJECT_FILE_PICKER_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true" data-testid="input-reference-file"
                onChange={(event) => { choose(event.target.files); event.target.value = ""; }} />
            </div>
          ) : filesFailed ? (
            <div role="alert" className="space-y-2 text-sm">
              <p>The project’s files could not be loaded.</p>
              <Button type="button" variant="outline" className="min-h-11" onClick={onRetryFiles}>Try again</Button>
            </div>
          ) : !offered ? <p role="status" className="text-sm text-muted-foreground">Reading the project’s files…</p>
          : offered.length === 0 ? <p className="text-sm text-muted-foreground">No other files in this project. Choose one from this device.</p>
          : (
            <div role="radiogroup" aria-label="Which file" className="grid max-h-64 gap-2.5 overflow-y-auto sm:grid-cols-2">
              {offered.map((item) => <Choice key={item.id} name="reference-file" checked={held?.id === item.id} title={item.name}
                note={earlier?.has(item.id) ? `${fileNote(item)} · An earlier version of ${earlier.get(item.id)}` : fileNote(item)}
                onPick={() => { setHeld(item); setStep({ at: "form" }); }} />)}
            </div>
          )}

          {sources.length > 0 && <div role="radiogroup" aria-label="Add it as" className="space-y-2">
            <p aria-hidden className="text-xs text-muted-foreground">Add it as</p>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <Choice name="reference-as" checked={replaces === null} title="A new reference" note="It is listed under the file’s own name" onPick={() => pickTarget(null)} />
              <Choice name="reference-as" checked={replaces !== null} title="A new version of one" note="The version before it stays in the history" onPick={() => pickTarget("")} />
            </div>
            {replaces !== null && <label className="block space-y-1.5 text-xs text-muted-foreground">Which reference
              <select className="block min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground" value={replaces} onChange={(event) => pickTarget(event.target.value)}>
                <option value="" disabled>Choose a reference</option>
                {sources.map((source) => <option key={source.id} value={source.id}>{source.name} · version {source.version} now</option>)}
              </select>
            </label>}
          </div>}
          <p className="text-xs text-muted-foreground">Only you can see it. It is kept with the project’s files, and no answer uses it yet.</p>
        </fieldset>}

        <div ref={state} role="status" tabIndex={-1} data-testid="add-reference-state" className="focus:outline-none">
          {step.at !== "form" && <div className={cn("space-y-3 rounded-md border px-4 py-3.5 text-sm", step.at === "failed" || step.at === "note" ? "border-status-draft" : "border-primary")}>
            {step.at === "uploading" ? <>
              <p className="break-words">Adding {file?.name}. Keep this page open until it is done.</p>
              <Progress className="h-1.5" aria-label={`Uploading ${file?.name}`} value={file?.size ? Math.round((step.loaded / file.size) * 100) : 0} />
            </> : step.at === "adding" ? <p>Adding it to Knowledge…</p>
            : step.at === "failed" || step.at === "note" ? <p className="break-words">{step.message}</p>
            : <p className="break-words">{step.lead} <span className="text-muted-foreground">{step.text}</span></p>}
          </div>}
        </div>

        <div className="mt-auto flex flex-wrap items-center justify-end gap-2.5 border-t pt-4">
          {step.at === "uploading" ? <Button type="button" variant="outline" className="min-h-11" onClick={stop}>Stop</Button>
          : step.at === "done" ? <>
            {step.url && <Button asChild variant="outline" className="min-h-11"><a href={step.url} target="_blank" rel="noopener noreferrer">Open file</a></Button>}
            <Button type="button" className="min-h-11" onClick={onClose}>Done</Button>
          </> : <>
            <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>{step.at === "adding" ? "Close" : "Cancel"}</Button>
            <Button type="button" className="min-h-11" disabled={!ready || step.at === "adding"} onClick={() => void add()}>
              {!file ? "Choose a file first" : !ready ? "Choose a reference first" : step.at === "failed" ? "Try again" : "Add"}
            </Button>
          </>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
