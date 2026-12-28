// Director's review of two shots: one large framing, a plan, and what a moved mark changes (#563).
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { lockViolation, validateScene, type Scene, type SceneObject, type SceneOp, type SceneViolation } from "@shared/scene";
import { aspectValue, filmSettings, type Shot } from "@shared/lens/film/schema";
import { cameraOptics, frustumCorners, ledWallCentreColumns, ledWallPoint } from "@shared/lens/film/optics";
import {
  frameShapes, readShot, readingKeys, shotCamera, shotWall, shotsUsing,
  type ReadingKey, type ShotReading,
} from "@shared/lens/film/shot-review";
import { cameraPrim, uniqueNames } from "@shared/export/usd";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ShotCard } from "@/components/ui/shot-card";
import { OWN_KEYS } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import { cn } from "@/lib/utils";
import { Footprints, NumberField, PlanSvg, SELECTION_COLOUR, assetUrl, pts } from "./common";

type Point = SceneObject["position"];
type Move = { id: string; position: Point };
/** The review moves a mark over the floor. The height stays whatever the scene has. */
type Draft = { id: string; x: number; z: number };
const length = (metres: number) => formatLength(metres, undefined, 2);
const at = (scene: Scene, id: string | undefined) => scene.objects.find((o) => o.id === id);
const same = (a: Point | undefined, b: Point) => !!a && Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-6;
const sameSpot = (a: Point | undefined, b: { x: number; z: number }) => !!a && Math.hypot(a.x - b.x, a.z - b.z) < 1e-6;
/** The scene with one mark somewhere else: what a saved move would give. */
const moved = (scene: Scene, move: Move | null): Scene =>
  move ? { ...scene, objects: scene.objects.map((o) => (o.id === move.id ? { ...o, position: move.position } : o)) } : scene;

/** An unsaved move outlives the dialog, the panel and a reload of this tab. */
const draftKey = (sceneId: string) => `film-review-move:${sceneId}`;
function readDraft(sceneId: string): Draft | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(draftKey(sceneId)) ?? "null");
    return typeof v?.id === "string" && [v.x, v.z].every(Number.isFinite)
      ? { id: v.id, x: v.x, z: v.z } : null;
  } catch {
    return null;
  }
}
function keepDraft(sceneId: string, move: Draft | null) {
  try {
    if (move) sessionStorage.setItem(draftKey(sceneId), JSON.stringify(move));
    else sessionStorage.removeItem(draftKey(sceneId));
  } catch {
    // Storage is full or off: the move still lives as long as the panel.
  }
}

const titles: Record<ReadingKey, string> = { eyeline: "Eyeline", focus: "Focus", wall: "Wall edge" };
function say(r: ShotReading, key: ReadingKey): string {
  const v = r[key];
  if (!v.ok) return v.reason;
  if (key === "eyeline" && r.eyeline.ok) return r.eyeline.angle_deg < 0.05 ? "Into the lens" : `${r.eyeline.angle_deg.toFixed(1)}° to camera ${r.eyeline.side}`;
  if (key === "focus" && r.focus.ok) {
    const e = r.focus.error_m;
    return Math.abs(e) < 0.005 ? "On the focus" : `${length(Math.abs(e))} ${e > 0 ? "behind" : "in front of"} the focus`;
  }
  if (r.wall.ok) return r.wall.margin_m === null ? "The wall has no edge" : r.wall.margin_m < 0
    ? `Past the ${r.wall.side} edge by ${length(-r.wall.margin_m)}` : `${length(r.wall.margin_m)} to the ${r.wall.side} edge`;
  return "";
}

