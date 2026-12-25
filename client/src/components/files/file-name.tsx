import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A file name on one line (#154). When it does not fit it becomes a button that
 * shows the whole name: on hover (title), on keyboard focus and on tap. A name
 * that fits is plain text, so the list gains no control without an effect.
 */
export function FileName({ name, className }: { name: string; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    // An open name wraps, so whether it fits can only be read while it is closed.
    if (open || !box.current) return;
    const measure = () => {
      const line = box.current?.firstElementChild;
      if (line) setCut(line.scrollWidth > line.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [name, open]);

  const line = "block w-full text-sm font-medium text-foreground";
  return (
    <div ref={box} className={cn("min-w-0", className)}>
      {cut ? (
        <button
          type="button"
          title={name}
          aria-expanded={open}
          className={cn(
            line,
            "min-h-11 rounded-sm [text-align:inherit] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring sm:min-h-0",
            open ? "whitespace-normal break-words" : "truncate",
          )}
          onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) setOpen(true); }}
          onBlur={() => setOpen(false)}
          onClick={() => setOpen((value) => !value)}
        >
          {name}
        </button>
      ) : (
        <p title={name} className={cn(line, "truncate")}>{name}</p>
      )}
    </div>
  );
}
