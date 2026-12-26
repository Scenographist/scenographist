import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { journeyBeatSchema, journeyViews, readJourneyView, VISIT_CAMERAS_WRITABLE, type JourneyBeat, type JourneyCue, type JourneyRoute, type JourneyView } from "@shared/lens/experience/journey-views";
import { cueTick, formatTimecode } from "@shared/playback/authoring";
import { scoreOf } from "@shared/playback/score";
import type { Scene } from "@shared/scene";

export function JourneyBeatEditor({ scene, route, stopId, blocked, save, onCue, cameraLinks = VISIT_CAMERAS_WRITABLE }: {
  scene: Scene;
  route: JourneyRoute;
  stopId: string;
  blocked: boolean;
  save: (beat: JourneyBeat) => Promise<void>;
  onCue?: (cue: JourneyCue) => void;
  /** Offers the camera picker. A link already saved is shown, used and kept either way. */
  cameraLinks?: boolean;
}) {
  const stored = route.beats?.find(beat => beat.stopId === stopId);
  const [view, setView] = useState<JourneyView>("game");
  const editorSummary = useRef<HTMLElement>(null);
  const [error, setError] = useState("");
  const projection = readJourneyView(scene, route, view);
  const stop = projection.stops.find(row => row.stopId === stopId)!;
  const score = scoreOf(scene);
  const cues = score.status === "ok" ? score.score.cues.filter(cue => cue.stopId === stopId) : [];
  const cue = cues.find(cue => cue.id === stored?.cueId);
  const cameras = scene.objects.filter(object => object.kind === "camera");
  const camera = cameras.find(object => object.id === stored?.cameraId);
  const url = () => {
    const href = URL.createObjectURL(new Blob([JSON.stringify(projection, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = href;
    link.download = `journey-${view}-r${scene.revision}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  };
  const selectStyle = "block min-h-9 w-full rounded-md border border-input bg-background px-2";
  return <div className="mt-2 space-y-2">
      {stored?.cameraId && <p>3D camera · {camera ? camera.name || camera.id : `Unavailable (${stored.cameraId})`}</p>}
      {stored?.cueId && (cue && score.status === "ok" && cueTick(cue) <= score.score.durationTicks ? (
        <div className="space-y-1">
          <p>Cue {cue.label || cue.id} · {cue.trigger.type === "zone-entry" && "earliest "}{formatTimecode(cueTick(cue), score.score.frameRate)}</p>
          {onCue && <Button type="button" variant="outline" size="sm" onClick={() => onCue({ stopId, cueId: cue.id })}>Open cue in Rehearsal</Button>}
        </div>
      ) : <p>Cue unavailable · {stored.cueId}</p>)}
      <label className="block">Journey interpretation
        <select className={selectStyle} value={view} onChange={event => setView(event.target.value as JourneyView)}>
          {Object.entries(journeyViews).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <div aria-live="polite" data-testid="journey-view">
        <p>Visit {stop.order} · {stop.stopId}</p>
        {stop.beat && <p>{stop.beat.intent} · {stop.beat.viewpoint} · {stop.beat.reveal}</p>}
        {stop.branch && <p>Optional player branch to {stop.branch}. Player arrival sets the pace.</p>}
        {stop.frame !== null && <p>Cut at frame {stop.frame}, tick {stop.tick} · {stop.frameRate?.num}/{stop.frameRate?.den} fps · {stop.cueId}</p>}
        {view === "stage" && stop.cueId && <p>Stand by for manual Go · {stop.cueId}</p>}
        {stop.alternative && <p>Authored step-free alternative · {stop.alternative}</p>}
        {stop.unsupported.map(reason => <p className="text-muted-foreground" key={reason}>{reason}</p>)}
      </div>
      <Button type="button" variant="outline" size="sm" onClick={url}>Download view JSON</Button>
      <details>
        <summary ref={editorSummary} className="cursor-pointer">Edit selected beat</summary>
        <form key={JSON.stringify(stored)} className="mt-2 space-y-2" onSubmit={event => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const value = (name: string) => String(fields.get(name) ?? "").trim() || null;
          const duration = value("duration");
          const cameraId = cameraLinks ? String(fields.get("camera") ?? "") || undefined : stored?.cameraId;
          const parsed = journeyBeatSchema.safeParse({
            stopId, intent: value("intent"), viewpoint: value("viewpoint"), cameraId, reveal: value("reveal"),
            durationTicks: duration === null ? null : Number(duration), cueId: value("cue"),
            skipToStopId: value("branch"), stepFreeAlternative: value("alternative"),
          });
          if (!parsed.success) {
            setError("Enter an audience action, viewpoint and valid whole tick duration.");
            return;
          }
          setError("");
          // The saved values replace the form. Keep focus on its stable disclosure.
          editorSummary.current?.focus();
          void save(parsed.data);
        }}>
          <label className="block">Audience action<Input name="intent" required maxLength={200} defaultValue={stored?.intent} /></label>
          <label className="block">Point of view<Input name="viewpoint" required maxLength={200} defaultValue={stored?.viewpoint} /></label>
          {cameraLinks && (cameras.length > 0 || stored?.cameraId) && <label className="block">3D camera
            <select className={selectStyle} name="camera" defaultValue={stored?.cameraId ?? ""}>
              <option value="">None</option>
              {stored?.cameraId && !camera && <option value={stored.cameraId}>Unavailable · {stored.cameraId}</option>}
              {cameras.map(object => <option key={object.id} value={object.id}>{object.name || object.id}</option>)}
            </select>
          </label>}
          <label className="block">Reveal
            <select className={selectStyle} name="reveal" defaultValue={stored?.reveal ?? "hold"}>
              <option value="hold">Hold</option><option value="conceal">Conceal</option><option value="reveal">Reveal</option>
            </select>
          </label>
          <label className="block">Planned duration (ticks)<Input name="duration" type="number" min={0} step={1} defaultValue={stored?.durationTicks ?? ""} /></label>
          <label className="block">Saved score cue
            <select className={selectStyle} name="cue" defaultValue={stored?.cueId ?? ""}>
              <option value="">None</option>
              {stored?.cueId && !cues.some(cue => cue.id === stored.cueId) && <option value={stored.cueId}>Missing cue · {stored.cueId}</option>}
              {cues.map(cue => <option key={cue.id} value={cue.id}>{cue.label || cue.id}</option>)}
            </select>
          </label>
          <label className="block">Optional player branch
            <select className={selectStyle} name="branch" defaultValue={stored?.skipToStopId ?? ""}>
              <option value="">None</option>
              {route.stopIds.map((id, i) => id === stopId ? null : <option value={id} key={id}>Visit {i + 1} · {id}</option>)}
            </select>
          </label>
          <label className="block">Step-free alternative<Input name="alternative" maxLength={200} defaultValue={stored?.stepFreeAlternative ?? ""} /></label>
          {error && <p role="alert">{error}</p>}
          <Button type="submit" variant="outline" size="sm" disabled={blocked}>Save beat</Button>
        </form>
      </details>
    </div>;
}
