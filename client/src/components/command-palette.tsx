import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import { useShortcuts, handleShortcut, formatKey, groupShortcuts } from "@/lib/shortcuts";
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandItem,
  CommandShortcut,
  CommandEmpty,
  CommandGroup,
} from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Command as CommandIcon } from "lucide-react";

const WorkflowSearch = lazy(() => import("./workflow-search"));

/** Keys the shell itself owns; listed first in the ? overlay and inert there. */
export const GLOBAL_SHORTCUTS = [
  { label: "Command palette", key: "⌘K" },
  { label: "This list", key: "?" },
  { label: "Close · cancel", key: "esc" },
] as const;
/** Opens the palette from elsewhere, and says what gets the focus back: More has it where the bar has no room for its button. */
let show: ((from: HTMLElement | null) => void) | undefined;
export const openCommands = (from: HTMLElement | null) => show?.(from);

/** className: where More takes over from the button at large text. */
export function CommandPalette({ className }: { className?: string }) {
  const commands = useShortcuts(),
    [open, setOpen] = useState(false),
    [help, setHelp] = useState(false), [tasks, setTasks] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null), openedAt = useRef("");
  const from = (element: Element | null) => {
    opener.current = element instanceof HTMLElement && element !== document.body ? element : null;
    openedAt.current = location.pathname;
  };
  // What was pressed; its row or button can be gone by now.
  const giveBack = () => {
    for (const element of [opener.current, trigger.current]) {
      if (element?.isConnected) element.focus();
      if (element && document.activeElement === element) return;
    }
  };
  useLayoutEffect(() => {
    show = (element) => { from(element); setOpen(true); };
    return () => { show = undefined; };
  }, []);
  useLayoutEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      if (e.key === 'Escape' && (open || help)) {
        e.preventDefault();
        setOpen(false);
        setHelp(false);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (tasks) { setTasks(false); giveBack(); return; }
        if (!open && !help) from(document.activeElement);
        setOpen((v) => !(v || help));
        setHelp(false);
      } else if (
        !tasks && e.key === "?" &&
        !(e.target as Partial<HTMLElement> | null)?.closest?.("input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=combobox]")
      ) {
        e.preventDefault();
        if (!open && !help) from(document.activeElement);
        setHelp((v) => !v);
      } else if (!open && !help && !tasks) handleShortcut(e);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, help, tasks]);
  return (
    <>
      <Button ref={trigger} type="button" variant="outline" size="sm" className={cn("h-11 min-w-11 md:h-8 md:min-w-0", className)} aria-label="Open commands ⌘K" aria-haspopup="dialog" aria-expanded={open || help} aria-keyshortcuts="Control+K Meta+K" onClick={() => openCommands(trigger.current)}>
        <CommandIcon aria-hidden />
        <span className="hidden sm:inline">Commands</span>{" "}<kbd aria-hidden="true" className="hidden sm:inline ml-2 text-xs">⌘K</kbd>
      </Button>
      <CommandDialog
        open={open || help}
        title={help ? "Keyboard shortcuts" : "Commands"}
        // Closed without a command that took the focus somewhere: back to where it was. A page
        // that a command opened chooses its own first focus.
        onCloseAutoFocus={() => {
          if (tasks || !opener.current || location.pathname !== openedAt.current) return;
          if (!document.activeElement || document.activeElement === document.body) giveBack();
        }}
        onOpenChange={(v) => {
          setOpen(v);
          setHelp(false);
        }}
      >
        {help && (
          <div className="flex items-baseline justify-between gap-3 border-b px-3 py-2 pr-10">
            <p className="font-serif text-lg leading-tight" data-testid="shortcuts-heading">Shortcuts · all screens</p>
            <p className="shrink-0 font-mono text-[11px] text-muted-foreground">
              Close <kbd className="rounded-sm border px-1">esc</kbd>
            </p>
          </div>
        )}
        <CommandInput
          placeholder={help ? "Keyboard shortcuts" : "Find a command"}
        />
        <CommandList>
          <CommandEmpty>{help ? "No shortcut matches." : "No commands"}</CommandEmpty>
          {help ? (
            <>
              <CommandGroup heading="Global">
                {GLOBAL_SHORTCUTS.map((g) => (
                  <CommandItem key={g.label} value={`global ${g.label} ${g.key}`} onSelect={() => {}}>
                    {g.label}
                    <CommandShortcut>{g.key}</CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
              {groupShortcuts(commands).map((group) => (
                <CommandGroup key={group.name} heading={group.name}>
                  {group.items.map((command) => (
                    // The overlay is a reference list: selecting a row runs nothing.
                    <CommandItem key={command.id} value={`${group.name} ${command.label} ${command.key}`} onSelect={() => {}}>
                      {command.label}
                      <CommandShortcut>{formatKey(command.key)}</CommandShortcut>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
            </>
          ) : (
            <><CommandItem onSelect={() => { setOpen(false); setTasks(true); }}>Find a task</CommandItem>
            {commands.map((command) => (
              <CommandItem
                key={command.id}
                disabled={command.enabled?.() === false}
                onSelect={() => {
                  command.run();
                  setOpen(false);
                  setHelp(false);
                }}
              >
                {command.label}
                <CommandShortcut>
                  {formatKey(command.key)}
                </CommandShortcut>
              </CommandItem>
            ))}</>
          )}
        </CommandList>
      </CommandDialog>
      {tasks && <Suspense fallback={null}><WorkflowSearch open={tasks} onOpenChange={isOpen => { setTasks(isOpen); if (!isOpen) requestAnimationFrame(giveBack); }} onReturn={giveBack} /></Suspense>}
    </>
  );
}
