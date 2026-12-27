/** The sizes nobody gave, in the simple Studio: one line under the scene (in a phone's Scene tools), the parts one
 * by one, and the row in Precision that has them all. What counts as assumed is worked out in @shared/assumed-sizes. */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { accept, acceptAll, assumeAgain, ASSUMED_SIZES_KEY, assumedSizes, AXES, holdingSize, openParts, type AssumedSizes, type Axis, type OpenPart } from "@shared/assumed-sizes";
import { resized } from "@shared/resize";
import { applyOps, blockoutSettings, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { LengthInput } from "@/components/ui/length-input";
import { formatLength } from "@/lib/units";
import { focusFirstOf, nothingFocused } from "@/lib/return-focus";
import { cn } from "@/lib/utils";

type Part = OpenPart["part"];
type CheckFrom = { button: HTMLElement } | null;
type Edit = (ops: SceneOp[], saved?: () => void) => void;
/** The room comes first, then the parts as they are recorded. */
const place = (part: Part) => part === "room" ? -1 : part;
export const FIRST_PART = -1;
/** The part being checked: the first one still open from here on. A kept part closes by itself, and is back when its edit is refused. */
export const checkedPart = (open: OpenPart[], at: number | null) => at === null ? undefined : open.find(({ part }) => place(part) >= at);

const metres = (value: number) => formatLength(value, undefined, 2);
/** "1.00 × 0.50 × 2.00 m", with the unit once where it is the same for all. */
function together(values: number[]) {
  const said = values.map(metres);
  return (said.every((one) => one.endsWith(" m")) ? said.map((one, i) => i < said.length - 1 ? one.slice(0, -2) : one) : said).join(" × ");
}
const sizesOf = (size: Scene["bounds"], axes: Axis[]) => axes.length === AXES.length ? together(axes.map((axis) => size[axis])) : axes.map((axis) => `${axis} ${metres(size[axis])}`).join(", ");
/** Units of one row are "Chair 1", "Chair 2": together they are the chair. */
const nameOf = (units: SceneObject[]) => units.length > 1 ? units[0].name.replace(/ \d+$/, "") : units[0].name;
const titleOf = (units: SceneObject[]) => `${nameOf(units)}${units.length > 1 ? `, ${units.length} of them` : ""}`;
const unitsOf = (scene: Scene, ids: string[]) => scene.objects.filter((o) => ids.includes(o.id));
const setMarks = (value: AssumedSizes | null): SceneOp[] => value ? [{ type: "set scene setting", key: ASSUMED_SIZES_KEY, value }] : [];
/** Why the room has the size it has, only as far as the marks say. */
function roomNote(bounds: Scene["bounds"], axes: Axis[]) {
  const all = axes.length === AXES.length, size = together(axes.map((axis) => bounds[axis]));
  return all ? `Assumed room: ${size}, because no size was given.` : `Assumed room ${axes.join(" and ")}: ${size}, because no ${axes.join(" or ")} was given.`;
}
const count = (n: number) => `${n} ${n === 1 ? "part has an assumed size" : "parts have assumed sizes"}`;

export function AssumedSizesStrip({ scene, open, shown, sheet, held, at, from = null, onAt, onEdit, onHide, announce, after }: {
  scene: Scene;
  open: OpenPart[];
  /** Out of sight, it keeps what is typed. */
  shown: boolean;
  /** In a phone's Scene tools. */
  sheet: boolean;
  held: boolean;
  /** Where the check is; null while it is closed. */
  at: number | null;
  /** Precision's button, when the check was opened there: a new one for every press. */
  from?: CheckFrom;
  onAt: (at: number | null) => void;
  onEdit: Edit;
  onHide?: () => void;
  announce: (text: string) => void;
  /** Takes the focus when nothing is left here. */
  after: () => HTMLElement | null;
}) {
  const root = useRef<HTMLElement>(null), checkButton = useRef<HTMLButtonElement>(null), was = useRef(false), total = useRef(0);
  const current = checkedPart(open, at);
  // "2 of 4" counts from what was open when the check began.
  if (current && !was.current) total.current = open.length;
  // A button that is only hidden can still hold the focus for a moment.
  const leave = (back?: HTMLElement) => requestAnimationFrame(() => { if (nothingFocused() || (root.current?.hidden && root.current.contains(document.activeElement))) focusFirstOf([back, checkButton.current, after()]); });
  useEffect(() => {
    if (was.current && !current) { onAt(null); leave(from?.button); }
    was.current = !!current;
  }, [!!current]);
  if (!open.length) return null;
  const one = open.length === 1, all = () => {
    if (held) return;
    onEdit(setMarks(acceptAll(scene)), () => announce(`${open.length} ${one ? "part" : "parts"} accepted. Parts and sizes, in ${sheet ? "Scene tools" : "Precision"}, can mark them as assumed again.`));
    leave();
  };
  return (
    <section ref={root} aria-label="Assumed sizes" data-testid="assumed-sizes" hidden={!shown} className={cn("shrink-0 text-xs", sheet ? "border-b pb-2" : "border-t bg-card px-3")}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== "Escape" || !current) return;
        event.preventDefault();
        event.stopPropagation();
        onAt(null);
      }}>
      {current ? (
        <Check key={current.part} scene={scene} open={current} sheet={sheet} held={held} from={from} step={[Math.max(1, total.current - open.filter(({ part }) => place(part) >= place(current.part)).length + 1), total.current]}
          onEdit={onEdit} announce={announce} onClose={() => onAt(null)}
          onLeave={() => {
            if (!checkedPart(open, place(current.part) + 1)) announce(`Checked. ${count(open.length)}.`);
            onAt(place(current.part) + 1);
          }} />
      ) : (
        <div className="flex flex-wrap items-center gap-x-2">
          <p className="min-w-0 text-amber-700 dark:text-amber-400">{one && open[0].part === "room" ? roomNote(scene.bounds, open[0].axes) : count(open.length)}</p>
          <Button size="sm" type="button" variant="ghost" className="min-h-11" aria-disabled={held || undefined} onClick={all}>{one ? "Accept" : "Accept all"}</Button>
          <Button ref={checkButton} size="sm" type="button" variant="outline" className="min-h-11" onClick={() => onAt(FIRST_PART)}>
            {sheet ? `Check ${open.length} ${one ? "part" : "parts"}` : one ? "Check it" : "Check them"}
          </Button>
          {onHide && <Button size="sm" type="button" variant="ghost" className="ml-auto min-h-11 text-muted-foreground" onClick={() => { onHide(); leave(); }}>Not now</Button>}
        </div>
      )}
    </section>
  );
}

