/**
 * Walking the open scene at eye height, inside Guided (#5). The scene, the
 * selection and the orbit it came from are as they were on leaving; only "Save
 * this view for reviewers" keeps something, a review stop beside the scene.
 */
import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Scene } from "@shared/scene";
import { experienceOf } from "@shared/lens/experience/saved";
import { walkerFor, walkSolids, walkStart, walkStep, type WalkPlace, type WalkStart } from "@shared/lens/games/walk";
import { insideZone } from "@shared/playback/targets";
import { SEATED_EYE_HEIGHT_M } from "@shared/xr/navigation";
import type { ReviewViewpoint } from "@/components/review/viewpoint-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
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

const viewsUrl = (sceneId: string) => `/api/scenes/${sceneId}/viewpoints`;
/** The server takes this many stops in one list. */
const MOST_VIEWS = 50;
/** And a name of this many characters. */
const LONGEST_NAME = 120;
/** Scrolls something new into sight: on a phone the section it is in can be lower than what it holds. */
const showNew = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest" });
/** A point in the room: its middle, or for a bent room the middle of a corner's diagonal, one of which is always inside. */
const middleOf = (room: { id: string; outline: { x: number; z: number }[] }) => {
  const { outline } = room, n = outline.length, middle = { x: outline.reduce((sum, p) => sum + p.x, 0) / n, z: outline.reduce((sum, p) => sum + p.z, 0) / n };
  return [middle, ...outline.map((p, i) => ({ x: (p.x + outline[(i + 2) % n].x) / 2, z: (p.z + outline[(i + 2) % n].z) / 2 }))].find((p) => insideZone(room, p)) ?? middle;
};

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
  const ids = useId();
  // Guided is given its data as props and needs no provider, so the app's own client is named here.
  const saved = useQuery<{ viewpoints: ReviewViewpoint[] }>({ queryKey: [viewsUrl(scene.id)], refetchOnMount: "always" }, queryClient);
  const views = saved.data?.viewpoints ?? [];
  const [seated, setSeated] = useState(false);
  const eye = seated ? SEATED_EYE_HEIGHT_M : who.eyeHeight;
  // The place chosen last, until a step or a turn leaves it; then it can be chosen again.
  const [chosen, setChosen] = useState({ at: "start", note: "" });
  const [open, setOpen] = useState(!mobile);
  const control = useRef<{ go: (place?: WalkPlace) => WalkStart | null; show: () => void } | null>(null);
  const live = useRef({ scene, who, eye, solids, rooms, onStop, onStart, announce, mobile });
  live.current = { scene, who, eye, solids, rooms, onStop, onStart, announce, mobile };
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
      // In the save form Escape closes the form, from its buttons too.
      if (key === "escape" && event.target instanceof Element && event.target.closest('[data-testid="scene-walk"] form')) return;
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
      const { eye, rooms } = live.current;
      viewportBridge.setView({ position: { x: at.x, y: at.y + eye, z: at.z }, rotation: { x: 0, y: at.yaw, z: 0 }, fov: 70, restore: true });
      const now = rooms.find((r) => insideZone({ id: r.id, outline: r.outline }, at))?.name ?? "", floor = Math.round(at.y * 10) / 10;
      if (now === room && floor === height) return;
      if (now !== room && now && room !== null) live.current.announce(`Now in ${now}.`);
      room = now; height = floor;
      setPlace({ room: now, up: floor });
    };
    control.current = {
      show,
      go: (place) => {
        const { scene, solids, who } = live.current, next = walkStart(scene, solids, who, place);
        if (!next) return null;
        clear();
        Object.assign(at, next);
        room = null; // The choice is announced instead of the room.
        show();
        return next;
      },
    };
    const tick = (time: number) => {
      frame = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (time - last) / 1000);
      last = time;
      if (!(dt > 0)) return; // The first frame only starts the clock.
      keys.forEach((key, way) => { if (!key.down && key.left <= 0) keys.delete(way); });
      if (!keys.size) return;
      // Shift alone, as in Shift+Tab, moves nobody.
      if (keys.size > (keys.has("fast") ? 1 : 0)) setChosen((was) => (was.at || was.note ? { at: "", note: "" } : was));
      const on = (way: Way) => { const key = keys.get(way); return !key ? 0 : key.down ? 1 : Math.min(1, key.left / dt); }, { who, solids, scene: { bounds } } = live.current;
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
      control.current = null;
      viewportBridge.setView(null);
    };
    // One walk per scene; edits by others move the solids, not the person.
  }, [scene.id]);
  useEffect(() => control.current?.show(), [eye]);

  const choose = (at: string) => {
    const room = rooms.find((r) => `room:${r.id}` === at), view = views.find((v) => `view:${v.id}` === at);
    const place = room ? middleOf(room) : view ? { x: view.position.x, z: view.position.z, eye: view.position.y, toward: view.target } : undefined;
    const name = room ? `the middle of ${room.name}` : view ? view.name : "the usual start";
    const now = control.current?.go(place);
    if (!now) {
      const note = `There is no free place to stand near ${name}. You are where you were.`;
      setChosen({ at: "", note });
      return announce(note);
    }
    const notes: string[] = [], away = place ? Math.hypot(now.x - place.x, now.z - place.z) : 0;
    if (away > 0.01) notes.push(`There is no free place at ${name}. You are at the nearest one, ${formatLength(away)} away.`);
    if (view) {
      // A view saved from a seat is seen from a seat again.
      const height = view.position.y - now.y, sits = Math.abs(height - SEATED_EYE_HEIGHT_M) < 0.05, stands = Math.abs(height - who.eyeHeight) < 0.05;
      if (sits !== stands) setSeated(sits);
      if (!sits && !stands) notes.push(`This view was saved from ${formatLength(view.position.y)} up. You see it from ${formatLength(now.y + eye)}.`);
    }
    const note = notes.join(" ");
    setChosen({ at, note });
    announce(note || `Standing at ${name}.`);
  };

  const ending = ` view${seated ? ", seated" : ""}`;
  return (
    <div role="group" aria-label="Walking the scene" data-testid="scene-walk"
      className={cn("flex flex-col gap-2 bg-background/95 p-2 text-xs", !mobile && "w-fit",
        // Never higher than the scene it lies on: the place and view part scrolls, and the walk and its way out stay in reach.
        below ? "border-t" : "absolute inset-x-2 bottom-2 z-30 mx-auto max-h-[calc(100%-1rem)] max-w-xl rounded-md border",
        // Upright, some of the scene stays in sight; on its side a phone has the width for two columns instead.
        mobile && !below && "[@media(min-height:500px)]:max-h-[80%]",
        mobile && !below && open && !blocked && "[@media(max-height:499px)]:grid [@media(max-height:499px)]:max-w-none [@media(max-height:499px)]:grid-cols-2 [@media(max-height:499px)]:grid-rows-[auto_auto_1fr]")}>
      {blocked ? (
        <p role="alert">There is no free place to stand in this scene. Move or hide what fills it, then walk again.</p>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <p data-testid="scene-walk-place">
            <span className="text-foreground">{place.room || "Walking"}</span>
            <span className="text-muted-foreground"> · eye height {formatLength(eye)}{place.up >= 0.1 ? ` · standing ${formatLength(place.up)} up` : ""}</span>
          </p>
          {/* A phone keeps the scene clear until these are wanted. */}
          {mobile && <Button type="button" size="sm" variant="outline" className="min-h-11" aria-expanded={open} aria-controls={`${ids}-place`} onClick={() => setOpen(!open)}>Place and view</Button>}
        </div>
      )}
      {!blocked && (
        // Folded it is only hidden: a name being typed, or a save under way, goes on. The padding keeps focus rings whole.
        <div id={`${ids}-place`} hidden={!open} className={cn("-m-1 min-h-0 space-y-2 overflow-y-auto p-1", mobile && !below && "[@media(max-height:499px)]:row-span-3")}>
          <div className="flex flex-wrap items-center gap-2">
            <span id={`${ids}-at`}>Stand at</span>
            <Select value={chosen.at} onValueChange={choose}>
              <SelectTrigger id={`${ids}-list`} aria-labelledby={`${ids}-at ${ids}-list`} className={cn("h-auto min-h-8 min-w-0 flex-1 py-1 text-xs", mobile ? "min-h-11" : "w-48")}><SelectValue placeholder="Choose a place" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="start">The usual start</SelectItem>
                {rooms.length > 0 && <SelectGroup><SelectLabel>Rooms</SelectLabel>{rooms.map((r) => <SelectItem key={r.id} value={`room:${r.id}`}>{r.name}</SelectItem>)}</SelectGroup>}
                {views.length > 0 && <SelectGroup><SelectLabel>Saved views</SelectLabel>{views.map((v) => <SelectItem key={v.id} value={`view:${v.id}`}>{v.name}</SelectItem>)}</SelectGroup>}
              </SelectContent>
            </Select>
            <div role="group" aria-label="Eye height" className={cn("flex gap-1", mobile && "w-full [&>button]:min-h-11 [&>button]:flex-1")}>
              <Button type="button" size="sm" variant={seated ? "outline" : "secondary"} aria-pressed={!seated} onClick={() => setSeated(false)}>Standing</Button>
              <Button type="button" size="sm" variant={seated ? "secondary" : "outline"} aria-pressed={seated} onClick={() => setSeated(true)}>Seated, {formatLength(SEATED_EYE_HEIGHT_M, undefined, 2)}</Button>
            </div>
          </div>
          {chosen.note && <p>{chosen.note}</p>}
          {seated && <p className="text-muted-foreground">Seated changes the view only: you still move as if standing.</p>}
          {saved.isError && <p>The saved views could not be loaded, so they are not in this list.</p>}
          <SaveView key={scene.id} sceneId={scene.id} suggested={(place.room || "Visitor").slice(0, LONGEST_NAME - ending.length) + ending} mobile={mobile} announce={announce} onFailed={() => setOpen(true)} />
        </div>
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

/** Keeps what the walk shows now as a scene-wide review stop, after saying who will see it. */
function SaveView({ sceneId, suggested, mobile, announce, onFailed }: { sceneId: string; suggested: string; mobile: boolean; announce: (text: string) => void; onFailed: () => void }) {
  const ids = useId();
  const [name, setName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  const opener = useRef<HTMLButtonElement>(null), asked = useRef(false), here = useRef(false);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  // Back to the button that asked, once it is there again.
  useEffect(() => { if (name === null && asked.current) { asked.current = false; opener.current?.focus({ preventScroll: true }); } }, [name]);

  async function save() {
    const view = viewportBridge.get().view, wanted = name?.trim();
    if (!view || !wanted || saving) return;
    const url = viewsUrl(sceneId), turn = (view.rotation.y * Math.PI) / 180, { x, y, z } = view.position;
    const read = async () => ((await (await apiRequest("GET", url)).json()) as { viewpoints: ReviewViewpoint[] }).viewpoints;
    const fail = (text: string) => {
      // The walk can be over before the answer comes.
      if (!here.current) return void toast({ variant: "destructive", title: `“${wanted}” for reviewers`, description: text });
      setSaid({ text, failed: true });
      onFailed();
    };
    let sent = false;
    setSaving(true);
    setSaid(null);
    try {
      // The server replaces the whole list, so it is read just before and checked just after.
      const before = await read();
      if (before.length >= MOST_VIEWS) return fail(`A scene keeps at most ${MOST_VIEWS} saved views. Remove one under Viewpoints in Advanced, then save again.`);
      sent = true;
      const answer = await apiRequest("PUT", url, { viewpoints: [
        ...before.map(({ id, name, position, target, fov }) => ({ id, name, position, target, fov })),
        { name: wanted, position: { x, y, z }, target: { x: x - Math.sin(turn) * 3, y, z: z - Math.cos(turn) * 3 }, fov: view.fov },
      ] });
      const id = ((await answer.json()) as { viewpoints: ReviewViewpoint[] }).viewpoints.at(-1)?.id;
      const now = await read().catch(() => null);
      if (now && !now.some((v) => v.id === id)) return fail("The view is missing: the list was changed somewhere else at the same moment. Save it again.");
      const text = now ? `“${wanted}” is saved. Reviewers can choose it.` : `“${wanted}” was saved, but the list could not be checked afterwards.`;
      asked.current = true;
      setName(null);
      setSaid({ text, failed: false });
      announce(text);
    } catch (error) {
      const reason = serverReason(error instanceof Error ? error.message : "");
      // With no answer, the list may have been stored all the same.
      fail(sent && errorStatus(error) === undefined ? `${reason} The view may have been saved: look under Saved views before trying again.` : `The view was not saved. ${reason}`);
    } finally {
      setSaving(false);
      // The stop editor in Advanced would otherwise write its older list back.
      void queryClient.invalidateQueries({ predicate: ({ queryKey: [key] }) => typeof key === "string" && key.startsWith(url) });
    }
  }

  return (
    <div className="space-y-2">
      {name === null ? (
        <Button ref={opener} type="button" size="sm" variant="outline" className={cn(mobile && "min-h-11 w-full")} onClick={() => { setSaid(null); setName(suggested); }}>Save this view for reviewers</Button>
      ) : (
        <form ref={showNew} className="scroll-m-1 space-y-2" onSubmit={(event) => { event.preventDefault(); void save(); }}
          onKeyDown={(event) => { if (event.key !== "Escape") return; event.stopPropagation(); if (!saving) { asked.current = true; setName(null); } }}>
          <p id={`${ids}-who`}>Every open review link of this scene will show this view, also links you have sent already and links to older takes.</p>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={`${ids}-name`}>Name</label>
            <Input id={`${ids}-name`} autoFocus value={name} maxLength={LONGEST_NAME} readOnly={saving} aria-describedby={`${ids}-who`} className={cn("min-w-0 flex-1", mobile ? "h-11" : "h-8 text-xs")} onChange={(event) => setName(event.target.value)} />
            {/* Saving keeps the focus here (aria-disabled), for a next try. */}
            <Button type="submit" size="sm" className={cn(mobile && "min-h-11")} disabled={!name.trim()} aria-disabled={saving || undefined}>{saving ? "Saving…" : "Save view"}</Button>
            <Button type="button" size="sm" variant="ghost" className={cn(mobile && "min-h-11")} disabled={saving} onClick={() => { asked.current = true; setName(null); setSaid(null); }}>Cancel</Button>
          </div>
        </form>
      )}
      {said && <p ref={showNew} role={said.failed ? "alert" : undefined}>{said.text}</p>}
    </div>
  );
}
