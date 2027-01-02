import { useId, useRef, useState, type ReactNode } from "react";
import type { EvidenceItem, EvidenceSourceDetail } from "@shared/project-evidence";
import { parseLength, readableNumber } from "@shared/units";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { placeText, regionOf, type StatementDraft } from "./source-draft";
import { DRAWN_UNITS, metresText, shortened, splitNames, subjectName, UNIT_NAMES, unitOf, type DrawnUnit } from "./statement-words";
import { loadObjectNames } from "./use-evidence";

/** What of the current file a place can be marked in. */
export type FileKind = "pdf" | "image" | "glb" | "other";
export type StatementContent = Pick<EvidenceItem, "text" | "decision">;

export const selectClass = "block h-11 w-full min-w-0 rounded-md border border-input aria-[invalid=true]:border-destructive bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
export const labelClass = "block text-xs text-muted-foreground";

export const emptyDraft = (fileId: string): StatementDraft => ({
  text: "", role: "", axis: "", size: "", unit: "", description: "", about: "", page: "1", left: "", top: "", right: "", bottom: "", fileId, rationale: "", base: 0,
});
/** A correction starts from what the statement says now. */
export function draftFrom(item: EvidenceItem): StatementDraft {
  const { locator, intent, outputIds } = item.decision, unit = intent.role === "dimension" ? unitOf(intent.metresPerUnit) : undefined;
  return {
    ...emptyDraft("fileId" in locator ? locator.fileId : ""), ...("region" in locator ? placeText(locator.region) : {}),
    ...(locator.kind === "pdf" ? { page: String(locator.page) } : {}),
    text: item.text, role: intent.role, about: outputIds.join(", "), base: item.revision,
    ...(intent.role === "dimension"
      ? { axis: intent.axis, size: String(readableNumber(unit ? intent.metres / DRAWN_UNITS[unit] : intent.metres)), unit: unit ?? (intent.metresPerUnit === null ? "none" : "") }
      : { description: intent.description === shortened(item.text) ? "" : intent.description }),
  };
}

/** The size in metres. Only a drawing in feet or inches mixes units inside one size. */
function sizeOf(text: string, unit: string): number | null {
  const metres = /^[\d./\s]+$/.test(text) ? parseLength(`${text}${unit === "none" ? "m" : unit}`) : unit === "ft" || unit === "in" ? parseLength(text) : null;
  return metres !== null && metres > 0 && metres <= 1000 ? Number(metres.toPrecision(12)) : null;
}

