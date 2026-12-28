import type { ReactNode } from "react";
import { Link } from "wouter";
import type { HelpArticle, HelpBlock } from "@shared/help-article";

/** **bold** for a name on screen, `code` for text to type, and [links](/help). */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/).map((part, i) => {
    if (part.startsWith("**")) return <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`")) return <code key={i} className="break-words rounded-sm bg-muted px-1 font-mono">{part.slice(1, -1)}</code>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    return link ? <Link key={i} href={link[2]} className="underline underline-offset-4">{link[1]}</Link> : part;
  });
}

function Block({ block }: { block: HelpBlock }) {
  if (block.type !== "list")
    return block.type === "heading" ? <h2 className="pt-2 font-serif text-xl">{inline(block.text)}</h2> : <p>{inline(block.text)}</p>;
  const List = block.ordered ? "ol" : "ul";
  return <List className={`space-y-2 pl-5 ${block.ordered ? "list-decimal" : "list-disc"}`}>
    {block.items.map((item) => <li key={item}>{inline(item)}</li>)}
  </List>;
}

/** The text of an article; the page around it gives the title. */
export function ArticleBody({ article }: { article: HelpArticle }) {
  return <>{article.blocks.map((block, i) => <Block key={i} block={block} />)}</>;
}

/** Who the article is for, and how old it is. */
export function ArticleNote({ article }: { article: HelpArticle }) {
  return <p className="text-xs text-muted-foreground">For: {article.audience}. Updated {new Date(article.updated).toLocaleDateString(undefined, { dateStyle: "long", timeZone: "UTC" })}.</p>;
}

/** An article's list items alone, for a page that shows them as a panel. */
export function ArticleItems({ article }: { article: HelpArticle }) {
  return <ul className="divide-y rounded-md border bg-card">
    {article.blocks.flatMap((block) => block.type === "list" ? block.items : [])
      .map((item) => <li key={item} className="px-4 py-3">{inline(item)}</li>)}
  </ul>;
}
