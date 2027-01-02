import { Suspense, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { useShortcuts, handleShortcut, keysHeld, formatKey, groupShortcuts } from "@/lib/shortcuts";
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
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ErrorBoundary, lazyRoute, PartUnavailable } from "@/components/error-boundary";
import { CommandResults } from "@/components/command-names";

const WorkflowSearch = lazyRoute(() => import("./workflow-search"));

/** Keys the shell itself owns; listed first in the ? overlay and inert there. */
export const GLOBAL_SHORTCUTS = [
  { label: "Command palette", key: "⌘K" },
  { label: "This list", key: "?" },
  { label: "Close · cancel", key: "esc" },
] as const;
/** Opens the palette from elsewhere: More has it where the bar has no room for its button. */
let show: (() => void) | undefined;
export const openCommands = () => show?.();

/** Listed and found like a command, but it opens its own dialog in place of this one. */
const FIND_TASK = { id: "find-task", label: "Find a task", key: "", run: () => {} };
/** className: where More takes over from the button at large text. */
export function CommandPalette({ className }: { className?: string }) {
  const commands = useShortcuts(),
    [open, setOpen] = useState(false),
    [help, setHelp] = useState(false), [tasks, setTasks] = useState(false);
  useLayoutEffect(() => {
    show = () => setOpen(true);
    return () => { show = undefined; };
  }, []);
  useLayoutEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const toggle = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
      // The open list has already handled Ctrl+K as "previous row" (cmdk's vim
      // keys); in this dialog the key still closes it.
      if ((e.defaultPrevented && !(toggle && (open || help))) || e.isComposing) return;
      if (e.repeat) {
        if (!open && !help && !tasks) handleShortcut(e);
        return;
      }
      if (e.key === 'Escape' && (open || help)) {
        e.preventDefault();
        setOpen(false);
        setHelp(false);
        return;
      }
      if (toggle) {
        e.preventDefault();
        if (tasks) { setTasks(false); return; }
        if (keysHeld()) return;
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
  // The rail's Search and the button here are also there while something on the page holds the keys.
  const held = open && keysHeld();
  return (
    <>
      <Button type="button" variant="outline" size="sm" className={cn("h-11 min-w-11 md:h-8 md:min-w-0", className)} aria-label="Open commands ⌘K" aria-haspopup="dialog" aria-expanded={open || help} aria-keyshortcuts="Control+K Meta+K" onClick={() => setOpen(true)}>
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
        {held && !help && <p role="status" className="border-b px-3 py-2 text-xs text-muted-foreground">Commands are off until you leave the walk.</p>}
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
                disabled={held || command.enabled?.() === false}
                onSelect={() => {
                  // Close first: an open dialog pulls focus back from a
                  // command that moves it (#543).
                  flushSync(() => setOpen(false));
                  command.run();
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
      {tasks && (
        <ErrorBoundary fallback={
          <Dialog open onOpenChange={setTasks}>
            <DialogContent>
              <DialogTitle className="font-serif text-2xl">Find a task</DialogTitle>
              <DialogDescription className="sr-only">Task search is not available.</DialogDescription>
              <PartUnavailable part="Task search" back="Close" onBack={() => setTasks(false)} />
            </DialogContent>
          </Dialog>
        }>
          <Suspense fallback={null}><WorkflowSearch open={tasks} onOpenChange={setTasks} /></Suspense>
        </ErrorBoundary>
      )}
    </>
  );
}