/** One part with all its open sizes. Its units change together, in one edit, or not at all. */
function Check({ scene, open: { part, axes, units: open }, sheet, held, from, step: [n, total], onEdit, announce, onLeave, onClose }: {
  scene: Scene; open: OpenPart; sheet: boolean; held: boolean; from: CheckFrom; step: [number, number]; onEdit: Edit; announce: (text: string) => void; onLeave: () => void; onClose: () => void;
}) {
  const id = useId(), root = useRef<HTMLDivElement>(null), units = unitsOf(scene, open.map((unit) => unit.id));
  const marks = assumedSizes(scene)!, room = part === "room", assumed = (room ? scene.bounds : marks.parts[part].assumed) as Scene["bounds"];
  const [typed, setTyped] = useState<Partial<Record<Axis, number | null>>>({});
  const changed = axes.filter((axis) => typed[axis] !== undefined && typed[axis] !== assumed[axis]), bad = changed.filter((axis) => typed[axis] === null);
  const lock = blockoutSettings(scene).structureLocked ? "The structure is locked. Unlock it in the full workspace, in Blockout, to change a size."
    : units.some((unit) => unit.locked) ? `${nameOf(units)} is locked. Unlock it to change its size.` : "";
  const title = room ? "The room" : titleOf(units);
  // A part can be back here after a refused edit, while somebody types elsewhere. Precision's button stays where it is, so it gives the focus up.
  useEffect(() => { if (nothingFocused() || document.activeElement === from?.button) focusFirstOf([sheet ? null : root.current?.querySelector<HTMLElement>("input:enabled"), root.current?.querySelector<HTMLElement>("button")]); }, [from]);
  const settle = () => {
    if (held || bad.length) return;
    const ops = open.flatMap((unit): SceneOp[] => {
      const object = scene.objects.find((o) => o.id === unit.id)!, mine = changed.filter((axis) => unit.axes.includes(axis));
      if (!mine.length) return [];
      const { size, position } = resized(object, { ...object.size, ...Object.fromEntries(mine.map((axis) => [axis, typed[axis]])) });
      return [{ type: "resize", id: unit.id, size }, ...(position.y === object.position.y ? [] : [{ type: "move" as const, id: unit.id, position }])];
    });
    // What was typed is no assumed size any more; the rest of this part is accepted as it stands.
    const next = applyOps(scene, ops), rest = openParts(next).some((other) => other.part === part);
    const said = axes.map((axis) => `${axis} ${metres(typed[axis] ?? assumed[axis])}`).join(", ");
    onEdit([...ops, ...(rest ? setMarks(accept(next, part)) : [])], () => announce(`${title}: ${said}. ${changed.length ? "Saved" : "Accepted"}.`));
  };
  return (
    <div ref={root} role="group" aria-labelledby={`${id}-title`} aria-describedby={`${id}-note`} className="flex flex-wrap items-center gap-x-2">
      <p id={`${id}-title`} className="min-w-0 break-words">{total > 1 && <><span className="text-muted-foreground">{n} of {total} ·</span>{" "}</>}{title}: {sizesOf(assumed, axes)} <span className="text-amber-700 dark:text-amber-400">assumed</span></p>
      {!room && axes.map((axis) => (
        <label key={axis} className="flex items-center gap-2 capitalize text-muted-foreground">{axis}
          <LengthInput className={cn("min-h-11 w-20 text-foreground", sheet && "text-base")} value={assumed[axis]} positive max={10000} disabled={!!lock} readOnly={held || undefined} noteId={`${id}-note`}
            onDraft={(value) => setTyped((all) => ({ ...all, [axis]: value }))} onCommit={() => {}}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              // Enter left the field: it goes on to the next part, or stays while this is not a length.
              if (held || bad.length) event.currentTarget.focus();
              else settle();
            }} />
        </label>
      ))}
      <Button size="sm" type="button" className="min-h-11" disabled={bad.length > 0} aria-disabled={held || undefined} onClick={settle}>
        {!changed.length ? "Keep" : bad.length ? "Not a length yet" : `Use ${together(changed.map((axis) => typed[axis]!))}${changed.length < axes.length ? ", keep the rest" : ""}`}
      </Button>
      <Button size="sm" type="button" variant="outline" className="min-h-11" onClick={onLeave}>Leave it assumed</Button>
      <Button size="sm" type="button" variant="ghost" className="min-h-11" onClick={onClose}>Close</Button>
      <p id={`${id}-note`} role="status" className="min-w-0 text-muted-foreground">{room ? "To change it, start a new scene." : lock || (bad.length ? `The ${bad.join(" and ")} ${bad.length > 1 ? "are" : "is"} not a length yet.` : "")}</p>
    </div>
  );
}

