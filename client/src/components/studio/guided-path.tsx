/**
 * The guided path in Studio (#543): Resume, change, Compare, Visit and Hand
 * off, in one small panel over the scene, with one main action each. Only for
 * a scene with a visitor route and an earlier take to compare with. The one
 * thing it saves is a take, when asked to keep this version.
 */
import { useCallback, useEffect, useId, useMemo, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Scene, SceneObject } from "@shared/scene";
import { rotate } from "@shared/lens/geometry";
import { takesSettings, type Take } from "@shared/takes";
import { Button } from "@/components/ui/button";
import { serverReason } from "@/components/takes/takes-panel";
import { apiRequest } from "@/lib/queryClient";
import { useShortcut } from "@/lib/shortcuts";
import { formatLength, formatVolume, getDisplayUnits, useDisplayUnits } from "@/lib/units";
import { cn } from "@/lib/utils";
import { baseTake, changedObject, changeLabel, changesBetween, hasRoute, nextStep, PATH_STEPS, routeSummary, routeUnchanged, versionsOf, visitUnchanged, wallVolume, type Change, type PathStep } from "./guided-path-model";
import { viewportBridge } from "./viewport-bridge";

const A_COLOUR = 0xe9c97c, B_COLOUR = 0x88e9bd;
const length = (v: number) => formatLength(v, undefined, 2);
/** A frame's volume changes in litres, which two decimals of a cubic metre would hide. */
const volume = (v: number) => (getDisplayUnits() === "metric" && v < 10 ? `${v.toFixed(3)} m³` : formatVolume(v));
const dimensions = (o: SceneObject) => (o.kind === "opening" ? [Math.max(o.size.width, o.size.depth), o.size.height] : [o.size.width, o.size.depth, o.size.height]).map(length).join(" × ");
const place = (o: SceneObject) => `${length(o.position.x)}, ${length(o.position.y)}, ${length(o.position.z)}`;
const turn = (o: SceneObject) => (["x", "y", "z"] as const).map((k) => `${o.rotation[k].toFixed(1)}°`).join(", ");

interface Row { label: string; a: string; b: string }
function changeRow(c: Change): Row {
  switch (c.kind) {
    case "added": return { label: c.name, a: "Not there", b: `Added · ${dimensions(c.after)}` };
    case "removed": return { label: c.name, a: dimensions(c.before), b: "Removed" };
    case "resized": return { label: `${c.name} · size`, a: dimensions(c.before), b: dimensions(c.after) };
    case "moved": return { label: `${c.name} · place`, a: place(c.before), b: place(c.after) };
    case "turned": return { label: `${c.name} · turn`, a: turn(c.before), b: turn(c.after) };
    default: return { label: `${c.name} · details`, a: "As it was", b: "Changed" };
  }
}
const SHOWN = 6;

/** The changed boxes over the scene: A dashed, B solid, also through walls. */
function outlines(changes: Change[]) {
  return (three: typeof import("three")) => {
    const group = new three.Group();
    const add = (o: SceneObject, dashed: boolean) => {
      const { width: w, height: h, depth: d } = o.size;
      const corner = (i: number) => { const p = rotate({ x: i & 1 ? w / 2 : -w / 2, y: i & 2 ? h / 2 : -h / 2, z: i & 4 ? d / 2 : -d / 2 }, o.rotation); return new three.Vector3(p.x + o.position.x, p.y + o.position.y, p.z + o.position.z); };
      const points = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [1, 2, 4].filter((bit) => !(i & bit)).flatMap((bit) => [corner(i), corner(i | bit)]));
      const dash = Math.max(0.03, Math.min(0.2, Math.max(w, h, d) / 20));
      const material = dashed ? new three.LineDashedMaterial({ color: A_COLOUR, dashSize: dash, gapSize: dash, depthTest: false }) : new three.LineBasicMaterial({ color: B_COLOUR, depthTest: false });
      const lines = new three.LineSegments(new three.BufferGeometry().setFromPoints(points), material);
      if (dashed) lines.computeLineDistances();
      lines.renderOrder = dashed ? 11 : 10;
      group.add(lines);
    };
    const seen = new Set<string>();
    for (const c of changes) {
      if (seen.has(c.id) || c.kind === "other") continue;
      seen.add(c.id);
      if (c.after) add(c.after, false);
      if (c.before) add(c.before, true);
    }
    return group;
  };
}

