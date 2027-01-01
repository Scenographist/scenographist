/** "Add" in the simple Studio: six plain shapes, each at one usual size. */
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SHAPE_NAMES, type ShapeName } from "./add-shape";

export function AddBar({ sheet = false, open, onOpen, held, onAdd }: {
  /** In a phone's Scene tools, where they are always there. */
  sheet?: boolean; open: boolean; onOpen: (open: boolean) => void; held: boolean; onAdd: (shape: ShapeName) => void;
}) {
  const id = useId(), shown = sheet || open;
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center text-xs", sheet ? "border-b py-2" : "rounded-md border bg-background/90")}>
      {sheet ? <span>Add</span> : <Button size="sm" type="button" variant="ghost" className="min-h-11" aria-expanded={open} aria-controls={id} onClick={() => onOpen(!open)}>Add</Button>}
      <div role="group" id={id} aria-label="Add a shape" hidden={!shown} className={cn("min-w-0 flex-wrap", shown && "flex")}>
        {SHAPE_NAMES.map((shape) => <Button key={shape} size="sm" type="button" variant="ghost" className="min-h-11 min-w-11 px-2" aria-disabled={held || undefined} onClick={() => !held && onAdd(shape)}>{shape}</Button>)}
      </div>
    </div>
  );
}
