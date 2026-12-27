import { Link } from "wouter";
import { creativeWorkflows } from "@shared/creative-workflows";
import { ArticleBody } from "@/components/help/article";
import { articlesIn } from "@/lib/help-articles";

/** The public chapters. Their text is in content/help, shared with /help. */
const guideChapters = articlesIn("exhibition");

export default function Guides({ chapter }: { chapter?: string }) {
  const topic = guideChapters.find(chapterEntry => chapterEntry.id === chapter);
  const workflow = topic && creativeWorkflows.find(card => card.id === topic.workflow);
  return <main className="mx-auto min-h-screen max-w-3xl space-y-6 px-5 py-8 text-sm sm:py-14">
    <header className="space-y-3">
      <Link href="/" className="inline-flex min-h-11 items-center underline underline-offset-4">Scenographist</Link>
      <h1 className="font-serif text-4xl">Revise an exhibition</h1>
      <p className="max-w-prose text-muted-foreground">A three-room example for making a reveal legible to a visitor, a crew and a reviewer.</p>
    </header>
    <nav aria-label="Guide chapters" className="flex flex-wrap gap-x-4 border-y py-2">
      <Link href="/guides" aria-current={!chapter ? "page" : undefined} className="inline-flex min-h-11 items-center underline underline-offset-4">Overview</Link>
      {guideChapters.map(link => <Link key={link.id} href={`/guides/${link.id}`} aria-current={topic?.id === link.id ? "page" : undefined}
        className="inline-flex min-h-11 items-center underline underline-offset-4">{link.title}</Link>)}
    </nav>
    {topic ? <article className="max-w-prose space-y-4">
      <h2 className="font-serif text-3xl">{topic.title}</h2>
      <ArticleBody article={topic} />
      {workflow && <p className="text-muted-foreground">Workflow {workflow.id} · {workflow.name} · v{workflow.version}</p>}
    </article> : chapter ? <p>Guide chapter not found. Use the chapter links above.</p> :
      <p className="max-w-prose">Start with the visitor’s point of view, then test the same change in a drawing and in a second medium.</p>}
  </main>;
}
