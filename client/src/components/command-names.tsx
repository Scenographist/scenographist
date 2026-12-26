import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { defaultFilter, useCommandState } from "cmdk";
import { CommandGroup, CommandItem } from "@/components/ui/command";
import { findNamed, sameName, startsWords, useCommandSources, type NamedItem } from "@/lib/command-sources";
import { formatKey, type Shortcut } from "@/lib/shortcuts";

/**
 * Keeps the first row chosen, so Enter runs what is listed on top. cmdk does
 * that only as the text changes; names can arrive later. Once the person has
 * moved in the list, their row stays until the text changes.
 */
function useFirstRow(text: string, first: string | undefined) {
  const list = useRef<HTMLDivElement>(null);
  const moved = useRef(false), seen = useRef(text);
  useEffect(() => {
    // Any key counts as a move; one that types resets it with the text.
    const key = () => { moved.current = true; };
    const point = (e: Event) => { if ((e.target as Element).closest?.("[cmdk-item]")) moved.current = true; };
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointermove", point, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointermove", point, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (seen.current !== text) moved.current = false;
    seen.current = text;
    if (!text.trim() || moved.current) return;
    list.current?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    moved.current = false;
  }, [text, first]);
  // The rows moved under a list scrolled for other text, so the chosen row can
  // be out of view. Once cmdk has done its own scrolling, show the top again.
  useEffect(() => {
    if (moved.current) return;
    const top = () => { const scroller = list.current?.closest("[cmdk-list]"); if (scroller && !moved.current) scroller.scrollTop = 0; };
    top();
    const frame = requestAnimationFrame(top);
    return () => cancelAnimationFrame(frame);
  }, [text, first]);
  return list;
}

/** Commands for the text: those with label words that start with it, then looser matches. Best first, then the shorter label; ones that cannot run go last. */
function rankCommands(commands: readonly Shortcut[], rows: readonly ReactElement[], text: string) {
  const typed = text.trim(), all = commands.map((command, i) => ({ command, row: rows[i] }));
  if (!typed) return { strong: [], loose: all, off: [] };
  const found = all
    .map(({ command, row }) => ({ command, row, strong: startsWords(command.label, typed), score: defaultFilter!(`${command.label} ${formatKey(command.key)}`.trim(), typed) }))
    .filter((found) => found.strong || found.score > 0)
    .sort((a, b) => Number(b.strong) - Number(a.strong) || b.score - a.score || a.command.label.length - b.command.label.length);
  return {
    strong: found.filter(({ row, strong }) => strong && !row.props.disabled),
    loose: found.filter(({ row, strong }) => !strong && !row.props.disabled),
    off: found.filter(({ row }) => row.props.disabled),
  };
}

/**
 * What Commands lists for the typed text, in this order: names equal to it,
 * commands with a word that starts with it, names that contain it, looser
 * command matches. Names are this scene's objects, then scenes (#149, #362);
 * none is listed or loaded until one is typed. `rows` holds each command's
 * row, made by the palette: whether it can run is settled there, because a
 * page may turn commands off while a dialog, this one too, is open.
 */
export function CommandResults({ commands, rows, onClose }: { commands: readonly Shortcut[]; rows: readonly ReactElement[]; onClose: () => void }) {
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

  const { strong, loose, off } = rankCommands(commands, rows, text);
  const names = sources.map(({ id, heading, items }) => {
    const all = items();
    const { shown, more } = findNamed(all, text);
    return {
      id, heading, empty: !all.length,
      // The rest are counted in words, not listed.
      counted: more ? `${heading} · ${shown.length} of ${shown.length + more}, type more of the name` : heading,
      equal: shown.filter((item) => sameName(item, text)),
      others: shown.filter((item) => !sameName(item, text)),
    };
  });
  const value = (source: string, item: NamedItem) => `${source} ${item.id}`;
  const first = [
    ...names.flatMap((s) => s.equal.map((item) => value(s.id, item))),
    ...strong.map(({ command }) => command.id),
    ...names.flatMap((s) => s.others.map((item) => value(s.id, item))),
    ...loose.map(({ command }) => command.id),
  ][0];
  const list = useFirstRow(text, first);
  // Close first, so a choice that moves focus is not undone by the dialog.
  const group = (source: string, heading: string, items: readonly NamedItem[]) => items.length > 0 && (
    <CommandGroup key={source} heading={heading}>
      {items.map((item) => (
        <CommandItem key={item.id} value={value(source, item)} onSelect={() => { onClose(); item.run(); }}>
          <span className="min-w-0 truncate">{item.name}</span>
          {item.detail && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{item.detail}</span>}
        </CommandItem>
      ))}
    </CommandGroup>
  );
  return (
    <div ref={list}>
      {names.map((s) => group(s.id, s.others.length ? `${s.heading} · exact name` : s.counted, s.equal))}
      {strong.map(({ row }) => row)}
      {names.map((s) => group(s.id, s.counted, s.others))}
      {loose.map(({ row }) => row)}
      {off.map(({ row }) => row)}
      {text.trim() && names.map((s) => loads[s.id] === "failed" && s.empty && (
        <p key={s.id} role="status" className="px-2 py-1.5 text-xs text-muted-foreground">{s.heading} could not be loaded to search. Open Commands again to retry.</p>
      ))}
    </div>
  );
}
