/**
 * Keys, held buttons and drags on the 3D view, turned into steps of the one
 * player controller (#1223). Guided walk and the Games lens each make one.
 */
import type { Scene } from "@shared/scene";
import { playerAt, playStep, settled, type Player } from "@shared/lens/games/play";
import type { Walker, WalkSolid, WalkStart } from "@shared/lens/games/walk";

export type Way = "forward" | "back" | "left" | "right" | "turn-left" | "turn-right" | "look-up" | "look-down";
type Hold = Way | "fast";
const KEYS: Record<string, Hold> = { w: "forward", arrowup: "forward", s: "back", arrowdown: "back", a: "left", d: "right", q: "turn-left", arrowleft: "turn-left", e: "turn-right", arrowright: "turn-right", pageup: "look-up", pagedown: "look-down", shift: "fast" };
const TURN = 90; // degrees a second
/** A tap, or a click from a screen reader or a switch, moves for this long, in seconds of walking. */
const TAP = 0.25;
export const WALK_FOV = 70;
const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'));
/** Space presses a button that has the focus; anywhere else it jumps. */
const onControl = (el: EventTarget | null) => el instanceof Element && !!el.closest("button, a[href], summary, [role=button], [role=link], [role=radio], [role=checkbox], [role=switch], [role=tab], [role=option]");

export interface WalkHost {
  /** Read on every step: edits by others move the solids, not the person. */
  world: () => { who: Walker; solids: WalkSolid[]; bounds: Scene["bounds"] };
  /** The person moved, turned or looked. */
  moved: (at: Player) => void;
  /** Something other than Shift is held, or a drag began. */
  leaving?: () => void;
  held?: (ways: ReadonlySet<string>) => void;
  stop: () => void;
  interact?: () => void;
  /** A key of the host's own; true when it used it. */
  key?: (key: string, event: KeyboardEvent) => boolean;
  /** Keep letters from the page's shortcuts while walking. */
  quiet?: boolean;
}
export interface WalkController {
  at: () => Player;
  press: (way: Hold, on: boolean) => void;
  jump: () => void;
  place: (start: WalkStart) => void;
  /** The solids changed by themselves: stand on what is there now, or fall. */
  settle: () => void;
  end: () => void;
}

/** With no place to stand (`start` null) only the way out works. */
export function startWalking(start: WalkStart | null, host: WalkHost): WalkController {
  // What is held down, and what is left of its first step: a short tap still takes one.
  // Counted in the walk's own frames, so it is the same step on a slow device.
  const keys = new Map<Hold, { down: boolean; left: number }>();
  let at = playerAt(start ?? { x: 0, y: 0, z: 0, yaw: 0 }), hop = false, frame = 0, last = NaN, drag: { id: number; x: number; y: number; by: number } | null = null, turn = 0, tilt = 0;
  const say = () => host.held?.(new Set(Array.from(keys).flatMap(([way, key]) => (key.down ? [way] : []))));
  const press = (way: Hold, on: boolean) => {
    const was = keys.get(way);
    if (on) { if (!was?.down) keys.set(way, { down: true, left: Math.max(0, was?.left ?? 0) + TAP }); }
    else if (was) was.down = false;
    say();
  };
  const clear = () => { keys.clear(); hop = false; drag = null; turn = tilt = 0; say(); };
  const down = (event: KeyboardEvent) => {
    const key = event.key.toLowerCase();
    // A Mac sends no release for a letter let go while Command is down.
    if (event.metaKey) clear();
    if (typing(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
    if (host.key?.(key, event)) return;
    const used = () => { event.preventDefault(); event.stopPropagation(); };
    if (key === "escape") { used(); host.stop(); return; }
    // Studio has letters as shortcuts, some for controls that are away; while walking they walk or do nothing.
    if (host.quiet && key.length === 1 && key !== " ") event.stopPropagation();
    if (!start) return;
    if (key === "f" && host.interact) { used(); if (!event.repeat) host.interact(); return; }
    if ((key === "j" || (key === " " && !onControl(event.target))) && host.world().who.jump) { used(); if (!event.repeat) hop = true; return; }
    const way = KEYS[key];
    if (!way) return;
    used();
    if (!event.repeat) press(way, true);
  };
  const up = (event: KeyboardEvent) => { const way = KEYS[event.key.toLowerCase()]; if (way) press(way, false); };
  const hide = () => { if (document.visibilityState === "hidden") clear(); };
  // A drag on the 3D view, with a mouse or a finger, takes hold of what is seen and moves it.
  const grab = (event: PointerEvent) => {
    if (!start || drag || event.button !== 0 || !(event.target instanceof HTMLCanvasElement) || event.target.dataset.view !== "perspective") return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, by: WALK_FOV / (event.target.clientHeight || 600) };
  };
  const pull = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return;
    turn += (event.clientX - drag.x) * drag.by; tilt += (event.clientY - drag.y) * drag.by;
    drag = { ...drag, x: event.clientX, y: event.clientY };
  };
  const drop = (event: PointerEvent) => { if (drag?.id === event.pointerId) drag = null; };
  window.addEventListener("keydown", down, true);
  window.addEventListener("keyup", up, true);
  window.addEventListener("blur", clear);
  document.addEventListener("visibilitychange", hide);
  window.addEventListener("pointerdown", grab, true);
  window.addEventListener("pointermove", pull, true);
  window.addEventListener("pointerup", drop, true);
  window.addEventListener("pointercancel", drop, true);

  const tick = (time: number) => {
    frame = requestAnimationFrame(tick);
    const dt = Math.min(0.1, (time - last) / 1000);
    last = time;
    if (!(dt > 0)) return; // The first frame only starts the clock.
    keys.forEach((key, way) => { if (!key.down && key.left <= 0) keys.delete(way); });
    if (!keys.size && !at.inAir && !hop && !turn && !tilt) return;
    // Shift alone, as in Shift+Tab, moves nobody.
    if (keys.size > (keys.has("fast") ? 1 : 0) || turn || tilt || hop) host.leaving?.();
    const on = (way: Way) => { const key = keys.get(way); return !key ? 0 : key.down ? 1 : Math.min(1, key.left / dt); }, { who, solids, bounds } = host.world();
    at = playStep(at, { ahead: on("forward") - on("back"), side: on("right") - on("left"), turn: turn + (on("turn-left") - on("turn-right")) * TURN * dt,
      tilt: tilt + (on("look-up") - on("look-down")) * TURN * dt, fast: keys.has("fast"), jump: hop }, dt, solids, who, bounds);
    hop = false; turn = tilt = 0;
    keys.forEach((key) => { key.left -= dt; });
    host.moved(at);
  };
  if (start) frame = requestAnimationFrame(tick);
  return {
    at: () => at, press, jump: () => { hop = true; },
    place: (next) => { clear(); at = playerAt(next); },
    settle: () => {
      const { solids, who } = host.world(), next = settled(at, solids, who);
      if (next === at) return;
      at = next;
      host.moved(at);
    },
    end: () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pointerdown", grab, true);
      window.removeEventListener("pointermove", pull, true);
      window.removeEventListener("pointerup", drop, true);
      window.removeEventListener("pointercancel", drop, true);
      keys.clear();
    },
  };
}
/** Where a player's eyes are and look. */
export const eyesOf = (at: Player, eyeHeight: number) => ({ position: { x: at.x, y: at.y + eyeHeight, z: at.z }, rotation: { x: at.pitch, y: at.yaw, z: 0 }, fov: WALK_FOV });
