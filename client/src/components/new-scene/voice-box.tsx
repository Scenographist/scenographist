import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { useBriefSpeech } from "./brief-field";

const button = "min-h-11 sm:min-h-9 touch:min-h-11";
/** What was heard, until the person adds it to the brief or drops it. Its status line is always in the page, so the first message is announced too. */
export function VoiceBox({ speech: { briefField, heardField, heard, writeHeard, addHeard, discardHeard, dictation: { recording, problem }, speechStatus }, statusId }: {
  speech: ReturnType<typeof useBriefSpeech>;
  /** Voice, beside it, is described by the status. */
  statusId: string;
}) {
  const id = useId(), box = useRef<HTMLDivElement>(null);
  const open = recording || heard !== null;
  // It opens under the buttons, so that Stop stays where Voice was pressed; on a low screen that can be behind
  // the row at the bottom. Not while the person types in the brief: that must not scroll away.
  useLayoutEffect(() => {
    if (open && document.activeElement !== briefField.current) box.current?.scrollIntoView?.({ block: "nearest" });
  }, [open, recording]);
  // The last words heard stay in sight.
  useEffect(() => {
    const field = heardField.current;
    if (recording && field) field.scrollTop = field.scrollHeight;
  }, [heard, recording]);
  return (
    <div ref={box} role={open ? "group" : undefined} aria-label={open ? "Voice" : undefined} data-testid="voice-box"
      className={open ? "mx-1 mb-2 space-y-3 sm:mx-2 scroll-mb-28 rounded-md border border-primary p-3" : speechStatus ? "px-3 pb-2" : "sr-only"}>
      <div className="flex items-center gap-3">
        <p id={statusId} role="status" className={problem ? "text-foreground" : "text-muted-foreground"} data-testid="brief-speech">{speechStatus}</p>
        {recording && <span className="flex h-6 items-center gap-1" aria-hidden>
          {[10, 18, 24, 14, 20, 8].map((height, i) => <span key={i} className="w-1 rounded bg-primary motion-safe:animate-pulse" style={{ height, animationDelay: `${i * 150}ms` }} />)}
        </span>}
      </div>
      {open && <>
        <div>
          <label htmlFor={id} className="text-muted-foreground">What was heard. Change it before you add it</label>
          <Textarea id={id} ref={heardField} className="mt-1 min-h-20" value={heard ?? ""} onChange={(e) => writeHeard(e.target.value)} />
        </div>
        {!recording && <div className="flex flex-wrap gap-3">
          <Button type="button" className={button} disabled={!heard?.trim()} onClick={addHeard}>Add to the brief</Button>
          <Button type="button" variant="outline" className={button} onClick={discardHeard}>Discard</Button>
        </div>}
      </>}
    </div>
  );
}