type FieldName = "page" | "place" | "same" | "text" | "role" | "axis" | "size" | "unit" | "description" | "about" | "rationale";
/** The statement as the server takes it, or what is still missing, in the order of the form. */
export function readDraft(draft: StatementDraft, { source, kind, pages, known, correcting }: {
  source: Pick<EvidenceSourceDetail, "fileId" | "version">; kind: FileKind; pages?: number; known: string[]; correcting: boolean;
}): { content?: StatementContent; problems: [FieldName, string][] } {
  const problems: [FieldName, string][] = [], page = Number(draft.page), region = regionOf(draft);
  if (kind === "pdf" && !(/^\d{1,5}$/.test(draft.page.trim()) && page >= 1 && page <= 10000)) problems.push(["page", "Type the page number."]);
  else if (kind === "pdf" && pages && page > pages) problems.push(["page", `This PDF has ${pages} ${pages === 1 ? "page" : "pages"}.`]);
  if (kind === "other") problems.push(["place", "The original is not open yet. Try again in a moment."]);
  else if (kind !== "glb" && !region) problems.push(["place", "Mark the place: drag over it, or type four percentages from 0 to 100, right more than left and bottom more than top."]);
  if (draft.fileId !== source.fileId) problems.push(["same", `Look at the place in version ${source.version} first.`]);
  if (!draft.text.trim()) problems.push(["text", "Write what it says."]);
  if (!draft.role) problems.push(["role", "Choose a size, a colour or context."]);
  const metres = sizeOf(draft.size.trim(), draft.unit);
  if (draft.role === "dimension") {
    if (!draft.axis) problems.push(["axis", "Choose which size it is."]);
    if (!draft.unit) problems.push(["unit", "Choose the unit that is written, or say that none is."]);
    else if (metres === null) problems.push(["size", `Type a number such as ${draft.unit === "mm" ? "2000" : draft.unit === "ft" ? "6' 6\"" : "2.00"}, with a point and no comma, up to 1,000 metres.`]);
    if (correcting && kind === "image") problems.push(["role", "A correction is saved as confirmed, and a photo cannot confirm a size. Choose colour or context, or dismiss this statement and mark a new one."]);
    else if (correcting && draft.unit === "none") problems.push(["unit", "A correction is saved as confirmed, and a size without a written unit cannot be."]);
  }
  if (draft.role === "palette" && !draft.description.trim()) problems.push(["description", "Name the colour."]);
  const names = splitNames(draft.about), ids = Array.from(new Set(names.map((name) => subjectName(name, known)))), bad = names.find((name) => subjectName(name, known) === null);
  if (!names.length) problems.push(["about", "Name what it is about."]);
  else if (bad) problems.push(["about", `“${bad}” cannot be kept as a name. Use the letters a to z and digits.`]);
  else if (ids.length > 12) problems.push(["about", "Name up to 12 things."]);
  if (correcting && !draft.rationale.trim()) problems.push(["rationale", "Say why you are correcting it."]);
  if (problems.length) return { problems };
  const unit = draft.unit as DrawnUnit | "none", place = { fileId: source.fileId };
  return { problems, content: {
    text: draft.text.trim(),
    decision: {
      locator: kind === "glb" ? { kind, ...place, frame: { up: "Y", handedness: "right", unit: "m" } } : kind === "pdf" ? { kind, ...place, page, region: region! } : { kind: "image", ...place, region: region! },
      intent: draft.role === "dimension" ? { role: "dimension", axis: draft.axis as "width", metres: metres!, metresPerUnit: unit === "none" ? null : DRAWN_UNITS[unit] }
        : { role: draft.role as "palette" | "context", description: draft.description.trim() || shortened(draft.text) },
      outputIds: ids as string[],
      // A correction is the person's own word on it; a new statement is not confirmed yet.
      confidence: correcting ? "designer-attested" : "unverified",
    },
  } };
}

