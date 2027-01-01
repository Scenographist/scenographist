/**
 * One page for anything that did not open: gone or not this account's, a read
 * that failed, or an address with nothing behind it.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { PROJECTS_HREF } from "@/lib/workspaces";

/** Only these two answers mean deleted or another account's. No answer at all does not. */
export const noAccess = (error: Error | null) => [403, 404].includes(errorStatus(error) ?? 0);

export function NotOpened({ title, children }: { title: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  // Another kind of failure brings other buttons, so the focused one may be gone.
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus();
  }, [title]);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-6 sm:p-11" role="alert">
      <div className="my-auto space-y-4">
        <h1 ref={heading} tabIndex={-1} className="font-serif text-4xl leading-none sm:text-[2.75rem] focus:outline-none">{title}</h1>
        {children}
      </div>
    </div>
  );
}

export function LoadFailed({ thing, error, onRetry, retrying = false, kept, others }: {
  thing: "scene" | "project";
  /** Null when the request is still waiting for a connection. */
  error: Error | null;
  onRetry: () => void;
  retrying?: boolean;
  /** What is still held of the person's work, when it cannot be opened. */
  kept?: ReactNode;
  /** Ways on, beside Retry, when the read failed. */
  others: ReactNode;
}) {
  const gone = noAccess(error);
  const retry = (
    <Button variant={gone ? "outline" : "default"} className="touch:min-h-11" onClick={onRetry} disabled={retrying}>
      {retrying ? "Retrying…" : "Retry"}
    </Button>
  );
  return (
    <NotOpened title={gone ? `You cannot open this ${thing}` : `${thing === "scene" ? "Scene" : "Project"} could not be opened`}>
      {gone ? (
        <>
          <p className="max-w-prose text-muted-foreground">It was deleted, or it belongs to another account.</p>
          {kept}
          <div className="flex flex-wrap items-center gap-3">
            <Button asChild className="touch:min-h-11"><Link href={PROJECTS_HREF}>All projects</Link></Button>
            <Button asChild variant="outline" className="touch:min-h-11"><Link href="/recently-deleted">Recently deleted</Link></Button>
            {retry}
          </div>
        </>
      ) : (
        <>
          <p>{serverReason(error?.message ?? "network error")}</p>
          {errorStatus(error) === 401 && (
            <a href="/login" target="_blank" rel="noopener" className="inline-flex items-center underline touch:min-h-11">Sign in in a new tab</a>
          )}
          {kept || <p className="text-muted-foreground">Nothing was changed. Retrying usually works.</p>}
          <div className="flex flex-wrap items-center gap-3">{retry}{others}</div>
        </>
      )}
    </NotOpened>
  );
}
