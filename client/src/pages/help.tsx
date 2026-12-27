import { useEffect, useId, useRef, useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import type { Scene } from "@shared/scene";
import { useLastWorkspace } from "@/components/app-shell-nav";
import { ArticleBody, ArticleItems } from "@/components/help/article";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FREE_SAMPLE_START, THREE_ROOM_START, WORKSPACE_HELP_VERSION, WORKSPACE_TOOLS, WorkspaceHelpContent } from "@/components/workspace-help";
import { articlesIn, articleText, HELP_SHORTCUTS, helpArticles, searchHelp, type HelpArticle, type HelpEntry } from "@/lib/help-articles";
import { formatKey, useShortcuts } from "@/lib/shortcuts";
import { sceneIdOf } from "@/lib/workspaces";

const linkClass = "inline-flex min-h-11 items-center underline underline-offset-4";
const headingClass = "font-mono text-xs uppercase tracking-wider text-muted-foreground";
const articleHref = (article: HelpArticle) => `/help/${article.id}`;

const ENTRIES: (HelpEntry & { href?: string; open?: () => void; line: string })[] = [
  ...helpArticles.map((article) => ({ title: article.title, text: articleText(article), href: articleHref(article), line: article.useCase })),
  ...[FREE_SAMPLE_START, THREE_ROOM_START].map(({ name, about, open }) => ({ title: name, text: about, open, line: about })),
  { title: "Read the exhibition revision guide", text: "Guides chapters", href: "/guides", line: "The three exhibition chapters, open without an account" },
  ...HELP_SHORTCUTS.map(({ label, key }) => ({ title: label, text: `${formatKey(key)} keyboard shortcut key press`, line: `Press ${formatKey(key)}` })),
  ...WORKSPACE_TOOLS.map(([name, inputs, outputs, availability]) => ({ title: name, text: `${inputs} ${outputs} ${availability}`, line: `${outputs}. ${availability}` })),
];

/** The way back to the scene this account had open last. */
function BackToScene() {
  const last = useLastWorkspace(), id = last ? sceneIdOf(last.href) : undefined;
  // Only the name Studio has already read; Help asks the server for nothing.
  const scene = useQuery<Scene>({ queryKey: ["/api/scenes", id], enabled: false });
  return id ? <Button asChild variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal">
    <Link href={last!.href}>Back to {scene.data?.title ?? "your scene"}</Link>
  </Button> : null;
}

/** Signed-in Help (#550): articles, keys, limits, and every workspace tool. */
export default function HelpPage({ article: wanted }: { article?: string }) {
  // What was typed at each /help step of this visit, so Back finds it again.
  // Only a number goes into the browser history; the words stay in the page.
  const typed = useRef<Record<number, string>>({});
  return (
    <div className="flex-1 overflow-y-auto">
      {/* The key starts another article at its top. */}
      <div key={wanted} className="mx-auto max-w-6xl space-y-7 px-4 py-6 text-sm md:px-8 md:py-9">
        {wanted ? <Article id={wanted} /> : <HelpHome typed={typed.current} />}
      </div>
    </div>
  );
}

function Article({ id }: { id: string }) {
  const article = helpArticles.find((entry) => entry.id === id);
  return <article className="max-w-prose space-y-4 leading-relaxed">
    <Link href="/help" className={linkClass}>All help</Link>
    <h1 className="font-serif text-4xl">{article?.title ?? "Help article not found"}</h1>
    {article ? <>
      <ArticleBody article={article} />
      <p className="text-xs text-muted-foreground">For: {article.audience}. Updated {new Date(article.updated).toLocaleDateString(undefined, { dateStyle: "long", timeZone: "UTC" })}.</p>
    </> : <p>It may have been renamed. Look for it in All help.</p>}
  </article>;
}

/** A page of its own outside the app, so a plain link. */
const support = <p><a href="/support.html" className={linkClass}>Contact support</a></p>;

