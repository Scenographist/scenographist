import { useEffect, useRef } from "react";
import { AudioLines, Paperclip, PenTool, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useSpeechNote } from "@/components/speech-note";
import { useDictation } from "@/hooks/use-dictation";
import { MIN_BRIEF_WORDS, countWords } from "./brief-check";
import type { SceneForm } from "./new-scene-sheet";
/** A sample brief for "Use sample text": illustrative text only, not a saved scene. */
export const SAMPLE_BRIEF =
  "INT. ORBITAL OPERA HOUSE, NIGHT. A circular stage about 14 m across sits under a floating ring truss. Three stepped platforms rise upstage for a chorus of twelve, with a single spiral stair to the top step and two follow-spot towers at the edges.";
/** What is said goes after what is written: on the same line, unless the text ends one. */
export const spokenAfter = (written: string, said: string) =>
  !said ? written : !written || /\s$/.test(written) ? written + said : `${written} ${said}`;
/** Speaking into the brief. `shown`: the Stop button is on screen; a recording ends whenever it is not. */
export function useBriefSpeech({ brief, setBrief, setPrecheck }: SceneForm, shown: boolean) {
  // Speaking adds to what is written; a refusal leaves the field to type in.
  const spokenOnto = useRef("");
  const briefField = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation(
    (said) => { setBrief(spokenAfter(spokenOnto.current, said)); setPrecheck(null); },
    () => briefField.current?.focus(),
  );
  const speechNote = useSpeechNote(() => {
    // The brief can leave the screen while the note closes.
    if (!shown) return;
    spokenOnto.current = brief;
    dictation.toggle();
  });
  const speak = () => {
    // Without speech in this browser the note would be untrue: the refusal shows at once.
    if (dictation.recording || !("SpeechRecognition" in window || "webkitSpeechRecognition" in window)) return dictation.toggle();
    speechNote.ask();
  };
  const speechStatus = dictation.problem ?? (dictation.recording ? "Listening… your words are added to the brief. Typing or Stop ends it."
    : dictation.stopped ? "Stopped. Your words are in the brief to edit." : "");
  // A change made by hand ends the recording first, so what is heard next cannot take its place.
  const writeBrief = (text: string) => { dictation.stop(); setBrief(text); setPrecheck(null); };
  useEffect(() => { if (!shown) { dictation.stop(); speechNote.close(); } }, [shown]);
  return { briefField, dictation, speechNote, speak, speechStatus, writeBrief };
}
/** The brief itself: why it is too short, Attach, Voice and Draw beside it, and its length. */
export function BriefField({ form: { brief, precheck }, speech: { briefField, dictation, speak, speechStatus, writeBrief }, helpId: briefHelpId, picturesDisabled, onAttach, onSketch, onReview }: {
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
  return (
    <>
      {precheck && (
        <div role="alert" className="border border-destructive p-3 space-y-2" data-testid="brief-precheck">
          <p>
            Too short to break down: {countWords(brief)} word{countWords(brief) === 1 ? "" : "s"}
            {countWords(brief) < MIN_BRIEF_WORDS ? `, and at least ${MIN_BRIEF_WORDS} are needed` : ""}.
          </p>
          <ul className="space-y-1" aria-label="Brief checks">
            {precheck.map((c) => (
              <li key={c.key} className="grid grid-cols-[1rem_1fr] gap-2">
                <span aria-hidden className={c.ok ? "text-primary" : c.blocking ? "text-destructive" : "text-amber-500"}>
                  {c.ok ? "✓" : "✕"}
                </span>
                <span>
                  <span className="sr-only">{c.ok ? "Passed: " : c.blocking ? "Failed: " : "Advisory: "}</span>
                  {c.label} · {c.hint}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">Nothing was generated and no credits were used.</p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={`${briefHelpId}-brief`}>Brief</label>
        <span className="flex flex-wrap justify-end gap-2" data-testid="brief-tools">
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
          <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={!brief} onClick={() => writeBrief("")}>
            Clear
          </Button>
        </span>
      </div>
      <Textarea
        id={`${briefHelpId}-brief`}
        ref={briefField}
        data-brief
        className="min-h-28"
        value={brief}
        onChange={(e) => writeBrief(e.target.value)}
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
        aria-invalid={precheck ? true : undefined}
        placeholder="INT. ORBITAL OPERA HOUSE, NIGHT. A circular stage under a floating ring truss…"
      />
      {/* Always in the page, so the first message is announced too; out of sight while it says nothing. */}
      <p id={`${briefHelpId}-speech`} role="status" className={speechStatus ? "text-muted-foreground" : "sr-only"} data-testid="brief-speech">{speechStatus}</p>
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
