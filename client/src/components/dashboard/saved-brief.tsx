import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatLength } from "@/lib/units";
import { useShortcut } from "@/lib/shortcuts";
import { loadBriefDraft, newMutationId, saveBriefDraft, type DraftContent } from "@/lib/brief-draft-client";
import type { BriefDraft, BriefFields } from "@shared/brief-draft";
import { ReferenceConflicts, sourceName } from "./reference-conflicts";
import { SourceRegion } from "./source-region";

const fieldsList = [
  ["audience", "Audience"],
  ["dwell", "Dwell intent"],
  ["access", "Access requirements"],
  ["deliverables", "Deliverables"],
] as const;

export function SavedBrief({ projectId, content, onResume, disabled, active }: {
  projectId: string;
  content: Omit<DraftContent, "fields" | "fixedDimensions">;
  onResume: (draft: BriefDraft) => void;
  disabled: boolean;
  active: boolean;
}) {
  const [fields, setFields] = useState<BriefFields>({});
  const [known, setKnown] = useState<BriefDraft | null>();
  const [version, setVersion] = useState(0);
  const [fixed, setFixed] = useState<DraftContent["fixedDimensions"]>();
  const [resume, setResume] = useState<BriefDraft | null>(null);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState("");
  const attempt = useRef<{ version: number; content: DraftContent; mutationId: string }>();
  // While a save's outcome is unknown, a decision would take its version.
  const [unacknowledged, setUnacknowledged] = useState(false);
  const mounted = useRef(false);
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const reveal = useCallback(() => {
    if (details.current) {
      details.current.open = true;
      details.current.querySelector("summary")?.focus();
    }
  }, []);
  const enabled = useCallback(() => active && !document.querySelector('[role="dialog"]'), [active]);
  useShortcut({ id: "brief-saved-draft", label: "Brief: open saved draft options", key: "", run: reveal, enabled });

  function restore(draft: BriefDraft) {
    onResume(draft);
    setFields(draft.fields);
    setFixed(draft.fixedDimensions);
    setVersion(draft.version);
    setKnown(draft);
    setResume(null);
    setStatus("Saved draft reloaded.");
  }
  async function reload() {
    setPending(true);
    setStatus("");
    setError("");
    try {
      const draft = await loadBriefDraft(projectId);
      if (!mounted.current) return;
      setKnown(draft);
      if (!draft) { setVersion(0); setFixed(undefined); setResume(null); setStatus("No saved draft for this project."); }
      else if (content.brief.trim() && content.brief !== draft.brief) setResume(draft);
      else restore(draft);
    } catch {
      if (mounted.current) setError("Could not load the draft. Your current brief is kept.");
    } finally {
      if (mounted.current) setPending(false);
    }
  }
  async function save() {
    setPending(true);
    setStatus("");
    setError("");
    try {
      const server = known === undefined ? await loadBriefDraft(projectId) : known;
      if (!mounted.current) return;
      setKnown(server);
      if (server && version === 0 && !attempt.current) {
        setError("A draft already exists. Resume it before updating it.");
        return;
      }
      const request = attempt.current ?? { version, content: { ...content, fields, fixedDimensions: fixed }, mutationId: newMutationId() };
      const result = await saveBriefDraft(projectId, request.version, request.content, request.mutationId);
      if (!mounted.current) return;
      setUnacknowledged(result.kind === "uncertain");
      if (result.kind === "saved") {
        setKnown(result.draft);
        setVersion(result.draft.version);
        attempt.current = undefined;
        setStatus(result.replayed ? "Earlier save recovered. Save again to keep any newer edits." : "Draft saved.");
      } else if (result.kind === "uncertain") {
        attempt.current = request;
        setError("Save was not acknowledged. Retry to recover the same save.");
      } else {
        attempt.current = undefined;
        if (result.kind === "conflict") {
          setResume(result.current);
          if (!result.current) { setKnown(null); setVersion(0); }
          setError(result.current ? "A newer draft is available. Your current text is kept."
            : "The draft was discarded elsewhere. Save draft to start a new version.");
        } else setError(result.error);
      }
    } catch {
      if (mounted.current) setError("Could not check the saved version. Your current brief is kept.");
    } finally {
      if (mounted.current) setPending(false);
    }
  }
  return (
    <details ref={details} className="text-sm">
      <summary className="cursor-pointer text-xs text-muted-foreground">Saved draft and experience details</summary>
      <div className="mt-2 space-y-2">
        <fieldset disabled={pending || disabled} className="grid gap-2 sm:grid-cols-2">
          {fieldsList.map(([key, label]) => <label key={key} className="space-y-1 text-xs">{label}
            <Input maxLength={500} value={fields[key] ?? ""} onChange={e => setFields(current => ({ ...current, [key]: e.target.value }))} />
          </label>)}
          <label className="space-y-1 text-xs">Venue units
            <select className="block h-9 w-full rounded-md border bg-background px-2" value={fields.units ?? ""}
              onChange={e => setFields(current => ({ ...current, units: e.target.value as BriefFields["units"] || undefined }))}>
              <option value="">Use scene units</option><option value="m">Metres</option><option value="ft">Feet</option>
            </select>
          </label>
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" type="button" disabled={pending || disabled} onClick={() => void save()}>
            {attempt.current ? "Retry draft save" : "Save draft"}
          </Button>
          <Button variant="outline" type="button" disabled={pending || disabled} onClick={() => void reload()}>Resume saved draft</Button>
          {resume && <Button variant="outline" type="button" disabled={pending} onClick={() => restore(resume)}>Use saved version</Button>}
        </div>
        {!!known?.assertions?.length && (
          <section aria-label="Saved reference evidence" className="space-y-1 border-t pt-2 text-xs">
            <ul>
              {known.assertions.map((assertion, index) => (
                <li key={assertion.id}>
                  {sourceName(assertion)}
                  {" · "}{assertion.intent.role === "dimension" ? `${assertion.intent.axis} ${formatLength(assertion.intent.metres, undefined, 2)}` : assertion.intent.description}
                  {" · "}{assertion.status === "needs-review" ? "Needs review" : assertion.status}
                  {assertion.intent.role === "dimension" && assertion.intent.metresPerUnit === null && " · Scale needed"}
                  <Button type="button" variant="ghost" size="sm" className="ml-1" aria-expanded={shown === assertion.id}
                    aria-label={`${shown === assertion.id ? "Hide" : "Show"} source ${index + 1}, ${sourceName(assertion)}`}
                    onClick={() => setShown(id => id === assertion.id ? null : assertion.id)}>
                    {shown === assertion.id ? "Hide source" : "Show source"}
                  </Button>
                  {shown === assertion.id && <SourceRegion projectId={projectId} brief={known.brief} assertion={assertion} />}
                </li>
              ))}
            </ul>
            <ReferenceConflicts projectId={projectId} draft={known} disabled={pending || disabled || unacknowledged}
              onDraft={draft => {
                // Only a form already on this version may save over the next one.
                if (version === known.version) setVersion(draft.version);
                setKnown(draft);
              }}
              onStale={current => {
                setKnown(current);
                setResume(current);
                if (!current) {
                  setVersion(0);
                  setError("The draft was discarded elsewhere. Save draft to start a new version.");
                }
              }} />
          </section>
        )}
        {pending && <p role="status">Checking saved draft…</p>}
        {status && <p role="status">{status}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </details>
  );
}
