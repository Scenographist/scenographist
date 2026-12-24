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
const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest('[role="dialog"], [role="menu"]'));

export function SceneWalk({ scene, mobile, onStop, announce, stopRef }: {
  scene: Scene;
  mobile: boolean;
  onStop: () => void;
  announce: (text: string) => void;
  stopRef?: RefObject<HTMLButtonElement>;
}) {
  useDisplayUnits();
  const who = useMemo(() => walkerFor(scene), [scene.discipline, scene.settings]);
  const solids = useMemo(() => walkSolids(scene.objects), [scene.objects]);
  const rooms = useMemo(() => { try { return experienceOf(scene)?.zones ?? []; } catch { return []; } }, [scene.settings]);
  const live = useRef({ who, solids, rooms, bounds: scene.bounds, onStop, announce });
  live.current = { who, solids, rooms, bounds: scene.bounds, onStop, announce };
  const [blocked, setBlocked] = useState(false);
  const [place, setPlace] = useState({ room: "", up: 0 });
  const held = useRef(new Set<Way | "fast">());
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set());
  const press = (way: Way, on: boolean) => {
    if (on) held.current.add(way); else held.current.delete(way);
    setPressed(new Set(held.current));
  };

  useEffect(() => {
    const start = walkStart(scene, live.current.solids, live.current.who);
    if (!start) { setBlocked(true); return; }
    const at: WalkStart = { ...start };
    const keys = held.current;
    const clear = () => { keys.clear(); setPressed(new Set()); };
    const down = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (typing(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      if (key === "escape") { event.preventDefault(); event.stopPropagation(); live.current.onStop(); return; }
      const way = KEYS[key];
      if (!way) return;
      // Studio has these letters as shortcuts; while walking they walk.
      event.preventDefault();
      event.stopPropagation();
      keys.add(way);
    };
    const up = (event: KeyboardEvent) => { const way = KEYS[event.key.toLowerCase()]; if (way) keys.delete(way); };
    const hide = () => { if (document.visibilityState === "hidden") clear(); };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", hide);
    let frame = 0, last = performance.now(), room: string | null = null, height = -1;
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
      if (!keys.size) return;
      const on = (way: Way) => (keys.has(way) ? 1 : 0), { who, solids, bounds } = live.current;
      at.yaw += (on("turn-left") - on("turn-right")) * TURN * dt;
      const ahead = on("forward") - on("back"), side = on("right") - on("left");
      if (ahead || side) {
        const turn = (at.yaw * Math.PI) / 180, by = ((keys.has("fast") ? who.fast : who.speed) * dt) / Math.hypot(ahead, side);
        Object.assign(at, walkStep(at, { x: (-Math.sin(turn) * ahead + Math.cos(turn) * side) * by, z: (-Math.cos(turn) * ahead - Math.sin(turn) * side) * by }, solids, who, bounds));
      }
      show();
    };
    show();
    live.current.announce(`Walking${room ? `, in ${room}` : ""}. W A S D or the arrow keys move, Escape stops.`);
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", hide);
      keys.clear();
      viewportBridge.setView(null);
    };
    // One walk per scene; edits by others move the solids, not the person.
  }, [scene.id]);

  return (
    <div role="group" aria-label="Walking the scene" data-testid="scene-walk"
      className={cn("absolute inset-x-2 bottom-2 z-30 mx-auto max-w-xl space-y-2 rounded-md border bg-background/95 p-2 text-xs", !mobile && "w-fit")}>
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
          <Button key={way} type="button" size="sm" variant={pressed.has(way) ? "secondary" : "outline"} aria-label={label} title={`${label}, hold`}
            className={cn("touch-none select-none", mobile ? "min-h-12 min-w-12 flex-1 text-base" : "min-w-9")}
            onContextMenu={(event) => event.preventDefault()}
            onPointerDown={(event) => { event.currentTarget.setPointerCapture?.(event.pointerId); press(way, true); }}
            onPointerUp={() => press(way, false)} onPointerCancel={() => press(way, false)} onLostPointerCapture={() => press(way, false)}
            // Enter and Space hold it down too.
            onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); press(way, true); } }}
            onKeyUp={(event) => { if (event.key === "Enter" || event.key === " ") press(way, false); }} onBlur={() => press(way, false)}>
            <span aria-hidden>{glyph}</span>
          </Button>
        ))}
        <Button ref={stopRef} type="button" size="sm" className={cn("shrink-0", mobile && "min-h-12")} aria-keyshortcuts="Escape" onClick={onStop}>Stop walking</Button>
      </div>
      <p className="text-muted-foreground">
        {mobile ? "Hold a button to move." : "W A S D or arrows · Q E turn · Shift faster · Esc stops."} Generated models are walked round as boxes. Not an access or escape check.
      </p>
    </div>
  );
}
