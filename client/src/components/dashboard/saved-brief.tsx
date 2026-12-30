import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatLength } from "@/lib/units";
import { useShortcut } from "@/lib/shortcuts";
import { loadBriefDraft, newMutationId, saveBriefDraft, type DraftContent } from "@/lib/brief-draft-client";
import { hasFields, normalizeFields, type BriefDraft, type BriefFields, type DraftReference } from "@shared/brief-draft";
import { ReferenceConflicts, sourceName } from "./reference-conflicts";
import { SourceRegion } from "./source-region";

const fieldsList = [
  ["audience", "Audience"],
  ["dwell", "Dwell intent"],
  ["access", "Access requirements"],
  ["deliverables", "Deliverables"],
] as const;
const detailKeys = ["units", ...fieldsList.map(([key]) => key)] as (keyof BriefFields)[];

const referenceId = (ref: DraftReference) => ref.kind === "asset" ? `asset:${ref.key}` : `file:${ref.fileId}`;

/** Every part of a draft, one comparable value each: the text, discipline, references and size, then the details. */
function parts(content: DraftContent) {
  const fields = normalizeFields(content.fields);
  const dims = content.fixedDimensions;
  return [
    content.brief, content.discipline ?? "stage", content.references.map(referenceId),
    dims ? [dims.width, dims.depth, dims.height] : null, ...detailKeys.map(key => fields[key]),
  ].map(part => JSON.stringify(part ?? null));
}
const DISCIPLINE = 1, REFERENCES = 2, SIZE = 3, DETAILS = 4;
/** A form that was never on a draft. Its discipline and references are always showing, so they count as chosen. */
const NEVER_SAVED = parts({ brief: "", discipline: null, fields: {}, references: [] }).map((part, i) => i === DISCIPLINE || i === REFERENCES ? "" : part);
const sameContent = (one: DraftContent, other: DraftContent) => parts(one).join() === parts(other).join();
const savedContent = (draft: BriefDraft): DraftContent => ({ ...draft, references: draft.references.map(({ ref }) => ref) });

/**
 * The draft a form belongs to: its project, the version the form continues and
 * what that version said, part by part, so what differs from it was changed
 * here. Version 0 is a form saved or typed for a project and not yet on a draft.
 */
export interface DraftBase { projectId: string; version: number; parts: string[] }
const baseOf = (draft: BriefDraft): DraftBase => ({ projectId: draft.projectId, version: draft.version, parts: parts(savedContent(draft)) });

/** Whether taking the draft loses nothing: the form is empty, or each part is as it was or as the draft has it. */
function losesNothing(content: DraftContent, since: string[], draft: BriefDraft) {
  if (!content.brief.trim() && !content.references.length && !hasFields(content.fields)) return true;
  const here = parts(content), there = parts(savedContent(draft));
  return here.every((part, i) => part === there[i] || part === since[i]);
}

/** `content` with the size and details of `other` at these places in `parts`. */
function withParts(content: DraftContent, other: DraftContent, at: number[]): DraftContent {
  const keys = at.flatMap(i => detailKeys[i - DETAILS] ?? []);
  return {
    ...content,
    fields: { ...content.fields, ...Object.fromEntries(keys.map(key => [key, other.fields[key]])) },
    fixedDimensions: at.includes(SIZE) ? other.fixedDimensions : content.fixedDimensions,
  };
}
/** The size and details only the draft has. One emptied here is a change, and one filled in here stays as it shows. */
function addedThere(content: DraftContent, since: string[], draft: BriefDraft) {
  const here = parts(content), there = parts(savedContent(draft));
  return here.flatMap((part, i) => i >= SIZE && part === "null" && part === since[i] && part !== there[i] ? i : []);
}

