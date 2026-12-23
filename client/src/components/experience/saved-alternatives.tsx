import { useId, useState } from "react";
import type { Scene } from "@shared/scene";
import {
  previewSavedAlternatives, savedAlternativeEdit, type SavedAlternativePreview,
} from "@shared/spatial-eval/saved-alternatives";
import { Button } from "@/components/ui/button";
import { formatLength } from "@/lib/units";
import { useShortcut } from "@/lib/shortcuts";
import type { Vec2 } from "@shared/lens/geometry";

const line = (points: Vec2[]) => points.map(({ x, z }) => `${x},${z}`).join(" ");

function RouteComparison({ preview, after }: { preview: SavedAlternativePreview; after: Vec2[] }) {
  const title = useId();
  const all = preview.rooms.flatMap(room => room.outline);
  const xs = all.map(p => p.x), zs = all.map(p => p.z);
  const minX = Math.min(...xs), minZ = Math.min(...zs);
  return <figure className="space-y-1">
    <svg role="img" aria-labelledby={title} className="h-28 w-full rounded border bg-background"
      viewBox={`${minX - 0.5} ${minZ - 0.5} ${Math.max(...xs) - minX + 1} ${Math.max(...zs) - minZ + 1}`}>
      <title id={title}>Saved and proposed routes within the authored room outlines</title>
      {preview.rooms.map(room => (
        <polygon key={room.id} points={line(room.outline)} fill="none" stroke="currentColor"
          className="text-muted-foreground" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      ))}
      <polyline points={line(preview.beforePath)} fill="none" stroke="currentColor"
        className="text-foreground" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <polyline points={line(after)} fill="none" stroke="currentColor" strokeDasharray="5 3"
        className="text-primary" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
    <figcaption>Saved route solid · proposed route dashed</figcaption>
  </figure>;
}

export function SavedAlternatives({ scene, routeId, routeName, disabled, onApply }: {
  scene: Scene;
  routeId: string;
  routeName: string;
  disabled: boolean;
  onApply: (edit: ReturnType<typeof savedAlternativeEdit>) => void;
}) {
  const [preview, setPreview] = useState<SavedAlternativePreview>();
  const [choice, setChoice] = useState("");
  const [error, setError] = useState("");
  const current = preview?.candidates.find(candidate => candidate.id === choice);
  const stale = !!preview && (preview.sceneId !== scene.id || preview.revision !== scene.revision);
  function compare() {
    try {
      const result = previewSavedAlternatives(scene, routeId);
      setPreview(result);
      setChoice(result.candidates[0]?.id ?? "");
      setError("");
    } catch (failure) {
      setPreview(undefined);
      setError(failure instanceof Error ? failure.message : "Alternatives could not be calculated.");
    }
  }
  function apply() {
    if (!current || !preview || stale || disabled) return;
    try {
      onApply(savedAlternativeEdit(scene, preview, current.id));
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The alternative could not be applied.");
    }
  }
  useShortcut({ id: `studio-alternatives-compare-${routeId}`, label: `Compare alternatives for ${routeName}`, key: "", group: "Journey", enabled: () => !disabled, run: compare });
  useShortcut({ id: `studio-alternatives-apply-${routeId}`, label: `Apply alternative for ${routeName}`, key: "", group: "Journey", enabled: () => !!current && !stale && !disabled, run: apply });
  return <div className="space-y-2" data-testid="saved-route-alternatives">
    <Button size="sm" variant="outline" disabled={disabled} onClick={compare}>Compare route alternatives</Button>
    {error && <p role="alert">{error}</p>}
    {preview?.reason && <p role="status">{preview.reason} Edit the route or its target width, then compare again.</p>}
    {preview && preview.candidates.length > 0 && <div className="space-y-2">
      <label className="flex flex-wrap items-center gap-2">
        Route alternative
        <select className="rounded border bg-background p-1" value={choice} onChange={e => setChoice(e.target.value)} disabled={disabled || stale}>
          {preview.candidates.map((candidate, i) => (
            <option key={candidate.id} value={candidate.id}>{i + 1}. {formatLength(candidate.metres, "metric", 2)} · {candidate.moved.length} moved</option>
          ))}
        </select>
      </label>
      {current && <div>
        <p>{formatLength(preview.beforeM, "metric", 2)} saved → {formatLength(current.metres, "metric", 2)} proposed</p>
        <RouteComparison preview={preview} after={current.path} />
        <p>Doorways in first-use order</p>
        <ol className="pl-5 list-decimal">{current.doors.map(door => (
          <li key={door.id}>{scene.objects.find(o => o.id === door.id)?.name ?? door.id} · {formatLength(door.widthM, "metric", 3)}</li>
        ))}</ol>
        <p>{current.moved.length ? `Moves ${current.moved.map(id => scene.objects.find(o => o.id === id)?.name ?? id).join(", ")}` : "No objects move"}</p>
        {preview.locked.length > 0 && <p>Locked objects stay in place.</p>}
      </div>}
      {stale && <p role="status">Scene changed. Compare again before applying.</p>}
      <Button size="sm" disabled={!current || disabled || stale} onClick={apply}>Apply alternative</Button>
    </div>}
  </div>;
}
