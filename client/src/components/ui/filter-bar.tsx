import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { Check, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

export interface FilterOption {
  value: string;
  label: string;
  /** How many results this choice would show; omitted when it is not known. */
  count?: number;
}

export interface FilterGroup {
  id: string;
  /** Visible heading in the sheet and the chip prefix ("Type: Images"). */
  label: string;
  /** Accessible name of the radio group, when it differs from the label. */
  groupLabel?: string;
  options: FilterOption[];
  value: string;
  /** The choice that means "no filter"; it never shows as a chip. */
  defaultValue: string;
  onChange: (value: string) => void;
  /** Id of the results the choices update, for aria-controls. */
  controls?: string;
}

/** Below 640 px the sheet rises from the bottom; wider, it opens at the side. */
function usePhone() {
  const query = "(max-width: 639px)";
  const read = () => typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  const [phone, setPhone] = useState(read);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const list = window.matchMedia(query);
    const change = () => setPhone(list.matches);
    list.addEventListener("change", change);
    return () => list.removeEventListener("change", change);
  }, []);
  return phone;
}

/** How long "Filter removed · Undo" stays (#154 design: 8 s). */
export const UNDO_MS = 8000;

export function activeFilters(groups: readonly FilterGroup[]) {
  return groups.filter((g) => g.value !== g.defaultValue);
}

export function chipText(group: FilterGroup) {
  return `${group.label}: ${group.options.find((o) => o.value === group.value)?.label ?? group.value}`;
}

interface FilterBarProps {
  groups: FilterGroup[];
  /** Primary sheet action, e.g. "Show 7 files". It closes the sheet; choices already apply. */
  applyLabel: string;
  /** Shortcut id prefix and ? overlay heading for the F key and palette commands. */
  shortcutId: string;
  shortcutGroup: string;
  /** Extra controls kept on the same wrapping row (view toggle, sort). */
  trailing?: React.ReactNode;
  testId?: string;
}

/**
 * One Filters button with a count, removable chips for active choices and a
 * single disclosure (a sheet) holding every choice (#154). The row wraps, so
 * nothing runs past a 320 px screen. Removing, clearing or resetting is undoable
 * for eight seconds; choices apply as they are made, so closing never loses them.
 */
