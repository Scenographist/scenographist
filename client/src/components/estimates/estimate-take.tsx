import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { moveToTake, untieFromTake, type TakeMove } from "@shared/estimate-components";
import type { ProjectEstimate } from "@shared/project-estimates";
import type { ComponentCategory, RevisionDelta } from "@shared/revision-components";
import type { Scene } from "@shared/scene";
import type { Take } from "@shared/takes";

const kinds: [ComponentCategory, string][] = [["furniture", "Furniture"], ["structure", "Structure"], ["equipment", "Equipment"]];
const selectClass = "block min-h-9 w-full rounded-md border border-input bg-background px-2 text-sm";
const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

function report({ kept, reprice, added, removed }: TakeMove) {
  return [
    kept && `${count(kept, "line")} kept with ${kept === 1 ? "its" : "their"} terms.`,
    reprice.length && `Price again, because the piece changed: ${reprice.join(", ")}.`,
    added && `${count(added, "line")} added without a price.`,
    removed.length && `Taken off, because the piece is gone: ${removed.join(", ")}.`,
  ].filter(Boolean).join(" ") || "Nothing changed.";
}

/** Fill an estimate from the pieces of a frozen take, or move it to a later one (#572). */
export function EstimateTake({ projectId, draft, onChange }: { projectId: string; draft: ProjectEstimate; onChange: (next: ProjectEstimate) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState("");
  const [takeId, setTakeId] = useState("");
  const [chosen, setChosen] = useState<ComponentCategory[]>(kinds.map(([kind]) => kind));
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);
  const tied = draft.take, sceneId = tied?.sceneId ?? picked;
  const scenes = useQuery<Scene[]>({ queryKey: [`/api/projects/${projectId}/scenes`], enabled: open });
  const takes = useQuery<{ takes: Take[] }>({ queryKey: [`/api/scenes/${sceneId}/takes`], enabled: open && !!sceneId });
  const list = takes.data?.takes ?? [], current = list.find(take => take.id === tied?.takeId);
  const apply = async () => {
    setBusy(true);
    setSaid(null);
    try {
      const delta = (await (await apiRequest("GET", `/api/takes/${tied?.takeId ?? takeId}/components/${takeId}`)).json()) as RevisionDelta;
      const move = moveToTake(draft, delta, chosen, () => crypto.randomUUID());
      onChange(move.estimate);
      setSaid({ text: report(move) });
      setTakeId("");
    } catch (error) {
      setSaid({ failed: true, text: error instanceof RangeError ? error.message : "The pieces of that take could not be read. Your edits are still here." });
    } finally { setBusy(false); }
  };
  return <details className="rounded-md border p-3" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer">Pieces of a take{current && ` · ${current.name}`}</summary>
    <div className="mt-3 space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">{tied
        ? "Move to another take of this scene. Pieces that are the same keep their price. Pieces that changed need a new one."
        : "Make one line for each piece of a frozen take. Lines start without a price."}</p>
      {(scenes.isError || takes.isError) && <div role="alert" className="flex flex-wrap items-center gap-2">
        <span>{tied && takes.isError ? "The scene of this take could not be opened." : "Scenes and takes are unavailable."}</span>
        <Button type="button" size="sm" variant="outline" onClick={() => { void scenes.refetch(); if (sceneId) void takes.refetch(); }}>Retry</Button>
      </div>}
      <div className="grid gap-3 sm:grid-cols-2">
        {!tied && <label className="space-y-1 text-xs">Scene
          <select className={selectClass} value={picked} disabled={busy || !scenes.data} onChange={event => { setPicked(event.target.value); setTakeId(""); }}>
            <option value="">{scenes.data && !scenes.data.length ? "No scene in this project" : "Choose a scene"}</option>
            {scenes.data?.map(scene => <option key={scene.id} value={scene.id}>{scene.title}</option>)}
          </select></label>}
        <label className="space-y-1 text-xs">Take
          <select className={selectClass} value={takeId} disabled={busy || !takes.data} onChange={event => setTakeId(event.target.value)}>
            <option value="">Choose a take</option>
            {list.map(take => <option key={take.id} value={take.id} disabled={take.id === tied?.takeId}>{take.number} · {take.name}{take.id === tied?.takeId ? " · in use" : ""}</option>)}
          </select></label>
      </div>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-2" aria-describedby={tied ? `${id}-new` : undefined}>
        <legend className="mb-1 text-xs">{tied ? "New pieces to add" : "Pieces to include"}</legend>
        {kinds.map(([kind, name]) => <label key={kind} className="inline-flex min-h-9 items-center gap-2">
          <input type="checkbox" checked={chosen.includes(kind)} disabled={busy}
            onChange={event => setChosen(event.target.checked ? [...chosen, kind] : chosen.filter(item => item !== kind))} />{name}</label>)}
      </fieldset>
      {tied && <p id={`${id}-new`} className="text-xs text-muted-foreground">Pieces already in the estimate move whatever is chosen here.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={!takeId || busy || (!tied && !chosen.length)} onClick={() => void apply()}>{busy ? "Reading…" : tied ? "Move to this take" : "Add pieces"}</Button>
        {tied && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { onChange(untieFromTake(draft)); setSaid({ text: "The lines are kept, without the take." }); }}>Separate from the take</Button>}
      </div>
      <p role={said?.failed ? "alert" : "status"} className={said?.failed ? "text-destructive" : ""}>{said?.text}</p>
    </div>
  </details>;
}
