import { useId } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { KeptBrief } from "@/lib/kept-brief";
import { cn } from "@/lib/utils";

const pill = "min-h-11 rounded-full px-3.5";

/**
 * The short form of the brief on the Studio home: one row, or the first
 * question of a first visit. It holds no text of its own: the brief box behind
 * "More brief options" does, so both show the one draft kept on this device.
 */
export function StartRow({ first, brief, onBrief, references, onRemove, attach, uploading, full, status, canReview, blocked, onReview, onGoOn }: {
  /** No project and no scene: asked as a question, and answered by the review. */
  first: boolean;
  brief: string;
  onBrief: (text: string) => void;
  references: KeptBrief["references"];
  onRemove: (one: KeptBrief["references"][number]) => void;
  attach: () => void;
  uploading: boolean;
  /** No room for another picture. */
  full: boolean;
  /** Where the words are kept, or null while there are none. */
  status: string | null;
  canReview: boolean;
  /** Why the review cannot open with these words; its cure is in the full box. */
  blocked: string | null;
  onReview: () => void;
  /** Opens New scene with the words, on its form, on Voice or on the sketch board. */
  onGoOn: (at?: { speak: true } | { sketch: true }) => void;
}) {
  const id = useId();
  const why = first && blocked ? `${id}-why` : undefined;
  const next = first ? onReview : () => onGoOn();
  return (
    <section
      aria-labelledby={`${id}-label`}
      data-testid="start-row"
      className={cn("rounded-lg border bg-card", first ? "space-y-3 border-primary p-4 sm:p-6 [@media(max-height:499px)]:space-y-2 [@media(max-height:499px)]:p-3" : "flex flex-wrap items-center gap-2 p-2")}
    >
      <h2 id={`${id}-label`} className={first ? "text-[15px]" : "sr-only"}>
        <label htmlFor={id}>{first ? "What do you want to make?" : "Describe a new scene"}</label>
      </h2>
      <Textarea
        id={id}
        value={brief}
        rows={first ? 3 : 1}
        onChange={(e) => onBrief(e.target.value)}
        onKeyDown={(e) => {
          // In the one row Enter goes on, as in any one-line field; Shift+Enter is a new line.
          if (e.key !== "Enter" || e.nativeEvent.isComposing || !(e.metaKey || e.ctrlKey || (!first && !e.shiftKey))) return;
          e.preventDefault();
          if (!e.repeat) next();
        }}
        placeholder={first ? "For example: a dark gallery where the visitor returns to a wider opening" : "Describe a new scene"}
        className={first
          ? "min-h-20 [@media(max-height:499px)]:min-h-14"
          : "min-h-11 w-auto min-w-0 flex-[999_1_min(17.5rem,100%)] resize-none border-0 bg-transparent py-3 max-h-32 [field-sizing:content]"}
        aria-describedby={why}
        data-testid="input-start"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" className={pill} disabled={uploading || full} onClick={attach}>
          {uploading ? "Uploading…" : references.length ? `Attach · ${references.length}` : "Attach"}
        </Button>
        <Button type="button" variant="outline" className={pill} aria-haspopup="dialog" disabled={uploading} onClick={() => onGoOn({ speak: true })}>Voice</Button>
        <Button type="button" variant="outline" className={pill} aria-haspopup="dialog" disabled={uploading || full} onClick={() => onGoOn({ sketch: true })}>Draw</Button>
        {first && <span className="flex-[1_1_9rem] text-xs text-muted-foreground [@media(max-height:499px)]:hidden">Reviewing a brief is free.</span>}
        <Button
          type="button"
          variant="outline"
          className="min-h-11 border-primary text-primary"
          aria-haspopup="dialog"
          aria-keyshortcuts={first ? "Control+Enter Meta+Enter" : "N"}
          aria-describedby={why}
          disabled={first ? !canReview : uploading}
          onClick={next}
          data-testid="button-continue"
        >
          {first ? "Review brief · free" : "Continue"} <kbd aria-hidden className="ml-2 text-xs max-sm:hidden">{first ? "⌘⏎" : "N"}</kbd>
        </Button>
      </div>
      {why && <p id={why} className="text-sm" data-testid="start-blocked">{blocked} The name field is under From brief, below.</p>}
      {(references.length > 0 || status) && (
        <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 px-1 font-mono text-xs text-muted-foreground">
          {references.length > 0 && (
            <ul className="flex min-w-0 flex-wrap gap-2 text-foreground" aria-label="References">
              {references.map((one) => (
                <li key={JSON.stringify(one.ref)} className="flex min-w-0 items-center rounded border pl-2">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{one.name}</span>
                  <button type="button" aria-label={`Remove ${one.name}`} className="inline-flex min-h-11 min-w-11 items-center justify-center sm:min-h-6 sm:min-w-8 touch:min-h-11 touch:min-w-11" onClick={() => onRemove(one)}>
                    <X className="h-3 w-3" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {status && <span data-testid="start-kept">{status}</span>}
        </div>
      )}
    </section>
  );
}
