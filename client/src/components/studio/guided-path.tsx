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
import { InSlot } from "./guided-object-list";
import { GrabHandle, useSwipeDown } from "./swipe-down";
import { baseTake, changedObject, changeLabel, changesBetween, contentKey, hasRoute, nextStep, otherChanges, PATH_STEPS, routeSummary, routeUnchanged, versionsOf, visitUnchanged, wallVolume, type Change, type PathStep } from "./guided-path-model";
import { viewportBridge } from "./viewport-bridge";

const A_COLOUR = 0xe9c97c, B_COLOUR = 0x88e9bd;
const length = (v: number) => formatLength(v, undefined, 2);
/** A frame's volume changes in litres, which two decimals of a cubic metre would hide. */
const volume = (v: number) => (getDisplayUnits() === "metric" && v < 10 ? `${v.toFixed(3)} m³` : formatVolume(v));
const dimensions = (o: SceneObject, say = length) => (o.kind === "opening" ? [Math.max(o.size.width, o.size.depth), o.size.height] : [o.size.width, o.size.depth, o.size.height]).map((v) => say(v)).join(" × ");
const place = (o: SceneObject, say = length) => [o.position.x, o.position.y, o.position.z].map((v) => say(v)).join(", ");
/** A change too small for two decimals is written with four, so A and B never read the same. */
const both = (write: (o: SceneObject, say?: (v: number) => string) => string, a: SceneObject, b: SceneObject) => {
  const fine = (v: number) => formatLength(v, undefined, 4);
  return write(a) === write(b) ? { a: write(a, fine), b: write(b, fine) } : { a: write(a), b: write(b) };
};
const turn = (o: SceneObject) => (["x", "y", "z"] as const).map((k) => `${o.rotation[k].toFixed(1)}°`).join(", ");

