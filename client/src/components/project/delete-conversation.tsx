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

/**
 * The confirmation before a conversation is deleted. The server deletes it and
 * its messages at once and keeps no copy, so nothing is sent before Delete.
 */
export function DeleteConversation({ chat, onClose, onDeleted, returnFocus }: {
  /** null while closed. */
  chat: ProjectChat | null;
  onClose: () => void;
  onDeleted: (chat: ProjectChat) => void;
  returnFocus: () => void;
}) {
  const detail = useId();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // The title stays while the dialog closes.
  const [last, setLast] = useState(chat);
  if (chat && chat !== last) {
    setLast(chat);
    setFailed(false);
  }
  const remove = async () => {
    if (!chat || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await apiRequest("DELETE", `/api/chats/${encodeURIComponent(chat.id)}`);
    } catch (error) {
      // Not found: it was already deleted, for example in another tab.
      if (!(error instanceof ApiResponseError && error.status === 404)) {
        setFailed(true);
        return;
      }
    } finally {
      setBusy(false);
    }
    onDeleted(chat);
  };
  return (
    <AlertDialog open={chat !== null} onOpenChange={(open) => { if (!open && !busy) { setFailed(false); onClose(); } }}>
      <AlertDialogContent aria-describedby={detail} onCloseAutoFocus={(event) => { event.preventDefault(); returnFocus(); }}>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">Delete “{last?.title}”?</AlertDialogTitle>
          <AlertDialogDescription id={detail}>
            Its messages are deleted at once and cannot be restored. The project, its scenes and its files stay.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failed && <p role="alert" className="text-sm text-destructive">The conversation could not be deleted. It is still here. Try again.</p>}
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
