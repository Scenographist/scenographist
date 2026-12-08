import { cn } from "@/lib/utils";

/** Transform gizmo axis colours: X red, Y mint (up), Z cyan (downstage). */
export const GIZMO_AXIS_COLOURS = { x: "#ff5c5c", y: "#53f7cc", z: "#5ce1ff" } as const;

/**
 * A static gizmo glyph for legends and the gallery. Hover and selected thicken
 * the handle; disabled = locked object; error = move rejected and rolled back.
 */
export function GizmoGlyph({
  mode = "move",
  state = "default",
}: {
  mode?: "move" | "rotate" | "scale";
  state?: "default" | "hover" | "selected" | "disabled" | "error";
}) {
  const width = state === "hover" || state === "selected" ? 2.5 : 1.5;
  const axes = [
    ["x", 28, 20],
    ["y", 14, 4],
    ["z", 4, 28],
  ] as const;
  return (
    <span className={cn("inline-flex items-center gap-1.5 font-mono text-[11px]", state === "disabled" && "opacity-50")} data-state={state}>
      <svg width="32" height="32" viewBox="0 0 32 32" role="img" aria-label={`${mode} gizmo, X red, Y mint, Z cyan`}>
        {axes.map(([axis, x, y]) => (
          <line key={axis} x1="14" y1="20" x2={x} y2={y} stroke={GIZMO_AXIS_COLOURS[axis]} strokeWidth={width} strokeLinecap="round" data-axis={axis} />
        ))}
      </svg>
      <span className={state === "error" ? "text-destructive" : "text-muted-foreground"}>
        {state === "error" ? "rolled back" : state === "disabled" ? "locked" : mode}
      </span>
    </span>
  );
}
