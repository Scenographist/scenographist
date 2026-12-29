import { useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { CURRENT_SAMPLE, FREE_SAMPLES, type FreeSample, type SceneCreation } from "@shared/scene-creation";
import type { Project } from "@shared/schema";
import type { CreationCheck } from "@/lib/free-scene-recovery";

export type CreationStart = "blank" | FreeSample;
export const SAMPLE: FreeSample = CURRENT_SAMPLE;

/** Where the scene goes: only a known destination can be created into (#514). */
export type DestinationState =
  | { state: "loading" }
  | { state: "failed"; retry: () => void; retrying: boolean }
  | { state: "empty" }
  | { state: "chosen"; projects: Project[] };

function useOnline() {
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  return online;
}

const clock = (at: Date) => at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * A refusal on a phone could land outside the scrolled sheet, with focus lost
 * to the dialog with the button that was busy (#543 F10). Its alert speaks
 * once by itself; bring it into view and give lost focus back to the action.
 * While a field in `typing` has the focus, the page moves only to keep that field clear of the alert.
 */
export function useRefusal(error: string, busy: boolean, typing?: RefObject<HTMLElement>) {
  const alert = useRef<HTMLDivElement>(null), action = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!error || busy) return;
    const at = document.activeElement;
    if (!at || at === document.body || at.getAttribute("role") === "dialog") action.current?.focus({ preventScroll: true });
    (typing?.current?.contains(at) ? at : alert.current)?.scrollIntoView?.({ block: "nearest" });
  }, [error, busy]);
  return { alert, action };
}
export const refusalClass = "scroll-mb-28 scroll-mt-4 border border-destructive p-3 whitespace-pre-wrap break-words";

/** The last attempt: `lost` while a scene may exist, `status` when the server turned it away. */
export interface CreationFailure { at: Date; lost: boolean; status?: number }

/**
 * A creation that sent but has no acknowledgement (#353). The choices are
 * kept, and Retry resends the same request id, so it can never make two.
 */
export function InterruptedCreation(props: {
  request: SceneCreation;
  projects: Project[] | undefined;
  failure: CreationFailure | null;
  /** Whether the server has a saved scene for a request found on opening (#543). */
  check?: CreationCheck;
  failures: number;
  busy: boolean;
  error: string;
  onRetry: () => void;
  onStartOver: () => void;
}) {
  const online = useOnline();
  const { request } = props;
  const destination = request.project.kind === "new"
    ? `${request.project.title} · new`
    : props.projects?.find(p => p.id === (request.project as { id: string }).id)?.title ?? "Your existing project";
  const exhausted = props.failures >= 2;
  const refusal = useRefusal(props.error, props.busy);
  return (
    <section className="py-5 space-y-4 text-sm" aria-label="Interrupted creation" data-testid="creation-interrupted">
      <p className="font-mono text-xs text-muted-foreground">Choices kept · nothing else was sent</p>
      <p role="status" className="border p-3">
        <span aria-hidden>▲ </span>
        {props.failure?.lost === false
          ? `Not created · refused ${clock(props.failure.at)}`
          : `Not confirmed · ${props.failure
            ? props.failure.status ? `last attempt refused ${clock(props.failure.at)}` : `connection lost ${clock(props.failure.at)}`
            : props.busy ? "asking Scenographist…"
              : props.check === "sending" ? "still being created, no reply yet"
              : props.check === "checking" ? "checking whether it was saved…"
              : props.check === "none" ? "no saved scene was found" : "whether it was saved could not be checked"}`}
      </p>
      <p>
        {props.failure?.lost === false
          ? "Retry sends the same choices again. No credits are used."
          : "Retry sends the same request once, so it cannot make two. If the reply was lost after saving, retry opens that scene. No credits are used."}
        {props.failure?.status === 401 && <>{" "}<a href="/login" target="_blank" rel="noopener" className="underline inline-flex min-h-11 sm:min-h-0 items-center">Sign in in a new tab</a></>}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border p-3">
        <dt className="text-muted-foreground">Start from</dt>
        <dd>{request.sample ? `Try a sample · ${FREE_SAMPLES[request.sample].label}` : "Start blank"} · Free</dd>
        <dt className="text-muted-foreground">Destination</dt>
        <dd>{destination}</dd>
        <dt className="text-muted-foreground">Scene name</dt>
        <dd>{request.title}</dd>
        {request.brief && <><dt className="text-muted-foreground">Brief</dt><dd>{request.brief.length} characters · kept with the scene</dd></>}
      </dl>
      {props.error && (
        <div ref={refusal.alert} role="alert" className={refusalClass}>
          <span aria-hidden>▲ </span>{props.error}
        </div>
      )}
      {exhausted && (
        <p className="text-muted-foreground">
          {online ? "Still not confirmed. These choices stay here; create again when you are ready." : "You are offline. These choices stay here and Create returns when you are online."}
        </p>
      )}
      <div className="flex flex-col sm:flex-row gap-2">
        <Button ref={refusal.action} className="h-12 sm:h-9" disabled={props.busy || (exhausted && !online)} onClick={props.onRetry}>
          {props.busy ? "Retrying…" : exhausted ? "Create scene" : "Retry once"}
        </Button>
        <Button variant="outline" className="h-11 sm:h-9" disabled={props.busy} onClick={props.onStartOver}>Start a different scene</Button>
      </div>
      <p className="text-muted-foreground">Starting a different scene leaves any scene that was already saved in Projects. It does not delete it.</p>
    </section>
  );
}
