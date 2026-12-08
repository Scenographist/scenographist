import { useLayoutEffect, useState } from "react";
import { useShortcuts, handleShortcut, formatKey } from "@/lib/shortcuts";
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandItem,
  CommandShortcut,
  CommandEmpty,
} from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import { Command as CommandIcon } from "lucide-react";
export function CommandPalette() {
  const commands = useShortcuts(),
    [open, setOpen] = useState(false),
    [help, setHelp] = useState(false);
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
        setOpen((v) => !(v || help));
        setHelp(false);
      } else if (
        e.key === "?" &&
        !(e.target as Partial<HTMLElement> | null)?.closest?.("input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=combobox]")
      ) {
        e.preventDefault();
        setHelp((v) => !v);
      } else if (!open && !help) handleShortcut(e);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, help]);
  return (
    <>
      <Button type="button" variant="outline" size="sm" aria-label="Open commands ⌘K" aria-haspopup="dialog" aria-expanded={open || help} aria-keyshortcuts="Control+K Meta+K" onClick={() => setOpen(true)}>
        <CommandIcon aria-hidden />
        <span className="hidden sm:inline">Commands</span>{" "}<kbd aria-hidden="true" className="hidden sm:inline ml-2 text-xs">⌘K</kbd>
      </Button>
      <CommandDialog
        open={open || help}
        title={help ? "Keyboard shortcuts" : "Commands"}
        onOpenChange={(v) => {
          setOpen(v);
          setHelp(false);
        }}
      >
        <CommandInput
          placeholder={help ? "Keyboard shortcuts" : "Find a command"}
        />
        <CommandList>
          <CommandEmpty>No commands</CommandEmpty>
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
          ))}
        </CommandList>
      </CommandDialog>
    </>
  );
}