export function FilterBar({ groups, applyLabel, shortcutId, shortcutGroup, trailing, testId = "filter-bar" }: FilterBarProps) {
  const [open, setOpen] = useState(false);
  const [undo, setUndo] = useState<{ message: string; restore: Record<string, string> } | null>(null);
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const chips = useRef(new Map<string, HTMLButtonElement>());
  const undoButton = useRef<HTMLButtonElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  const sheetId = useId();
  const phone = usePhone();
  const active = activeFilters(groups);
  const count = active.length;

  // Keep the latest groups for callbacks registered as shortcuts.
  const latest = useRef(groups);
  latest.current = groups;

  const clear = useCallback((ids: string[], message: string) => {
    const restore: Record<string, string> = {};
    for (const g of latest.current) {
      if (!ids.includes(g.id) || g.value === g.defaultValue) continue;
      restore[g.id] = g.value;
      g.onChange(g.defaultValue);
    }
    if (Object.keys(restore).length) setUndo({ message, restore });
  }, []);

  const restore = () => {
    if (!undo) return;
    for (const g of latest.current) if (g.id in undo.restore) g.onChange(undo.restore[g.id]);
    setUndo(null);
    // Focus goes to Filters, or to Reset when the undo was offered in the sheet.
    setFocusTarget(open ? "reset" : "filters");
  };

  // The undo offer lapses after eight seconds, but never while it has focus.
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(function lapse() {
      if (undoButton.current && undoButton.current === document.activeElement) {
        undoButton.current.addEventListener("blur", () => setUndo(null), { once: true });
        return;
      }
      setUndo(null);
    }, UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undo]);

  useEffect(() => {
    if (!focusTarget) return;
    const el = focusTarget === "filters" ? trigger.current : focusTarget === "reset" ? resetButton.current : focusTarget === "undo" ? undoButton.current : chips.current.get(focusTarget);
    (el ?? trigger.current)?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  const removeChip = (group: FilterGroup) => {
    const index = active.findIndex((g) => g.id === group.id);
    clear([group.id], "Filter removed");
    // Focus moves to the next chip, then to Filters.
    setFocusTarget(active[index + 1]?.id ?? "filters");
  };

  const openFilters = useCallback(() => setOpen(true), []);
  const isClosed = useCallback(() => !open, [open]);
  const hasActive = useCallback(() => activeFilters(latest.current).length > 0, []);
  const clearAll = useCallback(() => {
    clear(latest.current.map((g) => g.id), "Filters cleared");
    setFocusTarget("filters");
  }, [clear]);
  useShortcut({ id: `${shortcutId}-open`, key: "f", label: "Open filters", group: shortcutGroup, run: openFilters, enabled: isClosed });
  useShortcut({ id: `${shortcutId}-clear`, key: "", label: "Clear all filters", group: shortcutGroup, run: clearAll, enabled: hasActive });

  const chipKey = (group: FilterGroup) => (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      removeChip(group);
    }
  };

  // Shown in the sheet while it is open (the page behind is inert), else under the row.
  const undoOffer = undo && (
    <div className="flex flex-wrap items-center gap-2 font-mono text-xs" data-testid={`${testId}-undo`}>
      <span role="status">{undo.message}</span>
      <Button ref={undoButton} variant="outline" className="h-11 sm:h-8 font-mono text-xs" onClick={restore}>
        Undo
      </Button>
    </div>
  );

  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button
              ref={trigger}
              variant="outline"
              className={cn("h-11 sm:h-10 gap-2 rounded-md font-mono text-xs", count > 0 && "border-primary text-primary")}
              aria-controls={open ? sheetId : undefined}
              data-testid={`${testId}-open`}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden />
              {count > 0 ? `Filters · ${count}` : "Filters"}
              {count > 0 && <span className="sr-only"> active</span>}
            </Button>
          </SheetTrigger>
          <SheetContent
            id={sheetId}
            side={phone ? "bottom" : "right"}
            className="flex flex-col gap-0 p-0 max-h-[90dvh] sm:max-h-none [&>button:last-child]:hidden"
            data-testid={`${testId}-sheet`}
          >
            {/* Close comes first in focus order (#154 design); the sheet's own
                trailing close button is hidden. */}
            <SheetHeader className="flex-row items-start justify-between gap-2 space-y-0 p-4 touch:pr-4 border-b text-left">
              <div className="min-w-0 space-y-1">
                <SheetTitle className="font-serif text-2xl font-normal">Filters</SheetTitle>
                <SheetDescription className="font-mono text-xs" data-testid={`${testId}-active-count`}>
                  {count === 0 ? "None active" : `${count} active`}
                </SheetDescription>
              </div>
              <SheetClose asChild>
                <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label="Close filters" data-testid={`${testId}-close`}>
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </SheetClose>
            </SheetHeader>
            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-6">
              {groups.map((group) => (
                <FilterChoices key={group.id} group={group} />
              ))}
            </div>
            {open && undoOffer && <div className="border-t px-4 py-2">{undoOffer}</div>}
            <SheetFooter className="flex-row gap-2 border-t p-4 sm:space-x-0">
              <Button
                ref={resetButton}
                variant="outline"
                className="h-11 flex-1 sm:flex-none font-mono text-xs"
                disabled={count === 0}
                onClick={() => {
                  clear(groups.map((g) => g.id), "Filters reset");
                  // Reset disables itself, so focus moves to its Undo.
                  setFocusTarget("undo");
                }}
                data-testid={`${testId}-reset`}
              >
                Reset
              </Button>
              <SheetClose asChild>
                <Button className="h-11 flex-1 sm:flex-none font-mono text-xs" data-testid={`${testId}-apply`}>
                  {applyLabel}
                </Button>
              </SheetClose>
            </SheetFooter>
          </SheetContent>
        </Sheet>

        {count > 0 && (
          <ul className="flex flex-wrap items-center gap-2 min-w-0 max-w-full" aria-label="Active filters">
            {active.map((group) => (
              <li key={group.id} className="min-w-0 max-w-full">
                <Button
                  ref={(el) => {
                    if (el) chips.current.set(group.id, el);
                    else chips.current.delete(group.id);
                  }}
                  variant="outline"
                  className="h-11 sm:h-9 max-w-full gap-1.5 rounded-md font-mono text-xs"
                  aria-label={`Remove filter ${chipText(group)}`}
                  title={chipText(group)}
                  onClick={() => removeChip(group)}
                  onKeyDown={chipKey(group)}
                  data-testid={`${testId}-chip-${group.id}`}
                >
                  <span className="truncate">{chipText(group)}</span>
                  <X className="h-3.5 w-3.5 shrink-0" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {count > 1 && (
          <Button variant="ghost" className="h-11 sm:h-9 font-mono text-xs underline" onClick={clearAll} data-testid={`${testId}-clear`}>
            Clear all
          </Button>
        )}
        {trailing && <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">{trailing}</div>}
      </div>
      {!open && undoOffer}
    </div>
  );
}

/** One group of mutually exclusive choices, each a full-width 44 px radio row. */
function FilterChoices({ group }: { group: FilterGroup }) {
  const headingId = useId();
  return (
    <section className="space-y-2">
      <h3 id={headingId} className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
        {group.label}
      </h3>
      <RadioGroupPrimitive.Root
        value={group.value}
        onValueChange={group.onChange}
        aria-label={group.groupLabel ?? group.label}
        className="grid gap-1"
        onKeyDownCapture={(event) => {
          // Arrows, Home and End move focus and choose at once, synchronously.
          // Radix defers its roving focus to a timeout and checks an arrowed-to
          // radio only if the key is still down when focus lands, so quick key
          // presses could skip or miss a choice; handling them here is certain.
          const options = group.options;
          const here = options.findIndex((o) => o.value === (event.target as HTMLElement).getAttribute("value"));
          if (here < 0) return;
          const step = ({ ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 } as Record<string, number>)[event.key];
          const option =
            event.key === "Home" ? options[0]
            : event.key === "End" ? options[options.length - 1]
            : step ? options[(here + step + options.length) % options.length]
            : undefined;
          if (!option) return;
          event.preventDefault();
          group.onChange(option.value);
          Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'))
            .find((el) => el.getAttribute("value") === option.value)
            ?.focus();
        }}
      >
        {group.options.map((option) => {
          const selected = option.value === group.value;
          const countId = `${headingId}-${option.value}`;
          return (
            <RadioGroupPrimitive.Item
              key={option.value}
              value={option.value}
              aria-controls={group.controls}
              aria-label={option.label}
              aria-describedby={option.count !== undefined ? countId : undefined}
              className={cn(
                "flex min-h-11 w-full items-center gap-3 rounded-md border px-3 text-left font-mono text-xs",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                selected ? "border-primary bg-primary/10 text-primary" : "border-transparent hover:bg-accent",
              )}
            >
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border border-current" aria-hidden>
                <RadioGroupPrimitive.Indicator>
                  <Check className="h-3 w-3" />
                </RadioGroupPrimitive.Indicator>
              </span>
              <span className="flex-1 min-w-0 truncate">{option.label}</span>
              {option.count !== undefined && (
                <span id={countId} className="tabular-nums text-muted-foreground">
                  {option.count}
                  <span className="sr-only"> {option.count === 1 ? "result" : "results"}</span>
                </span>
              )}
            </RadioGroupPrimitive.Item>
          );
        })}
      </RadioGroupPrimitive.Root>
    </section>
  );
}
