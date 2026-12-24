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
import { Command as CommandIcon } from "lucide-react";
import { CommandResults } from "@/components/command-names";

const WorkflowSearch = lazy(() => import("./workflow-search"));

/** Keys the shell itself owns; listed first in the ? overlay and inert there. */
export const GLOBAL_SHORTCUTS = [
  { label: "Command palette", key: "⌘K" },
  { label: "This list", key: "?" },
  { label: "Close · cancel", key: "esc" },
] as const;
/** Listed and found like a command, but it opens its own dialog in place of this one. */
const FIND_TASK = { id: "find-task", label: "Find a task", key: "", run: () => {} };
export function CommandPalette() {
  const commands = useShortcuts(),
    [open, setOpen] = useState(false),
    [help, setHelp] = useState(false), [tasks, setTasks] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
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
        if (tasks) { setTasks(false); trigger.current?.focus(); return; }
        setOpen((v) => !(v || help));
        setHelp(false);
      } else if (
        !tasks && e.key === "?" &&
        !(e.target as Partial<HTMLElement> | null)?.closest?.("input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=combobox]")
      ) {
        e.preventDefault();
        setHelp((v) => !v);
      } else if (!open && !help && !tasks) handleShortcut(e);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, help, tasks]);
  return (
    <>
      <Button ref={trigger} type="button" variant="outline" size="sm" className="h-11 min-w-11 md:h-8 md:min-w-0" aria-label="Open commands ⌘K" aria-haspopup="dialog" aria-expanded={open || help} aria-keyshortcuts="Control+K Meta+K" onClick={() => setOpen(true)}>
        <CommandIcon aria-hidden />
        <span className="hidden sm:inline">Commands</span>{" "}<kbd aria-hidden="true" className="hidden sm:inline ml-2 text-xs">⌘K</kbd>
      </Button>
      <CommandDialog
        open={open || help}
        title={help ? "Keyboard shortcuts" : "Commands"}
        shouldFilter={help}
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
            <CommandResults commands={[FIND_TASK, ...commands]} onClose={() => setOpen(false)} rows={[
            <CommandItem key={FIND_TASK.id} value={FIND_TASK.id} onSelect={() => { setOpen(false); setTasks(true); }}>{FIND_TASK.label}</CommandItem>,
            ...commands.map((command) => (
              <CommandItem
                key={command.id}
                value={command.id}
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
            ))]} />
          )}
        </CommandList>
      </CommandDialog>
      {tasks && <Suspense fallback={null}><WorkflowSearch open={tasks} onOpenChange={isOpen => { setTasks(isOpen); if (!isOpen) requestAnimationFrame(() => trigger.current?.focus()); }} onReturn={() => trigger.current?.focus()} /></Suspense>}
    </>
  );
}
