import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { CircleAlert, CircleCheck, Clock, WifiOff } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { sceneOutboxes } from "@/lib/scene-outbox";

/** Browser-local clock; since #149 it is shown in More › Account. */
export function AppClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = window.setInterval(() => setNow(new Date()), 1000); return () => window.clearInterval(timer); }, []);
  return <time className="text-xs tabular-nums text-muted-foreground whitespace-nowrap" dateTime={now.toISOString()} aria-label="Local time">{new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" }).format(now)}</time>;
}

/** The browser's connection, as text plus a mark (#149): never colour alone. */
export function useConnection() {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  const [recovered, setRecovered] = useState(false);
  useEffect(() => {
    const up = () => { setOnline(true); setRecovered(true); };
    const down = () => { setOnline(false); setRecovered(false); };
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return { online, recovered };
}

const statusButton =
  "underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded-sm min-h-11 md:min-h-0 disabled:opacity-60";

/**
 * Connection and session in words plus a mark (#149). Interrupted, recovered,
 * expired and stale all open in place: the page and the scene stay, and
 * nothing is discarded.
 */
export function WorkspaceStatus() {
  const { online, recovered } = useConnection();
  const { expired, stale, checking, recheck } = useAuth();
  const boxes = sceneOutboxes(useQueryClient());
  const unsaved = useSyncExternalStore(boxes.subscribe, boxes.heldState);
  const ended = useSyncExternalStore(boxes.subscribe, boxes.unseen);
  // Coming back online is when a session that ended meanwhile shows up.
  useEffect(() => {
    if (recovered) recheck();
  }, [recovered, recheck]);
  let mark = <CircleCheck className="h-3 w-3 shrink-0" aria-hidden />;
  let text = recovered ? "Signed in · back online" : "Signed in";
  let action: ReactNode = null;
  if (unsaved?.held) {
    // Edits the server has not confirmed: still on screen, and said in words.
    const changes = unsaved.count === 1 ? "1 change" : `${unsaved.count} changes`;
    const them = unsaved.count === 1 ? "it" : "them";
    const box = boxes.held();
    const again = () => { recheck(); void box?.retry(); };
    const held = online ? unsaved.held : "offline";
    mark = held === "offline" ? <WifiOff className="h-3 w-3 shrink-0" aria-hidden /> : <CircleAlert className="h-3 w-3 shrink-0" aria-hidden />;
    text = {
      offline: `${online ? "No reply from the server" : "Offline"} · ${changes} not saved yet; kept here and sent when you reconnect`,
      signin: `Session expired · ${changes} not saved yet; sign in again to save ${them}`,
      account: `Signed in to another account · ${changes} not saved; sign back in to the account that made ${them}`,
      server: `Server error · ${changes} not saved yet; trying again`,
    }[held];
    action = (
      <>
        {(held === "signin" || held === "account") && (
          <a href="/login" target="_blank" rel="noopener" className={statusButton} data-testid="link-session-sign-in">
            Sign in in a new tab
          </a>
        )}
        {online && (
          <button type="button" className={statusButton} onClick={again} disabled={checking} data-testid="button-session-check">
            {checking ? "Checking…" : held === "offline" || held === "server" ? "Try now" : "Check again"}
          </button>
        )}
        {(held === "server" || held === "account") && (
          <button type="button" className={statusButton} onClick={() => void box?.discard()}>Discard {changes}</button>
        )}
      </>
    );
  } else if (!online) {
    mark = <WifiOff className="h-3 w-3 shrink-0" aria-hidden />;
    text = "Offline · this page stays open; reconnect to save";
  } else if (expired) {
    mark = <CircleAlert className="h-3 w-3 shrink-0" aria-hidden />;
    text = "Session expired · this page and your edits stay open; sign in again to save";
    action = (
      <>
        <a href="/login" target="_blank" rel="noopener" className={statusButton} data-testid="link-session-sign-in">
          Sign in in a new tab
        </a>
        <button type="button" className={statusButton} onClick={recheck} disabled={checking} data-testid="button-session-check">
          {checking ? "Checking…" : "Check again"}
        </button>
      </>
    );
  } else if (stale) {
    mark = <Clock className="h-3 w-3 shrink-0" aria-hidden />;
    text = "Signed in · could not refresh your account; showing what was loaded";
    action = (
      <button type="button" className={statusButton} onClick={recheck} disabled={checking} data-testid="button-session-check">
        {checking ? "Checking…" : "Try again"}
      </button>
    );
  }
  return (
    <footer aria-label="Workspace status" className="flex flex-wrap items-center justify-between gap-x-3 border-t bg-card px-4 py-1 text-xs text-muted-foreground shrink-0">
      <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
        {/* Announced politely when it changes, but not a second role=status
            on every page: each page's own status stays the one status there. */}
        <span aria-live="polite" aria-atomic="true" data-testid="connection-status" className="flex min-w-0 items-center gap-1.5">
          {mark}
          {text}
        </span>
        {action}
        {/* Edits that waited while their scene was closed and then could not be
            saved: said here until the person opens that scene or lets go. */}
        <span aria-live="polite" aria-atomic="true" className="flex min-w-0 items-center gap-1.5 empty:hidden" data-testid="unsaved-elsewhere">
          {ended && <><CircleAlert className="h-3 w-3 shrink-0" aria-hidden />
            {`${ended.count === 1 ? "1 change" : `${ended.count} changes`} to ${ended.title} not saved · ${ended.kind === "conflict" ? "the scene changed meanwhile" : ended.reason}`}</>}
        </span>
        {ended && <>
          <Link href={`/studio/${ended.id}`} className={`${statusButton} inline-flex items-center`}>{ended.kind === "conflict" ? "Open the scene to choose" : "Open the scene to see it"}</Link>
          <button type="button" className={statusButton} onClick={ended.dismiss}>{ended.kind === "conflict" ? `Discard ${ended.count === 1 ? "1 change" : `${ended.count} changes`}` : "Dismiss"}</button>
        </>}
      </span>
      {/* One line beside "Signed in" at 320 px wherever fonts render with
          whole-pixel advances: the full label was 1 px too wide there and its
          wrapped second line came out of Field mode's 60% canvas. Phones show
          the short form; the words stay for assistive technology. */}
      <span className="shrink-0 whitespace-nowrap" data-testid="coordinate-convention">
        <span className="sr-only sm:not-sr-only">Scene coordinates · </span>m · Y up
      </span>
    </footer>
  );
}
