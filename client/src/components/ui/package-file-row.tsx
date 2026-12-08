import { cn } from "@/lib/utils";
import { StatusLabel } from "./status-label";
import { ProvenanceTag, type Provenance } from "./provenance-tag";

/** The only availability strings a package target or file may carry. */
export const PACKAGE_BADGES = ["Built in", "Add-on", "Soon", "Desktop only"] as const;
export type PackageBadgeValue = (typeof PACKAGE_BADGES)[number];

export function PackageBadge({ value }: { value: PackageBadgeValue }) {
  return <StatusLabel intent={value === "Soon" ? "warning" : "neutral"}>{value}</StatusLabel>;
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * One file in a handoff package. A missing output reads "unavailable" as plain
 * text, with no badge and no size.
 */
export function PackageFileRow({
  name,
  format,
  badge,
  bytes,
  provenance,
  selected,
  error,
}: {
  name: string;
  format: string;
  /** Omit for an output that cannot be produced. */
  badge?: PackageBadgeValue;
  bytes?: number;
  provenance: Provenance;
  selected?: boolean;
  error?: string;
}) {
  const size = bytes !== undefined && Number.isFinite(bytes) && bytes >= 0 ? formatSize(bytes) : "—";
  return (
    <div
      role="row"
      data-state={error ? "error" : selected ? "selected" : badge ? "default" : "unavailable"}
      className={cn(
        "grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] items-center gap-2 rounded-sm px-2 py-1 font-mono text-xs hover:bg-accent",
        selected && "bg-primary/10 text-primary",
        error && "text-destructive",
      )}
    >
      <span role="cell" className="truncate">{name}</span>
      <span role="cell" className="text-muted-foreground">{format}</span>
      <span role="cell">{badge ? <PackageBadge value={badge} /> : <span className="text-muted-foreground">unavailable</span>}</span>
      <span role="cell" className="text-muted-foreground">{size}</span>
      <span role="cell"><ProvenanceTag value={provenance} variant="sheet" /></span>
      {error && <span role="alert" className="col-span-full text-[11px]">{error}</span>}
    </div>
  );
}
