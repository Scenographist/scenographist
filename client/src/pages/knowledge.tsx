import { useEffect } from "react";
import { Redirect, useLocation } from "wouter";
import { creativeWorkflows } from "@shared/creative-workflows";
import { HELP_SECTIONS, HELP_URL, publicHref, publicTitle, type HelpArticle, type HelpSection } from "@shared/help-article";
import { ArticleBody, ArticleNote } from "@/components/help/article";
import { NoIndex } from "@/components/no-index";
import { publicArticles } from "@/lib/help-articles";

/** The <title> in client/index.html. */
const APP_TITLE = "Scenographist - AI-Powered Scenography Platform";
const linkClass = "inline-flex min-h-11 items-center underline underline-offset-4";
const SECTIONS: Record<HelpSection, { name: string; about?: string }> = {
  examples: { name: "Learn from an example" },
  exhibition: { name: "Revise an exhibition", about: "A three-room example for making a reveal legible to a visitor, a crew and a reviewer. Start with the visitor’s point of view, then test the same change in a drawing and in a second medium." },
  limits: { name: "Limits" },
};
const articlesIn = (section: HelpSection) => publicArticles.filter((article) => article.section === section);

/**
 * Public Help at /knowledge: every published article, without an account. It
 * asks for nothing about the person. Links here are plain ones, so each page
 * opens at its top with the title the build gave it (scripts/deployment/help-pages.ts).
 */
export default function KnowledgePage({ article: wanted }: { article?: string }) {
  const [location] = useLocation();
  const article = publicArticles.find((entry) => entry.id === wanted);
  // For a step from or to the rest of the app, which does not load the page again.
  // The title found on arrival can already be the article's, so it is not the one to put back.
  useEffect(() => {
    document.title = publicTitle(article);
    return () => { document.title = APP_TITLE; };
  }, [article]);

  // One address for each page: /help/<name> signed out, or a section that changed, arrives here.
  if (HELP_SECTIONS.some((section) => section === wanted)) return <Redirect to={HELP_URL} replace />;
  if (article && location !== publicHref(article)) return <Redirect to={publicHref(article)} replace />;
  return <main className="mx-auto min-h-screen max-w-3xl space-y-6 px-5 py-8 text-sm sm:py-14">
    <div className="flex flex-wrap gap-x-6">
      <a href="/" className={linkClass}>Scenographist</a>
      {wanted && <a href={HELP_URL} className={linkClass}>All help</a>}
    </div>
    {article ? <Article article={article} /> : wanted ? <>
      <NoIndex />
      <h1 className="font-serif text-4xl">Help article not found</h1>
      <p>It may have been renamed. Look for it in All help.</p>
    </> : <Home />}
  </main>;
}

function Home() {
  return <>
    <header className="space-y-3">
      <h1 className="font-serif text-4xl">Help</h1>
      <p className="max-w-prose text-muted-foreground">How to build, change and share a scene. You can read every page without an account.</p>
    </header>
    {HELP_SECTIONS.filter((section) => articlesIn(section).length).map((section) => <nav key={section} aria-label={SECTIONS[section].name} className="space-y-3">
      <h2 className="font-serif text-2xl">{SECTIONS[section].name}</h2>
      {SECTIONS[section].about && <p className="max-w-prose text-muted-foreground">{SECTIONS[section].about}</p>}
      <ul className="divide-y rounded-md border bg-card">
        {articlesIn(section).map((article) => <li key={article.id} className="px-4 py-3">
          <a href={publicHref(article)} className={linkClass}>{article.title}</a>
          <p className="text-muted-foreground">{article.useCase}</p>
        </li>)}
      </ul>
    </nav>)}
    <p><a href="/support.html" className={linkClass}>Contact support</a></p>
  </>;
}

function Article({ article }: { article: HelpArticle }) {
  const section = articlesIn(article.section);
  const workflow = creativeWorkflows.find((card) => card.id === article.workflow);
  return <>
    {section.length > 1 && <nav aria-label={SECTIONS[article.section].name} className="flex flex-wrap gap-x-4 border-y py-2">
      {section.map((link) => <a key={link.id} href={publicHref(link)} aria-current={link.id === article.id ? "page" : undefined} className={linkClass}>{link.title}</a>)}
    </nav>}
    <article className="max-w-prose space-y-4 leading-relaxed">
      <h1 className="font-serif text-4xl">{article.title}</h1>
      <ArticleBody article={article} />
      {workflow && <p className="text-muted-foreground">Workflow {workflow.id} · {workflow.name} · v{workflow.version}</p>}
      <ArticleNote article={article} />
    </article>
  </>;
}
