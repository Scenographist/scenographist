/**
 * #137: one selectable object list kept in step with the plan, the inspector
 * and the cue captions. Rows are one Tab stop; ↑ ↓ select, Enter opens the
 * inspector, Esc there returns here. Options is the one disclosure for the
 * non-drag alternatives (Measure to…, cue navigation) and what Studio does
 * about motion and sound. It keeps working while the 3D view is paused.
 */
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Scene, SceneObject } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { useShortcut } from "@/lib/shortcuts";
import { VisitPlayer, type VisitHandle } from "./visit-player";
import { cn } from "@/lib/utils";
import { scrollWithin } from "@/lib/scroll-within";
import { PRECISION } from "./precision-panel";
import { MODEL_FAILED, useFailedModels } from "./model-failures";
import { clearGap, cueCaptions, objectsByRoom, roomLine, type RoomGroup } from "./object-list-model";

export interface ObjectListHandle {
  /** Focus the row of this object (or the selected row); false when there is none. */
  focusRow: (id?: string) => boolean;
  /** Open Options with Measure to… focused. */
  measure: () => void;
}

function useReducedMotion() {
  const query = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  const [reduced, setReduced] = useState(!!query?.matches);
  useEffect(() => {
    if (!query) return;
    const change = () => setReduced(query.matches);
    query.addEventListener?.("change", change);
    return () => query.removeEventListener?.("change", change);
  }, [query]);
  return reduced;
}

/** Moves an element with what is typed in it: a move alone blurs the field, which would save half a size. */
function moveInto(place: HTMLElement, host: HTMLElement) {
  if (host.parentElement === place) return;
  const at = document.activeElement, held = at instanceof HTMLElement && host.contains(at) ? at : null;
  const hush = (event: Event) => event.stopImmediatePropagation();
  for (const type of ["blur", "focusout"]) host.addEventListener(type, hush, true);
  place.appendChild(host);
  if (held && document.activeElement !== held) held.focus({ preventScroll: true });
  for (const type of ["blur", "focusout"]) host.removeEventListener(type, hush, true);
}
/** Draws into one element that moves between here and the slot, so what plays inside keeps its place. */
export function InSlot({ slot, children }: { slot: HTMLElement | null; children: ReactNode }) {
  const here = useRef<HTMLDivElement>(null), [host] = useState(() => document.createElement("div"));
  useLayoutEffect(() => { const place = slot ?? here.current; if (place) moveInto(place, host); }, [slot, host]);
  useLayoutEffect(() => () => host.remove(), [host]);
  return <><div ref={here} />{createPortal(children, host)}</>;
}