function HelpHome({ typed }: { typed: Record<number, string> }) {
  const id = useId();
  const [step] = useState<number>(() => window.history.state?.helpStep ?? Date.now());
  const [query, setQuery] = useState(typed[step] ?? "");
  useEffect(() => window.history.replaceState({ ...window.history.state, helpStep: step }, ""), [step]);
  const asked = query.trim();
  const found = asked ? searchHelp(asked, ENTRIES) : [];
  return <>
    <header className="flex flex-wrap items-end justify-between gap-4">
      <h1 className="font-serif text-4xl md:text-5xl">Help and guides</h1>
      <BackToScene />
    </header>
    <div role="search">
      <Input type="search" aria-label="Search help" placeholder="What are you trying to do?" className="h-12 px-4" value={query} onChange={(event) => { typed[step] = event.target.value; setQuery(event.target.value); }} />
      <p role="status" className={asked ? "mt-2 text-muted-foreground" : "sr-only"}>
        {asked && (found.length ? `${found.length} ${found.length === 1 ? "result" : "results"}` : "Nothing found. Try another word, or contact support.")}
      </p>
    </div>
    {asked ? <><ul aria-label="Search results" className="divide-y rounded-md border bg-card empty:hidden">
      {found.map((entry) => <li key={entry.title} className="px-4 py-3">
        {entry.href ? <Link href={entry.href} className={linkClass}>{entry.title}</Link>
          : entry.open ? <button type="button" className={linkClass} onClick={entry.open}>{entry.title}</button> : <p className="font-semibold">{entry.title}</p>}
        <p className="text-muted-foreground">{entry.line}</p>
      </li>)}
    </ul>{support}</> : <>
      <section aria-labelledby={`${id}-examples`} className="space-y-3">
        <h2 id={`${id}-examples`} className={headingClass}>Learn from an example</h2>
        <ul className="grid gap-4 md:grid-cols-3">
          {articlesIn("examples").map((article) => <li key={article.id}>
            <Link href={articleHref(article)} className="block h-full space-y-2 rounded-md border bg-card px-5 py-4 hover:border-primary">
              <span className="block text-base">{article.title}</span>
              <span className="block text-muted-foreground">{article.useCase}</span>
            </Link>
          </li>)}
        </ul>
      </section>
      <nav aria-label="Guides" className="space-y-1">
        <h2 className={headingClass}>Revise an exhibition</h2>
        <ul className="flex flex-wrap gap-x-6">
          {articlesIn("exhibition").map((article) => <li key={article.id}><Link href={articleHref(article)} className={linkClass}>{article.title}</Link></li>)}
        </ul>
      </nav>
      <div className="grid items-start gap-x-8 gap-y-7 lg:grid-cols-2">
        <section aria-labelledby={`${id}-keys`} className="min-w-0 space-y-3">
          <h2 id={`${id}-keys`} className={headingClass}>Keyboard shortcuts</h2>
          <Shortcuts labelledBy={`${id}-keys`} />
          <p className="text-xs text-muted-foreground">A single key works only while you are not typing. Studio has more: press ? there to see them all.</p>
        </section>
        <section aria-labelledby={`${id}-limits`} className="min-w-0 space-y-3">
          <h2 id={`${id}-limits`} className={headingClass}>What does not work yet</h2>
          {articlesIn("limits").map((article) => <ArticleItems key={article.id} article={article} />)}
          {support}
        </section>
      </div>
      <section aria-labelledby={`${id}-tools`} className="max-w-3xl space-y-6">
        <header>
          <h2 id={`${id}-tools`} className={headingClass}>All tools</h2>
          <p className="text-muted-foreground">From a brief to a first editable scene · {WORKSPACE_HELP_VERSION}</p>
        </header>
        <WorkspaceHelpContent />
      </section>
    </>}
  </>;
}

/** The keys to learn first, then the ones registered on this page. */
function Shortcuts({ labelledBy }: { labelledBy: string }) {
  const here = useShortcuts().filter((command) => command.key && command.enabled?.() !== false);
  return <div className="overflow-hidden rounded-md border bg-card">
    <table aria-labelledby={labelledBy} className="w-full text-left">
      <thead className="text-xs text-muted-foreground"><tr><th scope="col" className="px-4 py-2 font-medium">To do this</th><th scope="col" className="px-4 py-2 font-medium">Press</th></tr></thead>
      <tbody>{[...HELP_SHORTCUTS, ...here].map(({ label, key }) => <tr key={label} className="border-t">
        <th scope="row" className="px-4 py-2 font-normal">{label}</th><td className="px-4 py-2 font-mono">{formatKey(key)}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}