export function SavedBrief({ projectId, projectName, content, base, onDetails, onBase, onResume, disabled, active }: {
  projectId: string;
  projectName: string;
  /** Everything the form holds. The page keeps it, so leaving the page loses none of it. */
  content: DraftContent;
  /** The draft of this project the form belongs to, if any. */
  base: DraftBase | undefined;
  /** The details and size the form holds now. `reply` when a save brought them, not the person. */
  onDetails: (details: Pick<DraftContent, "fields" | "fixedDimensions">, reply?: boolean) => void;
  onBase: (base: DraftBase) => void;
  onResume: (draft: BriefDraft, base: DraftBase) => void;
  disabled: boolean;
  active: boolean;
}) {
  const { fields, fixedDimensions } = content, version = base?.version ?? 0, since = base?.parts ?? NEVER_SAVED;
  const unsaved: DraftBase = { projectId, version: 0, parts: NEVER_SAVED };
  const [known, setKnown] = useState<BriefDraft | null>();
  const [resume, setResume] = useState<BriefDraft | null>(null);
  const [pending, setPending] = useState<"load" | "save" | null>(null);
  const [status, setStatus] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState("");
  /** A save without an outcome yet: what the form held, what was sent, and which parts of that are the draft's. */
  const attempt = useRef<{ version: number; mutationId: string; form: DraftContent; content: DraftContent; theirs: number[] }>();
  // While a save's outcome is unknown, a decision would take its version.
  const [unacknowledged, setUnacknowledged] = useState(false);
  const latest = useRef({ content, base, disabled });
  latest.current = { content, base, disabled };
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
    attempt.current = undefined;
    setUnacknowledged(false);
    onResume(draft, baseOf(draft));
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
      // The form and upload receipts can change while the draft is being read.
      const now = latest.current;
      if (!draft) {
        setKnown(null);
        if (!attempt.current && now.base) onBase(unsaved);
        setResume(null);
        setStatus("No saved draft for this project.");
        return;
      }
      if (!attempt.current && !now.disabled && losesNothing(now.content, now.base?.parts ?? NEVER_SAVED, draft)) restore(draft);
      else setResume(draft);
    } catch {
      if (mounted.current) setError("Could not load the draft. Your current brief is kept.");
    } finally {
      if (mounted.current) setPending(null);
    }
  }
  /**
   * Sends the form as it is at the press. Its version decides: the server
   * refuses it when there is a draft this form is not on, and then the person
   * is asked. `replace` is that draft, once they choose to save over it.
   */
  async function save(replace?: BriefDraft) {
    const invokingControl = replace ? document.activeElement : null;
    const theirs = replace ? addedThere(content, since, replace) : [];
    const request = attempt.current ?? {
      version: replace?.version ?? version, mutationId: newMutationId(), form: content, theirs,
      content: replace ? withParts(content, savedContent(replace), theirs) : content,
    };
    setPending("save");
    setStatus("");
    setError("");
    // The brief belongs to this project from here on, also if the page is left before the reply.
    if (!base) onBase(unsaved);
    const result = await saveBriefDraft(projectId, request.version, request.content, request.mutationId);
    if (!mounted.current) return;
    setPending(null);
    setUnacknowledged(result.kind === "uncertain");
    if (result.kind === "uncertain") {
      attempt.current = request;
      return setError("Save was not acknowledged. Retry to recover the same save.");
    }
    attempt.current = undefined;
    if (result.kind === "refused") return setError(result.error);
    // Refused for a draft that says just this, such as a save whose reply was missed: nothing to choose between.
    if (result.kind === "conflict" && !(result.current && sameContent(savedContent(result.current), request.content))) {
      setResume(result.current);
      if (!result.current) {
        setKnown(null);
        onBase(unsaved);
        setError("The draft was discarded elsewhere. Save draft to start a new version.");
      } else if (request.version) setError("A newer draft is available. Your current text is kept.");
      else {
        setKnown(result.current);
        setStatus(`${projectName} already has a saved draft. Your current edits are kept.`);
      }
      return;
    }
    const draft = result.kind === "saved" ? result.draft : result.current!;
    if (replace && (document.activeElement === invokingControl || document.activeElement === document.body)) {
      details.current?.querySelector("summary")?.focus();
    }
    // What came from the draft shows in the form, but for what was changed since the press.
    const now = latest.current.content, here = parts(now), atPress = parts(request.form);
    const fill = request.theirs.filter(i => here[i] === atPress[i]);
    if (fill.length) onDetails(withParts(now, request.content, fill), true);
    setKnown(draft);
    onBase(baseOf(draft));
    setResume(null);
    const replayed = result.kind === "saved" && result.replayed;
    setStatus([
      replayed ? "Earlier save recovered." : "Draft saved.",
      fill.length && "Details and dimensions this form did not have are kept from the saved draft.",
      replayed ? "Save again to keep any newer edits." : !sameContent(now, request.form) && "Save again to keep your newer edits.",
    ].filter(Boolean).join(" "));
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
            <Input maxLength={500} value={fields[key] ?? ""} onChange={e => onDetails({ fields: { ...fields, [key]: e.target.value }, fixedDimensions })} />
          </label>)}
          <label className="space-y-1 text-xs">Venue units
            <select className="block h-9 w-full rounded-md border bg-background px-2" value={fields.units ?? ""}
              onChange={e => onDetails({ fields: { ...fields, units: e.target.value as BriefFields["units"] || undefined }, fixedDimensions })}>
              <option value="">Use scene units</option><option value="m">Metres</option><option value="ft">Feet</option>
            </select>
          </label>
          {fixedDimensions && <p className="flex flex-wrap items-center gap-x-2 text-xs sm:col-span-2">
            Fixed dimensions {(["width", "depth", "height"] as const).map(axis => formatLength(fixedDimensions[axis])).join(" × ")}
            <Button type="button" variant="ghost" size="sm" onClick={() => onDetails({ fields })}>Remove fixed dimensions</Button>
          </p>}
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
                if (base && version === known.version) onBase({ ...base, version: draft.version });
                setKnown(draft);
              }}
              onStale={current => {
                setKnown(current);
                setResume(current);
                if (!current) {
                  onBase(unsaved);
                  setError("The draft was discarded elsewhere. Save draft to start a new version.");
                }
              }} />
          </section>
        )}
        <p className="text-xs text-muted-foreground">Saving a draft is free. So is the review, which is a separate action.</p>
        {pending && <p role="status">{pending === "save" ? "Saving draft…" : "Loading saved draft…"}</p>}
        {status && <p role="status">{status}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </details>
  );
}
