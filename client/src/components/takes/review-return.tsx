/**
 * Review a file returned from another editor against the published take and
 * the scene as it is now (#561). Three values are shown for every property:
 * Sent (the publication), Current (the working scene) and Returned.
 *
 * Choosing a file writes nothing. Only properties that the return alone
 * changed can be accepted. Apply sends the accepted ones as one edit at the
 * exact revision they were compared with, through Studio's own edit queue, so
 * a lost reply never applies them twice and one Undo takes them all back.
 */
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ZodError } from "zod";
import {
  compareExternalReturn,
  prepareExternalReturn,
  returnedOps,
  type ExternalReturnField,
  type ExternalReturnFinding,
  type ExternalReturnPreview,
  type ReturnMapping,
} from "@shared/export/external-return";
import type { PublicationManifest } from "@shared/export/take-publication";
import { paletteOf, type Scene } from "@shared/scene";
import type { Take } from "@shared/takes";
import { displayUnitsFor, lengthInput, type DisplayUnits } from "@shared/units";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { getQueryFn } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { sceneOutboxes } from "@/lib/scene-outbox";

const MAX_BYTES = 8 * 1024 * 1024;
/** The server's limit for one edit. */
const MAX_CHANGES = 1000;

export const fieldName: Record<ExternalReturnField, string> = {
  name: "Name",
  position_m: "Position",
  rotation_deg: "Rotation",
  materialId: "Material",
};
export const held: Record<string, string> = {
  visual_reference: "For reference only: this return says its content is not editable.",
  missing_identity: "Its ID was lost, so it cannot be matched. Names are not used to guess.",
  unmapped_identity: "Its ID is not in the published take.",
  duplicate_identity: "Two returned objects claim the same ID. Fix this in the other editor, or it stays as it is here.",
  missing_current: "It has been deleted from the scene since the take was published.",
  unsupported_identity: "It was sent as a stand-in, or has been replaced here, so edits to it cannot be taken back.",
  explicit_deletion_requires_separate_review: "The other editor deleted it. It is kept here; delete it in Studio if you agree.",
  unresolved_material_or_inheritance: "The returned material is not in this scene's palette, or clearing it would change what a part inherits.",
  scene_rules_refused: "The scene's rules refuse this value, for example because the object is locked.",
};
const LOST = new Set(["missing_identity", "unmapped_identity"]);

interface Sent {
  digest: string;
  manifest: PublicationManifest;
}
interface Loaded {
  name: string;
  raw: unknown;
}

export function returnProblem(error: unknown): string {
  if (error instanceof SyntaxError) return "This file is not JSON.";
  if (error instanceof ZodError) {
    const at = error.issues[0]?.path.join(".");
    return `This file is not a return Scenographist can read (scenographist.external-return/1)${at ? `. Problem at: ${at}` : ""}.`;
  }
  const message = error instanceof Error ? error.message : "";
  if (message.includes("trusted sent take")) return "This return was made from a different publication than this take's.";
  if (message.includes("outside the original scene")) return "This return belongs to another scene, or to a newer version of this one.";
  return message || "This return could not be compared.";
}

const number = (n: number) => String(Number(n.toPrecision(9)));
/** Full precision, so two different values never read the same. */
export function show(field: ExternalReturnField, value: unknown, units: DisplayUnits, materials: Map<string, string>) {
  if (field === "materialId") return value === null ? "None" : (materials.get(value as string) ?? `Unknown (${String(value)})`);
  if (field === "name") return String(value);
  const v = value as { x: number; y: number; z: number };
  const part = field === "rotation_deg" ? (n: number) => `${number(n)}°`
    : (n: number) => (units === "imperial" ? lengthInput(Number(number(n)), units) : `${number(n)} m`);
  return `x ${part(v.x)}, y ${part(v.y)}, z ${part(v.z)}`;
}

const keyOf = (id: string, field: string) => JSON.stringify([id, field]);