export function ShotReview({ scene, open, onOpenChange, onEdit, disabled }: {
  scene: Scene; open: boolean; onOpenChange: (open: boolean) => void; onEdit: (ops: SceneOp[]) => void; disabled: boolean;
}) {
  const shots = filmSettings(scene).shots;
  const [picked, setPicked] = useState<[string | null, string | null]>([null, null]);
  const [side, setSide] = useState<0 | 1>(0);
  const [plan, setPlan] = useState(false);
  const [strip, setStrip] = useState(true);
  const [step, setStep] = useState(0.1);
  const [markId, setMarkId] = useState<string | null>(null);
  const [draft, setDraftState] = useState<Draft | null>(() => readDraft(scene.id));
  const [saved, setSaved] = useState<{ id: string; from: Point; to: Point; reached: boolean } | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const setDraft = (move: Draft | null) => {
    setDraftState(move);
    keepDraft(scene.id, move);
    setRefused(null);
  };
  useEffect(() => {
    setDraftState(readDraft(scene.id));
    setSaved(null);
    setRefused(null);
  }, [scene.id]);

  // A removed shot leaves its place to the next one not already shown.
  const first = shots.find((s) => s.id === picked[0]) ?? shots.find((s) => s.id !== picked[1]);
  const second = shots.find((s) => s.id === picked[1] && s.id !== first?.id) ?? shots.find((s) => s.id !== first?.id);
  const pair = [first, second].filter((s): s is Shot => !!s);
  const shot = pair[side] ?? pair[0];
  const choose = (id: string) => {
    const shown = pair.findIndex((s) => s.id === id);
    if (shown >= 0) return setSide(shown as 0 | 1);
    setPicked(side === 0 ? [id, second?.id ?? null] : [first?.id ?? null, id]);
  };

  const marks = Array.from(new Set(pair.flatMap((s) => (s.continuity?.marks ?? []).map((m) => m.objectId)))).flatMap((id) => at(scene, id) ?? []);
  const live = useMemo((): Move | null => {
    const spot = draft && at(scene, draft.id)?.position;
    return spot && !sameSpot(spot, draft) ? { id: draft.id, position: { ...spot, x: draft.x, z: draft.z } } : null;
  }, [scene, draft]);
  // An unsaved move is always the mark in hand, also when neither shown shot uses it.
  const mark = (live && at(scene, live.id)) || marks.find((m) => m.id === markId) || marks[0];
  const choices = mark && !marks.includes(mark) ? [mark, ...marks] : marks;
  const where = live?.position ?? mark?.position;
  const after = useMemo(() => moved(scene, live), [scene, live]);
  const affected = useMemo(() => new Set(live ? shotsUsing(scene, live.id).map((s) => s.id) : []), [scene, live]);
  const locked = mark && lockViolation(scene, mark, "move");

  const place = (position: Point) => {
    if (!mark) return;
    setSaved(null);
    setDraft(sameSpot(mark.position, position) ? null : { id: mark.id, x: position.x, z: position.z });
  };
  const nudge = (x: number, z: number, by = step) => {
    const round = (v: number) => Math.round(v * 1e6) / 1e6;
    if (where) place({ ...where, x: round(where.x + x * by), z: round(where.z + z * by) });
  };
  const save = () => {
    if (!live || !mark) return;
    // The same sentence can already be true of another object, so the objects count too.
    const key = (v: SceneViolation) => JSON.stringify([v.code, v.message, v.objectIds]);
    const known = new Set(validateScene(scene).map(key)), problem = validateScene(after).find((v) => !known.has(key(v)));
    if (problem) return setRefused(problem.message);
    onEdit([{ type: "move", id: live.id, position: live.position }]);
    setSaved({ id: live.id, from: mark.position, to: live.position, reached: false });
    setMarkId(live.id);
    setDraft(null);
  };
  // Follow a saved move into the scene, so one that comes back out can be tried again.
  const current = saved ? at(scene, saved.id)?.position : undefined;
  const arrived = !!saved && sameSpot(current, saved.to), left = !!saved?.reached && sameSpot(current, saved.from);
  useEffect(() => {
    if (arrived && !saved!.reached) setSaved({ ...saved!, reached: true });
  }, [arrived, saved]);

  // Walls are checked against the saved scene: moving a mark cannot change them. Read only while open.
  const columns = useMemo(() => new Map(open ? shots.map((s) => {
    const c = shotCamera(scene, s), w = shotWall(scene, s);
    return [s.id, c && w ? ledWallCentreColumns(c.camera, c.optics, w.wall, w.params) : null] as const;
  }) : []), [open, scene]);
  const coverage = (s: Shot) => {
    const c = columns.get(s.id);
    if (!c) return { full: false, text: s.continuity?.ledWallId ? "Wall not checked" : "No wall chosen" };
    return c.missed ? { full: false, text: `Wall misses ${c.missed} of ${c.count} columns` } : { full: true, text: "Wall fills the centre line" };
  };
  // Two cameras can share a name. The name in the USD file tells them apart, and stays with the camera.
  const exported = useMemo(() => {
    const cameras = scene.objects.filter((o) => o.kind === "camera");
    const prims = uniqueNames(cameras.map(cameraPrim));
    return new Map(cameras.map((c, i) => [c.id, { usd: prims[i].name, shared: cameras.some((o) => o !== c && o.name === c.name) }]));
  }, [scene]);
  const cameraName = (s: Shot) => {
    const camera = at(scene, s.cameraId), name = exported.get(s.cameraId);
    return !camera ? "missing camera" : name?.shared ? `${camera.name} (${name.usd} in USD)` : camera.name;
  };

  const readings = pair.map((s) => {
    const before = readShot(scene, s), next = live ? readShot(after, s) : before;
    return { shot: s, before, next, changed: readingKeys.filter((key) => say(before, key) !== say(next, key)) };
  });
  const looks = readings.map((r) => r.next.eyeline);
  const elsewhere = Array.from(affected).filter((id) => !pair.some((s) => s.id === id)).length;
  const optics = shot && shotCamera(scene, shot);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent {...OWN_KEYS} className="flex h-dvh max-w-none flex-col gap-3 overflow-y-auto p-3 sm:h-[94vh] sm:max-w-[min(1320px,96vw)] sm:p-5" data-testid="shot-review">
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="font-serif text-[24px] font-normal">Shot review</DialogTitle>
          <DialogDescription className="text-xs">Move a mark and see what changes in two shots. Nothing is saved until you choose Save move.</DialogDescription>
        </DialogHeader>
        {!shot ? (
          <p className="text-sm">No shots yet. Close this, select a camera and add a shot.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label="Shots under review" className="flex min-w-0 flex-wrap gap-1">
                {pair.map((s, i) => (
                  <Button key={s.id} size="sm" variant="outline" aria-pressed={s.id === shot.id} onClick={() => setSide(i as 0 | 1)}
                    className={cn("touch:min-h-11", s.id === shot.id && "border-primary bg-primary/10 text-primary")}>
                    Shot {s.number}{affected.has(s.id) ? " · changes" : ""}
                  </Button>
                ))}
              </div>
              <Button size="sm" variant="outline" className={cn("touch:min-h-11", plan && "border-primary bg-primary/10 text-primary")} aria-pressed={plan} onClick={() => setPlan((v) => !v)}>Plan</Button>
              {pair.length < 2 && <p className="text-xs text-muted-foreground">Add a second shot to compare.</p>}
            </div>
            <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
              <figure className="min-w-0 space-y-1">
                {plan
                  ? <ReviewPlan scene={scene} after={after} shot={shot} marks={choices} mark={mark} where={where} locked={!!locked} onPlace={(id, p) => { setMarkId(id); setSaved(null); setDraft({ id, x: p.x, z: p.z }); }} movable={(id) => !live || live.id === id} onNudge={nudge} />
                  : <Framing scene={scene} after={after} shot={shot} mark={live ? mark : undefined} />}
                <figcaption className="flex flex-wrap justify-between gap-x-3 text-[11px] text-muted-foreground">
                  <span>Shot {shot.number} · {cameraName(shot)}</span>
                  <span className={coverage(shot).full ? undefined : "text-amber-500"}>{coverage(shot).full ? "" : "Unresolved: "}{coverage(shot).text}</span>
                  <span>{plan ? "Drag the mark, or focus it and use the arrow keys." : "Outline of the blockout, not a render."}</span>
                </figcaption>
              </figure>
              <div className="min-w-0 space-y-3">
                <section aria-label="Move a mark" className="space-y-2">
                  {!mark || !where ? <p className="text-xs">These shots have no marks. Choose a performer, prop or eyeline mark under Continuity in the shot list.</p> : <>
                    <label className="block text-xs">Mark to move
                      <select className="mt-1 min-h-9 w-full rounded-sm border bg-background p-1 touch:min-h-11" value={mark.id} disabled={!!live} onChange={(e) => setMarkId(e.target.value)}>
                        {choices.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                      </select>
                    </label>
                    <div role="group" aria-label={`Move ${mark.name}`} className="grid grid-cols-4 gap-1">
                      {([["Left", -1, 0], ["Right", 1, 0], ["Back", 0, -1], ["Front", 0, 1]] as const).map(([name, x, z]) => (
                        <Button key={name} size="sm" variant="outline" className="px-1 touch:min-h-11" disabled={!!locked} aria-label={`${name} by ${length(step)}`} onClick={() => nudge(x, z)}>{name}</Button>
                      ))}
                    </div>
                    {locked && <p className="text-xs text-amber-500">{locked.code === "structure-locked" ? "The structure is locked." : `${mark.name} is locked.`} Unlock it to try a move.</p>}
                    {live && <p role="status" className="text-xs">
                      {mark.name} moved {length(Math.hypot(live.position.x - mark.position.x, live.position.y - mark.position.y, live.position.z - mark.position.z))}. Not saved.
                      {elsewhere > 0 && ` It is also used in ${elsewhere} other ${elsewhere === 1 ? "shot" : "shots"}.`}
                    </p>}
                    {refused && <p role="alert" className="text-xs text-destructive">Not saved: {refused}. Your move is still here.</p>}
                    <div className="flex flex-wrap gap-1">
                      <Button size="sm" className="touch:min-h-11" disabled={disabled || !live || !!locked} onClick={save}>Save move</Button>
                      <Button size="sm" variant="ghost" className="touch:min-h-11" disabled={!live} onClick={() => setDraft(null)}>Discard</Button>
                    </div>
                    {saved && arrived && <p role="status" className="text-xs">Move saved. <Button size="sm" variant="ghost" className="touch:min-h-11" disabled={disabled}
                      onClick={() => { onEdit([{ type: "move", id: saved.id, position: { ...saved.from, y: current!.y } }]); setSaved(null); }}>Undo move</Button></p>}
                    {saved && left && <p role="alert" className="text-xs">The move is no longer in the scene. <Button size="sm" variant="ghost" className="touch:min-h-11"
                      onClick={() => { setDraft({ id: saved.id, x: saved.to.x, z: saved.to.z }); setSaved(null); }}>Try it again</Button></p>}
                  </>}
                </section>
                {readings.map((r) => (
                  <section key={r.shot.id} aria-label={`Shot ${r.shot.number} readings`} className={cn("rounded-sm border p-2", r.shot.id === shot.id && "border-primary")}>
                    <h3 className="text-[11px] uppercase tracking-wider">Shot {r.shot.number}{live && !r.changed.length ? " · nothing here changes" : ""}</h3>
                    <dl className="mt-1 space-y-1 text-xs">
                      {readingKeys.map((key) => {
                        const changed = r.changed.includes(key);
                        return <div key={key} data-testid={`reading-${key}`} data-changed={changed || undefined}>
                          <dt className="text-muted-foreground">{titles[key]}{changed && <strong className="ml-2 text-foreground">Changed</strong>}</dt>
                          <dd>{changed && <><span className="sr-only">Was </span><s className="text-muted-foreground">{say(r.before, key)}</s><span className="sr-only">, now</span>{" "}</>}{say(r.next, key)}</dd>
                        </div>;
                      })}
                    </dl>
                    {r.next.inFrame === false && <p className="mt-1 text-xs text-amber-500">The mark is outside the frame.</p>}
                  </section>
                ))}
                {looks.length === 2 && looks[0].ok && looks[1].ok && <p className="text-xs" data-testid="eyeline-match">
                  {looks[0].side !== looks[1].side ? "The eyelines go to opposite sides, so the two shots face each other." : `Both eyelines go to camera ${looks[0].side}, so the two shots look the same way.`}
                </p>}
                <details className="text-xs">
                  <summary className="min-h-9 cursor-pointer py-2 touch:min-h-11">Lens and exact position</summary>
                  <div className="space-y-2">
                    {optics && shot && <LensDetails shot={shot} optics={optics.optics} next={readings.find((r) => r.shot.id === shot.id)!.next} usd={exported.get(shot.cameraId)?.usd} />}
                    {mark && where && <div className="grid grid-cols-2 gap-2">
                      <NumberField quantity="length" label="Mark X (m)" value={where.x} disabled={!!locked} onCommit={(x) => place({ ...where, x })} />
                      <NumberField quantity="length" label="Mark Z (m)" value={where.z} disabled={!!locked} onCommit={(z) => place({ ...where, z })} />
                    </div>}
                    <label className="block">Move by
                      <select className="mt-1 min-h-9 w-full rounded-sm border bg-background p-1" value={step} onChange={(e) => setStep(Number(e.target.value))}>
                        {[0.05, 0.1, 0.5].map((v) => <option key={v} value={v}>{length(v)}</option>)}
                      </select>
                    </label>
                    {shot.thumbnail && <figure>
                      <img src={assetUrl(shot.thumbnail)} alt={`Captured frame of shot ${shot.number}`} className="w-full rounded-sm" />
                      <figcaption className="text-muted-foreground">Captured earlier, for reference only.</figcaption>
                    </figure>}
                    <ul className="list-inside list-disc text-muted-foreground">
                      <li>Eyelines run between the centres of the marks, not from the eyes.</li>
                      <li>A dolly shot is read from its camera's set position.</li>
                      <li>Whether something hides a mark or the wall is not checked.</li>
                    </ul>
                  </div>
                </details>
              </div>
            </div>
            <section aria-label="Shots" className="space-y-2">
              <Button size="sm" variant="ghost" className="touch:min-h-11" aria-expanded={strip} onClick={() => setStrip((v) => !v)}>{strip ? "Hide" : "Show"} all shots · {shots.length}</Button>
              {strip && <ol className="flex gap-2 overflow-x-auto pb-1">
                {shots.map((s) => (
                  <li key={s.id} className="w-56 shrink-0 space-y-1">
                    <ShotCard index={s.number} title={`${s.size}${s.movement ? ` · ${s.movement}` : ""}`} camera={cameraName(s)} focalMm={s.lens} heightM={at(scene, s.cameraId)?.position.y}
                      selected={pair.some((p) => p.id === s.id)} onSelect={() => choose(s.id)} />
                    <p className="text-[11px] text-muted-foreground">{affected.has(s.id) ? "Uses the moved mark. " : ""}{coverage(s).text}</p>
                  </li>
                ))}
              </ol>}
            </section>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function LensDetails({ shot, optics, next, usd }: { shot: Shot; optics: NonNullable<ReturnType<typeof shotCamera>>["optics"]; next: ShotReading; usd?: string }) {
  const o = cameraOptics(optics);
  const rows: [string, string][] = [
    ["Lens", `${shot.lens} mm at f/${optics.aperture}`],
    ["Gate", `${o.gate.width.toFixed(2)} × ${o.gate.height.toFixed(2)} mm, ${optics.aspect}`],
    ["Field of view", `${o.horizontal.toFixed(1)}° × ${o.vertical.toFixed(1)}°`],
    ["Focus set at", `${length(optics.focusDistance)}, ${shot.continuity?.focusOverride_m != null ? "for this shot" : "from the camera"}`],
    ["Mark along the lens", next.focus.ok ? length(next.focus.mark_m) : next.focus.reason],
    ...(usd ? [["Camera in USD", usd] as [string, string]] : []),
  ];
  return <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd>{v}</dd></div>)}</dl>;
}

function Framing({ scene, after, shot, mark }: { scene: Scene; after: Scene; shot: Shot; mark?: SceneObject }) {
  const seen = shotCamera(scene, shot);
  if (!seen) return <p className="grid aspect-video place-items-center rounded-sm border text-sm">The camera of shot {shot.number} is missing.</p>;
  const { camera, optics } = seen, width = 100 * aspectValue[optics.aspect];
  const x = (u: number) => ((1 + u) / 2) * width, y = (v: number) => (1 - v) * 50;
  const path = (points: { u: number; v: number }[]) => points.map((p) => `${x(p.u).toFixed(2)},${y(p.v).toFixed(2)}`).join(" ");
  const shapes = frameShapes(after, camera, optics);
  const roles = new Map((shot.continuity?.marks ?? []).map((m) => [m.objectId, m.role]));
  const before = mark ? frameShapes({ ...scene, objects: [mark] }, camera, optics) : [];
  const middle = (points: { u: number; v: number }[]) => ({ x: Math.min(width - 2, Math.max(2, points.reduce((n, p) => n + x(p.u), 0) / points.length)), y: Math.max(6, Math.min(98, Math.min(...points.map((p) => y(p.v))) - 1.5)) });
  return (
    <svg viewBox={`0 0 ${width} 100`} role="img" aria-label={`Framing of shot ${shot.number}`} className="max-h-[62vh] w-full rounded-sm border bg-background" data-testid="shot-framing">
      {shapes.map((s, i) => {
        const role = roles.get(s.id), wall = s.kind === "led_wall";
        return <polygon key={`${s.id}-${i}`} points={path(s.points)} fill={wall ? "#60a5fa" : "currentColor"} fillOpacity={role ? 0.3 : wall ? 0.14 : 0.06}
          stroke={wall ? "#60a5fa" : "currentColor"} strokeOpacity={role ? 1 : wall ? 0.35 : 0.45} strokeWidth={role ? 0.6 : 0.25} data-shape={s.id} style={mark?.id === s.id ? { stroke: SELECTION_COLOUR } : undefined} />;
      })}
      {before.map((s) => <polygon key="before" points={path(s.points)} fill="none" stroke="currentColor" strokeOpacity={0.8} strokeWidth={0.4} strokeDasharray="1.5 1" data-testid="mark-before" />)}
      <path d={`M${width / 2 - 2} 50h4M${width / 2} 48v4`} stroke="currentColor" strokeOpacity={0.5} strokeWidth={0.25} />
      {shapes.filter((s) => roles.has(s.id)).map((s) => {
        const p = middle(s.points);
        return <text key={`label-${s.id}`} x={p.x} y={p.y} textAnchor="middle" fontSize={3.4} fill="currentColor">{s.name} · {roles.get(s.id)}</text>;
      })}
    </svg>
  );
}

function ReviewPlan({ scene, after, shot, marks, mark, where, locked, movable, onPlace, onNudge }: {
  scene: Scene; after: Scene; shot: Shot; marks: SceneObject[]; mark?: SceneObject; where?: Point; locked: boolean;
  movable: (id: string) => boolean; onPlace: (id: string, p: { x: number; z: number }) => void; onNudge: (x: number, z: number, by?: number) => void;
}) {
  const [drag, setDrag] = useState<{ id: string; dx: number; dz: number } | null>(null);
  const seen = shotCamera(after, shot), wall = shotWall(after, shot);
  const of = (role: string) => at(after, shot.continuity?.marks.find((m) => m.role === role)?.objectId)?.position;
  const performer = of("performer"), target = of("eyeline");
  const reach = Math.max(0.6, Math.max(scene.bounds.width, scene.bounds.depth) * 0.06), r = Math.max(0.15, scene.bounds.width / 90);
  const onKeyDown = (e: KeyboardEvent) => {
    const by = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (!by || locked) return;
    e.preventDefault();
    e.stopPropagation();
    onNudge(by[0], by[1], e.shiftKey ? 0.5 : undefined);
  };
  let cone: { x: number; z: number }[] = [];
  if (seen) {
    const k = frustumCorners(seen.camera, seen.optics, Math.max(2, Math.min(seen.optics.focusDistance, 30)));
    cone = [{ x: (k[0].x + k[3].x) / 2, z: (k[0].z + k[3].z) / 2 }, { x: (k[1].x + k[2].x) / 2, z: (k[1].z + k[2].z) / 2 }];
  }
  return (
    <PlanSvg scene={scene} role="group" label={`Plan of shot ${shot.number}`} className="h-[62vh] max-h-[62vh] w-full rounded-sm border bg-background max-sm:h-[42vh]"
      onPointer={(type, p) => {
        if (type === "down") {
          const near = marks.filter((m) => movable(m.id) && !lockViolation(scene, m, "move")).map((m) => ({ m, q: at(after, m.id)!.position })).map((v) => ({ ...v, d: Math.hypot(v.q.x - p.x, v.q.z - p.z) })).sort((a, b) => a.d - b.d)[0];
          if (near && near.d <= reach) setDrag({ id: near.m.id, dx: near.q.x - p.x, dz: near.q.z - p.z });
        } else if (drag && type === "move") onPlace(drag.id, { x: Math.round((p.x + drag.dx) * 100) / 100, z: Math.round((p.z + drag.dz) * 100) / 100 });
        else setDrag(null);
      }}>
      <Footprints objects={after.objects.filter((o) => o.kind !== "led_wall")} />
      {wall && <polyline points={pts(Array.from({ length: 25 }, (_, i) => ledWallPoint(wall.wall, wall.params, -wall.params.arc / 2 + (i / 24) * wall.params.arc, 0)))} fill="none" stroke="#60a5fa" strokeWidth={0.12} />}
      {seen && <g>
        <polygon points={pts([seen.camera.position, ...cone])} fill="currentColor" fillOpacity={0.05} stroke="currentColor" strokeOpacity={0.5} strokeWidth={0.04} />
        <polyline points={pts(cone)} fill="none" stroke="currentColor" strokeWidth={0.08}><title>Focus</title></polyline>
        <circle cx={seen.camera.position.x} cy={seen.camera.position.z} r={r} fill="currentColor" />
      </g>}
      {performer && target && <polyline points={pts([performer, target])} fill="none" stroke="#fbbf24" strokeWidth={0.06} strokeDasharray="0.3 0.15"><title>Eyeline</title></polyline>}
      {marks.filter((m) => m.id !== mark?.id).map((m) => <g key={m.id}>
        <circle cx={m.position.x} cy={m.position.z} r={r} fill="none" stroke="currentColor" strokeWidth={0.06} />
        <text x={m.position.x + r * 1.6} y={m.position.z} fontSize={r * 2.4} fill="currentColor">{m.name}</text>
      </g>)}
      {mark && where && <>
        {!same(mark.position, where) && <circle cx={mark.position.x} cy={mark.position.z} r={r} fill="none" stroke="currentColor" strokeWidth={0.05} strokeDasharray="0.15 0.1" />}
        <g tabIndex={locked ? undefined : 0} role="button" aria-disabled={locked || undefined} aria-label={`${mark.name} at X ${length(where.x)}, Z ${length(where.z)}. Arrow keys move it.`}
          // The page's own focus outline is in metres here and would cover the plan. The ring takes its place.
          onKeyDown={onKeyDown} style={{ outline: "none" }} className="cursor-grab [&:focus-visible>circle:first-child]:opacity-100" data-testid="plan-mark">
          <circle cx={where.x} cy={where.z} r={r * 2} fill="none" stroke={SELECTION_COLOUR} strokeWidth={0.1} className="opacity-0" />
          <circle cx={where.x} cy={where.z} r={r} style={{ fill: SELECTION_COLOUR }} />
          <text x={where.x + r * 1.6} y={where.z} fontSize={r * 2.4} fill="currentColor">{mark.name}</text>
        </g>
      </>}
    </PlanSvg>
  );
}
