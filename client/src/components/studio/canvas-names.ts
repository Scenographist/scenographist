/**
 * What is written on the Studio canvas (#5, #156, #543): object names, and in
 * plan the rooms, the visitor route and its numbered stops. The viewport puts
 * each one at its place and leaves out what would lie over another. Pure, but
 * for the lines, which are a viewport overlay.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Scene, SceneObject } from "@shared/scene";
import { rotate } from "@shared/lens/geometry";
import { segmentZones } from "@shared/lens/experience/planar";
import { experienceOf, type SavedExperiencePlan } from "@shared/lens/experience/saved";
import { useShortcut } from "@/lib/shortcuts";
import { useDisplayUnits } from "@/lib/units";
import { measuredEnds, measuredLength, type Measured } from "./measure-model";
import { viewportBridge } from "./viewport-bridge";

/** A long name still leaves room for its measurements. */
export const shortName = (text: string) => (text.length > 32 ? `${text.slice(0, 31).trimEnd()}…` : text);
/** Kept apart from what follows it, so a name read from the right does not turn the measurements round. */
export const nameAndSize = (text: string, size: string) => `\u2068${shortName(text)}\u2069 · ${size}`;

export interface CanvasName {
  id: string;
  kind: "selected" | "object" | "room" | "stop" | "route" | "measure";
  text: string;
  /** The object it names: a selected one is followed while it is dragged. */
  objectId?: string;
  /** Where it belongs, in scene metres. An object's name goes above it, or below; a room's in its first corner, or the one below. */
  at: { x: number; y: number; z: number };
  below?: { x: number; y: number; z: number };
  /** A room's other side: off the canvas altogether, it is not named at its edge. */
  far?: { x: number; y: number; z: number };
}
/** More names than this say nothing at any zoom; the largest objects keep theirs. */
export const MAX_NAMES = 60;
/** Rooms, and stops, written at most. */
const MAX_PLAN = 100;
const UNNAMED = new Set(["world", "part"]);

const planOf = (scene: Pick<Scene, "settings">): SavedExperiencePlan | null => { try { return experienceOf(scene); } catch { return null; } };
type Point = { x: number; z: number };

