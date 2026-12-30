/**
 * How an article file in content/help is read, and its public address. The app
 * (client/src/lib/help-articles.ts) and the build (scripts/deployment/help-pages.ts)
 * share it. A file with a missing or unknown field throws, so a test catches it.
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

/**
 * Capability ids (docs/capabilities.md) that are on in production. The build
 * cannot ask production, so an id is added here once the owner has switched it on.
 */
export const LIVE_CAPABILITIES: readonly string[] = [];
/** An article about a capability that is off is not published. */
export const isPublicArticle = (article: HelpArticle) => !article.capability || LIVE_CAPABILITIES.includes(article.capability);

/** Public Help. The signed-in page is /help. */
export const HELP_URL = "/knowledge";
export const publicHref = (article: HelpArticle) => `${HELP_URL}/${article.section}/${article.id}`;
/** The <title> in client/index.html. */
export const APP_TITLE = "Scenographist - AI-Powered Scenography Platform";
/** The browser title of a public Help page; without an article, of its first page. */
export const publicTitle = (article?: HelpArticle) => article ? `${article.title} - Scenographist Help` : "Scenographist Help";