interface Row { key: string; label: string; a: string; b: string }
function changeRow(c: Change): Row {
  const key = `${c.id} ${c.kind}`;
  switch (c.kind) {
    case "added": return { key, label: c.name, a: "Not there", b: `Added · ${dimensions(c.after)}` };
    case "removed": return { key, label: c.name, a: dimensions(c.before), b: "Removed" };
    case "resized": return { key, label: `${c.name} · size`, ...both(dimensions, c.before, c.after) };
    case "moved": return { key, label: `${c.name} · place`, ...both(place, c.before, c.after) };
    case "turned": return { key, label: `${c.name} · turn`, a: turn(c.before), b: turn(c.after) };
    default: return { key, label: `${c.name} · details`, a: "As it was", b: "Changed" };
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

export function GuidedPath({ dock = null, scene, mobile, sideways = false, step, onStep, done, onDone, covered, navSlot, onVisitSlot, hasVisit, saving, onOpenObject, onExport, onTakes, announce, onChanges }: {
  scene: Scene;
  mobile: boolean;
  /** A phone's place for sheets, under the scene or beside it. */
  dock?: HTMLElement | null;
  /** A phone held sideways: the panel stands beside the scene instead of under it. */
  sideways?: boolean;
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
  /** The last edit is not in the saved scene yet, so neither a take nor an export would have it. */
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
  const named = takesSettings(scene).currentTakeId, baseId = baseTake(scene, takes)?.id ?? null;
  // A take made in another tab, or just now, is not in this list yet.
  const unlisted = !!list.data && !!named && !baseId;
  const askedFor = useRef<string | null>(null);
  useEffect(() => { askedFor.current = named; if (unlisted) void client.invalidateQueries({ queryKey: listKey }); }, [unlisted, named]);
  const base = useQuery<Take>({ queryKey: [`/api/takes/${baseId}`], enabled: !!baseId, staleTime: Infinity });
  const found = useMemo(() => versionsOf(scene, takes, base.data?.id === baseId ? base.data : null), [scene, list.data, base.data, baseId]);
  const first = useQuery<Take>({ queryKey: [`/api/takes/${found?.a.id}`], enabled: !!found, staleTime: Infinity });
  const snapshot = first.data?.id === found?.a.id ? first.data?.snapshot : undefined;
  const loading = list.isLoading || (unlisted && (list.isFetching || askedFor.current !== named)) || (!!baseId && base.isLoading) || (!!found && first.isLoading);
  // While a new take loads, what was there stays, out of use: the panel does not come and go.
  const ready = found && snapshot ? { versions: found, a: snapshot } : null;
  const last = useRef(ready);
  if (ready || !loading) last.current = ready;
  const { versions, a } = last.current ?? { versions: null, a: undefined }, busy = !ready;
  const changes = useMemo(() => (a ? changesBetween(a, scene) : []), [a, scene]);
  // Every scene starts with a take of how it was made. Without a route in it, there is no first visit to revise.
  const available = !!versions && !!a && hasRoute(a);
  useEffect(() => { onChanges?.(available); return () => onChanges?.(false); }, [available]);

  const keep = useMutation({
    mutationFn: async () => (await (await apiRequest("POST", `/api/scenes/${scene.id}/takes`, {})).json()) as Take,
    onSuccess: async (take) => {
      announce(`Kept as take ${take.number}.`);
      await Promise.allSettled([client.invalidateQueries({ queryKey: listKey }), client.invalidateQueries({ queryKey: ["/api/scenes", scene.id] })]);
    },
  });
  const change = changedObject(changes), label = changeLabel(change);
  const names: Record<PathStep, string> = { resume: "Resume", change: label, compare: "Compare", visit: "Visit", handoff: "Hand off" };
  const other = useMemo(() => (a ? otherChanges(a, scene) : { size: false, rooms: false, settings: false }), [a, scene]);
  const routeSame = !!a && routeUnchanged(a, scene), cuesSame = !!a && visitUnchanged(a, scene);
  const elsewhere = [other.size && "the scene's size", !!a && !routeSame && "the route", other.rooms && "rooms or stops", !!a && !cuesSame && "the cues", other.settings && "scene settings"].filter(Boolean).join(", ");
  const isDone = (s: PathStep) => (s === "change" ? changes.length > 0 || !!elsewhere : done.includes(s));
  const next = nextStep(PATH_STEPS.filter(isDone));
  const open = (s: PathStep) => { keep.reset(); onStep(s); };

  // The step's heading takes the focus, so what opened is read and Esc has somewhere to come from.
  // Once for each step opened, and never out of a field somebody is typing in.
  const read = useRef<PathStep | null>(null);
  useEffect(() => {
    if (!step) read.current = null;
    if (!step || !available || covered || read.current === step) return;
    read.current = step;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement && active.matches("input, textarea, select, [contenteditable=true]"))) heading.current?.focus({ preventScroll: true });
  }, [step, available, covered]);
  const comparing = step === "compare" && available && !covered;
  useEffect(() => {
    if (!comparing) return;
    viewportBridge.setOverlay("guided-path", outlines(changes));
    return () => viewportBridge.setOverlay("guided-path", null);
  }, [comparing, changes]);

  const keeping = useRef(false), mounted = useRef(true), live = useRef({ onDone, open, step, scene });
  live.current = { onDone, open, step, scene };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const can = useCallback(() => available && !covered, [available, covered]);
  const runs = useRef(open);
  runs.current = open;
  const toCompare = useCallback(() => runs.current("compare"), []), toVisit = useCallback(() => runs.current("visit"), []), toHandoff = useCallback(() => runs.current("handoff"), []);
  useShortcut({ id: "studio-path-compare", label: "Guided path: compare with the take before", key: "", run: toCompare, enabled: can });
  useShortcut({ id: "studio-path-visit", label: "Guided path: play the visit", key: "", run: toVisit, enabled: can });
  useShortcut({ id: "studio-path-handoff", label: "Guided path: hand off", key: "", run: toHandoff, enabled: can });
  const swipe = useSwipeDown(() => onStep(null));
  if (!versions || !a || !available) return null;

  // Names and approval from the list and the scene: a take's own record is read once and kept.
  const listed = (t: Take) => takes.find((x) => x.id === t.id) ?? t, approved = (t: Take | null) => !!t && takesSettings(scene).approvedTakeId === t.id;
  const takeA = listed(versions.a), takeB = versions.b && listed(versions.b), touch = mobile ? "min-h-11" : "touch:min-h-11";
  const nameA = `Take ${takeA.number}`, nameB = takeB ? `Take ${takeB.number}` : "Now";
  const go = (from: PathStep, to: PathStep) => { live.current.onDone(from); live.current.open(to); };
  const keepThen = async (from: PathStep, to: PathStep | null) => {
    if (keeping.current) return;
    if (!takeB) {
      keeping.current = true;
      const kept = contentKey(scene);
      try { await keep.mutateAsync(); } catch { return; } finally { keeping.current = false; }
      // Closed, moved on, or edited meanwhile: the take is kept, and nobody is taken anywhere.
      if (!mounted.current || live.current.step !== from || contentKey(live.current.scene) !== kept) return;
    }
    if (to) go(from, to);
  };
  const frames = Array.from(new Set(changes.flatMap((c) => [c.before, c.after]).flatMap((o) => (o?.kind === "wall" ? [o.id] : o?.kind === "opening" && o.parentId ? [o.parentId] : []))));
  const rows: Row[] = [
    ...changes.slice(0, SHOWN).map(changeRow),
    ...frames.slice(0, 2).flatMap((id): Row[] => {
      const was = wallVolume(a, id), now = wallVolume(scene, id), wall = scene.objects.find((o) => o.id === id);
      return wall && was !== null && now !== null && Math.abs(was - now) > 1e-9 ? [{ key: `${id} volume`, label: `${wall.name} · volume`, a: volume(was), b: volume(now) }] : [];
    }),
    ...(other.size ? [{ key: "size", label: "Scene size", a: [a.bounds.width, a.bounds.depth, a.bounds.height].map(length).join(" × "), b: [scene.bounds.width, scene.bounds.depth, scene.bounds.height].map(length).join(" × ") }] : []),
    { key: "route", label: "Visitor route", a: routeSummary(a), b: routeSame ? "Unchanged" : `Changed · ${routeSummary(scene)}` },
    ...(other.rooms ? [{ key: "rooms", label: "Rooms and stops", a: "As kept", b: "Changed" }] : []),
    { key: "cues", label: "Visit cues", a: "As kept", b: cuesSame ? "Unchanged" : "Changed" },
    ...(other.settings ? [{ key: "settings", label: "Scene settings", a: "As kept", b: "Changed" }] : []),
    { key: "approval", label: "Approval", a: approved(takeA) ? "Approved" : "Not approved", b: approved(takeB) ? "Approved" : approved(takeA) ? `Not approved · stays on ${nameA}` : "Not approved" },
  ];
  const summary = changes.length ? `${changes.length} ${changes.length === 1 ? "change" : "changes"} since ${nameA}` : elsewhere ? `No object changed since ${nameA}, but ${elsewhere} did` : `Nothing changed since ${nameA}`;
  const kept = takeB ? `Kept as take ${takeB.number}` : "Not kept as a take yet";
  const keepError = keep.error && <p role="alert">This version was not kept: {serverReason(keep.error)}</p>;
  const main = (text: string, run: () => void, disabled = false) => (
    <Button type="button" size="sm" className={cn("w-full", touch)} disabled={disabled || busy || keep.isPending} onClick={run}>{keep.isPending ? "Keeping…" : text}</Button>
  );
  const body: Record<PathStep, { title: string; content: ReactNode; action: ReactNode }> = {
    resume: {
      title: `Resumed at revision ${scene.revision}`,
      content: <><p>{summary}. {kept}.</p><p className="text-muted-foreground">{nameA} · {takeA.name} stays as it was.</p></>,
      action: main(`Go to ${names[next]}`, () => go("resume", next)),
    },
    change: {
      title: change ? change.name : "Change something",
      content: <p>{change ? `${summary}. Open it to change its size or place.` : elsewhere ? `${summary}.` : `${summary}. Pick an object in the list, change it, then compare.`}</p>,
      action: <>{main("Go to Compare", () => open("compare"))}{change && <Button type="button" size="sm" variant="outline" className={cn("w-full", touch)} onClick={() => onOpenObject(change.id)}>Open {change.name}</Button>}</>,
    },
    compare: {
      title: `Compare A and B`,
      content: <>
        <p className="text-muted-foreground"><span style={{ color: "#e9c97c" }} aria-hidden>┄ </span>A dashed · <span style={{ color: "#88e9bd" }} aria-hidden>━ </span>B solid · {summary}</p>
        <table className="w-full table-fixed text-left [overflow-wrap:anywhere]" aria-label="A and B">
          <thead><tr className="align-top text-muted-foreground"><th scope="col" className="py-1 pr-2 font-normal">Property</th><th scope="col" className="py-1 pr-2 font-normal">A · {nameA}</th><th scope="col" className="py-1 font-normal">B · {nameB}</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.key} className="border-t align-top"><th scope="row" className="py-1 pr-2 font-normal">{row.label}</th><td className="py-1 pr-2 text-muted-foreground">{row.a}</td><td className="py-1">{row.b}</td></tr>)}</tbody>
        </table>
        {changes.length > SHOWN && <p>and {changes.length - SHOWN} more {changes.length - SHOWN === 1 ? "change" : "changes"}.</p>}
        <button type="button" className={cn("underline", touch)} onClick={onTakes}>Side by side and sightlines, in Takes</button>
      </>,
      action: main(takeB ? "Go to the visit" : "Keep B, go to the visit", () => void keepThen("compare", "visit"), !takeB && saving),
    },
    visit: {
      title: "Visit",
      content: <>{hasVisit ? <div ref={onVisitSlot} data-testid="guided-path-visit" /> : <p>No visit is written for this scene yet. {mobile ? "Rehearsal, in Scene tools," : "Rehearsal, in Precision,"} writes its cues.</p>}</>,
      action: main("Continue to hand off", () => go("visit", "handoff")),
    },
    handoff: {
      title: takeB ? `Hand off take ${takeB.number}` : "Hand off this version",
      content: <><p>{takeB ? `${kept}. The open scene is the same, so Export sends this version.` : "Keep this version first, so what you send stays as it is."}</p>
        <p className="text-muted-foreground">Export has the formats and what each leaves out. New edits start the next version.</p></>,
      action: takeB ? main("Open Export", onExport, saving) : main("Keep this version", () => void keepThen("handoff", null), saving),
    },
  };
  const shown = step && body[step];
  const at = step ?? next;
  const close = (
    <Button type="button" size="sm" variant="ghost" className={touch} onClick={() => onStep(null)}>Close</Button>
  );
  const button = (s: PathStep) => (
    <Button key={s} type="button" size="sm" variant={step === s ? "secondary" : "ghost"} data-path-step={s} className={cn("h-7 shrink-0 px-2 text-[11px]", mobile ? "h-auto min-h-11 border bg-background/90 text-xs" : "touch:h-11")}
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
        <InSlot slot={mobile ? dock : null}><section data-swipe-sheet={mobile || undefined} id={`${ids}-panel`} aria-labelledby={`${ids}-title`} data-testid="guided-path"
          // Its own Escape first, also while the size panel is open beside it.
          onKeyDown={(event) => { if (event.key !== "Escape" || event.defaultPrevented) return; event.preventDefault(); event.stopPropagation(); onStep(null); }}
          // On a short screen the whole sheet scrolls, so nothing in it is out of reach.
          className={cn("flex flex-col gap-2 p-3 text-xs", covered && "hidden",
            mobile ? "relative pt-4" : "absolute right-2 top-2 z-20 max-h-[calc(100%-5rem)] w-80 overflow-y-auto rounded-md border shadow-lg")}
          style={{ backgroundColor: "hsl(var(--card))", opacity: 0.999 }}>
          <div className={cn("flex items-center justify-between gap-2", mobile && "-mt-4 touch-none pt-4")} {...(mobile ? swipe : {})}>
            {mobile && <GrabHandle />}
            <h2 id={`${ids}-title`} ref={heading} tabIndex={-1} className="min-w-0 font-serif text-lg leading-tight outline-none [overflow-wrap:anywhere]">{shown.title}</h2>
            <span className="flex shrink-0 items-center">
              {mobile && PATH_STEPS.indexOf(step) > 0 && <Button type="button" size="sm" variant="ghost" className={touch} onClick={() => open(PATH_STEPS[PATH_STEPS.indexOf(step) - 1])}>Back</Button>}
              {close}
            </span>
          </div>
          <div className={cn("space-y-2", mobile ? "shrink-0" : "min-h-0 overflow-y-auto")} tabIndex={step === "compare" ? 0 : undefined} role={step === "compare" ? "group" : undefined} aria-label={step === "compare" ? "What changed" : undefined}>{shown.content}</div>
          {keepError}
          {saving && (step === "handoff" || (step === "compare" && !takeB)) && <p role="status">Your last edit is not saved yet. This waits for it.</p>}
          {shown.action && <div className={cn("flex shrink-0 flex-col gap-1", mobile && !sideways && "sticky bottom-0")}>{shown.action}</div>}
        </section></InSlot>
      )}
    </>
  );
}
