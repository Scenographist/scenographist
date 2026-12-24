/**
 * Rename and Delete for a scene or a project (#353, #514). One pair of dialogs
 * serves every place that offers them; they open with an event, as New scene does.
 */
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useLocation } from "wouter";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { toast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { forgetScene } from "@/lib/workspaces";
import { DELETED_DAYS } from "@shared/schema";

export interface ListedItem {
  kind: "project" | "scene";
  id: string;
  title: string;
  /** A project's scenes, when known. */
  scenes?: number;
}
const EVENT = "scenographist:item-dialog";
type Request = { item: ListedItem; what: "rename" | "delete" };
/**
 * Waits until the menu it was chosen from has gone and given focus back to its
 * button. Opened earlier, the dialog would lose focus to that button.
 */
const open = (detail: Request) => {
  if (document.querySelector('[role="menu"]')) setTimeout(() => open(detail), 16);
  else setTimeout(() => window.dispatchEvent(new CustomEvent<Request>(EVENT, { detail })), 16);
};
export const openRename = (item: ListedItem) => open({ item, what: "rename" });
export const openDelete = (item: ListedItem) => open({ item, what: "delete" });

export const DELETED_KEY = ["/api/deleted"];
const LISTS = /^\/api\/(projects|dashboard|usage|deleted|generate\/jobs|tasks|live-links)/;
/** Every list that can name a scene or project is read again when it is next shown. */
export const refreshLists = (client: QueryClient) =>
  client.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && LISTS.test(q.queryKey[0]) });

export const itemPath = (item: Pick<ListedItem, "kind" | "id">) => `/api/${item.kind}s/${encodeURIComponent(item.id)}`;
const reason = (error: unknown) =>
  errorStatus(error) === 401 ? "Your session has ended. Sign in again, then retry." : serverReason((error as Error).message);

export function ItemDialogs() {
  const [request, setRequest] = useState<Request | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const show = (event: Event) => {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setRequest((event as CustomEvent<Request>).detail);
    };
    window.addEventListener(EVENT, show);
    return () => window.removeEventListener(EVENT, show);
  }, []);
  const close = () => setRequest(null);
  // The control that opened it may have gone with its item; the page then takes focus.
  const returnFocus = (event: Event) => {
    event.preventDefault();
    const back = opener.current?.isConnected && opener.current !== document.body ? opener.current : document.querySelector<HTMLElement>("main h1, main");
    if (back && back !== opener.current && !back.hasAttribute("tabindex")) back.tabIndex = -1;
    back?.focus();
  };
  if (!request) return null;
  const props = { key: `${request.item.kind}:${request.item.id}`, item: request.item, onClose: close, returnFocus };
  return request.what === "rename" ? <Rename {...props} /> : <Delete {...props} />;
}

interface Props {
  item: ListedItem;
  onClose: () => void;
  returnFocus: (event: Event) => void;
}

function Rename({ item, onClose, returnFocus }: Props) {
  const client = useQueryClient();
  const id = useId();
  const [title, setTitle] = useState(item.title);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const sending = useRef(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const name = title.trim();
    if (sending.current) return;
    if (!name) return setFailed(`A ${item.kind} needs a name.`);
    if (name === item.title) return onClose();
    sending.current = true;
    setBusy(true);
    setFailed("");
    try {
      await apiRequest("PATCH", itemPath(item), { title: name });
      if (item.kind === "scene") void client.invalidateQueries({ queryKey: ["/api/scenes", item.id] });
      void refreshLists(client);
      onClose();
    } catch (error) {
      setFailed(`The name was not changed. ${reason(error)}`);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent onCloseAutoFocus={returnFocus}>
        <form onSubmit={save} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Rename {item.kind}</DialogTitle>
            <DialogDescription>
              {item.kind === "scene" ? "Takes and packages already made keep the name they were made with." : "Its scenes keep their own names."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <label htmlFor={id} className="text-sm">Name</label>
            <Input id={id} autoFocus onFocus={(e) => e.target.select()} value={title} maxLength={200} autoComplete="off" className="h-11 sm:h-9"
              aria-invalid={!!failed || undefined} aria-describedby={failed ? `${id}-error` : undefined} onChange={(e) => setTitle(e.target.value)} />
          </div>
          {failed && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{failed}</p>}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" className="min-h-11 sm:min-h-9" aria-disabled={busy || undefined}>{busy ? "Saving…" : "Save name"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Delete({ item, onClose, returnFocus }: Props) {
  const client = useQueryClient();
  const { user } = useAuth();
  const [path, navigate] = useLocation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const sending = useRef(false);
  const remove = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed("");
    try {
      await apiRequest("DELETE", itemPath(item));
    } catch (error) {
      // Not found: it was already deleted, for example in another tab.
      if (errorStatus(error) !== 404) {
        setFailed(`The ${item.kind} could not be deleted and is still here. ${reason(error)}`);
        sending.current = false;
        setBusy(false);
        return;
      }
    }
    if (item.kind === "scene" && user) forgetScene(user.id, item.id);
    // Leave the page of what is gone before its data is dropped, so it never shows "not found".
    if (item.kind === "scene" && path === `/studio/${item.id}`) navigate("/dashboard");
    if (item.kind === "project" && path.startsWith(`/projects/${item.id}`)) navigate("/projects");
    onClose();
    if (item.kind === "scene") client.removeQueries({ queryKey: ["/api/scenes", item.id] });
    void refreshLists(client);
    toast({
      title: `${item.kind === "scene" ? "Scene" : "Project"} deleted`,
      description: <>“{item.title}” can be restored for {DELETED_DAYS} days from <Link href="/recently-deleted" className="underline underline-offset-4">Recently deleted</Link>.</>,
    });
  };
  const scenes = item.scenes === undefined ? "its scenes" : item.scenes === 0 ? "" : item.scenes === 1 ? "its scene" : `its ${item.scenes} scenes`;
  return (
    <AlertDialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <AlertDialogContent onCloseAutoFocus={returnFocus}>
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle className="[overflow-wrap:anywhere]">Delete “{item.title}”?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p>
                {item.kind === "project"
                  ? `The project goes to Recently deleted with ${[scenes, "its files and its conversations"].filter(Boolean).join(", ")}.`
                  : "The scene goes to Recently deleted with its takes, packages and comments."}{" "}
                You can restore it for {DELETED_DAYS} days. After that it is deleted for good.
              </p>
              <p>Until it is restored, its review links and connected apps stop working. Anything still being made for it is stopped and does not start again.</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failed && <p role="alert" className="text-sm text-destructive">{failed}</p>}
        <AlertDialogFooter className="gap-2 sm:gap-0">
          <AlertDialogCancel className="min-h-11 sm:min-h-9" disabled={busy}>Keep it</AlertDialogCancel>
          <AlertDialogAction className={buttonVariants({ variant: "destructive", className: "min-h-11 sm:min-h-9" })} aria-disabled={busy || undefined}
            onClick={(event) => { event.preventDefault(); void remove(); }}>
            {busy ? "Deleting…" : `Delete ${item.kind}`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