export function ReviewReturn({ take, scene, onClose }: { take: Take; scene: Scene; onClose: () => void }) {
  const client = useQueryClient();
  const titleId = useId(), whyId = useId();
  const box = sceneOutboxes(client).for(scene.id);
  const edits = useSyncExternalStore(box.subscribe, box.snapshot);
  const sent = useQuery<Sent>({
    queryKey: [`/api/takes/${take.id}/publication`],
    queryFn: getQueryFn({ on401: "throw" }),
    retry: false,
    staleTime: 0,
  });
  const [file, setFile] = useState<Loaded | null>(null),
    [problem, setProblem] = useState(""),
    [view, setView] = useState<ExternalReturnPreview | null>(null),
    [mappings, setMappings] = useState<ReturnMapping[]>([]),
    [accepted, setAccepted] = useState<ReadonlySet<string>>(new Set()),
    [busy, setBusy] = useState(false),
    [applied, setApplied] = useState<{ count: number; revision: number; undone?: boolean } | null>(null);
  const result = useRef<HTMLParagraphElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  // The button that was pressed is switched off or gone; the outcome takes the focus.
  useEffect(() => { if (applied) result.current?.focus(); }, [applied]);

  // Compare again whenever the scene, the file or a mapping changes, so what is
  // shown is always about the scene as it is now.
  useEffect(() => {
    if (!file || !sent.data) return;
    let stale = false;
    compareExternalReturn(sent.data.manifest, sent.data.digest, scene, file.raw, mappings).then(
      (next) => {
        if (stale) return;
        setView(next);
        setProblem("");
        const ready = new Set(next.changes.map((c) => keyOf(c.id, c.field)));
        setAccepted((keys) => new Set(Array.from(keys).filter((k) => ready.has(k))));
      },
      (error) => {
        if (stale) return;
        setView(null);
        setProblem(returnProblem(error));
      },
    );
    return () => { stale = true; };
  }, [file, sent.data, scene, mappings]);

  const choose = async (chosen: File | undefined) => {
    if (!chosen) return;
    setView(null);
    setFile(null);
    setMappings([]);
    setAccepted(new Set());
    setApplied(null);
    setProblem("");
    try {
      if (chosen.size > MAX_BYTES) throw new Error("This file is larger than 8 MB.");
      setFile({ name: chosen.name, raw: JSON.parse(await chosen.text()) });
    } catch (error) {
      setProblem(returnProblem(error));
    }
  };

  const units = displayUnitsFor(scene);
  const materials = useMemo(
    () => new Map([...(sent.data?.manifest.materials ?? []), ...(paletteOf(scene)?.materials ?? [])].map((m) => [m.id, m.name])),
    [sent.data, scene],
  );
  const names = useMemo(() => {
    const map = new Map((sent.data?.manifest.objects ?? []).map((o) => [o.id, o.name]));
    for (const o of scene.objects) if (map.has(o.id)) map.set(o.id, o.name);
    return map;
  }, [sent.data, scene]);
  const rows = (file?.raw as { objects?: { properties?: { name?: string } }[] } | undefined)?.objects;

  const findings = view?.findings ?? [];
  const compared = findings.filter((f) => f.field && f.state !== "unchanged");
  const objects = Array.from(new Set(compared.map((f) => f.occurrenceId!)));
  const problems = findings.filter((f) => !f.field && f.reason !== "omitted_from_return");
  const omitted = findings.filter((f) => f.reason === "omitted_from_return");
  const same = findings.filter((f) => f.state === "unchanged");
  const ready = view?.changes ?? [];
  const conflicts = findings.filter((f) => f.state === "conflict").length;
  const local = findings.filter((f) => f.state === "keep_local").length;
  const attention = findings.filter((f) => f.state === "hold" && f.reason !== "omitted_from_return").length;

  const set = (key: string, on: boolean) =>
    setAccepted((keys) => {
      const next = new Set(keys);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  // What a moved lighting bar takes along was not in the return, so it is named before Apply.
  const along = useMemo(() => {
    try {
      const { follow } = returnedOps(scene, (view?.changes ?? []).filter((c) => accepted.has(keyOf(c.id, c.field))));
      const ids = new Set(follow.flatMap((op) => (op.type === "move" || op.type === "rotate" ? [op.id] : [])));
      return { names: scene.objects.filter((o) => ids.has(o.id)).map((o) => o.name), refused: "" };
    } catch (error) {
      return { names: [], refused: `${returnProblem(error).replace(/\.$/, "")}.` };
    }
  }, [scene, view, accepted]);
  const waiting = edits.count > 0 || !!edits.conflict;
  const why = waiting ? "Another edit is still being saved. Wait for it, or settle it in Studio."
    : view && view.revision !== scene.revision ? "Comparing with the latest scene."
    : accepted.size > MAX_CHANGES ? `One edit can hold ${MAX_CHANGES} changes. Accept fewer.`
    : !accepted.size ? "Accept at least one returned value first."
    : along.refused;

  const apply = async () => {
    if (!view || !sent.data || !file || why || busy) return;
    setBusy(true);
    setApplied(null);
    try {
      const batch = await prepareExternalReturn(sent.data.manifest, sent.data.digest, scene, file.raw, {
        revision: view.revision,
        returnDigest: view.returnDigest,
        changes: ready.filter((c) => accepted.has(keyOf(c.id, c.field))).map(({ id, field }) => ({ id, field })),
        mappings,
      });
      await box.editAt(batch.baseRevision, batch.ops);
      const after = box.snapshot();
      if (after.refused) throw new Error(after.refused.message);
      if (after.conflict) throw new Error("The scene changed while this was being saved. Studio shows both versions");
      if (after.count) throw new Error("Not saved yet. Studio keeps trying and will say when it is done");
      setApplied({ count: batch.ops.length - batch.follow.length, revision: batch.compensationBaseRevision });
      setProblem("");
      setAccepted(new Set());
    } catch (error) {
      setProblem(`${returnProblem(error).replace(/\.$/, "")}.`);
    } finally {
      setBusy(false);
    }
  };
  const canUndo = !!applied && !applied.undone && !waiting && edits.history?.revision === applied.revision && scene.revision === applied.revision;
  const undo = async () => {
    setBusy(true);
    await box.travel("undo");
    const after = box.snapshot();
    if (after.refused || after.conflict || after.count) setProblem("Undo was not saved. Studio says why.");
    else setApplied((was) => was && { ...was, undone: true });
    setBusy(false);
  };

  const label = (f: ExternalReturnFinding) =>
    f.state === "ready" ? <StatusLabel>Changed in the return</StatusLabel>
    : f.state === "keep_local" ? <StatusLabel>Changed here · kept</StatusLabel>
    : f.state === "conflict" ? <StatusLabel intent="warning">Changed in both · current kept</StatusLabel>
    : <StatusLabel intent="warning">Held · current kept</StatusLabel>;

  return (
    <section aria-labelledby={titleId} className="border border-dashed p-3 text-xs space-y-3">
      <h3 id={titleId} className="font-bold">
        Review a return for Take {take.number} · {take.name}
      </h3>
      {sent.isLoading ? (
        <p role="status">Reading what was published…</p>
      ) : sent.error ? (
        <p role="alert">
          {errorStatus(sent.error) === 404
            ? "This take has not been published, so there is nothing to compare a return with. Publish it first."
            : serverReason(sent.error.message)}
        </p>
      ) : (
        <>
          <p className="text-muted-foreground">
            Choose the file another editor returned. Nothing changes until you apply. Each value is compared with the published
            take and with the scene as it is now.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={picker}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              tabIndex={-1}
              aria-label="Return file"
              onChange={(e) => {
                void choose(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <Button size="sm" variant="outline" disabled={busy} onClick={() => picker.current?.click()}>
              {file ? "Choose another file…" : "Choose return file…"}
            </Button>
            {file && <span className="break-all">{file.name}</span>}
          </div>
        </>
      )}
      {problem && <p role="alert" className="text-destructive">{problem}</p>}
      {applied && (
        <p ref={result} tabIndex={-1} role="status">
          {applied.undone
            ? "Undone. The scene is as it was before the return."
            : `Applied ${applied.count} ${applied.count === 1 ? "change" : "changes"} as scene revision ${applied.revision}.`}
          {!applied.undone && !canUndo && !busy && " The scene has changed since, so undo is no longer offered here."}
        </p>
      )}
      {canUndo && (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void undo()}>
          Undo these changes
        </Button>
      )}
      {view && (
        <>
          <p role="status">
            {ready.length} can be accepted · {conflicts} changed in both · {local} changed here only · {attention} held
          </p>
          {objects.map((id) => (
            <article key={id} aria-label={`${names.get(id)} (${id})`} className="border p-2 space-y-2">
              <h4 className="font-bold break-words">
                {names.get(id)} <span className="font-normal text-muted-foreground">{id}</span>
              </h4>
              {compared.filter((f) => f.occurrenceId === id).map((f) => {
                const field = f.field!, key = keyOf(id, field), on = accepted.has(key);
                return (
                  <div key={field} role="group" aria-label={fieldName[field]} className="border-t pt-2 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>{fieldName[field]}</span>
                      {label(f)}
                    </div>
                    <dl className="grid grid-cols-[5rem_1fr] gap-x-2 gap-y-1 sm:grid-cols-3">
                      {([["Sent", f.before], ["Current", f.current], ["Returned", f.returned]] as const).map(([heading, value]) => (
                        <div key={heading} className="contents sm:block">
                          <dt className="text-muted-foreground">{heading}</dt>
                          <dd className={`break-words ${f.state === "ready" && heading === (on ? "Returned" : "Current") ? "text-primary" : ""}`}>
                            {show(field, value, units, materials)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    {f.state === "ready" ? (
                      <div className="flex flex-wrap gap-1">
                        <Button size="sm" variant={on ? "ghost" : "secondary"} aria-pressed={!on} disabled={busy} onClick={() => set(key, false)}>
                          Keep current
                        </Button>
                        <Button size="sm" variant={on ? "secondary" : "ghost"} aria-pressed={on} disabled={busy} onClick={() => set(key, true)}>
                          Accept returned
                        </Button>
                      </div>
                    ) : f.state === "hold" ? (
                      <p className="text-muted-foreground">{held[f.reason]}</p>
                    ) : f.state === "conflict" ? (
                      <p className="text-muted-foreground">To use the returned value, set it on the object in Studio.</p>
                    ) : null}
                  </div>
                );
              })}
            </article>
          ))}
          {(problems.length > 0 || mappings.length > 0) && (
            <section aria-label="Returned objects that need attention" className="space-y-2">
              <h4 className="font-bold">Needs attention</h4>
              <ul className="space-y-2">
                {mappings.map((m) => (
                  <li key={`mapped-${m.row}`} className="border p-2 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Returned item {m.row + 1}
                      {rows?.[m.row]?.properties?.name ? ` “${rows[m.row].properties!.name}”` : ""} is matched by you to {names.get(m.id)} ({m.id}).
                    </span>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMappings((all) => all.filter((x) => x.row !== m.row))}>
                      Remove match
                    </Button>
                  </li>
                ))}
                {problems.map((f) => {
                  const returnedName = f.row === null ? undefined : rows?.[f.row]?.properties?.name;
                  return (
                    <li key={`${f.row}`} className="border p-2 space-y-1">
                      <p>
                        {f.occurrenceId && names.has(f.occurrenceId)
                          ? `${names.get(f.occurrenceId)} (${f.occurrenceId})`
                          : `Returned item ${f.row! + 1}${returnedName ? ` “${returnedName}”` : ""}`}
                      </p>
                      <p className="text-muted-foreground">{held[f.reason]}</p>
                      {LOST.has(f.reason) && (
                        <label className="flex flex-wrap items-center gap-2">
                          Match to
                          <select
                            className="h-7 max-w-full rounded-sm border bg-background px-1 font-mono text-xs"
                            value=""
                            disabled={busy || !omitted.length}
                            onChange={(e) => e.target.value && setMappings((all) => [...all, { row: f.row!, id: e.target.value }])}
                          >
                            <option value="">{omitted.length ? "Not matched" : "Every sent object is already in the return"}</option>
                            {omitted.map((o) => (
                              <option key={o.occurrenceId} value={o.occurrenceId!}>
                                {names.get(o.occurrenceId!)} ({o.occurrenceId})
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {(same.length > 0 || omitted.length > 0) && (
            <details>
              <summary>
                {same.length} already the same · {omitted.length} not in the return
              </summary>
              {omitted.length > 0 && (
                <p className="mt-1 break-words text-muted-foreground">
                  Kept as they are, because leaving an object out is not a deletion:{" "}
                  {omitted.map((o) => `${names.get(o.occurrenceId!)} (${o.occurrenceId})`).join(", ")}.
                </p>
              )}
              {same.length > 0 && (
                <p className="mt-1 break-words text-muted-foreground">
                  Same in the scene:{" "}
                  {same.map((f) => `${names.get(f.occurrenceId!)} (${f.occurrenceId}) ${fieldName[f.field!].toLowerCase()}`).join(", ")}.
                </p>
              )}
            </details>
          )}
          {along.names.length > 0 && (
            <p role="status">Moves with its lighting bar, though not changed in the return: {along.names.join(", ")}.</p>
          )}
          {ready.length > 0 && why && <p id={whyId} className="text-muted-foreground">{why}</p>}
        </>
      )}
      <div className="flex flex-wrap items-center gap-1">
        {ready.length > 0 && (
          <>
            <Button size="sm" disabled={busy || !!why} aria-describedby={why ? whyId : undefined} onClick={() => void apply()}>
              {busy ? "Applying…" : `Apply ${accepted.size} to the scene`}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || accepted.size === ready.length}
              onClick={() => setAccepted(new Set(ready.map((c) => keyOf(c.id, c.field))))}
            >
              Accept all {ready.length}
            </Button>
          </>
        )}
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </section>
  );
}
