import { HELP_SECTIONS, isPublicArticle, parseHelpArticle, type HelpArticle, type HelpSection } from "@shared/help-article";

/** The articles in content/help, read by /help and by public Help at /knowledge. */
const files = import.meta.glob<string>("../../../content/help/*.md", { query: "?raw", import: "default", eager: true });
export const helpArticles: HelpArticle[] = Object.entries(files)
  .map(([path, source]) => parseHelpArticle(path.split("/").pop()!.replace(/\.md$/, ""), source))
  .sort((a, b) => HELP_SECTIONS.indexOf(a.section) - HELP_SECTIONS.indexOf(b.section) || a.order - b.order);

export const articlesIn = (section: HelpSection) => helpArticles.filter((article) => article.section === section);

/** What anyone can read at /knowledge, without an account. */
export const publicArticles = helpArticles.filter(isPublicArticle);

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
