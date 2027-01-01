import { Link } from "wouter";
import { NotOpened } from "@/components/no-access";
import { Button } from "@/components/ui/button";
import { PROJECTS_HREF } from "@/lib/workspaces";

export default function NotFound() {
  return (
    <NotOpened title="You cannot open this page">
      <p className="max-w-prose text-muted-foreground">There is no page at this address. The link may be wrong or out of date.</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild className="touch:min-h-11"><Link href={PROJECTS_HREF}>All projects</Link></Button>
        <Button variant="outline" className="touch:min-h-11" onClick={() => window.history.back()}>Go back</Button>
      </div>
    </NotOpened>
  );
}
