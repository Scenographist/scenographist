import { cn } from "@/lib/utils";
import { formatLength } from "@/lib/units";

/**
 * A Film lens shot card. Focal length and height come from the camera; a
 * missing value reads "unavailable", never a default lens.
 */
export function ShotCard({
  index,
  title,
  camera,
  focalMm,
  heightM,
  move,
  selected,
  disabled,
  error,
  onSelect,
}: {
  index: number;
  title: string;
  camera: string;
  focalMm?: number;
  heightM?: number;
  move?: string;
  selected?: boolean;
  disabled?: boolean;
  error?: string;
  onSelect?: () => void;
}) {
  const focal = focalMm !== undefined && Number.isFinite(focalMm) ? `${focalMm} mm` : "lens unavailable";
  const height = heightM !== undefined && Number.isFinite(heightM) ? `h ${formatLength(heightM)}` : "h unavailable";
  return (
    <button
      type="button"
      aria-pressed={!!selected}
      disabled={disabled}
      onClick={onSelect}
      data-state={error ? "error" : disabled ? "disabled" : selected ? "selected" : "default"}
      className={cn(
        "flex w-full min-w-0 items-start gap-2 rounded-sm border px-2 py-1 text-left font-mono text-xs hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50",
        selected && "border-primary bg-primary/10",
        error && "border-destructive",
      )}
    >
      <span className="text-muted-foreground">{index}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{title}</span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {[camera, focal, height, move].filter(Boolean).join(" · ")}
        </span>
        {error && <span role="alert" className="block text-[11px] text-destructive">{error}</span>}
      </span>
    </button>
  );
}

export function ShotEmpty() {
  return <p className="font-mono text-xs text-muted-foreground">No shots · add a camera first</p>;
}
