import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DrawnRooms } from "@/components/drawn-rooms/drawn-rooms";
import { formatLength } from "@/lib/units";
import type { Breakdown } from "@shared/breakdown";
import { refusalClass, useRefusal } from "./creation-panel";
import { PartsTable } from "./parts-table";
import { touch } from "./scene-form";
import { sizeCount } from "./size-source";
import type { SceneForm } from "./new-scene-sheet";
import type { useReferenceImages } from "./reference-images";
import type { PartsDraft } from "./use-parts-draft";
import type { useSceneCreation } from "./use-scene-creation";

/** The last step (#353): the parts, their sizes and where each comes from, then the scene. An assumed size holds nothing up. */
export function PartsStep({ form, creation, parts, images, breakdown, brief, blankNote, error }: {
  form: SceneForm;
  creation: ReturnType<typeof useSceneCreation>;
  parts: PartsDraft;
  images: ReturnType<typeof useReferenceImages>;
  breakdown: Breakdown;
  brief: string;
  blankNote: string;
  error: ReactNode;
}) {
  const id = useId();
  const { units, busy, setView, typedName, setTypedName } = form;
  const { saving, unsaved, closeRefused, summary, typeCounts, change, changeRooms, table, roomsBox, leave, confirm } = parts;
  const { canCreate, creationStart, firstReplyDue, empty } = creation;
  const { header, fixedDimensions } = breakdown;
  const open = useRef<HTMLButtonElement>(null);
  const sketches = images.references.flatMap((key) => images.drawings[key] ? [{ key, name: images.pictureName(key), strokes: images.drawings[key].strokes }] : []);
  const refusal = useRefusal(form.error, busy, table);
  useLayoutEffect(() => { refusal.action.current = open.current; });
  // A sheet that will not close says why, each time. The alert takes the focus, not its button: a held Enter must not discard.
  useEffect(() => {
    if (!closeRefused) return;
    refusal.alert.current?.focus({ preventScroll: true });
    refusal.alert.current?.scrollIntoView?.({ block: "nearest" });
  }, [closeRefused]);
  // The name the server gives the scene when none is typed (worker/routes/breakdown.ts).
  const givenName = header.period ? `${header.period} scene` : breakdown.brief.slice(0, 80);
  const size = (bounds: { width: number; depth: number; height: number }) => [bounds.width, bounds.depth, bounds.height].map((length) => formatLength(length, units)).join(" × ");
  // A size field keeps Enter to itself, so the key is read here, after the field has taken its size.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (!e.repeat) void confirm();
  };
  /** The second click of a double click on the button that led here can land on these. It must not make a scene. */
  const press = (run: () => void) => (e: MouseEvent) => { if (e.detail < 2) run(); };
  /** Leaving a size field can move the button from under the pointer. The field is left by the click instead, in `takeSizes`. */
  const hold = (e: MouseEvent) => { if ([table, roomsBox].some(({ current }) => current?.contains(document.activeElement))) e.preventDefault(); };
  const setHeader = (patch: Partial<Breakdown["header"]>) => change({ ...breakdown, header: { ...header, ...patch } });
  const details = [header.period, header.mood].filter(Boolean).join(" · ");
  return (
    // The scroll margin keeps a focused field clear of the row of buttons, and of a refusal above them.
    <div className={`space-y-5 ${error ? "[&_:is(input,select,summary,button,[tabindex='0'])]:scroll-mb-60" : "[&_:is(input,select,summary,button,[tabindex='0'])]:scroll-mb-28"}`} data-testid="parts-step" onKeyDown={onKeyDown}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="w-full sm:max-w-md">
          <label htmlFor={`${id}-title`}>Scene name</label>
          <Input id={`${id}-title`} className={touch} value={typedName ?? givenName} maxLength={200} disabled={busy} aria-describedby={`${id}-name`}
            onChange={(e) => setTypedName(e.target.value)} onBlur={() => { if (!typedName?.trim()) setTypedName(null); }} />
          <span id={`${id}-name`} className="text-muted-foreground">Saved when the scene opens, not before.</span>
        </div>
        <p className="flex w-full flex-wrap justify-between gap-x-6 text-muted-foreground sm:w-auto">
          <span>{saving ? "Saving edits…" : unsaved ? "The last edits are not saved. They are only on this page." : "Every part and size can be changed. Edits are saved as you go."}</span>
          <span>{summary?.elementCount ?? 0} elements</span>
        </p>
      </div>
      <PartsTable parts={parts} breakdown={breakdown} brief={brief} units={units} disabled={busy} />
      <div ref={roomsBox}>
        <DrawnRooms sketches={sketches} draft={breakdown} units={units} disabled={busy} onChange={changeRooms} />
      </div>
      <details className="border p-3">
        <summary className="cursor-pointer py-3 leading-5 sm:py-0">
          Details <span className="ml-2 inline-flex flex-wrap items-center gap-2 text-muted-foreground" data-testid="confirm-header">
            {details || (!header.palette.length && !header.performerCount && "period, mood, palette, performers")}
            {header.palette.length > 0 && <>
              <span className="flex gap-1" aria-hidden>
                {header.palette.map((colour, i) => <span key={i} className="h-3 w-3 border" style={{ backgroundColor: colour }} />)}
              </span>
              <span className="sr-only">Palette: {header.palette.join(", ")}</span>
            </>}
            {header.performerCount > 0 && <span>· {header.performerCount} performer{header.performerCount === 1 ? "" : "s"}</span>}
          </span>
        </summary>
        <fieldset disabled={busy} className="grid gap-3 pt-3 sm:grid-cols-4">
          <legend className="sr-only">Details</legend>
          {(["period", "mood"] as const).map((key) => (
            <label key={key}>
              {key}
              <Input className={touch} value={header[key]} onChange={(e) => setHeader({ [key]: e.target.value })} />
            </label>
          ))}
          <label>
            Palette
            <Input className={touch} value={header.palette.join(", ")}
              onChange={(e) => setHeader({ palette: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) })} />
          </label>
          <label>
            Performers
            <Input className={touch} type="number" min="0" value={header.performerCount} onChange={(e) => setHeader({ performerCount: e.target.valueAsNumber })} />
          </label>
        </fieldset>
      </details>
      <div className="space-y-2">
        <p>
          {summary?.elementCount ?? 0} elements · footprint{" "}
          {formatLength(summary?.width ?? 0)} ×{" "}
          {formatLength(summary?.depth ?? 0)} · height{" "}
          {formatLength(summary?.height ?? 0)}
        </p>
        <ul className="flex flex-wrap gap-2" aria-label="Blockout summary">
          <li className="border px-2 py-0.5" data-testid="confirm-type-counts">
            {typeCounts.map(([t, n]) => `${n} ${t}`).join(" · ") || "no units"}
          </li>
          <li className="border px-2 py-0.5 capitalize">{breakdown.discipline}</li>
          <li className="border px-2 py-0.5">
            {fixedDimensions ? `fixed ${size(fixedDimensions)}` : "room worked out from the parts"}
          </li>
        </ul>
        <p className="text-muted-foreground">
          Each element becomes one plain box of its size, with its material. No AI is used and no meshes are generated.
        </p>
        <p className="text-muted-foreground">{blankNote}</p>
      </div>
      <Button type="button" variant="outline" className={touch} disabled={busy} onMouseDown={hold} onClick={press(() => void leave(() => setView("write")))}>Back to the brief</Button>
      {/* The way on stays in view under a long list, stuck to the sheet's edge, past its 24 px padding. */}
      <div data-testid="parts-actions" className="sticky -bottom-6 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 border-t bg-background pt-3 pb-[max(.75rem,env(safe-area-inset-bottom))] [@media(max-height:499px)]:static">
        {/* Here, because an edit can be refused while the end of a long list is far below. */}
        {error && <div ref={refusal.alert} role="alert" tabIndex={-1} className={`w-full outline-none ${refusalClass}`}>{error}</div>}
        <p id={`${id}-count`} role="status" className="w-full sm:mr-auto sm:w-auto" data-testid="size-count">{sizeCount(breakdown.rows)}</p>
        <Button type="button" variant="outline" className={`${touch} whitespace-normal leading-tight max-sm:min-w-0 max-sm:flex-1 max-sm:px-2`} disabled={!canCreate("blank")} onMouseDown={hold} onClick={press(() => void leave(() => void empty()))}>
          {firstReplyDue && creationStart === "blank" ? "Creating…" : "Start blank · free"}
        </Button>
        <Button ref={open} type="button" className={`${touch} whitespace-normal leading-tight max-sm:min-w-0 max-sm:flex-[2]`} disabled={busy} aria-describedby={`${id}-count`} aria-keyshortcuts="Control+Enter Meta+Enter" onMouseDown={hold} onClick={press(() => void confirm())}>
          {busy && !firstReplyDue ? saving ? "Saving edits…" : "Opening the scene…" : "Open the scene · free"}
          <kbd aria-hidden className="ml-3 max-sm:hidden">⌘↵</kbd>
        </Button>
      </div>
    </div>
  );
}
