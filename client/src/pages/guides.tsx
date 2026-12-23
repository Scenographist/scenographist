import { Link } from "wouter";
import { creativeWorkflows } from "@shared/creative-workflows";

export const guideChapters = [
  { id: "visitor-reveal", title: "Plan the first reveal", card: "C11",
    body: "Draw Entrance, Gallery and Exit in the same plan. Route the first Gallery visit past the display without pointing the camera at it. On the return, pick a viewpoint that makes the display visible. Keep the visits distinct in the journey rail.",
    check: "Switch between the first and return stop. Check that each stop selects its own visit, even when both are called Gallery." },
  { id: "crew-drawing", title: "Show the crew what changed", card: "C06",
    body: "In the inspector, select the existing opening. Change its width from 2.00 m to 2.20 m and recheck the adjacent clearance. Keep the location and material fixed. Save a new take and use it as the source for a drawing or package.",
    check: "Reopen the prior take and compare its width, viewpoint and saved marks with the new take." },
  { id: "second-medium", title: "Carry the reveal into another medium", card: "C13",
    body: "Use the same return visit for a film shot or stage standby. Choose which duration or trigger the receiving medium can honor. Record anything that needs to be interpreted by the director or operator. Share the approved version rather than the working scene.",
    check: "Give a colleague the frozen take and ask them to locate the return visit and state when the reveal should happen." },
] as const;

export default function Guides({ chapter }: { chapter?: string }) {
  const topic = guideChapters.find(chapterEntry => chapterEntry.id === chapter);
  const workflow = topic && creativeWorkflows.find(card => card.id === topic.card);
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
      <p>{topic.body}</p>
      <p>{topic.check}</p>
      {workflow && <p className="text-muted-foreground">Workflow {workflow.id} · {workflow.name} · v{workflow.version}</p>}
    </article> : chapter ? <p>Guide chapter not found. Use the chapter links above.</p> :
      <p className="max-w-prose">Start with the visitor’s point of view, then test the same change in a drawing and in a second medium.</p>}
  </main>;
}
