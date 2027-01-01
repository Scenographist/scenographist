import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { readKeptBrief } from "@/lib/kept-brief";
import { THREE_ROOM_BRIEF } from "@shared/deterministic-breakdown";
import { SAMPLE_BRIEF, type useBriefSpeech } from "./brief-field";
import type { SceneForm } from "./new-scene-sheet";

/** Every way the form can go away with something in it. */
const GO_ON = { blank: "Start blank anyway", sample: "Open the sample anyway", open: "Open the scene anyway", close: "Close anyway", again: "Start over anyway" } as const;
/** True when something would be lost and the person is asked first: `go` then runs only on their yes. */
export type AskFirst = (way: keyof typeof GO_ON, go: () => void) => boolean;

/** Words heard and not added, a typed brief and pictures that would be nowhere once the form is gone. */
export function useLeaveQuestion(askFirst: MutableRefObject<AskFirst>, { form, speech, drawn, uploading, held, heldPictures }: {
  form: SceneForm;
  speech: ReturnType<typeof useBriefSpeech>;
  /** The sketch board asks for itself, except when the page goes. */
  drawn: MutableRefObject<boolean>;
  uploading: boolean;
  /** Briefs and pictures that are also somewhere else: where the form was opened from, a parts list, a request. */
  held: (string | undefined)[];
  heldPictures: string[];
}) {
  const { user, brief, references, keepWords } = form, { heard, dictation } = speech;
  const { toast } = useToast();
  const [asked, setAsked] = useState<{ way: keyof typeof GO_ON; go: () => void; lost: string[]; open: boolean } | null>(null);
  const typed = !!brief.trim() && ![SAMPLE_BRIEF, THREE_ROOM_BRIEF, ...held].some((one) => one?.trim() === brief.trim());
  const pictures = () => {
    const kept = readKeptBrief(user?.id)?.references ?? [];
    return references.filter((key) => !heldPictures.includes(key) && !kept.some((one) => one.key === key)).length;
  };
  useLayoutEffect(() => {
    askFirst.current = (way, go) => {
      // Start blank and a parts list take the words along; the sample has kept them already, or refused.
      const leaves = typed && (way === "close" || way === "again"), refused = leaves ? keepWords() : "";
      const count = pictures();
      const lost = [
        heard?.trim() && `What was heard and is not in the brief: “${heard.trim()}”`,
        refused && `The brief you typed. ${refused}.`,
        count && `${count === 1 ? "The picture" : `${count} pictures`} you added. No scene and no draft on this device holds ${count === 1 ? "it" : "them"}.`,
        uploading && "What is still uploading.",
      ].filter((one): one is string => !!one);
      if (leaves && !refused) toast({ title: "Your brief is kept as a draft on this device", description: "Find it in Studio, where you describe a new scene." });
      if (!lost.length) return false;
      dictation.stop();
      setAsked({ way, go, lost, open: true });
      return true;
    };
  });
  useLayoutEffect(() => () => { askFirst.current = () => false; }, [askFirst]);
  // A reload or another address: the browser asks, in its own words.
  const atRisk = useRef<() => boolean>(() => false);
  atRisk.current = () => drawn.current || !!heard?.trim() || uploading || pictures() > 0 || (typed && readKeptBrief(user?.id)?.brief !== brief);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!atRisk.current()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  return (
    <AlertDialog open={!!asked?.open} onOpenChange={(open) => setAsked((was) => was && { ...was, open })}>
      <AlertDialogContent className="max-h-dvh overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>This would be lost</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <ul className="space-y-2 text-left">{asked?.lost.map((one) => <li key={one} className="line-clamp-4 break-words">{one}</li>)}</ul>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-11">Stay here</AlertDialogCancel>
          <AlertDialogAction className="min-h-11" onClick={() => asked?.go()}>{asked && GO_ON[asked.way]}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
