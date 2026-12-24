/**
 * #137: one selectable object list kept in step with the plan, the inspector
 * and the cue captions. Rows are one Tab stop; ↑ ↓ select, Enter opens the
 * inspector, Esc there returns here. Options is the one disclosure for the
 * non-drag alternatives (Measure to…, cue navigation) and what Studio does
 * about motion and sound. It keeps working while the 3D view is paused.
 */
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Scene, SceneObject } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { useShortcut } from "@/lib/shortcuts";
import { VisitPlayer } from "./visit-player";
import { cn } from "@/lib/utils";
import { MODEL_FAILED, useFailedModels } from "./model-failures";
import { clearGap, cueCaptions, type CueCaption } from "./object-list-model";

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

const spokenCue = (caption: CueCaption, index: number, of: number) =>
  `Cue ${index + 1} of ${of}, ${caption.label}${caption.line ? `. ${caption.line}` : ""}${caption.objects.length ? `: ${caption.objects.map((o) => o.name).join(", ")}` : ""}.`;

export const GuidedObjectList = forwardRef<ObjectListHandle, {
  scene: Scene;
  objects: SceneObject[];
  selected: string[];
  edited: ReadonlySet<string>;
  mobile: boolean;
  /** quiet: chosen from the list by key, so the inspector stays closed until Enter. */
  onSelect: (id: string, extend: boolean, quiet?: boolean) => void;
  /** Enter on a row: open the inspector on this object. */
  onOpen: (id: string, how: "key" | "pointer") => void;
  /** Desktop: the inspector takes this place while it is open. */
  hidden?: boolean;
  announce: (text: string) => void;
  /** Phone: the 3D view is lost, so the list takes most of its room (#137). */
  roomy?: boolean;
  /** Objects with a Field draft note, marked "note" (#156). */
  noted?: ReadonlySet<string>;
}>(function GuidedObjectList({ scene, objects, selected, edited, mobile, onSelect, onOpen, announce, hidden = false, roomy = false, noted }, ref) {
  useDisplayUnits();
  const ids = useId();
  const [filter, setFilter] = useState("");
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [measureTo, setMeasureTo] = useState("");
  const [cue, setCue] = useState(0);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const optionsButton = useRef<HTMLButtonElement>(null),
    measureSelect = useRef<HTMLSelectElement>(null),
    focusMeasure = useRef(false);
  const reducedMotion = useReducedMotion();
  const modelFailed = useFailedModels();
  const needle = filter.trim().toLowerCase();
  const shown = needle ? objects.filter((o) => o.name.toLowerCase().includes(needle)) : objects;
  const single = selected.length === 1 ? objects.find((o) => o.id === selected[0]) : undefined;
  const activeIndex = Math.max(0, shown.findIndex((o) => selected.includes(o.id)));
  const captions = useMemo(() => cueCaptions(scene), [scene.settings, scene.objects]);
  const currentCue: CueCaption | undefined = captions[Math.min(cue, captions.length - 1)];

  // A pick on the plan or in a caption brings its row into view without
  // taking focus from wherever the person is working.
  useEffect(() => {
    if (single) rows.current.get(single.id)?.scrollIntoView?.({ block: "nearest" });
  }, [single?.id]);
  useEffect(() => {
    if (optionsOpen && focusMeasure.current) {
      focusMeasure.current = false;
      measureSelect.current?.focus();
    }
  }, [optionsOpen]);

  const focusRow = useCallback((id?: string) => {
    const target = id ?? single?.id ?? shown[0]?.id;
    const row = target ? rows.current.get(target) : undefined;
    if (!row) return false;
    row.focus({ preventScroll: false });
    return true;
  }, [single?.id, shown]);
  const measure = useCallback(() => {
    focusMeasure.current = true;
    setOptionsOpen(true);
    if (optionsOpen) measureSelect.current?.focus();
  }, [optionsOpen]);
  useImperativeHandle(ref, () => ({ focusRow, measure }), [focusRow, measure]);

  const choose = (index: number) => {
    const object = shown[(index + shown.length) % shown.length];
    if (!object) return;
    onSelect(object.id, false, true);
    rows.current.get(object.id)?.focus();
    announce(`${object.name}, ${formatLength(object.size.width)}, ${objects.indexOf(object) + 1} of ${objects.length}${edited.has(object.id) ? ", edited" : ""}.`);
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

  const goCue = useCallback((delta: number) => {
    if (!captions.length) return;
    setCue((current) => {
      const next = Math.min(Math.max(current + delta, 0), captions.length - 1);
      const caption = captions[next];
      announce(spokenCue(caption, next, captions.length));
      return next;
    });
  }, [captions, announce]);
  const previousCue = useCallback(() => goCue(-1), [goCue]),
    nextCue = useCallback(() => goCue(1), [goCue]);
  const hasCues = useCallback(() => captions.length > 0, [captions.length]);
  const canMeasure = useCallback(() => !!single, [single]);
  useShortcut({ id: "studio-guided-cue-previous", label: "Guided: previous cue caption", key: "[", run: previousCue, enabled: hasCues });
  useShortcut({ id: "studio-guided-cue-next", label: "Guided: next cue caption", key: "]", run: nextCue, enabled: hasCues });
  useShortcut({ id: "studio-guided-measure-to", label: "Guided: measure from the selection to another object", key: "", run: measure, enabled: canMeasure });

  const target = single && measureTo ? objects.find((o) => o.id === measureTo && o.id !== single.id) : undefined;
  const gap = single && target ? clearGap(single, target) : null;
  const position = single ? objects.indexOf(single) + 1 : 0;
  const touch = mobile ? "min-h-11" : undefined;

  const find = (
    <input type="search" aria-label="Find objects by name" placeholder="Find by name" value={filter}
      onChange={(event) => setFilter(event.target.value)}
      className={cn("min-w-0 rounded-[3px] border bg-background px-2 py-1", mobile ? "min-h-11 flex-1" : "w-full")} />
  );
  return (
    <section aria-labelledby={`${ids}-heading`} data-testid="guided-object-list"
      style={roomy ? { flex: "1.8 1 0%", maxHeight: "none" } : undefined}
      // Desktop: a compact panel over the scene's left edge, so the scene keeps
      // most of the screen (#5); phone: a short strip under the canvas.
      className={cn("flex min-h-0 flex-col text-xs", hidden && "hidden",
        mobile ? "max-h-[calc(20vh-0.75rem)] shrink-0 gap-1 overflow-y-auto border-t bg-background px-2 py-1" : "gap-1.5 p-2 absolute left-2 top-12 z-20 max-h-[calc(100%-7.5rem)] w-60 rounded-md border bg-background/90")}>
      <div className="flex items-center gap-2">
        <h2 id={`${ids}-heading`} className="font-serif text-lg leading-none">Objects</h2>
        <span className="text-muted-foreground">{objects.length}{mobile ? "" : " · scene order"}</span>
        {mobile && find}
        <Button ref={optionsButton} size="sm" variant="outline" type="button" className={cn("ml-auto", touch)}
          aria-expanded={optionsOpen} aria-controls={`${ids}-options`} onClick={() => setOptionsOpen((open) => !open)}>
          Options
        </Button>
      </div>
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
                <Button size="sm" variant="outline" type="button" className={touch} aria-keyshortcuts="[" disabled={cue <= 0} onClick={previousCue}>Previous cue</Button>
                <Button size="sm" variant="outline" type="button" className={touch} aria-keyshortcuts="]" disabled={cue >= captions.length - 1} onClick={nextCue}>Next cue</Button>
              </div>
            ) : <p className="text-muted-foreground">No cues in this scene's score yet. Rehearse, in Scene tools, authors them.</p>}
          </div>
          <ul className="space-y-0.5 text-muted-foreground">
            <li>Reduced motion · {reducedMotion ? "on" : "off"} (system setting) · Studio camera changes cut, never fly</li>
            <li>Sound · Studio plays none · Play visit shows the cues as captions; the view and lights stay as they are</li>
            <li>Order · the list follows the scene; nothing here needs a drag</li>
          </ul>
        </div>
      )}
      {!mobile && find}
      {needle && !shown.length && <p role="status" className="text-muted-foreground">No objects match “{filter.trim()}”.</p>}
      {shown.length > 0 && (
        <ul role="listbox" aria-label="Scene objects" aria-multiselectable="true" className={mobile ? undefined : "min-h-0 flex-1 overflow-y-auto"}>
          {shown.map((object, index) => {
            const on = selected.includes(object.id);
            const changed = edited.has(object.id);
            return (
              <li key={object.id} ref={(element) => { if (element) rows.current.set(object.id, element); else rows.current.delete(object.id); }}
                role="option" aria-selected={on} aria-label={object.name} aria-describedby={`${ids}-${object.id}${modelFailed(object) ? ` ${ids}-${object.id}-model` : ""}`}
                data-object-list-row={object.id} tabIndex={index === activeIndex ? 0 : -1}
                className={cn("flex cursor-pointer flex-wrap content-center items-center gap-x-2 border-l-2 px-2 outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  mobile ? "min-h-12" : "min-h-7", on ? "border-primary bg-primary/10" : "border-transparent hover:bg-accent")}
                onClick={(event) => {
                  const extend = event.shiftKey || event.metaKey || event.ctrlKey;
                  onSelect(object.id, extend, extend);
                  if (!extend) onOpen(object.id, "pointer");
                }}
                onKeyDown={(event) => onKey(event, index, object)}>
                <StatusDot status={object.status} decorative />
                {/* The name keeps its own width: what does not fit beside it wraps below. */}
                <span className={cn("min-w-0 max-w-[calc(100%-1rem)] flex-auto truncate", on && "text-primary")} title={object.name}>{object.name}</span>
                <span id={`${ids}-${object.id}`} className="ml-auto shrink-0 text-right text-muted-foreground">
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
          })}
        </ul>
      )}
      {/* The phone's selection bar already says this; the desktop list says it with the position. */}
      {!mobile && (
        <p className="text-muted-foreground" data-testid="guided-list-status">
          {single ? <><span className="text-foreground">{single.name}</span> selected · {position} of {objects.length}{edited.has(single.id) ? " · edited" : ""}</>
            : selected.length > 1 ? `${selected.length} selected`
              : objects.length ? "Nothing selected · ↑ ↓ to choose" : "No objects yet"}
        </p>
      )}
      {currentCue && (
        <div role="group" aria-label="Cue captions" className="space-y-1 rounded-md border p-2" data-testid="guided-captions">
          <p className="flex flex-wrap items-center gap-x-2">
            <span>Cue {Math.min(cue, captions.length - 1) + 1} of {captions.length} · {currentCue.label}</span>
            <span className="text-muted-foreground">Captions only · no sound</span>
          </p>
          {(currentCue.stop || currentCue.line || currentCue.viewpoint) && (
            <div className="space-y-0.5 [overflow-wrap:anywhere]" data-testid="guided-caption-text">
              {currentCue.stop && <p className="text-muted-foreground">{currentCue.stop}</p>}
              {currentCue.line && <p className="text-sm text-foreground">{currentCue.line}</p>}
              {currentCue.viewpoint && <p>{currentCue.viewpoint}</p>}
            </div>
          )}
          <VisitPlayer key={scene.id} scene={scene} captions={captions} cue={Math.min(cue, captions.length - 1)} mobile={mobile}
            onCue={(index) => { setCue(index); announce(spokenCue(captions[index], index, captions.length)); }} />
          <p>
            {currentCue.objects.length ? currentCue.objects.map((o, i) => (
              <span key={o.id}>{i > 0 && ", "}
                <button type="button" className={cn("underline", touch, selected.includes(o.id) && "text-primary")}
                  aria-pressed={selected.includes(o.id)} onClick={() => onSelect(o.id, false)}>
                  {o.name}{selected.includes(o.id) && " · selected"}
                </button>
              </span>
            )) : <span className="text-muted-foreground">This cue changes no scene object.</span>}
          </p>
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" type="button" className={touch} aria-label="Previous cue caption" disabled={cue <= 0} onClick={previousCue}>‹ Previous</Button>
            <Button size="sm" variant="ghost" type="button" className={touch} aria-label="Next cue caption" disabled={cue >= captions.length - 1} onClick={nextCue}>Next ›</Button>
          </div>
        </div>
      )}
    </section>
  );
});
