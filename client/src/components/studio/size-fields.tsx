/** The selected object's sizes in metres or feet, with one rule everywhere: Enter or leaving the field
 * saves, Escape keeps what was there. The object bar, Precision and the phone's sheet draw the same fields. */
import { forwardRef, useRef, type ReactNode } from "react";
import type { SceneObject, SceneOp } from "@shared/scene";
import { resizeOps } from "@shared/resize";
import { LengthInput } from "@/components/ui/length-input";
import { parseLength } from "@shared/units";
import { formatLength, getDisplayUnits } from "@/lib/units";
import { cn } from "@/lib/utils";

const NAMES = { width: "Width", height: "Height", depth: "Depth", floor: "From floor" } as const;
export type SizeAxis = keyof typeof NAMES;
/** Typed and not saved. value is null while the text is not a length. */
export interface SizeDraft { axis: SizeAxis; was: number; value: number | null; text: string }
export interface SizeChange { axis: SizeAxis; name: string; was: number; value: number; ops: SceneOp[] }

type Sized = Pick<SceneObject, "id" | "position" | "size" | "rotation">;
export const onAxis = (object: Sized, axis: SizeAxis) => axis === "floor" ? object.position.y - object.size.height / 2 : object.size[axis];
/** A tilted object's lowest point is not half its height under its centre, so it has no "From floor". */
export const standsUpright = (object: Sized) => !object.rotation.x && !object.rotation.z;
const opsFor = (object: Sized, axis: SizeAxis, value: number): SceneOp[] => axis === "floor"
  ? [{ type: "move", id: object.id, position: { ...object.position, y: Math.round((value + object.size.height / 2) * 1e9) / 1e9 } }]
  : resizeOps(object, axis, value);

const said = (metres: number) => formatLength(metres, undefined, 2);
export const draftLine = ({ axis, was, value, text }: SizeDraft) => value === null
  ? `${NAMES[axis]} ${parseLength(text, getDisplayUnits()) === null ? "is not a length yet" : "must be more than 0"}. Escape keeps ${said(was)}.`
  : `${NAMES[axis]} ${said(was)} → ${said(value)}. Enter sets it. Escape keeps ${said(was)}.`;

export const SizeFields = forwardRef<HTMLFieldSetElement, {
  object: SceneObject;
  axes: readonly SizeAxis[];
  /** Locked: the fields are off. */
  fixed: boolean;
  /** Saving makes the fields read-only rather than disabled, so a field being typed in keeps focus while the last edit saves (#137). */
  saving: boolean;
  /** Labels beside the fields, in one row. */
  inline?: boolean;
  /** Under 16 px an iPhone zooms the page in on the field. */
  mobile?: boolean;
  /** The line that says what is typed, where there is one. */
  noteId?: string;
  onSet: (change: SizeChange) => void;
  /** Kept by the Studio, so that text goes on when a turned tablet or a lost 3D view draws the fields elsewhere. */
  draft: SizeDraft | null;
  onDraft: (draft: SizeDraft | null) => void;
  /** The field somebody is in. */
  onIn: (axis: SizeAxis | null) => void;
  children?: ReactNode;
}>(function SizeFields({ object, axes, fixed, saving, inline = false, mobile = false, noteId, onSet, draft, onDraft, onIn, children }, ref) {
  const text = useRef("");
  return (
    <fieldset ref={ref} disabled={fixed} onBlur={() => onIn(null)}
      onChangeCapture={(event) => { text.current = (event.target as unknown as HTMLInputElement).value; }} className={inline ? "flex flex-wrap items-center gap-2" : "grid grid-cols-3 gap-2"}>
      <legend className={inline ? "sr-only" : "mb-1"}>Size{fixed ? " · locked" : ""}</legend>
      {axes.map((axis) => {
        const was = onAxis(object, axis);
        return (
          // Its own field for each object: text left in one is not carried to the next.
          <label key={`${object.id}-${axis}`} className={inline ? "flex items-center gap-2 text-muted-foreground" : "space-y-1"}>
            <span>{NAMES[axis]}</span>
            <LengthInput aria-label={NAMES[axis]} value={was} positive={axis !== "floor"}
              className={cn("min-h-11", inline && "w-20 text-foreground", mobile && "text-base")} readOnly={saving || undefined} noteId={noteId}
              data-axis={axis} onFocus={() => onIn(axis)} typed={draft?.axis === axis ? draft.text : undefined}
              onDraft={(value) => onDraft(value === was ? null : { axis, was, value: value ?? null, text: text.current })}
              onCommit={(value) => {
                onDraft(null);
                onSet({ axis, name: NAMES[axis], was, value, ops: opsFor(object, axis, value) });
              }} />
          </label>
        );
      })}
      {children}
    </fieldset>
  );
});
