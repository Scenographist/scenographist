import { useEffect, useState } from "react";
import { useShortcuts, handleShortcut } from "@/lib/shortcuts";
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandItem,
  CommandShortcut,
  CommandEmpty,
} from "@/components/ui/command";
import { Button } from "@/components/ui/button";
export function CommandPalette() {
  const commands = useShortcuts(),
    [open, setOpen] = useState(false),
    [help, setHelp] = useState(false);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (
        e.key === "?" &&
        !(e.target as HTMLElement)?.closest("input,textarea,select")
      ) {
        setHelp((v) => !v);
      } else handleShortcut(e);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Commands <kbd className="ml-2 text-xs">⌘K</kbd>
      </Button>
      <CommandDialog
        open={open || help}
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
                {command.key ? command.key.replace("mod", "⌘ / Ctrl") : ""}
              </CommandShortcut>
            </CommandItem>
          ))}
        </CommandList>
      </CommandDialog>
    </>
  );
}
