import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { ChevronUp, CircleAlert, CircleCheck, Clock, WifiOff } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useMedia } from "@/hooks/use-media";
import { sceneOutboxes } from "@/lib/scene-outbox";
import { useShortcut } from "@/lib/shortcuts";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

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

/** A phone either way up: its height belongs to the scene (#543 F9). */
const PHONE = "(max-width: 639px), (max-height: 499px) and (max-width: 1023px)";
const statusButton =
  "underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded-sm min-h-11 md:min-h-0 disabled:opacity-60";

/**
 * Connection and session in words plus a mark (#149). Interrupted, recovered,
 * expired and stale all open in place: the page and the scene stay, and
 * nothing is discarded. A phone has one line for all of it: the state and how
 * many changes are not saved, which opens the full words and the actions.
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
  // The phone line: `lead` before a count of unsaved changes, `calm` without one.
  let lead = "Signed in", calm = text;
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
    lead = { offline: online ? "No reply" : "Offline", signin: "Session expired", account: "Other account", server: "Server error" }[held];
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
    lead = "Offline";
    calm = "Offline · reconnect to save";
  } else if (expired) {
    mark = <CircleAlert className="h-3 w-3 shrink-0" aria-hidden />;
    text = "Session expired · this page and your edits stay open; sign in again to save";
    lead = "Session expired";
    calm = "Session expired · sign in";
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
    calm = "Account not refreshed";
    action = (
      <button type="button" className={statusButton} onClick={recheck} disabled={checking} data-testid="button-session-check">
        {checking ? "Checking…" : "Try again"}
      </button>
    );
  }
  const phone = useMedia(PHONE);
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const waiting = (unsaved?.held ? unsaved.count : 0) + (ended?.count ?? 0);
  const alert = !!unsaved?.held || !online || expired || stale || !!ended;
  // An open panel stays through a recovery, so the outcome is read in place
  // and focus is not dropped with the button that was pressed.
  const compact = phone && (alert || open);
  useEffect(() => { if (!phone) setOpen(false); }, [phone]);
  useEffect(() => {
    if (open && document.activeElement === document.body) panel.current?.focus();
  }, [open, text, ended]);
  useShortcut({ id: "workspace-status-details", label: "Workspace status: show what is not saved and how to fix it", key: "",
    // After the palette has closed and given focus back.
    run: useCallback(() => void setTimeout(() => setOpen(true)), []), enabled: useCallback(() => phone && alert, [phone, alert]) });
  const elsewhere = ended && `${ended.count === 1 ? "1 change" : `${ended.count} changes`} to ${ended.title} not saved · ${ended.kind === "conflict" ? "the scene changed meanwhile" : ended.reason}`;
  const elsewhereAction = ended && <>
    <Link href={`/studio/${ended.id}`} className={`${statusButton} inline-flex items-center`} onClick={() => setOpen(false)}>{ended.kind === "conflict" ? "Open the scene to choose" : "Open the scene to see it"}</Link>
    <button type="button" className={statusButton} onClick={ended.dismiss}>{ended.kind === "conflict" ? `Discard ${ended.count === 1 ? "1 change" : `${ended.count} changes`}` : "Dismiss"}</button>
  </>;
  return (
    <footer aria-label="Workspace status" className={compact
      ? "flex border-t bg-card text-xs text-muted-foreground shrink-0"
      : "flex flex-wrap items-center justify-between gap-x-3 border-t bg-card px-4 py-1 text-xs text-muted-foreground shrink-0"}>
      <span className={compact ? "sr-only" : "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5"}>
        {/* Announced politely when it changes, but not a second role=status
            on every page: each page's own status stays the one status there. */}
        <span aria-live="polite" aria-atomic="true" data-testid="connection-status" className="flex min-w-0 items-center gap-1.5">
          {mark}
          {text}
        </span>
        {!compact && action}
        {/* Edits that waited while their scene was closed and then could not be
            saved: said here until the person opens that scene or lets go. */}
        <span aria-live="polite" aria-atomic="true" className="flex min-w-0 items-center gap-1.5 empty:hidden" data-testid="unsaved-elsewhere">
          {ended && <><CircleAlert className="h-3 w-3 shrink-0" aria-hidden />{elsewhere}</>}
        </span>
        {!compact && elsewhereAction}
      </span>
      {compact && (
        <Popover open={open} onOpenChange={setOpen}>
          {/* 44 px tall wherever the scene can spare it. On the shortest
              phones Field mode has no pixel left under its 60% canvas, so the
              line keeps the plain bar's height there, at full width. */}
          <PopoverTrigger data-testid="button-status-details"
            className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 px-4 text-left text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring [@media(max-height:619px)_and_(orientation:portrait)]:min-h-6">
            {ended && !unsaved?.held && online && !expired ? <CircleAlert className="h-3 w-3 shrink-0" aria-hidden /> : mark}
            <span className="min-w-0 flex-1 truncate">{waiting ? `${lead} · ${waiting} not saved` : calm}</span>
            <span className="sr-only">, details</span>
            <ChevronUp className="h-4 w-4 shrink-0" aria-hidden />
          </PopoverTrigger>
          <PopoverContent ref={panel} side="top" align="start" sideOffset={0} collisionPadding={8} aria-label="Workspace status details"
            className="max-h-[var(--radix-popover-content-available-height)] w-[min(24rem,calc(100vw-1rem))] space-y-1 overflow-y-auto p-3 text-xs">
            <p className="flex items-start gap-1.5 [&>svg]:mt-0.5">{mark}<span>{text}</span></p>
            {action && <div className="flex flex-wrap items-center gap-x-4 [&>*]:inline-flex [&>*]:min-h-11 [&>*]:items-center">{action}</div>}
            {ended && <>
              <p className="flex items-start gap-1.5 border-t pt-2"><CircleAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden /><span className="min-w-0 break-words">{elsewhere}</span></p>
              <div className="flex flex-wrap items-center gap-x-4 [&>*]:min-h-11">{elsewhereAction}</div>
            </>}
          </PopoverContent>
        </Popover>
      )}
      {/* One line beside "Signed in" at 320 px wherever fonts render with
          whole-pixel advances: the full label was 1 px too wide there and its
          wrapped second line came out of Field mode's 60% canvas. Phones show
          the short form; the words stay for assistive technology. */}
      <span className={compact ? "sr-only" : "shrink-0 whitespace-nowrap"} data-testid="coordinate-convention">
        <span className="sr-only sm:not-sr-only">Scene coordinates · </span>m · Y up
      </span>
    </footer>
  );
}
