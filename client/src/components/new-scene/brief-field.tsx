import { useEffect, useLayoutEffect, useRef, useState, type SyntheticEvent } from "react";
import { AudioLines, Paperclip, PenTool, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useSpeechNote } from "@/components/speech-note";
import { useDictation } from "@/hooks/use-dictation";
import { MIN_BRIEF_WORDS, countWords } from "./brief-check";
import { VoiceBox } from "./voice-box";
import type { SceneForm } from "./new-scene-sheet";
/** A sample brief for "Use sample text": illustrative text only, not a saved scene. */
export const SAMPLE_BRIEF =
  "INT. ORBITAL OPERA HOUSE, NIGHT. A circular stage about 14 m across sits under a floating ring truss. Three stepped platforms rise upstage for a chorus of twelve, with a single spiral stair to the top step and two follow-spot towers at the edges.";
/** What is said goes after what is written: on the same line, unless the text ends one. */
export const spokenAfter = (written: string, said: string) =>
  !said ? written : !written || /\s$/.test(written) ? written + said : `${written} ${said}`;
/** Words put after the sentence the cursor is in, or at the cursor where it stands between two. `caret`: where they end. */
export function placeAfterSentence(written: string, words: string, caret = written.length) {
  const before = written.slice(0, caret), rest = written.slice(caret);
  const between = !before.trim() || /\n\s*$|[.!?]["'”’)]*\s+$/.test(before) || (/[.!?]["'”’)]*$/.test(before) && /^(\s|$)/.test(rest));
  const end = /[.!?]["'”’)]*(?=\s|$)|(?=\n)|$/.exec(rest)!;
  const at = between ? caret : caret + end.index + end[0].length;
  const head = spokenAfter(written.slice(0, at), words.trim()), tail = written.slice(at);
  return { text: head + (tail && !/^\s/.test(tail) ? " " : "") + tail, caret: head.length };
}
/** Speaking a brief. What is heard waits beside the brief until it is added. `shown`: the Stop button can be pressed; a recording ends whenever it cannot. */
export function useBriefSpeech({ brief, setBrief }: SceneForm, shown: boolean) {
  // Speaking on adds to what was heard before; a refusal leaves the brief to type in.
  const spokenOnto = useRef("");
  const briefField = useRef<HTMLTextAreaElement>(null), heardField = useRef<HTMLTextAreaElement>(null);
  /** Null while nothing waits. Empty is a field the person has cleared to type in. */
  const [heard, setHeard] = useState<string | null>(null);
  /** What became of the words last. */
  const [outcome, setOutcome] = useState("");
  /** Where the cursor was in the brief, also while the brief is not on screen; null for its end. */
  const caret = useRef<number | null>(null);
  const dictation = useDictation(
    (said) => setHeard(spokenAfter(spokenOnto.current, said) || null),
    () => briefField.current?.focus(),
  );
  const speechNote = useSpeechNote(() => {
    // The brief can leave the screen while the note closes.
    if (!shown) return;
    spokenOnto.current = heard ?? "";
    dictation.toggle();
  });
  const speak = () => {
    setOutcome("");
    if (dictation.recording) {
      dictation.toggle();
      if (heard) heardField.current?.focus({ preventScroll: true });
      return;
    }
    // Without speech in this browser the note would be untrue: the refusal shows at once.
    if (!("SpeechRecognition" in window || "webkitSpeechRecognition" in window)) return dictation.toggle();
    speechNote.ask();
  };
  // Escape ends the recording first, and only then the sheet. The window hears it before the sheet does.
  const speakNow = useRef(speak);
  speakNow.current = speak;
  useEffect(() => {
    if (!dictation.recording) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      speakNow.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dictation.recording]);
  const speechStatus = dictation.recording ? "Listening… Stop or typing ends it."
    : outcome || (dictation.problem ?? (heard !== null ? "Stopped. What was heard is not in the brief yet."
    : dictation.stopped ? "Stopped. Nothing was heard." : ""));
  // A change made by hand ends the recording first, so what is heard next cannot take its place.
  const writeBrief = (text: string) => { dictation.stop(); setBrief(text); };
  const writeHeard = (text: string) => { dictation.stop(); setHeard(text); };
  const placed = useRef(false);
  /** Words the person asked to put in the brief: heard, or written on the sketch board. */
  const addWords = (words: string, told = "Added to the brief.") => {
    const next = placeAfterSentence(brief, words, caret.current ?? undefined);
    caret.current = next.caret;
    placed.current = true;
    writeBrief(next.text);
    setOutcome(told);
  };
  useLayoutEffect(() => {
    if (!placed.current) return;
    placed.current = false;
    briefField.current?.setSelectionRange(caret.current, caret.current);
  }, [brief]);
  const addHeard = () => {
    if (!heard?.trim()) return;
    addWords(heard);
    setHeard(null);
    briefField.current?.focus();
  };
  const discardHeard = () => {
    setHeard(null);
    setOutcome("Discarded. The brief is as it was.");
    briefField.current?.focus();
  };
  useEffect(() => { if (!shown) { dictation.stop(); speechNote.close(); } }, [shown]);
  return { briefField, heardField, caret, dictation, speechNote, speak, speechStatus, writeBrief, heard, writeHeard, addHeard, discardHeard, addWords };
}
/** The brief itself: Attach, Voice and Draw beside it, and its length. */
export function BriefField({ form: { brief, clearBrief }, speech, helpId: briefHelpId, picturesDisabled, onAttach, onSketch, onReview }: {
  form: SceneForm;
  speech: ReturnType<typeof useBriefSpeech>;
  helpId: string;
  /** While one uploads, and with six of them. */
  picturesDisabled: boolean;
  onAttach: () => void;
  onSketch: () => void;
  /** Ctrl/Cmd+Enter: on to the next step. It sends and makes nothing. */
  onReview: () => void;
}) {
  const { briefField, caret, dictation, speak, writeBrief } = speech;
  // The cursor is where it was left, or after the words already there: what is heard goes to it.
  useEffect(() => {
    const field = briefField.current!, at = caret.current ?? field.value.length;
    field.setSelectionRange(at, at);
  }, []);
  const markCaret = (e: SyntheticEvent<HTMLTextAreaElement>) => { caret.current = e.currentTarget.selectionEnd; };
  return (
    <>
      <div className="flex items-end justify-between gap-2">
        <label htmlFor={`${briefHelpId}-brief`}>Brief</label>
        <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={!brief} onClick={() => { dictation.stop(); clearBrief(); }}>
          Clear
        </Button>
      </div>
      <div className="rounded-md border bg-background">
        {/* Narrow enough at the sides to stay on one line at 320 px. */}
        <div className="flex flex-wrap gap-2 px-1 py-2 sm:px-2" data-testid="brief-tools">
          <Button type="button" variant="outline" size="sm" className="min-h-11 gap-1.5 sm:min-h-8" disabled={picturesDisabled} onClick={onAttach}>
            <Paperclip className="h-3.5 w-3.5" aria-hidden />Attach
          </Button>
          {/* Speaking and sketching were pages of their own (Voice, Draw). The name is the
              next action, Voice or Stop, so the button carries no pressed state beside it. */}
          <Button type="button" variant={dictation.recording ? "secondary" : "outline"} size="sm" className="min-h-11 gap-1.5 sm:min-h-8"
            aria-describedby={`${briefHelpId}-speech`} data-testid="button-brief-speak" onClick={speak}>
            {dictation.recording ? <Square className="h-3.5 w-3.5" aria-hidden /> : <AudioLines className="h-3.5 w-3.5" aria-hidden />}
            {dictation.recording ? "Stop" : "Voice"}
          </Button>
          <Button type="button" variant="outline" size="sm" className="min-h-11 gap-1.5 sm:min-h-8" disabled={picturesDisabled}
            aria-haspopup="dialog" data-testid="button-brief-sketch" onClick={onSketch}>
            <PenTool className="h-3.5 w-3.5" aria-hidden />Draw
          </Button>
        </div>
        <VoiceBox speech={speech} statusId={`${briefHelpId}-speech`} />
        <Textarea
          id={`${briefHelpId}-brief`}
          ref={briefField}
          data-brief
          className="min-h-28 border-0"
          value={brief}
          onChange={(e) => { markCaret(e); writeBrief(e.target.value); }}
          onSelect={markCaret}
          onBlur={markCaret}
          // In the field, as on the Scenes page: the registry's mod+enter is the last step's.
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return;
            e.preventDefault();
            onReview();
          }}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          // A field that is partly in view is not scrolled on focus or while typing, so its last
          // lines could stay behind the phone's action row. By key only: a press must not move the page.
          onKeyUp={(e) => e.currentTarget.scrollIntoView?.({ block: "nearest" })}
          aria-describedby={briefHelpId}
          placeholder="INT. ORBITAL OPERA HOUSE, NIGHT. A circular stage under a floating ring truss…"
        />
      </div>
      <p id={briefHelpId} className="flex flex-wrap justify-between gap-2 text-muted-foreground" data-testid="brief-readiness">
        <span>
          {countWords(brief)} word{countWords(brief) === 1 ? "" : "s"} · {brief.length} characters ·{" "}
          {!brief.trim()
            ? `at least ${MIN_BRIEF_WORDS} words`
            : countWords(brief) < MIN_BRIEF_WORDS
              ? `${MIN_BRIEF_WORDS - countWords(brief)} more word${MIN_BRIEF_WORDS - countWords(brief) === 1 ? "" : "s"} needed`
              : "ready to break down"}
        </span>
        <span>Scene headings (INT. / EXT.) set the location</span>
      </p>
    </>
  );
}
