import { cn } from "@/lib/utils";
import { formatKey } from "@/lib/shortcuts";

/** The registry's key string ("mod+shift+w") in aria-keyshortcuts form ("Control+Shift+W"). */
function ariaKeys(key: string) {
  return key
    .split("+")
    .map((part) => (part === "mod" ? "Control" : part.length === 1 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
    .join("+");
}

/**
 * A tool-strip button: key cap plus label. The shortcut itself is registered
 * by the screen through useShortcut; this only shows it. `error` explains a
 * rejected draw next to the tool.
 */
export function ToolButton({
  label,
  shortcut,
  selected,
  disabled,
  error,
  onClick,
}: {
  label: string;
  shortcut: string;
  selected?: boolean;
  disabled?: boolean;
  error?: string;
  onClick?: () => void;
}) {
  return (
    <span className="inline-flex flex-col gap-0.5">
      <button
        type="button"
        aria-pressed={!!selected}
        aria-keyshortcuts={ariaKeys(shortcut)}
        aria-invalid={error ? true : undefined}
        disabled={disabled}
        onClick={onClick}
        className={cn(
          "inline-flex h-7 items-center gap-1.5 rounded-sm border px-2 font-mono text-xs hover:bg-accent disabled:pointer-events-none disabled:opacity-50",
          selected && "border-primary bg-primary/10 text-primary",
          error && "border-destructive text-destructive",
        )}
      >
        <kbd className="text-[10.5px] uppercase text-muted-foreground">{formatKey(shortcut)}</kbd>
        {label}
      </button>
      {error && <span role="alert" className="font-mono text-[11px] text-destructive">{error}</span>}
    </span>
  );
}
