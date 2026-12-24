import { Link } from "wouter";
import { WORKSPACE_HELP_VERSION, WorkspaceHelpContent } from "@/components/workspace-help";
import { guideChapters } from "@/pages/guides";

/** Signed-in Help (#550): the workspace tools and every public guide chapter. */
export default function HelpPage() {
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-6 px-4 py-6 md:py-8">
        <header className="space-y-1">
          <h1 className="font-serif text-3xl">Help</h1>
          <p className="text-sm text-muted-foreground">From a brief to a first editable scene · {WORKSPACE_HELP_VERSION}</p>
        </header>
        <nav aria-label="Guides" className="space-y-1 text-sm">
          <h2 className="font-serif text-xl">Guides</h2>
          <ul>
            {guideChapters.map((chapter) => (
              <li key={chapter.id}>
                <Link href={`/guides/${chapter.id}`} className="inline-flex min-h-11 items-center underline underline-offset-4">{chapter.title}</Link>
              </li>
            ))}
          </ul>
        </nav>
        <WorkspaceHelpContent />
      </div>
    </div>
  );
}
