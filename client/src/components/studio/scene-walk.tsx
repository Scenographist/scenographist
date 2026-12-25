/**
 * Walking the open scene at eye height, inside Guided (#5). It only looks: the
 * scene, the selection and the orbit it came from are as they were on leaving.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Scene } from "@shared/scene";
import { experienceOf } from "@shared/lens/experience/saved";
import { walkerFor, walkSolids, walkStart, walkStep, type WalkStart } from "@shared/lens/games/walk";
import { insideZone } from "@shared/playback/targets";
import { Button } from "@/components/ui/button";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { cn } from "@/lib/utils";
import { viewportBridge } from "./viewport-bridge";

type Way = "forward" | "back" | "left" | "right" | "turn-left" | "turn-right";
const KEYS: Record<string, Way | "fast"> = { w: "forward", arrowup: "forward", s: "back", arrowdown: "back", a: "left", d: "right", q: "turn-left", arrowleft: "turn-left", e: "turn-right", arrowright: "turn-right", shift: "fast" };
const PADS: { way: Way; label: string; glyph: string }[] = [
  { way: "turn-left", label: "Turn left", glyph: "↶" }, { way: "forward", label: "Walk forward", glyph: "↑" },
  { way: "back", label: "Walk back", glyph: "↓" }, { way: "turn-right", label: "Turn right", glyph: "↷" },
];
const TURN = 90; // degrees a second
const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'));

/** A tap, or a click from a screen reader or a switch, moves for this long, in seconds of walking. */
const TAP = 0.25;

