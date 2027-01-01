/**
 * Voice in Ask: what is said goes into the field, where the person reads it and
 * sends it, or does not. It listens only while Ask is on screen, and a change of
 * the text by anything else ends it, so that nothing heard later lies over it.
 */
import { createContext, forwardRef, useContext, useEffect, useImperativeHandle, useRef, useState } from "react";
import { AudioLines, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSpeechNote } from "@/components/speech-note";
import { canDictate, useDictation } from "@/hooks/use-dictation";
import { toast } from "@/hooks/use-toast";

/** False while the layout has Ask out of sight: a closed sheet, or a walk. */
export const AskShown = createContext(true);
/** Ends a recording. False when there was none. */
export interface AskVoiceHandle { stop: () => boolean }

const READ = "Read your words in the field, then press Ask.";

export const AskVoice = forwardRef<AskVoiceHandle, {
  text: string;
  onText: (text: string) => void;
  offline: boolean;
  /** A request was sent: what is said from here on is not in it. */
  asking: boolean;
  onProblem: () => void;
  /** What to say about it, in the status line of Ask. */
  onStatus: (status: string) => void;
}>(function AskVoice({ text, onText, offline, asking, onProblem, onStatus }, ref) {
  const shown = useContext(AskShown), shownNow = useRef(shown);
  shownNow.current = shown;
  // What was written before, what this put there last, and what is there now.
  const onto = useRef(""), wrote = useRef(text), now = useRef(text);
  now.current = text;
  /** Said in place of how the recording itself went; "" says nothing more. */
  const [instead, setInstead] = useState<string | null>("");
  const dictation = useDictation((said) => {
    if (now.current !== wrote.current) return;
    now.current = wrote.current = [onto.current, said].filter(Boolean).join(" ");
    onText(now.current);
  }, onProblem);
  const recording = dictation.recording, listening = useRef(recording);
  listening.current = recording;
  /** After it stopped: what to do with the words, if there were any. */
  const read = (why: string) => wrote.current.trimEnd() !== onto.current ? `${why} ${READ}` : why;
  const end = (why: string) => {
    if (!listening.current) return false;
    dictation.stop();
    setInstead(why);
    return true;
  };
  useImperativeHandle(ref, () => ({ stop: () => end(read("Stopped.")) }));
  // Counts the presses: each one asks afresh.
  const [note, setNote] = useState(0);
  const listen = () => {
    // Ask can be closed while the note is open.
    if (!shownNow.current) return;
    onto.current = text.trimEnd();
    wrote.current = text;
    setInstead(null);
    dictation.toggle();
  };
  const press = () => {
    if (recording) return dictation.toggle();
    if (offline) return setInstead("Voice needs a connection. Type your request instead.");
    if (canDictate()) return setNote((presses) => presses + 1);
    // It says why it cannot, and does not start.
    setInstead(null);
    dictation.toggle();
  };
  useEffect(() => {
    if (text === wrote.current) return;
    if (!end("Voice stopped, because the text was changed.")) setInstead("");
    wrote.current = text;
  }, [text]);
  useEffect(() => { if (asking) { end(""); setInstead(""); } }, [asking]);
  useEffect(() => { if (offline) end(read("Voice stopped: there is no connection.")); }, [offline]);
  useEffect(() => {
    if (shown) return;
    setNote(0);
    if (end(read("Voice stopped when Ask was closed."))) closed();
  }, [shown]);
  useEffect(() => () => { if (listening.current) closed(); }, []);
  useEffect(() => {
    if (!recording) return;
    const hidden = () => { if (document.hidden) end(read("Voice stopped, because this page was out of sight.")); };
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, [recording]);
  const status = recording ? "Listening… your words go into the field. Typing or Stop ends it."
    // The hook's sentences are about a brief.
    : instead ?? (dictation.problem?.replace("Type the brief", "Type your request")
      ?? (dictation.stopped ? (wrote.current.trimEnd() !== onto.current ? read("Stopped.") : "Stopped. Nothing was heard.") : ""));
  useEffect(() => { onStatus(status); }, [status]);
  return (
    <>
      <Button type="button" size="sm" variant={recording ? "secondary" : "outline"} aria-label={recording ? "Stop listening" : undefined} onClick={press}>
        {recording ? <Square aria-hidden /> : <AudioLines aria-hidden />}{recording ? "Stop" : "Voice"}
      </Button>
      {note > 0 && <Note key={note} listen={listen} />}
    </>
  );
});

/** Listens at once for an account that has read the note on this visit, else after it agrees. */
function Note({ listen }: { listen: () => void }) {
  const { ask, note } = useSpeechNote(listen);
  useEffect(() => ask(), []);
  return note;
}

/** Ask is out of sight then, and its status line with it. */
const closed = () => { toast({ title: "Voice stopped", description: "It listens only while Ask is open." }); };
