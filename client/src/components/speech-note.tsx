import { useEffect, useRef, useState } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAuth } from "@/hooks/use-auth";

/** The account that agreed to the note since this page loaded. Another account on the same page is told too. */
let readBy: string | null | undefined;

/**
 * Says where speech goes before the first recording in a visit, in New scene and in the
 * project chat. `ask` calls `listen` at once when the account has agreed, else after Start listening.
 */
export function useSpeechNote(listen: () => void) {
  const { user } = useAuth();
  const reader = user?.id ?? null;
  const [open, setOpen] = useState(false);
  const start = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return {
    ask: () => (readBy === reader ? listen() : setOpen(true)),
    close: () => setOpen(false),
    note: (
      <AlertDialog open={open} onOpenChange={setOpen}>
        {/* Listening starts once the note has closed: until then the page under it is hidden from
            screen readers, and a status or refusal written there would not be read out. */}
        <AlertDialogContent
          onOpenAutoFocus={(event) => { event.preventDefault(); start.current?.focus(); }}
          onCloseAutoFocus={() => { if (readBy === reader && mounted.current) listen(); }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Where your speech goes</AlertDialogTitle>
            <AlertDialogDescription>Your browser turns speech into text and may send what you say to the company that makes the browser. Scenographist keeps only the words.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Cancel</AlertDialogCancel>
            {/* Enter still held from the press that opened the note repeats here; it must not agree unread. */}
            <AlertDialogAction ref={start} className="min-h-11" onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }}
              onClick={() => { readBy = reader; }}>Start listening</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ),
  };
}
