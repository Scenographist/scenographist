// Try an orbit for a shot before saving it (#578).
import { useState } from "react";
import type { Scene } from "@shared/scene";
import type { OrbitResult, PathReport } from "@shared/lens/film/path-preview";
import { Button } from "@/components/ui/button";
import { formatLength } from "@/lib/units";
import { NumberField, download, slug } from "./common";

export type OrbitDraft = { shot: string; pivot: string; sweep: number };
const percent = (s: number) => `${Math.round(s * 100)}%`;

export function PathPreview({ scene, shotId, number, draft, orbit, report, disabled, onDraft, onSave, onUndo }: {
  scene: Scene; shotId: string; number: number; draft: OrbitDraft | null; orbit: OrbitResult | null; report: PathReport | null; disabled: boolean;
  onDraft: (draft: OrbitDraft | null) => void; onSave: () => void; onUndo: (() => void) | null;
}) {
  const [pivot, setPivot] = useState(""), [sweep, setSweep] = useState(90);
  const name = (id: string) => scene.objects.find(o => o.id === id)?.name ?? "Missing object";
  const choices = scene.objects.filter(o => o.kind !== "camera" && o.visible);
  return (
    <details className="text-xs">
      <summary className="min-h-9 cursor-pointer py-2">Try an orbit</summary>
      <div className="space-y-2">
        <label className="block">Turn around
          <select className="mt-1 w-full min-h-9 border rounded-sm bg-background p-1" value={pivot} onChange={e => { setPivot(e.target.value); onDraft(null); }}>
            <option value="">Choose an object</option>
            {choices.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
        <NumberField label="Turn (degrees)" value={sweep} min={-360} max={360} step={15} onCommit={value => { setSweep(value); onDraft(null); }} />
        <Button size="sm" variant="outline" disabled={!pivot} onClick={() => onDraft({ shot: shotId, pivot, sweep })}>Preview orbit</Button>
        {onUndo && !draft && <p role="status">Orbit saved. <Button size="sm" variant="ghost" disabled={disabled} onClick={onUndo}>Undo orbit</Button></p>}
        {draft && orbit && !orbit.ok && <p role="status">{orbit.reason}</p>}
        {draft && orbit?.ok && report && (
          <section aria-label={`Orbit preview for shot ${number}`} className="space-y-2 border rounded-sm p-2">
            <p>{formatLength(report.length_m, undefined, 2)} around {name(draft.pivot)} at {formatLength(orbit.radius_m, undefined, 2)}. Not saved.</p>
            <p>{report.seam.meets ? "Loop: the last frame matches the first. Drop one of them when looping."
              : `Loop: the end is ${formatLength(report.seam.gap_m, undefined, 2)} and ${report.seam.aim_deg.toFixed(1)}° away from the start, so looping would jump.`}</p>
            {report.marks.length > 0 && <ul aria-label="Marks" className="list-inside list-disc">
              {report.marks.map(m => <li key={`${m.role} ${m.objectId}`}>
                {m.inFrame === null ? `${m.role} mark is missing` : `${name(m.objectId)} (${m.role}): in frame for ${percent(m.inFrame)} of the path, closest ${formatLength(m.nearest_m!, undefined, 2)}${m.newlyLost ? ". The saved shot keeps it in frame throughout" : ""}`}
              </li>)}
            </ul>}
            {report.cues.length > 0 && <ul aria-label="Cues on the path" className="list-inside list-disc">
              {report.cues.map(c => <li key={c.cueId}>{c.label ?? c.cueId}: frame {c.frame}, {percent(c.s)} along{c.waitsForGo ? ", waits for Go" : ""}</li>)}
            </ul>}
            <div className="flex flex-wrap gap-1">
              <Button size="sm" disabled={disabled} onClick={onSave}>Save to shot</Button>
              <Button size="sm" variant="ghost" onClick={() => onDraft(null)}>Discard</Button>
              <Button size="sm" variant="ghost" onClick={() => download(
                JSON.stringify({ ...report, pivot: { objectId: draft.pivot, sweep_deg: draft.sweep, radius_m: orbit.radius_m } }, null, 2),
                `${slug(scene)}-shot-${number}-path.json`, "application/json")}>Download record</Button>
            </div>
            <details><summary className="min-h-9 cursor-pointer py-2">What this does not cover</summary>
              <ul className="list-inside list-disc">{report.unsupported.map(text => <li key={text}>{text}</li>)}<li>Whether something hides a mark is not checked.</li></ul>
            </details>
          </section>
        )}
      </div>
    </details>
  );
}
