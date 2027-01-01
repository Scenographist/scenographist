import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Speaking a brief (#155): the browser's speech recognition, written into a text
 * field the person can still type in. Every refusal says why and leaves typing.
 * Nothing is recorded or sent by this hook; the words go only where `onText` puts them.
 */
interface Recognition {
  continuous: boolean; interimResults: boolean;
  start(): void; stop(): void;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}
const recognitionOf = (): (new () => Recognition) | undefined => {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
/** False only where the browser reports that this site turns the microphone off for its pages. */
const siteAllowsMicrophone = () => {
  const policy = (document as unknown as { featurePolicy?: { allowsFeature?: (name: string) => boolean } }).featurePolicy;
  try { return policy?.allowsFeature?.("microphone") !== false; } catch { return true; }
};

/** Whether pressing Voice could start it at all: without that there is nothing to say about where speech goes. */
export const canDictate = () => !!recognitionOf() && siteAllowsMicrophone();

export const DICTATION_PROBLEMS = {
  refused: "Microphone access was refused. Type the brief instead, or allow the microphone in your browser settings.",
  // The browser's own setting cannot help here, so this does not send the person there.
  off: "Speech input is turned off on this site. Type the brief instead.",
  none: "No microphone was found. Type the brief instead.",
  stopped: "Speech input stopped. Type the brief, or try the microphone again.",
  unsupported: "Speech input isn't available in this browser. Type the brief instead.",
  start: "Speech input could not start. Type the brief instead.",
} as const;

/** `onText` gets everything said since Speak was pressed, each time it changes. */
export function useDictation(onText: (said: string) => void, onProblem?: () => void) {
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Set once a recording ends normally, so the status can say where the words went.
  const [stopped, setStopped] = useState(false);
  const recognition = useRef<Recognition | null>(null), finals = useRef(""), said = useRef(""), accepting = useRef(false);
  // `ending`: Stop was pressed and the recognizer has not said `end` yet; it cannot be
  // started before that. `again`: Speak was pressed meanwhile, so it starts at that `end`.
  const ending = useRef(false), again = useRef(false);
  const live = useRef({ onText, onProblem });
  live.current = { onText, onProblem };
  const refuse = (message: string) => {
    accepting.current = again.current = false;
    setProblem(message);
    setRecording(false);
    live.current.onProblem?.();
  };
  const begin = () => {
    finals.current = said.current = "";
    accepting.current = true;
    try {
      recognition.current!.start();
    } catch {
      accepting.current = false;
      if (ending.current) again.current = true;
      else refuse(DICTATION_PROBLEMS.start);
    }
  };
  useEffect(() => {
    const Recognition = recognitionOf();
    if (!Recognition) return;
    let r: Recognition;
    // A browser can name the interface and still refuse to make one.
    try { r = new Recognition(); } catch { return; }
    recognition.current = r;
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (event) => {
      // A late event after Stop, a refusal or a send changes nothing.
      if (!accepting.current) return;
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const part = event.results[i][0].transcript;
        if (event.results[i].isFinal) finals.current += `${part} `;
        else interim += part;
      }
      live.current.onText((said.current = finals.current + interim));
    };
    r.onerror = (event) => {
      // After Stop the recording is over: a late fault changes neither the status nor the focus.
      if (!accepting.current) return;
      if (event.error === "not-allowed" || event.error === "service-not-allowed") refuse(siteAllowsMicrophone() ? DICTATION_PROBLEMS.refused : DICTATION_PROBLEMS.off);
      else if (event.error === "audio-capture") refuse(DICTATION_PROBLEMS.none);
      else if (event.error !== "aborted" && event.error !== "no-speech") refuse(DICTATION_PROBLEMS.stopped);
      // Silence or an abort is followed by `end`, which closes the recording.
    };
    r.onend = () => {
      ending.current = false;
      if (again.current) { again.current = false; begin(); return; }
      if (!accepting.current) return;
      accepting.current = false;
      // Words the browser had not settled when it ended were heard as well.
      live.current.onText(said.current.trim());
      setRecording(false);
      setStopped(true);
    };
    return () => { accepting.current = again.current = false; try { r.stop(); } catch { /* It was not running. */ } };
  }, []);
  const stop = useCallback(() => {
    const waiting = again.current;
    again.current = false;
    if (!accepting.current) {
      // Speak had been pressed while the last recording was still ending.
      if (waiting) { setRecording(false); setStopped(true); }
      return;
    }
    accepting.current = false;
    ending.current = true;
    try { recognition.current?.stop(); } catch { /* It had already ended. */ }
    // What was heard stays, without the space that waited for the next words.
    if (said.current !== said.current.trim()) live.current.onText(said.current.trim());
    setRecording(false);
    setStopped(true);
  }, []);
  const toggle = useCallback(() => {
    if (!recognition.current) return refuse(DICTATION_PROBLEMS.unsupported);
    if (accepting.current || again.current) return stop();
    if (!siteAllowsMicrophone()) return refuse(DICTATION_PROBLEMS.off);
    setProblem(null);
    setStopped(false);
    setRecording(true);
    begin();
  }, [stop]);
  return { recording, problem, stopped, toggle, stop };
}
