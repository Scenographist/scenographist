import { useRef, useState } from "react";
import type { FileReference } from "@shared/files";
import type { EvidenceSourceDetail } from "@shared/project-evidence";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { USE_NAMES } from "@/pages/files";
import { deleteFile, failureOf, loadFileUses, removeSource } from "./use-evidence";

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** Two deletions that are easy to mix up, so each has its own button and says first what goes and what stays. */
export function RemoveSource({ account, projectId, source, typing, onRemoved, onFileDeleted }: {
  account?: string; projectId: string; source: EvidenceSourceDetail;
  /** Something about it is still being written. */
  typing: boolean;
  onRemoved: () => void;
  onFileDeleted: (fileId: string) => void;
}) {
  const [asked, setAsked] = useState<"source" | "file">("source"), [shown, setShown] = useState(false);
  const [uses, setUses] = useState<FileReference[] | "reading" | "failed" | "gone">("reading");
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState("");
  // Only the file whose uses are shown is deleted, also when a newer version comes in while the dialog is open.
  const [target, setTarget] = useState({ fileId: source.fileId, version: source.version }), reading = useRef("");
  const read = (fileId: string) => {
    const got = (now: typeof uses) => { if (reading.current === fileId) setUses(now); };
    reading.current = fileId;
    setUses("reading");
    void loadFileUses(projectId, fileId).then(got, (error) => got(failureOf(error).kind === "gone" ? "gone" : "failed"));
  };
  const open = (what: "source" | "file") => {
    setFailed("");
    setAsked(what);
    setShown(true);
    if (what === "source") return;
    setTarget({ fileId: source.fileId, version: source.version });
    read(source.fileId);
  };
  const replaced = asked === "file" && !busy && source.version !== target.version;
  const go = async () => {
    if (busy) return;
    setBusy(true);
    setFailed("");
    try {
      await (asked === "source" ? removeSource(account, projectId, source.id) : deleteFile(account, projectId, target.fileId));
    } catch (error) {
      const failure = failureOf(error);
      // Not found: it is gone already, also when an earlier answer was lost.
      if (failure.kind !== "gone") {
        setBusy(false);
        return setFailed(failure.kind === "lost" ? "The answer did not arrive. Try again: it is safe to repeat." : failure.message);
      }
    }
    setBusy(false);
    setShown(false);
    if (asked === "source") onRemoved(); else onFileDeleted(target.fileId);
  };
  const others = Array.isArray(uses) ? uses.filter((use) => !(use.kind === "source" && use.id === source.id)) : [];
  const same = source.versions.filter((one) => one.fileId === target.fileId && one.version !== target.version).map((one) => one.version).reverse();
  const versions = counted(source.versions.length, "version"), items = source.items.length >= 200 ? "all its statements" : counted(source.items.length, "statement");
  return (
    <section aria-label="Delete" className="space-y-4 border-t pt-5 text-sm">
      <div className="space-y-2">
        <p>Remove it from Knowledge. Its files stay in the project.</p>
        <Button type="button" variant="outline" className="min-h-11" onClick={() => open("source")}>Remove the reference…</Button>
      </div>
      {source.state !== "missing" && <div className="space-y-2">
        <p>Delete the file of version {source.version}. The reference stays, without a file to open.</p>
        <Button type="button" variant="outline" className="min-h-11" onClick={() => open("file")}>Delete the file…</Button>
      </div>}
      <AlertDialog open={shown} onOpenChange={(next) => { if (!next && !busy) setShown(false); }}>
        <AlertDialogContent data-testid="remove-dialog" className="max-h-[92dvh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">{asked === "file" ? "Delete the file?" : `Remove ${source.name} from Knowledge?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {asked === "file"
                ? `The file of ${source.name}, version ${target.version}, is deleted from the project. This cannot be undone. The reference, its statements and its decisions stay, but no statement counts until the same file or a newer version is added. ${same.length ? `${same.length === 1 ? "Version" : "Versions"} ${same.join(" and ")} ${same.length === 1 ? "uses the same file and loses" : "use the same file and lose"} it too. ` : ""}Files of other versions stay.`
                : `${versions} in its history, ${items} and ${counted(source.approvals.length, "recorded decision")} go with it. This cannot be undone. The files stay in the project, under Files.`}
              {asked === "source" && typing ? " What you are typing here goes too." : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {asked === "file" && (replaced ? <div role="alert" className="space-y-2 text-sm"><p>Version {source.version} took its place while this was open. See what uses that one before you delete it.</p><Button type="button" variant="outline" className="min-h-11" onClick={() => open("file")}>Look at version {source.version}</Button></div>
            : uses === "reading" ? <p role="status" className="text-sm">Looking for what else uses the file…</p>
            : uses === "failed" ? <div role="alert" className="space-y-2 text-sm"><p>What else uses the file could not be read, so it cannot be deleted from here yet.</p><Button type="button" variant="outline" className="min-h-11" onClick={() => read(target.fileId)}>Look again</Button></div>
            : uses === "gone" ? <p className="text-sm">The file is not there any more.</p>
            : others.length ? <div className="text-sm"><p>These also use the file and will be left without it:</p>
              <ul className="mt-1 max-h-48 list-disc overflow-y-auto pl-5">{others.map((use) => <li key={`${use.kind}:${use.id}`} className="break-words">{USE_NAMES[use.kind]}{use.name ? `: ${use.name}` : ""}{use.deleted ? " (recently deleted)" : ""}</li>)}</ul></div>
            : <p className="text-sm">Nothing else in this project uses it.</p>)}
          {failed && <p role="alert" className="text-sm">{failed}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11" disabled={busy}>{asked === "file" ? "Keep the file" : "Keep the reference"}</AlertDialogCancel>
            {(asked === "source" || (!replaced && (Array.isArray(uses) || uses === "gone"))) && <AlertDialogAction className="min-h-11" aria-disabled={busy}
              onClick={(event) => { event.preventDefault(); void go(); }}>{busy ? "Working…" : asked === "file" ? "Delete the file" : "Remove the reference"}</AlertDialogAction>}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