/** Writes or corrects one statement: its place, what it says, what kind it is and what it is about (#551). */
export function StatementForm({ draft, onChange, projectId, source, kind, pages, known, correcting, busy, notice, onSave, onCancel }: {
  draft: StatementDraft;
  onChange: (change: Partial<StatementDraft>) => void;
  projectId: string;
  source: EvidenceSourceDetail;
  kind: FileKind;
  pages?: number;
  /** Names other statements of this project are about. */
  known: string[];
  correcting: boolean;
  busy: boolean;
  /** Why the last try did not save. */
  notice: ReactNode;
  onSave: (content?: StatementContent) => void;
  onCancel: () => void;
}) {
  const id = useId(), form = useRef<HTMLFormElement>(null);
  const [pressed, setPressed] = useState(false);
  const [objects, setObjects] = useState<string[] | "reading" | "failed" | null>(null);
  const { content, problems } = readDraft(draft, { source, kind, pages, known, correcting });
  const closed = source.state !== "ready", waiting = !!draft.sent;
  const at = (name: FieldName) => `${id}-${name}`;
  const problem = (name: FieldName) => (pressed && !waiting ? problems.find(([field]) => field === name)?.[1] : undefined);
  const field = (name: FieldName, hint?: string) => ({ id: at(name), "aria-invalid": !!problem(name), "aria-describedby": [problem(name) && `${at(name)}-problem`, hint].filter(Boolean).join(" ") || undefined });
  const say = (name: FieldName) => problem(name) && <p id={`${at(name)}-problem`} className="text-xs text-destructive">{problem(name)}</p>;
  const names = splitNames(draft.about);
  const toggle = (name: string) => onChange({ about: (names.includes(name) ? names.filter((one) => one !== name) : [...names, name]).join(", ") });
  const size = draft.role === "dimension", metres = sizeOf(draft.size.trim(), draft.unit);
  const stored = names.map((name) => subjectName(name, known)).filter((name): name is string => !!name);
  const picks = (list: string[], label: string) => (
    <div role="group" aria-label={label} className="flex max-h-40 flex-wrap gap-2 overflow-y-auto py-0.5">
      {list.map((name) => <button key={name} type="button" aria-pressed={names.includes(name)} onClick={() => toggle(name)}
        className={cn("min-h-11 max-w-full break-words rounded-md border px-3 text-left text-xs sm:min-h-8", names.includes(name) ? "border-primary bg-primary/10" : "text-muted-foreground")}>{name}</button>)}
    </div>
  );
  // The fields are locked while it is saved. One that has the focus would lose it for good, so the button takes it.
  const send = (now?: StatementContent) => { form.current?.querySelector<HTMLElement>("[type=submit]")?.focus(); onSave(now); };
  const save = () => {
    if (busy) return;
    if (waiting) return send();
    setPressed(true);
    if (content && !closed) return send(content);
    const first = problems[0]?.[0];
    if (first) form.current?.querySelector<HTMLElement>(`#${CSS.escape(at(first))}`)?.focus();
  };
  return (
    <form ref={form} aria-label={correcting ? "Correct this statement" : "New statement"} data-testid="statement-form" noValidate
      onSubmit={(event) => { event.preventDefault(); save(); }} className="space-y-4 rounded-md border border-primary bg-card p-4 text-sm">
      <fieldset disabled={busy || waiting} className="min-w-0 space-y-4 disabled:opacity-60">
        {kind === "glb" ? <p>The statement is about the whole model.</p> : <fieldset className="min-w-0 space-y-2">
          <legend className="mb-1 font-medium">Where it is</legend>
          <p id={`${id}-how`} className="text-xs text-muted-foreground">Drag over the place in the original, or type it: percentages from the left and the top edge.</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {kind === "pdf" && <label className={`${labelClass} col-span-full max-w-32`}>Page
              <Input {...field("page")} inputMode="numeric" autoComplete="off" className="mt-1 h-11 text-foreground" value={draft.page} onChange={(event) => onChange({ page: event.target.value })} />
            </label>}
            {(["left", "right", "top", "bottom"] as const).map((side, n) => <label key={side} className={labelClass}>{{ left: "Left, %", right: "Right, %", top: "Top, %", bottom: "Bottom, %" }[side]}
              <Input {...field("place", `${id}-how`)} id={n ? undefined : at("place")} inputMode="decimal" autoComplete="off" className="mt-1 h-11 text-foreground" value={draft[side]}
                onChange={(event) => onChange({ [side]: event.target.value, fileId: source.fileId })} />
            </label>)}
          </div>
          {say("page")}{say("place")}
        </fieldset>}
        {draft.fileId !== source.fileId && <div className="flex flex-wrap items-center gap-3 rounded-md border border-status-draft px-3 py-2">
          <p className="flex-1 basis-48">{kind === "glb" ? "This was written about an earlier version." : "This place was marked in an earlier version."} Look at version {source.version} first.</p>
          <Button {...field("same")} type="button" variant="outline" className="min-h-11" onClick={() => onChange({ fileId: source.fileId })}>{kind === "glb" ? "It is right" : "The place is right"}</Button>
          {say("same")}
        </div>}

        <label className={labelClass}>What it says
          <Textarea {...field("text")} maxLength={2000} rows={2} className="mt-1 text-foreground" value={draft.text} onChange={(event) => onChange({ text: event.target.value })} />
        </label>{say("text")}

        <div role="radiogroup" aria-label="What kind it is" {...field("role")} tabIndex={-1} className="flex flex-wrap gap-x-5 focus:outline-none">
          {([["dimension", "Size"], ["palette", "Colour"], ["context", "Context"]] as const).map(([role, label]) => <label key={role} className="flex min-h-11 cursor-pointer items-center gap-2">
            <input type="radio" name={`${id}-role`} checked={draft.role === role} onChange={() => onChange({ role })} className="h-4 w-4 accent-primary" />{label}
          </label>)}
        </div>{say("role")}

        {size && <div className="space-y-2">
          {kind === "image" && !correcting && <p data-testid="photo-size" className="rounded-md border border-status-draft px-3 py-2">A photo has no scale, so it cannot confirm a size. You can save this as a suggestion; confirm the size from a drawing.</p>}
          <div className="grid gap-2 sm:grid-cols-3 sm:items-end">
            <label className={labelClass}>Which size
              <select {...field("axis")} className={`${selectClass} mt-1`} value={draft.axis} onChange={(event) => onChange({ axis: event.target.value as "width" })}>
                <option value="" disabled>Choose</option><option value="width">Width</option><option value="depth">Depth</option><option value="height">Height</option>
              </select>
            </label>
            <label className={labelClass}>Size as written
              <Input {...field("size")} autoComplete="off" maxLength={40} className="mt-1 h-11 text-foreground" value={draft.size} onChange={(event) => onChange({ size: event.target.value })} />
            </label>
            <label className={labelClass}>Unit written on the drawing
              <select {...field("unit")} className={`${selectClass} mt-1`} value={draft.unit} onChange={(event) => onChange({ unit: event.target.value })}>
                <option value="" disabled>Choose</option>
                {(Object.keys(DRAWN_UNITS) as DrawnUnit[]).map((unit) => <option key={unit} value={unit}>{UNIT_NAMES[unit]}</option>)}
                <option value="none">No unit is written</option>
              </select>
            </label>
          </div>
          {say("axis")}{say("size")}{say("unit")}
          {draft.unit === "none" && !correcting && <p className="text-xs">Type the size in metres. Without a written unit it stays a suggestion: it cannot be confirmed.</p>}
          {metres !== null && draft.unit && <p className="text-xs text-muted-foreground">That is {metresText(metres)}.</p>}
        </div>}
        {(draft.role === "palette" || draft.role === "context") && <div className="space-y-1">
          <label className={labelClass}>{draft.role === "palette" ? "The colour, for example warm white or RAL 9010" : "In a few words (optional)"}
            <Input {...field("description")} autoComplete="off" maxLength={160} className="mt-1 h-11 text-foreground" value={draft.description} onChange={(event) => onChange({ description: event.target.value })} />
          </label>{say("description")}
        </div>}

        <div className="space-y-2">
          <label className={labelClass}>What it is about, with commas between names
            <Input {...field("about", `${id}-about-note`)} autoComplete="off" className="mt-1 h-11 text-foreground" value={draft.about} onChange={(event) => onChange({ about: event.target.value })} />
          </label>{say("about")}
          <p id={`${id}-about-note`} className="text-xs text-muted-foreground">
            {stored.length > 0 && stored.join() !== names.join() && <>Kept as {stored.join(", ")}. </>}
            Use the same name each time: two sizes are compared only when both are about it.
          </p>
          {known.length > 0 && picks(known, "Names already used")}
          {Array.isArray(objects) ? objects.length ? <>{picks(objects, "Objects in this project’s scenes")}<p className="text-xs text-muted-foreground">Only the name is kept. The statement is not tied to the object.</p></> : <p role="status" className="text-xs">No objects in this project’s scenes.</p>
            : <Button type="button" variant="outline" className="min-h-11" aria-disabled={objects === "reading"} onClick={() => {
                if (objects === "reading") return;
                setObjects("reading");
                void loadObjectNames(projectId).then(setObjects, () => setObjects("failed"));
              }}>{objects === "reading" ? "Reading the scenes…" : "Names from my scenes"}</Button>}
          {objects === "failed" && <p role="alert" className="text-xs">The scenes could not be read. Try again, or type a name.</p>}
        </div>

        {correcting && <div className="space-y-1">
          <label className={labelClass}>Why you are correcting it
            <Input {...field("rationale")} autoComplete="off" maxLength={300} className="mt-1 h-11 text-foreground" value={draft.rationale} onChange={(event) => onChange({ rationale: event.target.value })} />
          </label>{say("rationale")}
          <p className="text-xs text-muted-foreground">The correction is saved as confirmed by you. The old statement stays in the history.</p>
        </div>}
      </fieldset>

      {closed && <p role="alert">The file cannot be opened now, so nothing about it can be saved. What you typed stays here. Add the file again, or a newer version, then save.</p>}
      <div role="alert" className={notice || waiting ? "rounded-md border border-status-draft px-3 py-2" : undefined}>
        {waiting && !busy ? <p>The answer has not arrived. Press Try again: nothing is saved twice.</p> : null}{notice}
      </div>
      <div className="flex flex-wrap gap-2.5">
        <Button type="submit" className="min-h-11 aria-disabled:opacity-50" aria-disabled={busy || (closed && !waiting)}>{busy ? "Saving…" : waiting ? "Try again" : correcting ? "Save the correction" : "Save as a suggestion"}</Button>
        <Button type="button" variant="outline" className="min-h-11" aria-disabled={busy} onClick={() => { if (!busy) onCancel(); }}>{waiting ? "Stop waiting" : "Cancel"}</Button>
      </div>
    </form>
  );
}