export const GuidedObjectList = forwardRef<ObjectListHandle, {
  scene: Scene;
  objects: SceneObject[];
  selected: string[];
  edited: ReadonlySet<string>;
  mobile: boolean;
  /** quiet: chosen from the list by key, so the inspector stays closed until Enter. */
  onSelect: (id: string, extend: boolean, quiet?: boolean) => void;
  /** Enter on a row: go to this object's sizes. */
  onOpen: (id: string, how: "key" | "pointer") => void;
  /** Desktop: its row in Precision is closed. */
  hidden?: boolean;
  announce: (text: string) => void;
  /** Close what lies over the list. */
  onReveal?: () => void;
  /** Phone: the 3D view is lost, so the list takes most of its room (#137). */
  roomy?: boolean;
  /** Large text on a phone: finding by name waits in Options. */
  large?: boolean;
  /** The list has the screen, or all the height it needs on a page that scrolls. */
  fills?: boolean | "page";
  /** Objects with a Field draft note, marked "note" (#156). */
  noted?: ReadonlySet<string>;
  /** The guided path plays the visit in its own panel (#543). */
  visitSlot?: HTMLElement | null;
  visitCovered?: boolean;
  /** Opens the visit's place, for its keys while that is only closed. */
  onShowVisit?: () => void;
  /** Phone: above the rows, in the list's own scroll, so the scene keeps its room (#362). */
  lead?: ReactNode;
  /** On a short screen it comes after the rows, which would have no room under it. */
  leadLast?: boolean;
}>(function GuidedObjectList({ scene, objects: inScene, selected, edited, mobile, onSelect, onOpen, announce, onReveal, hidden = false, roomy = false, large = false, fills = false, noted, visitSlot = null, visitCovered, onShowVisit, lead, leadLast = false }, ref) {
  useDisplayUnits();
  const ids = useId();
  const [filter, setFilter] = useState("");
  const [optionsOpen, setOptionsOpen] = useState(false), [finding, setFinding] = useState(false);
  const [measureTo, setMeasureTo] = useState("");
  const visit = useRef<VisitHandle>(null);
  const [edges, setEdges] = useState({ previous: false, next: false });
  const rows = useRef(new Map<string, HTMLLIElement>());
  const optionsButton = useRef<HTMLButtonElement>(null),
    measureSelect = useRef<HTMLSelectElement>(null),
    focusMeasure = useRef(false);
  const reducedMotion = useReducedMotion();
  const modelFailed = useFailedModels();
  const needle = filter.trim().toLowerCase();
  // By room in the order of the visit where there are rooms, in scene order where there are none.
  const rooms = useMemo(() => objectsByRoom(scene, inScene), [scene.settings, inScene]);
  const objects = useMemo(() => rooms?.groups.flatMap((group) => group.objects) ?? inScene, [rooms, inScene]);
  // A room is found by its own name, or as "Room 2" is written; "room" alone is not every room.
  const inRoom = (group: RoomGroup) => !!group.id && (group.name.toLowerCase().includes(needle) || (/^room\s*\d/.test(needle) && group.label.toLowerCase().startsWith(needle)));
  const groups = (rooms?.groups ?? [{ id: "", name: "", label: "", stops: "", objects }]).map((group) => ({ ...group,
    objects: needle && !inRoom(group) ? group.objects.filter((o) => o.name.toLowerCase().includes(needle)) : group.objects })).filter((group) => group.objects.length);
  const shown = groups.flatMap((group) => group.objects), place = new Map(shown.map((o, i) => [o.id, i]));
  const Box = rooms ? "div" : "ul";
  const roomOf = (id?: string) => roomLine(rooms?.groups.find((group) => group.objects.some((o) => o.id === id)));
  const order = !rooms ? "scene order" : rooms.routed ? "by route" : "by room";
  const single = selected.length === 1 ? objects.find((o) => o.id === selected[0]) : undefined;
  const activeIndex = Math.max(0, shown.findIndex((o) => selected.includes(o.id)));
  const captions = useMemo(() => cueCaptions(scene), [scene.settings, scene.objects]);

  // A pick on the plan or in a caption brings its row into view without
  // taking focus from wherever the person is working. So does a move to
  // another room, which takes the row with it.
  const singleRoom = rooms?.groups.find((group) => group.objects.some((o) => o.id === single?.id))?.id;
  useEffect(() => {
    const row = single && !hidden && rows.current.get(single.id);
    if (row && mobile) row.scrollIntoView?.({ block: "nearest" });
    else if (row) scrollWithin(row, PRECISION);
  }, [single?.id, singleRoom, !rooms, hidden]);
  // A row that is drawn again in another room, or when rooms come or go, keeps the focus it had.
  const active = document.activeElement, focused = active instanceof HTMLElement ? active.dataset.objectListRow : undefined;
  useLayoutEffect(() => {
    if (focused && document.activeElement === document.body) rows.current.get(focused)?.focus({ preventScroll: true });
  });
  useEffect(() => {
    if (optionsOpen && !hidden && focusMeasure.current) {
      focusMeasure.current = false;
      measureSelect.current?.focus();
    }
  }, [optionsOpen, hidden]);

  const focusRow = useCallback((id?: string) => {
    const target = id ?? single?.id ?? shown[0]?.id;
    const row = target ? rows.current.get(target) : undefined;
    if (!row) return false;
    row.focus({ preventScroll: false });
    // Under a sheet the list is not drawn, and takes no focus.
    return document.activeElement === row;
  }, [single?.id, shown]);
  const measure = useCallback(() => {
    focusMeasure.current = true;
    setOptionsOpen(true);
    // What lies over the list makes way; the effect above goes on from there.
    if (hidden) onReveal?.();
    else if (optionsOpen) { focusMeasure.current = false; measureSelect.current?.focus(); }
  }, [optionsOpen, hidden, onReveal]);
  useImperativeHandle(ref, () => ({ focusRow, measure }), [focusRow, measure]);

  const choose = (index: number) => {
    const object = shown[(index + shown.length) % shown.length];
    if (!object) return;
    onSelect(object.id, false, true);
    rows.current.get(object.id)?.focus();
    announce(`${object.name}, ${roomOf(object.id) ? `${roomOf(object.id)}, ` : ""}${formatLength(object.size.width)}, ${objects.indexOf(object) + 1} of ${objects.length}${edited.has(object.id) ? ", edited" : ""}.`);
  };
  const onKey = (event: KeyboardEvent<HTMLElement>, index: number, object: SceneObject) => {
    if (event.altKey) return;
    if (event.key === "ArrowDown") choose(index + 1);
    else if (event.key === "ArrowUp") choose(index - 1);
    else if (event.key === "Home") choose(0);
    else if (event.key === "End") choose(shown.length - 1);
    // Space adds to (or takes from) the selection, as the Options keys say.
    else if (event.key === " ") onSelect(object.id, true, true);
    else if (event.key === "Enter") {
      if (!selected.includes(object.id) || selected.length > 1) onSelect(object.id, false, true);
      onOpen(object.id, "key");
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const previousCue = () => visit.current?.step(-1), nextCue = () => visit.current?.step(1);
  const canMeasure = useCallback(() => !!single, [single]);
  useShortcut({ id: "studio-guided-measure-to", label: "Studio: measure from the selection to another object", key: "", run: measure, enabled: canMeasure });

  const target = single && measureTo ? objects.find((o) => o.id === measureTo && o.id !== single.id) : undefined;
  const gap = single && target ? clearGap(single, target) : null;
  const position = single ? objects.indexOf(single) + 1 : 0;
  const touch = mobile ? "min-h-11" : "touch:min-h-11";

  const find = (
    <input type="search" aria-label={rooms ? "Find objects by name or room" : "Find objects by name"} placeholder={!rooms ? "Find by name" : mobile ? "Name or room" : "Find by name or room"} value={filter}
      onChange={(event) => setFilter(event.target.value)} onFocus={() => setFinding(true)} onBlur={() => setFinding(false)}
      className={cn("min-w-0 rounded-[3px] border bg-background px-2 py-1", mobile ? "min-h-11 flex-1" : "w-full touch:min-h-11")} />
  );
  const row = (object: SceneObject) => {
            const index = place.get(object.id)!;
            const on = selected.includes(object.id);
            const changed = edited.has(object.id);
            return (
              <li key={object.id} ref={(element) => { if (element) rows.current.set(object.id, element); else rows.current.delete(object.id); }}
                role="option" aria-selected={on} aria-label={object.name} aria-describedby={`${ids}-${object.id}${modelFailed(object) ? ` ${ids}-${object.id}-model` : ""}`}
                data-object-list-row={object.id} tabIndex={index === activeIndex ? 0 : -1}
                className={cn("flex cursor-pointer flex-wrap content-center items-center gap-x-2 border-l-2 px-2 outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  mobile ? "min-h-[48px]" : "min-h-7 touch:min-h-11", on ? "border-primary bg-primary/10" : "border-transparent hover:bg-accent")}
                onClick={(event) => {
                  const extend = event.shiftKey || event.metaKey || event.ctrlKey;
                  onSelect(object.id, extend, extend);
                  if (!extend) onOpen(object.id, "pointer");
                }}
                onKeyDown={(event) => onKey(event, index, object)}>
                <StatusDot status={object.status} decorative />
                {/* The name keeps its own width: what does not fit beside it wraps below. */}
                <span className={cn("min-w-0 max-w-[calc(100%-1rem)] flex-auto truncate", on && "text-primary")} title={object.name}>{object.name}</span>
                <span id={`${ids}-${object.id}`} className={cn("ml-auto shrink-0 text-right text-muted-foreground", large && "flex max-w-full flex-wrap justify-end")}>
                  {/* Status in words too: the dot alone is colour. */}
                  <span className="mr-1">{object.status}</span>
                  {changed && <span className="mr-1 text-foreground">edited</span>}
                  {noted?.has(object.id) && <span className="mr-1">note</span>}
                  {on && <span className="mr-1 text-primary">selected</span>}
                  {formatLength(object.size.width)}
                </span>
                {/* Its own line: beside the status it leaves the name no room. */}
                {modelFailed(object) && <span id={`${ids}-${object.id}-model`} className="basis-full pl-4 text-[10px] leading-tight text-amber-700 dark:text-amber-400">{MODEL_FAILED}</span>}
              </li>
            );
  };
  return (
    <section aria-labelledby={`${ids}-heading`} data-testid="guided-object-list"
      style={fills ? { flex: fills === "page" ? "none" : "1 1 0%", maxHeight: "none" } : roomy ? { flex: "1.8 1 0%", maxHeight: "none" } : undefined}
      // Desktop: a row of Precision, so the scene keeps most of the screen (#5);
      // phone: a short strip under the canvas.
      className={cn("flex min-h-0 flex-col text-xs", hidden && "hidden",
        mobile ? cn("max-h-[calc(20vh-0.75rem)] shrink-0 gap-1 overflow-y-auto border-t bg-background px-2 py-1", !large && "[@media(max-height:499px)]:max-h-none [@media(max-height:499px)]:w-52 [@media(max-height:499px)]:border-l [@media(max-height:499px)]:border-t-0") : "gap-1.5")}>
      <div className={cn("flex items-center gap-2", mobile && !large && "[@media(max-height:499px)]:flex-wrap")}>
        <h2 id={`${ids}-heading`} className="font-serif text-lg leading-none">Objects</h2>
        <span className="text-muted-foreground">{objects.length}{mobile ? "" : ` · ${order}`}</span>
        {mobile && !large && find}
        <Button ref={optionsButton} size="sm" variant="outline" type="button" className={cn("ml-auto", touch)}
          aria-expanded={optionsOpen} aria-controls={`${ids}-options`} onClick={() => setOptionsOpen((open) => !open)}>
          Options
        </Button>
      </div>
      {!leadLast && lead}
      {large && (optionsOpen || filter || finding) && <div className="flex">{find}</div>}
      {optionsOpen && (
        <div id={`${ids}-options`} role="region" aria-label="Object options" className="space-y-2 rounded-md border p-2"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setOptionsOpen(false);
            optionsButton.current?.focus();
          }}>
          <p className="text-muted-foreground">Keys · ↑ ↓ select · Enter open · Esc back · Space or Shift+click adds</p>
          <label className="block space-y-1">
            <span>Measure to…</span>
            <select ref={measureSelect} value={measureTo} disabled={!single} onChange={(event) => {
              setMeasureTo(event.target.value);
              const other = objects.find((o) => o.id === event.target.value);
              if (single && other) announce(`Clear gap, ${single.name} to ${other.name}: ${formatLength(clearGap(single, other))}.`);
            }} className={cn("w-full rounded-[3px] border bg-background px-2 py-1", touch)}>
              <option value="">{single ? "Choose an object" : "Select one object first"}</option>
              {single && objects.filter((o) => o.id !== single.id).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </label>
          {gap !== null && single && target && (
            <p data-testid="guided-measure-result"><span className="text-muted-foreground">Clear gap in plan · {single.name} to {target.name}</span>{" "}<span className="text-foreground">{formatLength(gap)}</span></p>
          )}
          <div className="space-y-1">
            <p>Cues{captions.length ? ` · ${captions.length}` : ""}</p>
            {captions.length ? (
              <div className="flex gap-1">
                <Button size="sm" variant="outline" type="button" className={touch} aria-keyshortcuts="[" disabled={!edges.previous} onClick={previousCue}>Previous cue</Button>
                <Button size="sm" variant="outline" type="button" className={touch} aria-keyshortcuts="]" disabled={!edges.next} onClick={nextCue}>Next cue</Button>
              </div>
            ) : <p className="text-muted-foreground">No cues in this scene's score yet. {mobile ? "Rehearsal, in Scene tools," : "Rehearsal, in Precision,"} authors them.</p>}
          </div>
          <ul className="space-y-0.5 text-muted-foreground">
            <li>Reduced motion · {reducedMotion ? "on" : "off"} (system setting) · Studio camera changes cut, never fly</li>
            <li>Sound · Studio plays none · Play visit shows the cues as captions; the view and lights stay as they are</li>
            <li>Order · {rooms ? `rooms ${rooms.routed ? "in the order they are visited" : "as they are in the plan"}` : "the list follows the scene"}; nothing here needs a drag</li>
          </ul>
        </div>
      )}
      {!mobile && find}
      {needle && !shown.length && <p role="status" className="text-muted-foreground">No objects{rooms ? " or rooms" : ""} match “{filter.trim()}”.</p>}
      {shown.length > 0 && (
        <Box role="listbox" aria-label="Scene objects" aria-multiselectable="true" // A long list scrolls by itself, so what comes after it in Precision stays near.
          className={mobile ? undefined : "max-h-[40dvh] overflow-y-auto"}>
          {!rooms ? shown.map(row) : groups.map((group) => (
            <div key={group.id} role="group" aria-label={[group.label, group.stops].filter(Boolean).join(" · ")}>
              <p aria-hidden className={cn("flex flex-wrap items-baseline gap-x-2 px-2 text-muted-foreground", !mobile && "pb-0.5 pt-1.5")}>
                <span className="max-w-full truncate text-foreground" title={group.label}>{group.label}</span>
                {group.stops && <span>{group.stops}</span>}
              </p>
              <ul role="presentation">{group.objects.map(row)}</ul>
            </div>
          ))}
        </Box>
      )}
      {/* The phone's selection bar already says this; the desktop list says it with the position. */}
      {!mobile && (
        <p className="text-muted-foreground" data-testid="guided-list-status">
          {single ? <><span className="text-foreground">{single.name}</span> selected · {position} of {objects.length}{roomOf(single.id) && ` · ${roomOf(single.id)}`}{edited.has(single.id) ? " · edited" : ""}</>
            : selected.length > 1 ? `${selected.length} selected`
              : objects.length ? "Nothing selected · ↑ ↓ to choose" : "No objects yet"}
        </p>
      )}
      {captions.length > 0 && (
        <InSlot slot={visitSlot}><VisitPlayer key={scene.id} ref={visit} scene={scene} captions={captions} selected={selected}
          // On a phone the size panel would lie over the visit and pause it: Adjust opens it.
          onSelect={(id) => onSelect(id, false, mobile)}
          announce={announce} onEdges={setEdges} mobile={mobile} hidden={visitCovered ?? hidden} onShow={onShowVisit} /></InSlot>
      )}
      {leadLast && lead}
    </section>
  );
});
