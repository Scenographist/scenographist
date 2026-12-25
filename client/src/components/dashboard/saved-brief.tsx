import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatLength } from "@/lib/units";
import { useShortcut } from "@/lib/shortcuts";
import { loadBriefDraft, newMutationId, saveBriefDraft, type DraftContent } from "@/lib/brief-draft-client";
import { normalizeFields, type BriefDraft, type BriefFields, type DraftReference } from "@shared/brief-draft";
import { ReferenceConflicts, sourceName } from "./reference-conflicts";
import { SourceRegion } from "./source-region";

const fieldsList = [
  ["audience", "Audience"],
  ["dwell", "Dwell intent"],
  ["access", "Access requirements"],
  ["deliverables", "Deliverables"],
] as const;

const referenceId = (ref: DraftReference) => ref.kind === "asset" ? `asset:${ref.key}` : `file:${ref.fileId}`;
const emptyContent: DraftContent = { brief: "", discipline: "stage", fields: {}, references: [] };

/** Every part of a draft, one comparable value each. */
function parts(content: DraftContent) {
  const fields = normalizeFields(content.fields);
  const dims = content.fixedDimensions;
  return [
    content.brief, content.discipline ?? "stage", content.references.map(referenceId),
    dims ? [dims.width, dims.depth, dims.height] : null, fields.units, ...fieldsList.map(([key]) => fields[key]),
  ].map(part => JSON.stringify(part ?? null));
}
const contentKey = (content: DraftContent) => parts(content).join();

const savedContent = (draft: BriefDraft): DraftContent => ({ ...draft, references: draft.references.map(({ ref }) => ref) });
const savedContentKey = (draft: BriefDraft) => contentKey(savedContent(draft));

/**
 * Whether each part is as in the draft or was never filled in. The brief and
 * references kept on this device come back without the other parts, so on a
 * form that has not been on a saved version yet, an empty part is not a change.
 */
function addsNothing(content: DraftContent, draft: BriefDraft) {
  const saved = parts(savedContent(draft)), empty = parts(emptyContent);
  return parts(content).every((part, i) => part === saved[i] || part === empty[i]);
}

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
  const [pending, setPending] = useState<"load" | "save" | null>(null);
  const [status, setStatus] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState("");
  const attempt = useRef<{ version: number; content: DraftContent; mutationId: string }>();
  // While a save's outcome is unknown, a decision would take its version.
  const [unacknowledged, setUnacknowledged] = useState(false);
  const applied = useRef(contentKey(emptyContent));
  const latest = useRef({ content: { ...content, fields, fixedDimensions: fixed }, disabled });
  latest.current = { content: { ...content, fields, fixedDimensions: fixed }, disabled };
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
    applied.current = savedContentKey(draft);
    attempt.current = undefined;
    onResume(draft);
    setFields(draft.fields);
    setFixed(draft.fixedDimensions);
    setVersion(draft.version);
    setKnown(draft);
    setResume(null);
    setStatus("Saved draft reloaded.");
  }
  async function reload() {
    setPending("load");
    setStatus("");
    setError("");
    try {
      const draft = await loadBriefDraft(projectId);
      if (!mounted.current) return;
      if (!draft) {
        setKnown(null);
        if (!attempt.current) setVersion(0);
        setResume(null);
        setStatus("No saved draft for this project.");
        return;
      }
      const current = contentKey(latest.current.content);
      // Parent fields and upload receipts can change while the GET is in flight.
      if (!attempt.current && !latest.current.disabled && (current === applied.current || current === savedContentKey(draft)
        || (applied.current === contentKey(emptyContent) && addsNothing(latest.current.content, draft)))) restore(draft);
      else setResume(draft);
    } catch {
      if (mounted.current) setError("Could not load the draft. Your current brief is kept.");
    } finally {
      if (mounted.current) setPending(null);
    }
  }
  async function save(replace?: BriefDraft) {
    const invokingControl = replace ? document.activeElement : null;
    setPending("save");
    setStatus("");
    setError("");
    try {
      const server = known === undefined && !attempt.current ? await loadBriefDraft(projectId) : known;
      if (!mounted.current) return;
      setKnown(server);
      if (server && version === 0 && !attempt.current && !replace) {
        setResume(server);
        setStatus("A saved draft is available. Your current edits are kept.");
        return;
      }
      if (latest.current.disabled && !attempt.current) {
        setStatus("Wait for the reference upload before saving this draft.");
        return;
      }
      const request = attempt.current ?? { version: replace?.version ?? version, content: latest.current.content, mutationId: newMutationId() };
      const result = await saveBriefDraft(projectId, request.version, request.content, request.mutationId);
      if (!mounted.current) return;
      setUnacknowledged(result.kind === "uncertain");
      if (result.kind === "saved") {
        if (replace && (document.activeElement === invokingControl || document.activeElement === document.body)) {
          details.current?.querySelector("summary")?.focus();
        }
        setKnown(result.draft);
        setVersion(result.draft.version);
        applied.current = savedContentKey(result.draft);
        setResume(null);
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
      if (mounted.current) setPending(null);
    }
  }
  const unavailable = known?.references.find(({ ref, status }) =>
    status === "missing" && content.references.some(candidate => referenceId(candidate) === referenceId(ref)));
  const question = attempt.current ? "Retry the unacknowledged draft save?"
    : resume ? "Which draft version should you continue with?"
    : unavailable ? "Can you replace the unavailable reference?"
    : known?.assertionConflicts?.[0] ? `Which ${known.assertionConflicts[0].axis} should the brief use?`
    : !content.brief.trim() ? "What are you designing?"
    : null;
  return (
    <details ref={details} className="text-sm">
      <summary className="cursor-pointer text-xs text-muted-foreground">Saved draft and experience details</summary>
      <div className="mt-2 space-y-2">
        {question && <p className="text-xs" role="status">{question}</p>}
        <fieldset disabled={!!pending || disabled} className="grid gap-2 sm:grid-cols-2">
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
          <Button variant="outline" type="button" disabled={!!pending || disabled || (!!resume && !attempt.current)} onClick={() => void save()}>
            {attempt.current ? "Retry draft save" : "Save draft"}
          </Button>
          <Button variant="outline" type="button" disabled={!!pending || disabled} onClick={() => void reload()}>Resume saved draft</Button>
          {resume && <Button variant="outline" type="button" disabled={!!pending || disabled} onClick={() => {
            details.current?.querySelector("summary")?.focus();
            restore(resume);
          }}>Use saved version</Button>}
          {resume && !attempt.current && <Button variant="outline" type="button" disabled={!!pending || disabled}
            onClick={() => void save(resume)}>Save my edits over saved draft</Button>}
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
            <ReferenceConflicts projectId={projectId} draft={known} disabled={!!pending || disabled || unacknowledged}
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
        <p className="text-xs text-muted-foreground">Saving a draft is free. Start breakdown is a separate action.</p>
        {pending && <p role="status">{pending === "save" ? "Saving draft…" : "Loading saved draft…"}</p>}
        {status && <p role="status">{status}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </details>
  );
}
