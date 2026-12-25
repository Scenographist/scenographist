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

export const DICTATION_PROBLEMS = {
  refused: "Microphone access was refused. Type the brief instead, or allow the microphone in your browser settings.",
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
  const live = useRef({ onText, onProblem });
  live.current = { onText, onProblem };
  const refuse = (message: string) => {
    accepting.current = false;
    setProblem(message);
    setRecording(false);
    live.current.onProblem?.();
  };
  useEffect(() => {
    const Recognition = recognitionOf();
    if (!Recognition) return;
    const r = (recognition.current = new Recognition());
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
      if (event.error === "not-allowed" || event.error === "service-not-allowed") refuse(DICTATION_PROBLEMS.refused);
      else if (event.error === "audio-capture") refuse(DICTATION_PROBLEMS.none);
      else if (event.error !== "aborted" && event.error !== "no-speech") refuse(DICTATION_PROBLEMS.stopped);
      else setRecording(false);
    };
    r.onend = () => {
      if (!accepting.current) return;
      accepting.current = false;
      live.current.onText(finals.current.trim());
      setRecording(false);
      setStopped(true);
    };
    return () => { accepting.current = false; r.stop(); };
  }, []);
  const stop = useCallback(() => {
    if (!accepting.current) return;
    accepting.current = false;
    recognition.current?.stop();
    // What was heard stays, without the space that waited for the next words.
    if (said.current !== said.current.trim()) live.current.onText(said.current.trim());
    setRecording(false);
    setStopped(true);
  }, []);
  const toggle = useCallback(() => {
    if (!recognition.current) return refuse(DICTATION_PROBLEMS.unsupported);
    if (accepting.current) return stop();
    finals.current = said.current = "";
    setProblem(null);
    setStopped(false);
    accepting.current = true;
    try {
      recognition.current.start();
      if (accepting.current) setRecording(true);
    } catch {
      refuse(DICTATION_PROBLEMS.start);
    }
  }, [stop]);
  return { recording, problem, stopped, toggle, stop };
}
