/**
 * Help articles: one Markdown file each in content/help, read by /help and
 * /guides. A file with a missing or unknown field throws, so a test catches it.
 */
export const HELP_SECTIONS = ["examples", "exhibition", "limits"] as const;
export type HelpSection = (typeof HELP_SECTIONS)[number];

const REQUIRED = ["title", "section", "order", "audience", "useCase", "version", "updated"] as const;
/** A short video, a capability id (docs/capabilities.md) or a workflow card (shared/creative-workflows.ts). */
const OPTIONAL = ["video", "capability", "workflow"] as const;
type Field = (typeof REQUIRED)[number] | (typeof OPTIONAL)[number];

export type HelpBlock =
  | { type: "heading" | "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[] };

export interface HelpArticle {
  id: string;
  title: string;
  section: HelpSection;
  order: number;
  audience: string;
  /** What a person gets from it, in one line. */
  useCase: string;
  /** The Scenographist version it was checked with. */
  version: string;
  /** The day it was last changed or checked, YYYY-MM-DD. */
  updated: string;
  video?: string;
  capability?: string;
  workflow?: string;
  blocks: HelpBlock[];
}

/** The Markdown the articles use: "## " headings, "- " and "1. " lists, and paragraphs. */
function readBlocks(body: string): HelpBlock[] {
  return body.trim().split(/\n\s*\n/).map((text): HelpBlock => {
    const lines = text.split("\n");
    if (/^## /.test(text) && lines.length === 1) return { type: "heading", text: text.slice(3) };
    for (const mark of [/^- /, /^\d+\. /])
      if (lines.every((line) => mark.test(line)))
        return { type: "list", ordered: mark.source.includes("d"), items: lines.map((line) => line.replace(mark, "")) };
    return { type: "paragraph", text: lines.join(" ") };
  });
}

export function parseHelpArticle(id: string, source: string): HelpArticle {
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(source.replace(/\r\n/g, "\n")) ?? [];
  if (!head || !body.trim()) throw new Error(`${id}: an article needs fields between --- lines, then text`);
  const fields: Partial<Record<Field, string>> = {};
  for (const line of head.split("\n")) {
    const [, name, value] = /^(\w+): *(.*?) *$/.exec(line) ?? [];
    if (![...REQUIRED, ...OPTIONAL].includes(name as Field)) throw new Error(`${id}: unknown field "${line}"`);
    fields[name as Field] = value;
  }
  const missing = REQUIRED.filter((name) => !fields[name]);
  if (missing.length) throw new Error(`${id}: missing ${missing.join(", ")}`);
  const { section, order, version, updated, ...rest } = fields as Record<(typeof REQUIRED)[number], string>;
  if (!HELP_SECTIONS.includes(section as HelpSection)) throw new Error(`${id}: unknown section "${section}"`);
  if (!/^\d+$/.test(order)) throw new Error(`${id}: order is a whole number`);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`${id}: version is like 1.0.0`);
  if (!/^\d{4}-\d\d-\d\d$/.test(updated) || Number.isNaN(Date.parse(updated))) throw new Error(`${id}: updated is a date like 2026-12-27`);
  return { ...rest, id, section: section as HelpSection, order: Number(order), version, updated, blocks: readBlocks(body) };
}

const files = import.meta.glob<string>("../../../content/help/*.md", { query: "?raw", import: "default", eager: true });
export const helpArticles: HelpArticle[] = Object.entries(files)
  .map(([path, source]) => parseHelpArticle(path.split("/").pop()!.replace(/\.md$/, ""), source))
  .sort((a, b) => HELP_SECTIONS.indexOf(a.section) - HELP_SECTIONS.indexOf(b.section) || a.order - b.order);

export const articlesIn = (section: HelpSection) => helpArticles.filter((article) => article.section === section);

/** The article as plain words, for search. */
export const articleText = (article: HelpArticle) =>
  [article.useCase, article.audience, ...article.blocks.map((block) => block.type === "list" ? block.items.join(" ") : block.text)]
    .join(" ").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*`]/g, "");

/**
 * Keys for Help's table. Only the shortcuts of the open page are in the
 * registry (lib/shortcuts), so the ones for other screens are named here; a
 * test checks each id and key against the code that registers it.
 */
export const HELP_SHORTCUTS: { label: string; key: string; id?: string }[] = [
  { label: "Find a command", key: "mod+k" },
  { label: "See every shortcut of the page you are on", key: "?" },
  { label: "Save a typed size", key: "Enter" },
  { label: "Leave a typed size as it was", key: "Esc" },
  { label: "Studio: undo an object edit", key: "mod+z", id: "studio-undo-edit" },
  { label: "Studio: redo an object edit", key: "mod+shift+z", id: "studio-redo-edit" },
  { label: "Studio: switch Guided and Advanced", key: "shift+g", id: "studio-guidance" },
  { label: "Guided: adjust the selected object", key: "shift+i", id: "studio-guided-adjust" },
  { label: "Guided: place the selected object, then click the plan", key: "p", id: "studio-guided-place" },
  { label: "Guided: switch Plan and 3D", key: "shift+x", id: "studio-guided-view" },
  { label: "Studio: open Takes", key: "t", id: "takes-panel" },
  { label: "Takes: save a take", key: "shift+t", id: "takes-save" },
  { label: "Studio: share for review", key: "mod+shift+s", id: "review-share" },
  { label: "Studio: export", key: "mod+shift+e", id: "studio-export" },
  { label: "Scenes: new scene", key: "n", id: "dashboard-new-scene" },
];

export interface HelpEntry { title: string; text: string }
const COMMON = new Set("a an and are can do does for from how i in is it my of on or the this to what when where with you".split(" "));
const words = (text: string) => text.toLowerCase().split(/[\s.,:;!?()·"“”'’+/|*-]+/).filter(Boolean);

/**
 * The entries that hold the most of the typed words, a word in the title first.
 * "takes" also finds "take".
 * It runs in the page: what is typed is not sent or stored.
 */
export function searchHelp<T extends HelpEntry>(query: string, entries: readonly T[]): T[] {
  const typed = words(query), telling = typed.filter((word) => !COMMON.has(word));
  const terms = telling.length ? telling : typed;
  const scored = entries.map((entry) => {
    const title = words(entry.title), all = [...title, ...words(entry.text)];
    const held = (list: string[]) => terms.filter((term) => list.some((word) => word.startsWith(term) || (word.length > 3 && term.startsWith(word)))).length;
    return { entry, found: held(all), inTitle: held(title) };
  });
  const most = Math.max(0, ...scored.map((row) => row.found));
  return most ? scored.filter((row) => row.found === most).sort((a, b) => b.inTitle - a.inTitle).map((row) => row.entry) : [];
}
