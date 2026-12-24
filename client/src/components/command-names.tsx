import { Fragment, useEffect, useRef, useState } from "react";
import { useCommandState } from "cmdk";
import { CommandGroup, CommandItem } from "@/components/ui/command";
import { findNamed, useCommandSources, type NamedItem } from "@/lib/command-sources";

/**
 * cmdk chooses its first row as the text changes, before a row found by that
 * text is on the page, so Enter would do nothing. The row's name, once drawn,
 * asks for the first row (Home) if none is chosen.
 */
function Name({ children }: { children: string }) {
  const row = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const list = row.current?.closest("[cmdk-root]");
    if (list && !list.querySelector('[cmdk-item][aria-selected="true"]'))
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
  }, []);
  return <span ref={row} className="min-w-0 truncate">{children}</span>;
}

/** One heading's matches; the rest are counted in words, not listed. */
function Names({ id, heading, items, text, onPick }: { id: string; heading: string; items: readonly NamedItem[]; text: string; onPick: (item: NamedItem) => void }) {
  const { shown, more } = findNamed(items, text);
  if (!shown.length) return null;
  return (
    <CommandGroup heading={more ? `${heading} · ${shown.length} of ${shown.length + more}, type more of the name` : heading}>
      {shown.map((item) => (
        <CommandItem key={item.id} value={`${item.name} ${id} ${item.id}`} onSelect={() => onPick(item)}>
          <Name>{item.name}</Name>
          {item.detail && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{item.detail}</span>}
        </CommandItem>
      ))}
    </CommandGroup>
  );
}

/**
 * Scene objects and scenes found by name in Commands (#149, #362). Nothing is
 * listed or loaded until a name is typed.
 */
export function CommandNames({ onClose }: { onClose: () => void }) {
  const text = useCommandState((state) => state.search);
  const sources = useCommandSources();
  // Sources whose names had to be loaded: "loaded" draws them, "failed" says so.
  const [loads, setLoads] = useState<Record<string, "loaded" | "failed">>({});
  const typed = text.trim().length > 1;
  useEffect(() => {
    if (!typed) return;
    let open = true;
    for (const { id, load } of sources)
      load?.().then(
        () => open && setLoads((all) => ({ ...all, [id]: "loaded" })),
        () => open && setLoads((all) => ({ ...all, [id]: "failed" })),
      );
    return () => { open = false; };
  }, [typed, sources]);
  if (!text.trim()) return null;
  return (
    <>
      {sources.map((source) => (
        <Fragment key={source.id}>
          {/* Close first, so a choice that moves focus is not undone by the dialog. */}
          <Names id={source.id} heading={source.heading} items={source.items()} text={text} onPick={(item) => { onClose(); item.run(); }} />
          {loads[source.id] === "failed" && <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">{source.heading} could not be loaded to search. Open Commands again to retry.</p>}
        </Fragment>
      ))}
    </>
  );
}
