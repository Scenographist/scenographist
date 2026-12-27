/**
 * The scene's own record of accepted changes (GET /api/scenes/:id/ops), newest
 * first, with the take saved at a revision. It holds what the server still
 * keeps, so the list says where it starts and does not claim to be complete.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { MAX_SCENE_LOG, type Scene, type SceneLog, type SceneOp } from "@shared/scene";
import type { Take } from "@shared/takes";
import { describeHistoryOps } from "@/components/studio/scene-history";
import { Button } from "@/components/ui/button";
import { serverReason } from "@/lib/request-reason";
import { useDisplayUnits } from "@/lib/units";

const FIRST = 20, NAMED_OPS = 3;
/** Where a change came from, in the words the app uses. Any other source is shown as recorded. */
const tools: Record<string, string> = {
  http: "Studio", takes: "Takes", rail: "Command rail", mcp: "Connected app", replace: "Whole scene",
  "breakdown-confirm": "Brief breakdown", materials: "Materials", "image-layout": "Image layout",
  parts: "Model parts", worlds: "Worlds", "cad-apply": "CAD editor", "receiver drop": "Returned file",
};
const verbs: Record<SceneOp["type"], string> = {
  add: "added", remove: "removed", move: "moved", resize: "resized", rotate: "turned", rename: "renamed", reparent: "moved to another group:",
  "set params": "changed details of", "set status": "changed the status of", "set role": "changed the role of", "set asset": "changed the model of",
  "set material": "changed the material of", "set notes": "changed the notes on", "set visible": "showed or hid", "set locked": "locked or unlocked",
  "set scene setting": "changed the scene setting",
};
/** The Current and Approved marks and the contact sheet's camera: kept in the scene, but no change to it. */
const isMark = (op: SceneOp) => op.type === "set scene setting" && op.key === "takes";

/** The changes to show, newest first, in words. */
export function historyRows(log: SceneLog[], scene: Pick<Scene, "objects">, takes: Take[]) {
  const names = new Map<string, string>();
  for (const { ops } of log) for (const op of ops) {
    if (op.type === "add") names.set(op.object.id, op.object.name);
    if (op.type === "rename") names.set(op.id, op.name);
  }
  for (const o of scene.objects) names.set(o.id, o.name);
  const name = (id: string) => names.get(id) ?? "an object that is no longer in the scene";
  return log.flatMap((entry) => {
    const ops = entry.ops.filter((op) => !isMark(op));
    if (!ops.length && !entry.snapshotRequired) return [];
    // Some carry a job's id after a colon.
    const source = entry.source.split(":")[0];
    let what: string;
    if (entry.snapshotRequired && entry.source === "takes") {
      // A restore is followed by the row that marks its take Current.
      const mark = log.find((e) => e.revision === entry.revision + 1)?.ops.find(isMark);
      const id = mark?.type === "set scene setting" ? (mark.value as { currentTakeId?: string } | null)?.currentTakeId : undefined;
      const take = takes.find((t) => t.id === id);
      what = take ? `restored Take ${take.number}` : "restored a take";
    } else {
      const more = ops.length - NAMED_OPS;
      what = ops.length
        ? describeHistoryOps(log, { ...entry, ops: ops.slice(0, NAMED_OPS) }, name, (type) => verbs[type]) + (more > 0 ? ` and ${more} more` : "")
        : "replaced the scene's size or settings";
    }
    return [{
      revision: entry.revision, time: entry.time, what: what.charAt(0).toUpperCase() + what.slice(1),
      tool: tools[source] ?? source, take: takes.find((t) => t.sceneRevision === entry.revision)?.number,
    }];
  }).sort((x, y) => y.revision - x.revision);
}

export function SceneHistoryList({ scene, takes }: { scene: Scene; takes: Take[] }) {
  useDisplayUnits();
  const [all, setAll] = useState(false);
  // Studio reads this again when the scene's revision changes.
  const history = useQuery<SceneLog[]>({ queryKey: [`/api/scenes/${scene.id}/ops?since=0`], staleTime: 0 });
  const rows = history.data && historyRows(history.data, scene, takes);
  const oldest = history.data?.length ? Math.min(...history.data.map((e) => e.revision)) : 1;
  const shown = all ? rows : rows?.slice(0, FIRST);
  return (
    <section aria-labelledby="takes-history" className="space-y-2 text-xs">
      <h3 id="takes-history" className="font-serif text-lg">History of changes</h3>
      <p className="text-muted-foreground">
        The last {MAX_SCENE_LOG} saved changes at most, and fewer when they are large. Older changes are not kept
        {oldest > 1 ? `: this list starts at revision ${oldest}` : ""}. Revisions that only mark a take as Current or Approved are left out.
      </p>
      {history.isLoading && <p role="status">Loading history…</p>}
      {history.error && (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p>{rows ? "The history could not be read again, so this list may be out of date" : "The history could not be read"}: {serverReason(history.error.message)}</p>
          <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={history.isFetching} onClick={() => void history.refetch()}>Retry</Button>
        </div>
      )}
      {rows?.length === 0 && <p>No changes to show.</p>}
      {!!shown?.length && (
        <table className="w-full border text-left" aria-labelledby="takes-history">
          <thead className="text-muted-foreground">
            <tr>{["Revision", "When", "What changed", "Take"].map((title) => <th key={title} scope="col" className="p-2 font-normal max-sm:px-1">{title}</th>)}</tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.revision} className="border-t align-top">
                <th scope="row" className="p-2 font-normal max-sm:px-1">{row.revision}</th>
                <td className="p-2 max-sm:px-1"><time dateTime={row.time}>{new Date(row.time).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</time></td>
                <td className="p-2 [overflow-wrap:anywhere] max-sm:px-1">{row.what}<span className="block text-muted-foreground">{row.tool}</span></td>
                <td className="p-2 max-sm:px-1">{row.take !== undefined && `Saved as Take ${row.take}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows && rows.length > FIRST && (
        <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? `Show the last ${FIRST}` : `Show all ${rows.length} changes`}
        </Button>
      )}
    </section>
  );
}
