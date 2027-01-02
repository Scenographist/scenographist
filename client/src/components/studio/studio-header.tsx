/** The simple Studio's one header on a wide screen: where you are, what is saved, and what is not on the
 * scene itself: Undo, the conversation, Precision and Share. */
import type { ReactNode, Ref } from "react";
import { Menu } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function StudioHeader({ title, project, details, caption, path, navSlot, saved, history, open, away, panelId, onPrecision, precisionRef, talk, onShare, onMenu }: {
  title: string;
  project?: { id: string; title: string };
  details: string;
  /** What Plan draws besides the objects. */
  caption?: string;
  /** The guided path's steps are in this row. */
  path: boolean;
  navSlot: (element: HTMLElement | null) => void;
  saved: ReactNode;
  history: ReactNode;
  /** Precision is open. */
  open: boolean;
  /** A walk has the screen: Precision waits. */
  away: boolean;
  panelId: string;
  onPrecision: () => void;
  precisionRef: Ref<HTMLButtonElement>;
  /** The session, once there is one, and its conversation. */
  talk?: { name: string | null; open: boolean; panelId: string; toggle: () => void; button: Ref<HTMLButtonElement> };
  /** Missing while a proposal is walked: what is shared is the saved scene, not what is seen. */
  onShare?: () => void;
  /** Only when the app folded the rail away. */
  onMenu?: () => void;
}) {
  return (
    // Five path steps have no room beside the rest on a small window: only then a second row.
    <header className={cn("flex min-h-12 min-w-0 shrink-0 items-center gap-x-2 border-b px-3 large-text:flex-wrap", path && "max-[1199px]:flex-wrap")}>
      {onMenu && <Button size="sm" type="button" variant="outline" className="min-h-11" onClick={onMenu}><Menu aria-hidden />Menu</Button>}
      {project && <Link href={`/projects/${project.id}`} className="flex min-h-11 min-w-0 max-w-40 shrink items-center text-[11px] text-muted-foreground hover:text-foreground max-[1199px]:hidden">
        <span className="truncate">{project.title}</span><span aria-hidden className="pl-1">/</span>
      </Link>}
      <h1 className="min-w-16 shrink-[2] truncate font-serif text-xl leading-tight" title={title}>{title}</h1>
      {talk?.name && <span data-testid="session-name" className="min-w-10 max-w-56 shrink-[3] max-[1023px]:max-w-20 truncate text-xs text-primary" title={talk.name}><span className="sr-only">Session: </span>{talk.name}</span>}
      <span className={cn("min-w-0 shrink-[4] truncate text-[11px] text-muted-foreground", (path || !caption) && "max-[1199px]:sr-only")}>
        <span className={path ? "sr-only" : undefined}>{details}</span>{caption && <span data-testid="canvas-caption">{path ? "" : " · "}{caption}</span>}
      </span>
      <div ref={navSlot} className={cn(path ? "shrink-0 max-[1199px]:order-last max-[1199px]:basis-full" : "contents")} />
      <span className="flex min-w-0 flex-1 justify-end large-text:min-w-[9rem] overflow-hidden whitespace-nowrap [&>span]:border-0 [&>span]:bg-transparent [&>span>span]:truncate">{saved}</span>
      <span className="shrink-0 [&_button]:min-h-11">{history}</span>
      {talk && <Button ref={talk.button} size="sm" type="button" variant={talk.open ? "secondary" : "outline"} className={cn("min-h-11", talk.open && "text-primary")}
        aria-expanded={talk.open} aria-controls={talk.panelId} disabled={away} onClick={talk.toggle}>Conversation</Button>}
      <Button ref={precisionRef} size="sm" type="button" variant={open ? "secondary" : "outline"} className={cn("min-h-11", open && "text-primary")}
        aria-expanded={open} aria-controls={panelId} aria-keyshortcuts="Shift+K" disabled={away} onClick={onPrecision}>Precision</Button>
      <Button size="sm" type="button" variant="outline" className="min-h-11" disabled={!onShare} onClick={onShare}>Share</Button>
    </header>
  );
}