export function GuidedPath({ scene, mobile, step, onStep, done, onDone, covered, navSlot, onVisitSlot, hasVisit, saving, onOpenObject, onExport, onTakes, announce, onChanges }: {
  scene: Scene;
  mobile: boolean;
  /** The open step, or null when the panel is closed. */
  step: PathStep | null;
  onStep: (step: PathStep | null) => void;
  done: readonly PathStep[];
  onDone: (step: PathStep) => void;
  /** Another panel lies over this one: it stays, out of sight and out of reach. */
  covered: boolean;
  navSlot: HTMLElement | null;
  /** Where the visit is played while its step is open. */
  onVisitSlot: (element: HTMLElement | null) => void;
  hasVisit: boolean;
  /** An edit is on its way, or could not be sent: no take of it yet. */
  saving: boolean;
  onOpenObject: (id: string) => void;
  onExport: () => void;
  onTakes: () => void;
  announce: (text: string) => void;
  /** Whether there is a path at all. */
  onChanges?: (available: boolean) => void;
}) {
  useDisplayUnits();
  const ids = useId(), client = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const listKey = [`/api/scenes/${scene.id}/takes`];
  // Asking for the list makes a first take when there is none, so it is asked only when the scene names one.
  const list = useQuery<{ takes: Take[] }>({ queryKey: listKey, staleTime: 0, enabled: !!takesSettings(scene).currentTakeId });
  const takes = list.data?.takes ?? [];
  const baseId = baseTake(scene, takes)?.id ?? null;
  const base = useQuery<Take>({ queryKey: [`/api/takes/${baseId}`], enabled: !!baseId, staleTime: Infinity });
  const versions = useMemo(() => versionsOf(scene, takes, base.data?.id === baseId ? base.data : null), [scene, list.data, base.data, baseId]);
  const first = useQuery<Take>({ queryKey: [`/api/takes/${versions?.a.id}`], enabled: !!versions, staleTime: Infinity });
  const a = first.data?.id === versions?.a.id ? first.data?.snapshot : undefined;
  const changes = useMemo(() => (a ? changesBetween(a, scene) : []), [a, scene]);
  // Every scene starts with a take of how it was made. Without a route in it, there is no first visit to revise.
  const available = !!versions && !!a && hasRoute(a);
  useEffect(() => { onChanges?.(available); return () => onChanges?.(false); }, [available]);

  const keep = useMutation({
    mutationFn: async () => (await (await apiRequest("POST", `/api/scenes/${scene.id}/takes`, {})).json()) as Take,
    onSuccess: async (take) => {
      announce(`Kept as take ${take.number}.`);
      await Promise.all([client.invalidateQueries({ queryKey: listKey }), client.invalidateQueries({ queryKey: ["/api/scenes", scene.id] })]);
    },
  });
  const change = changedObject(changes), label = changeLabel(change);
  const names: Record<PathStep, string> = { resume: "Resume", change: label, compare: "Compare", visit: "Visit", handoff: "Hand off" };
  const isDone = (s: PathStep) => (s === "change" ? changes.length > 0 : done.includes(s));
  const next = nextStep(PATH_STEPS.filter(isDone));
  const open = (s: PathStep) => onStep(s);

  // The step's heading takes the focus, so what opened is read and Esc has somewhere to come from.
  useEffect(() => { if (step && available && !covered) heading.current?.focus({ preventScroll: true }); }, [step, available]);
  const comparing = step === "compare" && available && !covered;
  useEffect(() => {
    if (!comparing) return;
    viewportBridge.setOverlay("guided-path", outlines(changes));
    return () => viewportBridge.setOverlay("guided-path", null);
  }, [comparing, changes]);

  const can = useCallback(() => available && !covered, [available, covered]);
  const runs = useRef(open);
  runs.current = open;
  const toCompare = useCallback(() => runs.current("compare"), []), toVisit = useCallback(() => runs.current("visit"), []), toHandoff = useCallback(() => runs.current("handoff"), []);
  useShortcut({ id: "studio-path-compare", label: "Guided path: compare with the take before", key: "", run: toCompare, enabled: can });
  useShortcut({ id: "studio-path-visit", label: "Guided path: play the visit", key: "", run: toVisit, enabled: can });
  useShortcut({ id: "studio-path-handoff", label: "Guided path: hand off", key: "", run: toHandoff, enabled: can });
  if (!versions || !a || !available) return null;

  const { a: takeA, b: takeB } = versions, touch = mobile ? "min-h-11" : undefined;
  const nameA = `Take ${takeA.number}`, nameB = takeB ? `Take ${takeB.number}` : "Now";
  const go = (from: PathStep, to: PathStep) => { onDone(from); open(to); };
  const keepThen = async (from: PathStep, to: PathStep) => {
    if (!takeB) { try { await keep.mutateAsync(); } catch { return; } }
    go(from, to);
  };
  const frames = Array.from(new Set(changes.flatMap((c) => [c.before, c.after]).flatMap((o) => (o?.kind === "wall" ? [o.id] : o?.kind === "opening" && o.parentId ? [o.parentId] : []))));
  const rows: Row[] = [
    ...changes.slice(0, SHOWN).map(changeRow),
    ...frames.slice(0, 2).flatMap((id): Row[] => {
      const was = wallVolume(a, id), now = wallVolume(scene, id), wall = scene.objects.find((o) => o.id === id);
      return wall && was !== null && now !== null && Math.abs(was - now) > 1e-9 ? [{ label: `${wall.name} · volume`, a: volume(was), b: volume(now) }] : [];
    }),
    { label: "Visitor route", a: routeSummary(a), b: routeUnchanged(a, scene) ? "Unchanged" : `Changed · ${routeSummary(scene)}` },
    { label: "Visit cues", a: "As kept", b: visitUnchanged(a, scene) ? "Unchanged" : "Changed" },
    { label: "Approval", a: takeA.approved ? "Approved" : "Not approved", b: takeB?.approved ? "Approved" : takeA.approved ? `Not approved · stays on ${nameA}` : "Not approved" },
  ];
  const summary = changes.length ? `${changes.length} ${changes.length === 1 ? "change" : "changes"} since ${nameA}` : `No object changed since ${nameA}`;
  const kept = takeB ? `Kept as take ${takeB.number}` : "Not kept as a take yet";
  const keepError = keep.error && <p role="alert">This version was not kept: {serverReason(keep.error)}</p>;
  const main = (text: string, run: () => void, disabled = false) => (
    <Button type="button" size="sm" className={cn("w-full", touch)} disabled={disabled || keep.isPending} onClick={run}>{keep.isPending ? "Keeping…" : text}</Button>
  );
  const wait = !takeB && saving;
  const body: Record<PathStep, { title: string; content: ReactNode; action: ReactNode }> = {
    resume: {
      title: `Resumed at revision ${scene.revision}`,
      content: <><p>{summary}. {kept}.</p><p className="text-muted-foreground">{nameA} · {takeA.name} stays as it was.</p></>,
      action: main(`Go to ${names[next]}`, () => go("resume", next)),
    },
    change: {
      title: change ? change.name : "Change something",
      content: <p>{change ? `${summary}. Open it to change its size or place.` : `${summary}. Pick an object in the list, change it, then compare.`}</p>,
      action: change ? <>{main("Go to Compare", () => open("compare"))}<Button type="button" size="sm" variant="outline" className={cn("w-full", touch)} onClick={() => onOpenObject(change.id)}>Open {change.name}</Button></> : null,
    },
    compare: {
      title: `Compare A and B`,
      content: <>
        <p className="text-muted-foreground"><span style={{ color: "#e9c97c" }} aria-hidden>┄ </span>A dashed · <span style={{ color: "#88e9bd" }} aria-hidden>━ </span>B solid · {summary}</p>
        <table className="w-full table-fixed text-left [overflow-wrap:anywhere]" aria-label="A and B">
          <thead><tr className="align-top text-muted-foreground"><th scope="col" className="py-1 pr-2 font-normal">Property</th><th scope="col" className="py-1 pr-2 font-normal">A · {nameA}</th><th scope="col" className="py-1 font-normal">B · {nameB}</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.label} className="border-t align-top"><th scope="row" className="py-1 pr-2 font-normal">{row.label}</th><td className="py-1 pr-2 text-muted-foreground">{row.a}</td><td className="py-1">{row.b}</td></tr>)}</tbody>
        </table>
        {changes.length > SHOWN && <p>and {changes.length - SHOWN} more {changes.length - SHOWN === 1 ? "change" : "changes"}, outlined in the scene.</p>}
        <button type="button" className={cn("underline", touch)} onClick={onTakes}>Side by side and sightlines, in Takes</button>
      </>,
      action: main(takeB ? "Go to the visit" : "Keep B, go to the visit", () => void keepThen("compare", "visit"), wait),
    },
    visit: {
      title: "Visit",
      content: <>{hasVisit ? <div ref={onVisitSlot} data-testid="guided-path-visit" /> : <p>No visit is written for this scene yet. Rehearse, in Scene tools, writes its cues.</p>}</>,
      action: main("Continue to hand off", () => go("visit", "handoff")),
    },
    handoff: {
      title: takeB ? `Hand off take ${takeB.number}` : "Hand off this version",
      content: <><p>{takeB ? `${kept}. The open scene is the same, so Export sends this version.` : "Keep this version first, so what you send stays as it is."}</p>
        <p className="text-muted-foreground">Export has the formats and what each leaves out. New edits start the next version.</p></>,
      action: takeB ? main("Open Export", onExport) : main("Keep this version", () => keep.mutate(), wait),
    },
  };
  const shown = step && body[step];
  const at = step ?? next;
  const close = (
    <Button type="button" size="sm" variant="ghost" className={touch} onClick={() => onStep(null)}>Close</Button>
  );
  const button = (s: PathStep) => (
    <Button key={s} type="button" size="sm" variant={step === s ? "secondary" : "ghost"} data-path-step={s} className={cn("h-7 shrink-0 px-2 text-[11px]", mobile && "h-auto min-h-11 border bg-background/90 text-xs")}
      aria-current={at === s ? "step" : undefined} aria-expanded={step === s} aria-controls={step === s ? `${ids}-panel` : undefined}
      onClick={() => onStep(step === s ? null : s)}>
      <span aria-hidden className="tabular-nums">{isDone(s) ? "✓" : PATH_STEPS.indexOf(s) + 1}</span>{" "}{names[s]}{isDone(s) && <span className="sr-only">, done</span>}
      {mobile && <span className="sr-only">, step {PATH_STEPS.indexOf(s) + 1} of {PATH_STEPS.length}</span>}
    </Button>
  );
  return (
    <>
      {navSlot && !covered && createPortal(<nav aria-label="Guided path" className="flex flex-wrap items-center gap-0.5">{mobile ? button(at) : PATH_STEPS.map(button)}</nav>, navSlot)}
      {shown && step && (
        <section id={`${ids}-panel`} aria-labelledby={`${ids}-title`} data-testid="guided-path"
          className={cn("absolute z-20 flex flex-col gap-2 border p-3 text-xs shadow-lg", covered && "hidden",
            mobile ? "inset-x-0 bottom-0 max-h-[45%] rounded-t-md" : "right-2 top-2 max-h-[calc(100%-5rem)] w-80 rounded-md")}
          style={{ backgroundColor: "hsl(var(--card))", opacity: 0.999 }}>
          <div className="flex items-center justify-between gap-2">
            <h2 id={`${ids}-title`} ref={heading} tabIndex={-1} className="min-w-0 font-serif text-lg leading-tight outline-none [overflow-wrap:anywhere]">{shown.title}</h2>
            <span className="flex shrink-0 items-center">
              {mobile && PATH_STEPS.indexOf(step) > 0 && <Button type="button" size="sm" variant="ghost" className={touch} onClick={() => open(PATH_STEPS[PATH_STEPS.indexOf(step) - 1])}>Back</Button>}
              {close}
            </span>
          </div>
          <div className="min-h-0 space-y-2 overflow-y-auto" tabIndex={step === "compare" ? 0 : undefined} role={step === "compare" ? "group" : undefined} aria-label={step === "compare" ? "What changed" : undefined}>{shown.content}</div>
          {keepError}
          {wait && (step === "compare" || step === "handoff") && <p role="status">Saving your last edit first.</p>}
          {shown.action && <div className="flex shrink-0 flex-col gap-1">{shown.action}</div>}
        </section>
      )}
    </>
  );
}
