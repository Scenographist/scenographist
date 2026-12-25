import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatLength } from "@/lib/units";
import { resolveReferenceConflict } from "@/lib/brief-draft-client";
import { SourceRegion } from "./source-region";
import type { BriefDraft } from "@shared/brief-draft";
import type { BriefReferenceAssertion } from "@shared/brief-reference-evidence";

export const sourceName = ({ locator }: Pick<BriefReferenceAssertion, "locator">) =>
  locator.kind === "pdf" ? `PDF page ${locator.page}`
    : locator.kind === "image" ? "Image crop"
      : locator.kind === "glb" ? "GLB frame" : "Brief excerpt";

type Decision = { keep: string; drop: string; rationale: string };

/** Two sources that disagree on a dimension, settled as one saved decision (#551). */
export function ReferenceConflicts({ projectId, draft, disabled, onDraft, onStale }: {
  projectId: string;
  draft: BriefDraft;
  disabled: boolean;
  onDraft: (draft: BriefDraft) => void;
  /** Another tab saved or discarded first; null when the draft is gone. */
  onStale: (current: BriefDraft | null) => void;
}) {
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  // An unacknowledged decision is retried as the same mutation.
  const attempt = useRef<{ key: string; mutationId: string }>();
  const outcome = useRef<HTMLParagraphElement>(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // The buttons leave with the conflict, so keep keyboard focus on the result.
  useEffect(() => { if (status) outcome.current?.focus(); }, [status]);

  async function decide(decision: Decision, message: string) {
    if (pending) return;
    setPending(true);
    setStatus("");
    setError("");
    const key = JSON.stringify([draft.version, decision]);
    if (attempt.current?.key !== key) attempt.current = { key, mutationId: crypto.randomUUID() };
    const result = await resolveReferenceConflict(projectId, draft.version, decision, attempt.current.mutationId);
    if (!mounted.current) return;
    setPending(false);
    if (result.kind === "uncertain") return setError("The decision was not acknowledged. Choose it again to recover it.");
    attempt.current = undefined;
    if (result.kind === "saved") {
      onDraft(result.draft);
      setStatus(message);
    } else if (result.kind === "conflict") {
      onStale(result.current);
      setError("This draft changed elsewhere. Check the sources again before deciding.");
    } else setError(result.error);
  }

  const byId = new Map(draft.assertions?.map(a => [a.id, a]));
  return (
    <>
      {draft.assertionConflicts?.map(conflict => {
        const sources = conflict.assertions.flatMap(id => byId.get(id) ?? []);
        if (sources.length !== 2) return null;
        // The confirmed source is the current one; otherwise the first bound.
        const [current, proposed] = sources[1].status === "confirmed" ? [sources[1], sources[0]] : sources;
        const key = conflict.assertions.join(":");
        const length = (a: BriefReferenceAssertion) =>
          a.intent.role === "dimension" ? formatLength(a.intent.metres, undefined, 2) : "";
        const photo = sources.some(a => a.locator.kind === "image");
        const button = (keep: BriefReferenceAssertion, drop: BriefReferenceAssertion, label: string) => (
          <Button type="button" size="sm" variant="outline" disabled={disabled || pending || keep.locator.kind === "image"}
            onClick={() => void decide({ keep: keep.id, drop: drop.id, rationale: reasons[key]?.trim() || label },
              `${length(keep)} from ${sourceName(keep)} confirmed. ${length(drop)} is dismissed and kept in the history.`)}>
            {label} · {length(keep)}
          </Button>
        );
        return (
          <fieldset key={key} className="space-y-1 border-l-2 pl-2">
            <legend>Conflicting {conflict.axis}: {length(current)} / {length(proposed)}</legend>
            <p>Current: {length(current)} from {sourceName(current)}{current.status === "confirmed" ? ", confirmed" : ""}. Other: {length(proposed)} from {sourceName(proposed)}.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {[current, proposed].map(source => (
                <div key={source.id} className="min-w-0 space-y-1">
                  <p className="font-medium">{length(source)} · {sourceName(source)}</p>
                  <SourceRegion projectId={projectId} brief={draft.brief} assertion={source} />
                </div>
              ))}
            </div>
            <label className="block">Reason (optional)
              <Input maxLength={300} value={reasons[key] ?? ""} disabled={disabled || pending}
                onChange={e => setReasons(all => ({ ...all, [key]: e.target.value }))} />
            </label>
            <div className="flex flex-wrap gap-2">
              {button(current, proposed, "Keep current")}
              {button(proposed, current, "Propose change")}
            </div>
            <p className="text-muted-foreground">{photo ? "A photo cannot set a dimension. " : ""}This records the decision. It does not change the scene.</p>
          </fieldset>
        );
      })}
      {status && <p ref={outcome} tabIndex={-1} role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