/** The room and every recorded part that is still in the scene. */
function recordedParts(scene: Scene, open: OpenPart[]) {
  const marks = assumedSizes(scene);
  if (!marks) return [];
  const state = (part: Part, sizes: Scene["bounds"][], assumed: AssumedSizes["parts"][number]["assumed"]) =>
    open.some((other) => other.part === part) ? "Assumed" : sizes.some((size) => Object.keys(holdingSize(size, assumed)).length) ? "You accepted it" : "Changed since";
  return [
    ...(marks.room ? [{ part: "room" as Part, first: undefined, name: "The room", size: together(AXES.map((axis) => scene.bounds[axis])), state: state("room", [scene.bounds], marks.room.assumed) }] : []),
    ...marks.parts.flatMap(({ ids, assumed }, part) => {
      const units = unitsOf(scene, ids), said = units.map(({ size }) => together(AXES.map((axis) => size[axis])));
      return units.length ? [{ part: part as Part, first: units[0].id, name: titleOf(units), size: new Set(said).size > 1 ? "different sizes" : said[0], state: state(part, units.map((unit) => unit.size), assumed) }] : [];
    }),
  ];
}

export function AssumedSizesRow({ scene, open, held, onEdit, onSelect, onCheck, announce }: {
  scene: Scene; open: OpenPart[]; held: boolean; onEdit: Edit;
  /** Selects the part's first object, at its size fields. */
  onSelect: (id: string) => void;
  /** Brings the check back after Not now. A phone has it at the top of the same sheet. */
  onCheck?: (button: HTMLElement) => void;
  announce: (text: string) => void;
}) {
  return (
    <div className="space-y-2">
      <p className="text-muted-foreground">Sizes nobody gave when this scene was made. {open.length ? count(open.length) : "None is assumed now"}.</p>
      {onCheck && open.length > 0 && <Button size="sm" type="button" variant="outline" className="min-h-11" onClick={(event) => onCheck(event.currentTarget)}>Check {open.length === 1 ? "it" : "them"}</Button>}
      <ul aria-label="Parts and sizes">
        {recordedParts(scene, open).map(({ part, first, name, size, state }) => {
          const words = <><span className="block break-words">{name}</span><span className="block text-muted-foreground">{size} · <span className={state === "Assumed" ? "text-amber-700 dark:text-amber-400" : undefined}>{state}</span></span></>;
          return (
            <li key={part} className="flex items-center gap-2 border-t py-1">
              {first ? <button type="button" className="min-h-11 min-w-0 flex-1 text-left hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" onClick={() => onSelect(first)}>{words}</button> : <div className="min-w-0 flex-1">{words}</div>}
              {/* One button that changes its words, so that the focus stays. */}
              {state !== "Changed since" && <Button size="sm" type="button" variant="ghost" className="min-h-11 whitespace-normal text-right" aria-disabled={held || undefined} aria-label={`${state === "Assumed" ? "Accept" : "Mark as assumed again"}: ${name}`}
                onClick={() => {
                  if (held) return;
                  const again = state !== "Assumed";
                  onEdit(setMarks(again ? assumeAgain(scene, part) : accept(scene, part)), () => announce(`${name} ${again ? "marked as assumed again" : "accepted"}.`));
                }}>{state === "Assumed" ? "Accept" : "Mark as assumed again"}</Button>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
