/**
 * The selected object's name in Guided's Adjust panel, and renaming it in the
 * same row (#543), so the panel is no taller. The scene's own rename operation
 * says which names are accepted, as in the Advanced Inspector.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { Pencil } from "lucide-react";
import { cn } from "@/lib/utils";
import { operationSchema, type SceneObject, type SceneOp } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Rename = Extract<SceneOp, { type: "rename" }>;

export function GuidedName({ object, mobile, disabled, editing, field, kept, onEditing, onRename }: {
  object: SceneObject;
  mobile: boolean;
  /** Saving: the name waits, read-only, like the size fields. */
  disabled: boolean;
  editing: boolean;
  field: RefObject<HTMLInputElement>;
  /** What is typed goes on when a turned tablet draws the name elsewhere. */
  kept: MutableRefObject<string | null>;
  onEditing: (editing: boolean) => void;
  onRename: (op: Rename) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(object.name), [error, setError] = useState("");
  const button = useRef<HTMLButtonElement>(null), closing = useRef(false);
  /** The name the draft started from: only a draft that differs from it is a rename. */
  const base = useRef(object.name), reselect = useRef(false);
  useEffect(() => {
    if (!editing) return;
    closing.current = false;
    base.current = object.name;
    setDraft(kept.current ?? object.name);
    setError("");
    // From the command palette: wait until its dialog has closed and handed
    // focus back, or it would take the focus away again.
    let frame = 0, timer: ReturnType<typeof setTimeout> | undefined, waited = false;
    const start = performance.now();
    const focus = () => { field.current?.focus({ preventScroll: true }); field.current?.select(); };
    const ready = () => {
      if (document.querySelector('[role="dialog"]') && performance.now() - start < 2000) { waited = true; frame = requestAnimationFrame(ready); }
      else if (waited) timer = setTimeout(focus, 50);
      else focus();
    };
    ready();
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [editing]);
  // Somebody else renamed the object: an untouched field shows their name, or
  // leaving it would put the old one back.
  useLayoutEffect(() => {
    if (!editing || draft !== base.current || object.name === base.current) return;
    const input = field.current;
    reselect.current = !!input && document.activeElement === input && input.selectionStart === 0 && input.selectionEnd === input.value.length;
    base.current = object.name;
    setDraft(object.name);
  }, [object.name]);
  useLayoutEffect(() => {
    if (reselect.current) field.current?.select();
    reselect.current = false;
  }, [draft]);
  const close = (refocus: boolean) => {
    closing.current = true;
    kept.current = null;
    onEditing(false);
    if (refocus) requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) button.current?.focus({ preventScroll: true });
    });
  };
  const commit = (refocus: boolean) => {
    if (closing.current) return;
    if (draft === base.current || draft === object.name) return close(refocus);
    const op = { type: "rename" as const, id: object.id, name: draft };
    if (!operationSchema.safeParse(op).success) {
      setError(draft ? "Not renamed: use 200 characters or fewer." : "Not renamed: type at least one character.");
      return;
    }
    close(refocus);
    onRename(op);
  };
  if (!editing)
    return (
      <div className={cn("flex items-center gap-1", mobile && "min-h-11")}>
        <h2 className="min-w-0 truncate font-serif text-xl leading-tight">{object.name}</h2>
        <Button ref={button} size="sm" variant="ghost" type="button" title="Rename" aria-label={`Rename ${object.name}`}
          className={mobile ? "min-h-11 min-w-11 shrink-0 px-2" : "h-6 min-h-6 w-6 shrink-0 p-0 touch:h-11 touch:w-11"} onClick={() => onEditing(true)}>
          <Pencil className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
    );
  return (
    <>
      <h2 className="sr-only">{object.name}</h2>
      <Input ref={field} aria-label="Name" value={draft} readOnly={disabled || undefined} aria-invalid={!!error} aria-describedby={error ? id : undefined}
        className={mobile ? "h-11 text-base" : "mb-1 h-7 touch:h-11"}
        onChange={(event) => { setDraft(event.target.value); kept.current = event.target.value; setError(""); }}
        onBlur={() => commit(false)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") { event.preventDefault(); commit(true); }
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
        }} />
      {error && <p id={id} role="alert" className="text-destructive">{error}</p>}
    </>
  );
}