export function SceneWalk({ scene, mobile, below = false, onStop, onStart, announce, stopRef }: {
  scene: Scene;
  mobile: boolean;
  /** Under the scene rather than on it: large text on a phone. */
  below?: boolean;
  onStop: () => void;
  /** Somebody is walking: there was a place to stand. */
  onStart?: () => void;
  announce: (text: string) => void;
  stopRef?: RefObject<HTMLButtonElement>;
}) {
  useDisplayUnits();
  const who = useMemo(() => walkerFor(scene), [scene.discipline, scene.settings]);
  const solids = useMemo(() => walkSolids(scene), [scene.objects, scene.settings]);
  const rooms = useMemo(() => { try { return experienceOf(scene)?.zones ?? []; } catch { return []; } }, [scene.settings]);
  const live = useRef({ who, solids, rooms, bounds: scene.bounds, onStop, onStart, announce, mobile });
  live.current = { who, solids, rooms, bounds: scene.bounds, onStop, onStart, announce, mobile };
  const [blocked, setBlocked] = useState(false);
  const [place, setPlace] = useState({ room: "", up: 0 });
  // What is held down, and what is left of its first step: a short tap still takes one.
  // Counted in the walk's own frames, so it is the same step on a slow device.
  const held = useRef(new Map<Way | "fast", { down: boolean; left: number }>());
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set());
  const press = (way: Way | "fast", on: boolean) => {
    const was = held.current.get(way);
    if (on) { if (!was?.down) held.current.set(way, { down: true, left: Math.max(0, was?.left ?? 0) + TAP }); }
    else if (was) was.down = false;
    setPressed((all) => { const next = new Set(all); if (on) next.add(way); else next.delete(way); return next; });
  };

  useEffect(() => {
    const start = walkStart(scene, live.current.solids, live.current.who);
    const keys = held.current;
    const clear = () => { keys.clear(); setPressed(new Set()); };
    const down = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      // A Mac sends no release for a letter let go while Command is down.
      if (event.metaKey) clear();
      if (typing(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      if (key === "escape") { event.preventDefault(); event.stopPropagation(); live.current.onStop(); return; }
      const way = start ? KEYS[key] : undefined;
      // Studio has letters as shortcuts, some for controls that are away; while walking they walk or do nothing.
      if (key.length === 1 && key !== " ") event.stopPropagation();
      if (!way) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) press(way, true);
    };
    const up = (event: KeyboardEvent) => { const way = KEYS[event.key.toLowerCase()]; if (way) press(way, false); };
    const hide = () => { if (document.visibilityState === "hidden") clear(); };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", hide);
    const off = () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", hide);
      keys.clear();
    };
    if (!start) {
      setBlocked(true);
      live.current.announce("There is no free place to stand in this scene. Escape closes.");
      return off;
    }
    const at: WalkStart = { ...start };
    let frame = 0, last = NaN, room: string | null = null, height = -1;
    const show = () => {
      const { who, rooms } = live.current;
      viewportBridge.setView({ position: { x: at.x, y: at.y + who.eyeHeight, z: at.z }, rotation: { x: 0, y: at.yaw, z: 0 }, fov: 70, restore: true });
      const now = rooms.find((r) => insideZone({ id: r.id, outline: r.outline }, at))?.name ?? "", floor = Math.round(at.y * 10) / 10;
      if (now === room && floor === height) return;
      if (now !== room && now && room !== null) live.current.announce(`Now in ${now}.`);
      room = now; height = floor;
      setPlace({ room: now, up: floor });
    };
    const tick = (time: number) => {
      frame = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (time - last) / 1000);
      last = time;
      if (!(dt > 0)) return; // The first frame only starts the clock.
      keys.forEach((key, way) => { if (!key.down && key.left <= 0) keys.delete(way); });
      if (!keys.size) return;
      const on = (way: Way) => { const key = keys.get(way); return !key ? 0 : key.down ? 1 : Math.min(1, key.left / dt); }, { who, solids, bounds } = live.current;
      at.yaw += (on("turn-left") - on("turn-right")) * TURN * dt;
      const ahead = on("forward") - on("back"), side = on("right") - on("left");
      if (ahead || side) {
        const turn = (at.yaw * Math.PI) / 180, by = ((keys.has("fast") ? who.fast : who.speed) * dt) / Math.max(1, Math.hypot(ahead, side));
        Object.assign(at, walkStep(at, { x: (-Math.sin(turn) * ahead + Math.cos(turn) * side) * by, z: (-Math.cos(turn) * ahead - Math.sin(turn) * side) * by }, solids, who, bounds));
      }
      keys.forEach((key) => { key.left -= dt; });
      show();
    };
    show();
    live.current.onStart?.();
    live.current.announce(`Walking${room ? `, in ${room}` : ""}. ${live.current.mobile ? "Hold a button to move or turn, or tap it for one step."
      : "W and S or the up and down arrows walk, A and D step sideways, Q and E or the left and right arrows turn, Escape stops."}`);
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      off();
      viewportBridge.setView(null);
    };
    // One walk per scene; edits by others move the solids, not the person.
  }, [scene.id]);

  return (
    <div role="group" aria-label="Walking the scene" data-testid="scene-walk"
      className={cn("space-y-2 bg-background/95 p-2 text-xs", below ? "border-t" : "absolute inset-x-2 bottom-2 z-30 mx-auto max-w-xl rounded-md border", !mobile && "w-fit")}>
      {blocked ? (
        <p role="alert">There is no free place to stand in this scene. Move or hide what fills it, then walk again.</p>
      ) : (
        <p data-testid="scene-walk-place">
          <span className="text-foreground">{place.room || "Walking"}</span>
          <span className="text-muted-foreground"> · eye height {formatLength(who.eyeHeight)}{place.up >= 0.1 ? ` · standing ${formatLength(place.up)} up` : ""}</span>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1">
        {!blocked && PADS.map(({ way, label, glyph }) => (
          <Button key={way} type="button" size="sm" variant={pressed.has(way) ? "secondary" : "outline"} aria-label={label} title={`${label}: hold, or tap for one step`}
            className={cn("touch-none select-none", mobile ? "min-h-[48px] min-w-[48px] flex-1 text-base" : "min-w-9")}
            onContextMenu={(event) => event.preventDefault()}
            onPointerDown={(event) => { event.currentTarget.setPointerCapture?.(event.pointerId); press(way, true); }}
            onPointerUp={() => press(way, false)} onPointerCancel={() => press(way, false)} onLostPointerCapture={() => press(way, false)}
            // A click with no pointer behind it, from a screen reader or voice control, is one step.
            onClick={(event) => { if (event.detail === 0) { press(way, true); press(way, false); } }}
            // Enter and Space hold it down too.
            onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); press(way, true); } }}
            onKeyUp={(event) => { if (event.key === "Enter" || event.key === " ") press(way, false); }} onBlur={() => press(way, false)}>
            <span aria-hidden>{glyph}</span>
          </Button>
        ))}
        <Button ref={stopRef} type="button" size="sm" className={cn("shrink-0", mobile && "min-h-[48px]")} aria-keyshortcuts="Escape" onClick={onStop}>{blocked ? "Close" : "Stop walking"}</Button>
      </div>
      <p className={cn("text-muted-foreground", blocked && "hidden")}>
        {mobile ? "Hold a button, or tap for one step." : "W S or ↑ ↓ walk · A D sideways · Q E or ← → turn · Shift faster · Esc stops."} Generated models are walked round as boxes. Not an access or escape check.
      </p>
    </div>
  );
}
