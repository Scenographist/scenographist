/** The scene's start point, and what can be reached from it (#1228), inside the walk. */
import { useEffect, useRef, useState } from "react";
import type { Scene, SceneOp } from "@shared/scene";
import { reachReport, type ReachReport, type ReachRow } from "@shared/lens/games/navigation";
import type { Player } from "@shared/lens/games/play";
import { PLAY_START_KEY, playStartAt, playStartOf } from "@shared/lens/games/play-start";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Input = Parameters<typeof reachReport>[0];
function check(scene: Input): { report: Promise<ReachReport | null>; cancel: () => void } {
  const input: Input = { objects: scene.objects, bounds: scene.bounds, settings: scene.settings, discipline: scene.discipline };
  if (typeof Worker === "undefined") return { report: Promise.resolve().then(() => reachReport(input)), cancel: () => {} };
  const worker = new Worker(new URL("./reach.worker.ts", import.meta.url), { type: "module" });
  const report = new Promise<ReachReport | null>((resolve, reject) => {
    worker.onmessage = (e) => { resolve(e.data); worker.terminate(); };
    worker.onerror = () => { reject(new Error("The check stopped.")); worker.terminate(); };
  });
  worker.postMessage(input);
  return { report, cancel: () => worker.terminate() };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
function summary({ rooms, objects }: ReachReport) {
  const part = (rows: ReachRow[], one: string) => {
    if (!rows.length) return [];
    const no = rows.filter((r) => r.reach === "no").length, stuck = rows.filter((r) => r.reach === "no way back").length, of = `of ${count(rows.length, one)}`;
    if (!no && !stuck) return [`${rows.length === 1 ? `the ${one}` : `all ${count(rows.length, one)}`} can be reached`];
    return [...(no ? [`no way found to ${no} ${of}`] : []), ...(stuck ? [`${stuck} ${of} ${stuck === 1 ? "has" : "have"} no way back`] : [])];
  };
  if (!rooms.length && !objects.length) return "There are no rooms or loose objects to check.";
  const text = [...part(rooms, "room"), ...part(objects, "object")].join("; ");
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}

export function WalkReach({ scene, mobile, disabled, onEdit, announce, at, quiet = false }: {
  scene: Scene;
  mobile: boolean;
  disabled: boolean;
  onEdit?: (ops: SceneOp[]) => void;
  announce: (text: string) => void;
  at: () => Player | null;
  /** What is said is also shown by the caller. */
  quiet?: boolean;
}) {
  const kept = playStartOf(scene);
  const [said, setSaid] = useState("");
  const [checking, setChecking] = useState(false);
  const [found, setFound] = useState<{ report: ReachReport | null; objects: Scene["objects"]; settings: Scene["settings"] } | null>(null);
  const running = useRef<(() => void) | null>(null);
  useEffect(() => () => running.current?.(), []);
  const say = (text: string) => { setSaid(text); announce(text); };

  const keep = () => {
    const now = at();
    if (!now || disabled || !onEdit) return;
    if (now.inAir) return say("Land first, then keep the start point.");
    onEdit([{ type: "set scene setting", key: PLAY_START_KEY, value: playStartAt(now) }]);
    say("Every walk of this scene now starts here, facing this way.");
  };
  const forget = () => {
    if (disabled || !onEdit) return;
    onEdit([{ type: "set scene setting", key: PLAY_START_KEY, value: null }]);
    say("The start point is gone. A walk starts at the visitor route or the front edge.");
  };
  const run = async () => {
    if (checking) return;
    setChecking(true);
    setSaid("");
    const { report, cancel } = check(scene);
    let live = true;
    running.current = () => { live = false; cancel(); };
    try {
      const got = await report;
      if (!live) return;
      setFound({ report: got, objects: scene.objects, settings: scene.settings });
      announce(got ? summary(got) : "There is no free place to stand in this scene.");
    } catch {
      if (live) say("The check stopped before it was done. Try again.");
    } finally {
      if (live) { setChecking(false); running.current = null; }
    }
  };

  const size = cn(mobile && "min-h-11 flex-1"), old = found && (found.objects !== scene.objects || found.settings !== scene.settings);
  const rows = found?.report ? [...found.report.rooms, ...found.report.objects].filter((r) => r.reach !== "yes") : [];
  return (
    <div role="group" aria-label="Start point and reach" className="space-y-1" data-testid="walk-reach">
      <p>{kept ? "This scene has its own start point." : "No start point is set, so a walk starts at the visitor route or the front edge."}</p>
      <div className="flex flex-wrap items-center gap-1">
        {onEdit && <Button type="button" size="sm" variant="outline" className={size} aria-disabled={disabled || undefined} onClick={keep}>Start walks here</Button>}
        {onEdit && kept && <Button type="button" size="sm" variant="ghost" className={size} aria-disabled={disabled || undefined} onClick={forget}>Remove start point</Button>}
        <Button type="button" size="sm" variant="outline" className={size} aria-disabled={checking || undefined} onClick={run}>{checking ? "Checking…" : "Check what can be reached"}</Button>
      </div>
      {said && !quiet && <p>{said}</p>}
      {found && (
        <div data-testid="reach-report">
          <p>{found.report ? summary(found.report) : "There is no free place to stand in this scene."}{old ? " The scene has changed since: check again." : ""}</p>
          {rows.length > 0 && (
            <ul aria-label="Not reached" className="max-h-32 overflow-y-auto [overflow-wrap:anywhere]" tabIndex={0}>
              {rows.map((r) => <li key={r.id}>{r.name}: {r.reach === "no" ? "no way found" : "no way back to the start"}</li>)}
            </ul>
          )}
          {found.report && <p className="text-muted-foreground">Checked from the start point with everything where the scene puts it, before any cue. A narrow gap can be missed, so “no way found” is not proof. A room has no height here: standing on a deck over it counts as being in it.</p>}
        </div>
      )}
    </div>
  );
}
