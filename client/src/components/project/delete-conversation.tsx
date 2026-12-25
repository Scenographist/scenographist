import { useId, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { ApiResponseError, apiRequest } from "@/lib/queryClient";
import type { ProjectChat } from "@shared/schema";

/** `begins`: the first words a person wrote in it, when they are loaded. */
export type OpenConversation = ProjectChat & { begins?: string };

/** Most conversations have the same title, so the time tells them apart. */
export const lastUsed = (chat: ProjectChat) => new Date(chat.updatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/**
 * The confirmation before a conversation is deleted. The server deletes it and
 * its messages at once and keeps no copy, so nothing is sent before Delete.
 */
export function DeleteConversation({ chat, onClose, onDeleted, returnFocus }: {
  /** null while closed. */
  chat: OpenConversation | null;
  onClose: () => void;
  onDeleted: (chat: ProjectChat) => void;
  returnFocus: () => void;
}) {
  const detail = useId();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // The title stays while the dialog closes.
  const [last, setLast] = useState(chat);
  if (chat && chat !== last) {
    setLast(chat);
    setFailed(null);
  }
  const remove = async () => {
    if (!chat || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await apiRequest("DELETE", `/api/chats/${encodeURIComponent(chat.id)}`);
    } catch (error) {
      // Not found: it was already deleted, for example in another tab.
      if (!(error instanceof ApiResponseError && error.status === 404)) {
        setFailed(error instanceof ApiResponseError && error.status === 401 ? "Your session has ended. Sign in again, then delete it." : "Try again.");
        return;
      }
    } finally {
      setBusy(false);
    }
    onDeleted(chat);
  };
  return (
    <AlertDialog open={chat !== null} onOpenChange={(open) => { if (!open && !busy) { setFailed(null); onClose(); } }}>
      <AlertDialogContent aria-describedby={detail} onCloseAutoFocus={(event) => { event.preventDefault(); returnFocus(); }}>
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle className="[overflow-wrap:anywhere]">Delete “{last?.title}”?</AlertDialogTitle>
          <AlertDialogDescription id={detail}>
            {last && <span className="mb-2 line-clamp-3 [overflow-wrap:anywhere]">Last used {lastUsed(last)}.{last.begins && ` It begins: “${last.begins.slice(0, 200)}”`}</span>}
            Its messages are deleted at once and cannot be restored. The project, its scenes and its files stay.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failed && <p role="alert" className="text-sm text-destructive">The conversation could not be deleted. It is still here. {failed}</p>}
        <AlertDialogFooter className="gap-2 sm:gap-0">
          <AlertDialogCancel className="min-h-11 sm:min-h-9" disabled={busy}>Keep it</AlertDialogCancel>
          <AlertDialogAction
            className={buttonVariants({ variant: "destructive", className: "min-h-11 sm:min-h-9" })}
            aria-disabled={busy || undefined}
            onClick={(event) => { event.preventDefault(); void remove(); }}
          >
            {busy ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