/** A point well inside an outline, also a concave one: the middle of its widest stretch, halfway down. */
function middleOf(outline: Point[]): Point {
  const xs = outline.map((p) => p.x), zs = outline.map((p) => p.z), left = Math.min(...xs) - 1, width = Math.max(...xs) + 1 - left, top = Math.min(...zs), depth = Math.max(...zs) - top;
  for (const part of [0.5, 0.37, 0.63, 0.21, 0.79]) {
    const z = top + depth * part, widest = segmentZones({ x: left, z }, { x: left + width, z }, outline).reduce((best, s) => (s.end - s.start > best.end - best.start ? s : best), { start: 0, end: 0 });
    if (widest.end > widest.start) return { x: left + (width * (widest.start + widest.end)) / 2, z };
  }
  return outline[0];
}
/** Each stop where the route is halfway through its room, visit after visit; the room's middle when the route misses it. */
export function stopPoints(plan: SavedExperiencePlan, route: SavedExperiencePlan["routes"][number]): Point[] {
  const lengths = route.points.slice(1).map((b, i) => Math.hypot(b.x - route.points[i].x, b.z - route.points[i].z));
  const pointAt = (along: number): Point => {
    let left = along;
    for (let i = 0; i < lengths.length; i++) {
      if (left <= lengths[i] || i === lengths.length - 1) {
        const a = route.points[i], b = route.points[i + 1], t = lengths[i] ? Math.min(1, left / lengths[i]) : 0;
        return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
      }
      left -= lengths[i];
    }
    return route.points[0];
  };
  let from = -1;
  return route.zoneIds.map((id, visit) => {
    const outline = plan.zones.find((z) => z.id === id)?.outline ?? [];
    const spans: { start: number; end: number }[] = [];
    let before = 0;
    lengths.forEach((length, i) => {
      for (const { start, end } of length && outline.length > 2 ? segmentZones(route.points[i], route.points[i + 1], outline) : []) {
        const span = { start: before + start * length, end: before + end * length }, last = spans[spans.length - 1];
        if (last && span.start - last.end < 1e-6) last.end = span.end; else spans.push(span);
      }
      before += length;
    });
    const next = spans.map((s) => (s.start + s.end) / 2).find((middle) => middle > from + 1e-6);
    if (next !== undefined) { from = next; return pointAt(next); }
    // A room inside another, already passed on the way: where the route crosses it.
    // One that is visited again without being passed again has its own middle, not the first visit's place.
    const passed = spans[spans.length - 1];
    if (passed && !route.zoneIds.slice(0, visit).includes(id)) return pointAt((passed.start + passed.end) / 2);
    return outline.length > 2 ? middleOf(outline) : route.points[0];
  });
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** "3 rooms · 1 route · 3 stops"; empty without a visitor plan. */
export function planCaption(scene: Pick<Scene, "settings">) {
  const plan = planOf(scene);
  if (!plan || !(plan.zones.length + plan.routes.length)) return "";
  return [count(plan.zones.length, "room"), count(plan.routes.length, "route"), count(plan.routes.reduce((n, r) => n + r.stopIds.length, 0), "stop")].join(" · ");
}

function objectName(o: SceneObject, selected: boolean): CanvasName {
  const { width: w, height: h, depth: d } = o.size;
  const edges = [{ x: w / 2, y: 0, z: 0 }, { x: 0, y: h / 2, z: 0 }, { x: 0, y: 0, z: d / 2 }].map((e) => rotate(e, o.rotation));
  const up = edges.reduce((n, e) => n + Math.abs(e.y), 0), front = edges.reduce((n, e) => n + Math.abs(e.z), 0), { x, y, z } = o.position;
  return { id: `object-${o.id}`, objectId: o.id, kind: selected ? "selected" : "object", text: o.name.trim(), at: { x, y: y + up, z }, below: { x, y: y - up, z: z + front } };
}
/** The outline's own corner nearest the top left, or the bottom left: a concave room's box has corners outside it. */
const corner = (outline: Point[], way: 1 | -1) => outline.reduce((best, p) => ((p.z - best.z) * way < 0 || (p.z === best.z && p.x < best.x) ? p : best));
/** In the order they are given a place: the selection, the stops, the rooms, then objects from the largest. */
export function canvasNames(scene: Pick<Scene, "objects" | "settings">, selected: string[], plan: boolean, few = false): CanvasName[] {
  const named = scene.objects.filter((o) => o.visible && !UNNAMED.has(o.kind) && o.name.trim());
  const chosen = named.filter((o) => selected.includes(o.id));
  const area = (o: SceneObject) => o.size.width * o.size.depth + o.size.height * Math.max(o.size.width, o.size.depth);
  const rest = named.filter((o) => !selected.includes(o.id)).sort((a, b) => area(b) - area(a));
  const saved = plan ? planOf(scene) : null, many = (saved?.routes.length ?? 0) > 1, letter = (r: number) => (r < 26 ? String.fromCharCode(65 + r) : `${r + 1}-`);
  // Rooms that carry their own number keep it, and the others are not given one beside it.
  const numbered = saved?.zones.some((zone) => /^room\s*\d/i.test(zone.name));
  let stops = 0;
  return [
    ...chosen.slice(0, MAX_NAMES).map((o) => objectName(o, true)),
    ...(saved?.routes ?? []).flatMap((route, r) => (stops >= MAX_PLAN ? [] : stopPoints(saved!, route).slice(0, MAX_PLAN - stops)).map((p, i): CanvasName => ({ id: `stop-${route.stopIds[i]}`, kind: "stop", text: `${many ? letter(r) : ""}${(stops++, i + 1)}`, at: { x: p.x, y: 0, z: p.z } }))),
    ...(saved?.zones ?? []).slice(0, MAX_PLAN).map((zone, i): CanvasName => ({ id: `room-${zone.id}`, kind: "room", text: numbered || /^room\b/i.test(zone.name) ? zone.name : `Room ${i + 1} · ${zone.name}`,
      at: { ...corner(zone.outline, 1), y: 0 }, below: { ...corner(zone.outline, -1), y: 0 }, far: { x: Math.max(...zone.outline.map((p) => p.x)), y: 0, z: Math.max(...zone.outline.map((p) => p.z)) } })),
    // A phone keeps 55% of its screen clear for the scene (#5): there the list below has the other names.
    ...(few ? [] : rest).slice(0, Math.max(0, MAX_NAMES - chosen.length)).map((o) => objectName(o, false)),
    ...(saved?.routes ?? []).filter((r) => r.points.length > 1).map((route, r): CanvasName => {
      const legs = route.points.slice(1).map((b, i) => ({ a: route.points[i], b })), long = legs.reduce((m, l) => (Math.hypot(l.b.x - l.a.x, l.b.z - l.a.z) > Math.hypot(m.b.x - m.a.x, m.b.z - m.a.z) ? l : m));
      return { id: `route-${route.id}`, kind: "route", text: many ? `${letter(r)} · ${route.name}` : route.name, at: { x: long.a.x * 0.7 + long.b.x * 0.3, y: 0, z: long.a.z * 0.7 + long.b.z * 0.3 } };
    }),
  ];
}

export interface Rect { x: number; y: number; w: number; h: number }
export const overlaps = (a: Rect, b: Rect, gap = 2) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
/** The first place of each that is on the canvas and free; null leaves it out. */
export function freePlaces(wanted: Rect[][], width: number, height: number, taken: Rect[]): (Rect | null)[] {
  const used = [...taken];
  return wanted.map((places) => {
    const free = places.find((p) => p.x >= 0 && p.y >= 0 && p.x + p.w <= width && p.y + p.h <= height && !used.some((u) => overlaps(p, u)));
    if (free) used.push(free);
    return free ?? null;
  });
}

const ROOM = 0x88e9bd, ROUTE = 0xe9c97c;
function planLines(plan: SavedExperiencePlan) {
  return (three: typeof import("three")) => {
    const group = new three.Group();
    const line = (points: Point[], color: number, dashed: boolean) => {
      const geometry = new three.BufferGeometry().setFromPoints(points.map((p) => new three.Vector3(p.x, 0.04, p.z)));
      const object = new three.Line(geometry, dashed ? new three.LineDashedMaterial({ color, dashSize: 0.3, gapSize: 0.2, depthTest: false }) : new three.LineBasicMaterial({ color, transparent: true, opacity: 0.6 }));
      if (dashed) object.computeLineDistances();
      group.add(object);
    };
    for (const zone of plan.zones) line([...zone.outline, zone.outline[0]], ROOM, false);
    for (const route of plan.routes) line(route.points, ROUTE, true);
    return group;
  };
}

/** The measured line with a tick at each end, seen through what is in front of it. */
function measuredLine(m: Measured) {
  return (three: typeof import("three")) => {
    const ends = measuredEnds(m).map((p) => new three.Vector3(p.x, p.y + 0.02, p.z)), geometry = new three.BufferGeometry().setFromPoints(ends), group = new three.Group();
    const line = new three.Line(geometry, new three.LineBasicMaterial({ color: ROUTE, depthTest: false })), dots = new three.Points(geometry.clone(), new three.PointsMaterial({ color: ROUTE, size: 7, sizeAttenuation: false, depthTest: false }));
    line.renderOrder = dots.renderOrder = 12;
    group.add(line, dots);
    return group;
  };
}

export const NAMES_KEY = "scenographist.canvas-names";
const stored = () => { try { return window.localStorage.getItem(NAMES_KEY) !== "off"; } catch { return true; } };
/** The names, the plan's lines and its caption for one Studio view, with the command that hides them. */
export function useCanvasNames(scene: Scene, selected: string[], view: "plan" | "perspective", { active = true, few = false, measured = null }: { active?: boolean; few?: boolean; measured?: Measured | null } = {}) {
  // The viewport writes lengths itself: it is told to draw again when the units change.
  const units = useDisplayUnits(), [shown, setShown] = useState(stored);
  const toggle = useCallback(() => setShown((was) => {
    try { window.localStorage.setItem(NAMES_KEY, was ? "off" : "on"); } catch { /* This visit only. */ }
    return !was;
  }), []);
  useShortcut({ id: "studio-canvas-names", label: `Studio: ${shown ? "hide" : "show"} names on the canvas`, key: "", run: toggle });
  const plan = view === "plan", on = shown && active;
  const saved = useMemo(() => (plan && active ? planOf(scene) : null), [scene.settings, plan, active]);
  useEffect(() => {
    if (!saved || !(saved.zones.length + saved.routes.length)) return;
    viewportBridge.setOverlay("canvas-plan", planLines(saved));
    return () => viewportBridge.setOverlay("canvas-plan", null);
  }, [saved]);
  // A measurement stays drawn with its length, also with the names hidden (#156).
  const line = active ? measured : null;
  useEffect(() => {
    if (!line) return;
    viewportBridge.setOverlay("field-measured", measuredLine(line));
    return () => viewportBridge.setOverlay("field-measured", null);
  }, [line]);
  const names = useMemo(() => {
    const [a, b] = line ? measuredEnds(line) : [];
    const label: CanvasName[] = line && a && b ? [{ id: "measured", kind: "measure", text: measuredLength(line.metres), at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 } }] : [];
    return on || label.length ? [...label, ...(on ? canvasNames(scene, selected, plan, few) : [])] : undefined;
  }, [line, scene.objects, scene.settings, selected.join(), plan, few, on, units]);
  const caption = useMemo(() => (saved ? planCaption(scene) : ""), [saved]);
  return { names, caption };
}
