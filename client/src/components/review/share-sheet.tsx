import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiResponseError, apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { useShortcut } from "@/lib/shortcuts";
import { TakeMaybeSavedError, saveWorkingTake, useWorkingTake } from "@/components/takes/working-take";
import { AfterClose } from "@/components/ui/after-close";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusDot } from "@/components/ui/status-dot";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { Scene } from "@shared/scene";
import type { Take } from "@shared/takes";
import type { ReviewCueAnchor } from "@shared/playback/review-pin";
import { ReviewSummary } from "./review-summary";
import { showsStopNotes } from "./visit";
import { newKey } from "./submission-key";

export interface ReviewLinkSummary {
  id: string;
  sceneId: string;
  takeId: string;
  takeName: string;
  access: "view" | "comment";
  expiresAt: string | null;
  passwordProtected: boolean;
  visitCount: number;
  lastOpenedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  state: "active" | "expired" | "revoked";
  latestDecision: "approved" | "changes_requested" | null;
  unresolvedComments: number;
}

const EXPIRY = { never: undefined, "24h": 24, "7d": 24 * 7, "30d": 24 * 30 } as const;
/** The Take list's entry for the open scene. */
const NOW = "now";
/**
 * One key per scene until the answer of a new link was shown. Trying again
 * sends it again, also from a reopened sheet, and the server then answers with
 * the link it already made instead of a second one. A refusal in between, such
 * as 429 or 401, does not settle that request, so the key stays.
 */
const unanswered = new Map<string, string>();
const keyFor = (sceneId: string) => {
  const key = unanswered.get(sceneId) ?? newKey();
  unanswered.set(sceneId, key);
  return key;
};

/** How the open scene is being saved, as useScene says it. */
interface Saving {
  pending: boolean;
  unsaved: string | null;
  refused: unknown;
  conflict: unknown;
  connection: string;
}
/** Why the open scene cannot be saved as a take now; null when it can. */
function heldReason({ pending, unsaved, refused, conflict, connection }: Saving) {
  if (conflict) return "A change waits for your choice. Close this sheet and choose first.";
  if (refused) return "Your last change was not accepted. Close this sheet to read why, then dismiss that message or make another change.";
  if (connection === "reconnecting") return "The connection to Scenographist is lost. It is possible again once Studio has reconnected.";
  if (unsaved) return "Your last changes are not saved yet.";
  return pending ? "Your last change is still being saved." : null;
}

/** The reason as a whole sentence, so another can follow it. */
const sentence = (error: Error) => serverReason(error.message).replace(/[.\s]*$/, ".");
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

/**
 * Share sheet (#19): create a link to one take with view or comment access, an
 * expiry and an optional password, and list existing links with visit counts,
 * last opened and revoke. Opened from the project page and from Studio.
 */
export function ShareSheet({
  open,
  onOpenChange,
  projectId,
  sceneId,
  showReview = false,
  focusReview = false,
  commentObjectId,
  commentDraft = "",
  onOpenPlayback,
  live,
  saving,
  startOn,
  onExport,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId?: string;
  sceneId?: string;
  /** Show the owner's decisions and open pins for sceneId (#163). */
  showReview?: boolean;
  /** Move focus to that section on open: the dashboard's "Open review". */
  focusReview?: boolean;
  /** Field mode explicitly creates a comment link to this object in a saved take. */
  commentObjectId?: string;
  /** The Field draft for that object. Its review fills it in from this browser; the link never has it. */
  commentDraft?: string;
  /** Opens a playback comment at its time (#1091). */
  onOpenPlayback?: (at: ReviewCueAnchor) => void;
  /** The scene open in Studio. It can be shared as it is now; the project page has none. */
  live?: Scene;
  saving?: Saving;
  /** What this opening starts on: a take, or null for the scene as it is now. Otherwise the current take. */
  startOn?: string | null;
  /** Opens the Export sheet on the chosen take, or the live scene (null), once this one has closed and returned focus. */
  onExport?: (takeId: string | null) => void;
}) {
  const client = useQueryClient();
  const scenes = useQuery<Scene[]>({
    queryKey: [`/api/projects/${projectId}/scenes`],
    enabled: open && !!projectId && !sceneId,
  });
  const [chosen, setChosen] = useState<string | undefined>(sceneId);
  useEffect(() => setChosen(sceneId ?? scenes.data?.[0]?.id), [sceneId, scenes.data]);
  const target = sceneId ?? chosen;
  // Takes (#10) of the chosen scene, newest first; a link pins one of them. It
  // starts on the current take, the one the scene is on: after an older take is
  // restored, the newest is no longer what the owner is working from.
  const takes = useQuery<{ takes: Take[] }>({
    queryKey: [`/api/scenes/${target}/takes`],
    enabled: open && !!target,
    // Takes and Export read this list too; a kept copy can miss the newest take.
    staleTime: 0,
  });
  // The take this sheet saved; the list may not have it yet.
  const [saved, setSaved] = useState<Take | null>(null);
  const listed = takes.data?.takes ?? [];
  const unlisted = saved && saved.sceneId === target && !listed.some((t) => t.id === saved.id) ? [saved] : [];
  const takeList = [...listed, ...unlisted].sort((a, b) => b.number - a.number);
  // null is the scene as it is now; undefined is the current take.
  const [picked, setPicked] = useState(startOn);
  useEffect(() => { if (open) setPicked(startOn); }, [open, target, startOn]);
  // A comment is pinned to an object in a saved take, so that mode offers takes only.
  const scene = commentObjectId ? undefined : live;
  const working = useWorkingTake(scene, listed, open && !!scene);
  // Until it is known to match the current take, the scene is not swapped for that take.
  const now = !!scene && (takes.data && !takeList.length ? true : picked === null && working.state !== "same");
  const currentTake = (scene && working.current) ?? takeList.find((t) => t.current) ?? takeList[0];
  const found = picked ? takeList.find((t) => t.id === picked) : undefined;
  const shared = now || (picked && !found && takes.isFetching) ? undefined : found ?? currentTake;
  const pickedTake = shared?.id, newestTake = takeList[0];
  const compared = useWorkingTake(scene, listed, open && !!scene && !!pickedTake, pickedTake);
  const held = scene && saving ? heldReason(saving) : null;
  const offerNow = now || (!!scene && working.state === "changed" && compared.state !== "same" && compared.state !== "comparing");
  // Newer than the chosen take: edits since the current one, or the current one itself.
  const leftOut = !!shared && compared.state === "changed" && (working.state === "changed" || shared.number < (working.current?.number ?? 0));
  const commentTake = useQuery<Take>({
    queryKey: [`/api/takes/${encodeURIComponent(pickedTake ?? "")}`],
    enabled: open && !!pickedTake,
  });
  const sharedSnapshot = now ? scene : commentTake.data?.snapshot;
  const stopNotes = useMemo(() => !!sharedSnapshot && showsStopNotes(sharedSnapshot), [sharedSnapshot]);
  // Which take is current is known only once this opening has read the list.
  const currentUnknown = !found && !now && takes.isFetching;
  const commentTarget = commentTake.data?.snapshot?.objects.find(o => o.id === commentObjectId && o.visible);
  const commentBlocked = !!commentObjectId && (!commentTarget || commentTake.isFetching || !!commentTake.error);
  const links = useQuery<ReviewLinkSummary[]>({
    queryKey: [`/api/scenes/${target}/review-links`],
    enabled: open && !!target,
  });
  const [access, setAccess] = useState<"view" | "comment">("comment");
  const [expiry, setExpiry] = useState<keyof typeof EXPIRY>("7d");
  const [password, setPassword] = useState("");
  // null: not tried yet; "copied" after writeText resolves; "denied" when the
  // browser refused or has no clipboard API.
  const [clip, setClip] = useState<null | "copied" | "denied">(null);
  const copied = clip === "copied";
  const [created, setCreated] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "working" | "failed">("idle");
  const [error, setError] = useState("");
  const [createFailed, setCreateFailed] = useState(false);

  // Requests may finish after closing the sheet or choosing another scene.
  // Keep committed server changes, but never expose their token in a new scope.
  const scope = useRef(0);
  const pending = useRef(false);
  const exporting = useRef<{ takeId: string | null } | null>(null);
  useLayoutEffect(() => {
    pending.current = false;
    setCreated(null);
    setClip(null);
    setPassword("");
    setState("idle");
    setError("");
    setCreateFailed(false);
    return () => { scope.current += 1; };
  }, [open, target, commentObjectId, commentObjectId ? pickedTake : undefined]);

  async function create() {
    if (!target || pending.current || commentBlocked || currentUnknown || (now && held)) return;
    pending.current = true;
    const requestScope = scope.current;
    setState("working");
    setError("");
    setCreateFailed(false);
    let takeId = pickedTake, savedNow = "";
    try {
      if (now) {
        const take = await saveWorkingTake(client, scene!).catch((failure: Error) => {
          const unknown = failure instanceof TakeMaybeSavedError;
          throw new Error(`No link was made. ${sentence(unknown ? failure.cause : failure)}${unknown ? " If the take was saved, trying again uses that one." : ""}`);
        });
        // Closed meanwhile: the take stays, but nobody would see the link.
        if (scope.current !== requestScope) return;
        // From here the sheet is on that take: if the link fails, trying again shares it, not a new one.
        setSaved(take);
        setPicked(take.id);
        takeId = take.id;
        savedNow = `Take ${take.number} is saved. `;
      }
    } catch (e) {
      failCreate((e as Error).message, requestScope);
      return;
    }
    try {
      const send = () => apiRequest("POST", `/api/scenes/${target}/review-links`, {
        access: commentObjectId ? "comment" : access,
        ...(takeId ? { takeId } : {}),
        ...(EXPIRY[expiry] ? { expiresInHours: EXPIRY[expiry] } : {}),
        ...(password ? { password } : {}),
      }, { "Idempotency-Key": keyFor(target) });
      const res = await send().catch((failure) => {
        if (!(failure instanceof ApiResponseError && failure.status === 409)) throw failure;
        // The link whose answer was lost has ended since, so this makes a new one.
        unanswered.delete(target);
        return send();
      });
      const body = (await res.json()) as { path: string };
      void client.invalidateQueries({ queryKey: [`/api/scenes/${target}/review-links`] });
      if (scope.current !== requestScope) return;
      unanswered.delete(target);
      const url = `${location.origin}${body.path}${commentObjectId ? `?object=${encodeURIComponent(commentObjectId)}` : ""}`;
      setCreated(url);
      setPassword("");
      await copy(url, requestScope);
    } catch (e) {
      // No answer, or a server failure: the link may exist all the same, and the list then shows it.
      const lost = !(e instanceof ApiResponseError && e.status < 500);
      if (lost) void client.invalidateQueries({ queryKey: [`/api/scenes/${target}/review-links`] });
      failCreate(`${savedNow}${sentence(e as Error)}${lost ? " If the link was made, trying again gives you that one." : ""}`, requestScope);
    } finally {
      if (scope.current === requestScope) {
        pending.current = false;
        setState((state) => state === "working" ? "idle" : state);
      }
    }
  }
  function failCreate(reason: string, requestScope: number) {
    if (scope.current !== requestScope) return;
    pending.current = false;
    setState("failed");
    setCreateFailed(true);
    setError(reason);
  }
  /** Another choice is another link: "Retry" and what was said about the failed one no longer fit. */
  function choiceChanged() {
    if (!createFailed) return;
    setState("idle");
    setError("");
    setCreateFailed(false);
  }
  async function copy(url: string, requestScope = scope.current) {
    setClip(null);
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (scope.current === requestScope) setClip(ok ? "copied" : "denied");
  }
  async function revoke(id: string) {
    if (pending.current) return;
    pending.current = true;
    const requestScope = scope.current;
    setState("working");
    setError("");
    setCreateFailed(false);
    try {
      await apiRequest("DELETE", `/api/review-links/${id}`);
      await client.invalidateQueries({ queryKey: [`/api/scenes/${target}/review-links`] });
    } catch (e) {
      if (scope.current !== requestScope) return;
      setState("failed");
      setError(e instanceof Error ? serverReason(e.message) : "Could not revoke link");
    } finally {
      if (scope.current === requestScope) {
        pending.current = false;
        setState((state) => state === "working" ? "idle" : state);
      }
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md overflow-y-auto" data-testid="share-sheet">
        <AfterClose run={() => {
          const next = exporting.current;
          exporting.current = null;
          if (next) onExport?.(next.takeId);
        }} />
        <SheetHeader>
          <SheetTitle>Share for review</SheetTitle>
          <SheetDescription>
            A link to one take that opens without an account. Reviewers see that take; later edits and takes do not
            change what the link shows.
          </SheetDescription>
        </SheetHeader>
        {commentObjectId && <section aria-label="Comment target" className="mt-3 space-y-2 rounded border p-3 text-xs">
          <p>Comments belong to a saved take. Create a comment link, then open review to {commentDraft.trim() ? "post your note" : "pin your comment"}.</p>
          {commentDraft.trim() && <><blockquote className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words border-l-2 pl-2" tabIndex={0} aria-label="Your draft note">{commentDraft.trim()}</blockquote>
            <p className="text-muted-foreground">Filled in when you open the review in this browser. The link does not contain it.</p></>}
          {commentTake.error ? <p role="alert">Could not verify this take. <Button variant="outline" onClick={() => void commentTake.refetch()}>Retry take</Button></p>
            : commentTarget ? <p>Take {commentTake.data!.number} · revision {commentTake.data!.sceneRevision} · {commentTarget.name} <ProvenanceTag value={commentTarget.provenance} /></p>
              : pickedTake && commentTake.isFetching ? <p role="status">Checking the saved take…</p>
                : <p role="status">This object is not available in the selected take. Choose another take, or close this sheet and save a new take with T.</p>}
        </section>}
        <div className="space-y-4 py-4">
          {!sceneId && (
            <div className="space-y-1">
              <Label htmlFor="share-scene">Scene</Label>
              {scenes.data && scenes.data.length === 0 ? (
                <p className="text-sm text-muted-foreground">This project has no scenes yet. Create one in Studio first.</p>
              ) : (
                <Select value={target} onValueChange={setChosen}>
                  <SelectTrigger id="share-scene" data-testid="share-scene">
                    <SelectValue placeholder="Choose a scene" />
                  </SelectTrigger>
                  <SelectContent>
                    {scenes.data?.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          )}
          {target && (
            <div className="space-y-1">
              <Label htmlFor="share-take">Take</Label>
              <Select value={now ? NOW : pickedTake ?? ""} onValueChange={(v) => { setPicked(v === NOW ? null : v); choiceChanged(); }} disabled={state === "working"}>
                <SelectTrigger id="share-take" data-testid="share-take" aria-describedby="share-take-notes">
                  <SelectValue placeholder={takes.isLoading ? "Loading takes…" : "Current take"} />
                </SelectTrigger>
                <SelectContent>
                  {offerNow && (
                    <SelectItem value={NOW} disabled={!!held && !now}>
                      The scene as it is now · saves Take {working.next}
                    </SelectItem>
                  )}
                  {takeList.map((t, i) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name} · {new Date(t.createdAt).toLocaleDateString()}
                      {t.current && " · current"}
                      {t.approved && " · approved"}
                      {i === 0 && " · latest"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {/* Read out when the choice, or how the scene is being saved, changes. */}
              <div id="share-take-notes" aria-live="polite" className="space-y-1 text-xs text-muted-foreground">
                {shared && newestTake && shared.id !== newestTake.id && (
                  <p data-testid="share-older">
                    This link shows {shared.name}{shared.current ? ", the current take" : ""}. {newestTake.name} is newer.
                  </p>
                )}
                {now && <p data-testid="share-now-note">People with the link see the scene as it is now, kept as Take {working.next}. Later edits are not in it.</p>}
                {leftOut && <p data-testid="share-left-out" className="text-foreground">Your newer changes are not in this link.</p>}
                {scene && shared && compared.state === "unknown" && <p>Could not check whether you have newer changes than this link.</p>}
                {offerNow && held && <p id="share-held" data-testid="share-held">The scene as it is now cannot be shared yet. {held}</p>}
              </div>
              {takes.data && takeList.length === 0 && (
                <p className="text-xs text-muted-foreground">{commentObjectId ? "No takes yet. Close this sheet and save a take with T before commenting." : "No takes yet. Creating a link saves one from the scene as it is now."}</p>
              )}
              {(stopNotes || (pickedTake && (commentTake.isPending || commentTake.error) && !commentObjectId)) && <p className="text-xs text-muted-foreground" data-testid="share-stop-notes">{commentTake.error ? "Could not check this take for stop notes. Clients will see any it has." : stopNotes ? "Clients will see the notes written for the stops in this take." : "Checking this take for stop notes. Clients will see any it has."}</p>}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="share-access">Access</Label>
              <Select value={commentObjectId ? "comment" : access} onValueChange={(v) => { setAccess(v as "view" | "comment"); choiceChanged(); }} disabled={state === "working" || !!commentObjectId}>
                <SelectTrigger id="share-access" data-testid="share-access">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="view">View</SelectItem>
                  <SelectItem value="comment">Comment and decide</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="share-expiry">Expires</Label>
              <Select value={expiry} onValueChange={(v) => { setExpiry(v as keyof typeof EXPIRY); choiceChanged(); }} disabled={state === "working"}>
                <SelectTrigger id="share-expiry" data-testid="share-expiry">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="24h">In 24 hours</SelectItem>
                  <SelectItem value="7d">In 7 days</SelectItem>
                  <SelectItem value="30d">In 30 days</SelectItem>
                  <SelectItem value="never">Never</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="share-password">Password (optional)</Label>
            <Input
              id="share-password"
              type="password"
              disabled={state === "working"}
              autoComplete="new-password"
              value={password}
              onChange={(e) => { setPassword(e.target.value); choiceChanged(); }}
              placeholder="At least 4 characters"
            />
          </div>
          <Button
            className="h-auto min-h-11 w-full whitespace-normal sm:min-h-10 aria-disabled:opacity-50"
            // Busy stays focusable: disabling the focused button would drop
            // focus out of the sheet. The pending guard ignores a second press.
            // The same goes for a connection that drops while it has focus.
            aria-disabled={state === "working" || (now && !!held) || undefined}
            aria-describedby={now && held ? "share-held" : undefined}
            disabled={!target || takes.isLoading || currentUnknown || !!takes.error || commentBlocked || (password.length > 0 && password.length < 4)}
            onClick={create}
            data-testid="share-create"
          >
            {state === "working"
              ? now ? `Saving Take ${working.next}…` : "Creating link…"
              : createFailed ? "Retry" : now ? `Save Take ${working.next} and create its link` : "Create link"}
          </Button>
          {state === "failed" && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {created && (
            <div className="space-y-1 rounded border p-2">
              <p className="text-xs text-muted-foreground">{copied ? "Copied. This is the only time the link is shown." : "Link created. Copy or select it before closing this sheet."}</p>
              <div className="flex gap-2">
                <Input
                  aria-label="Created review link"
                  readOnly
                  value={created}
                  data-testid="share-url"
                  onFocus={(e) => e.currentTarget.select()}
                  onClick={(e) => e.currentTarget.select()}
                />
                <Button variant="outline" onClick={() => void copy(created)}>
                  Copy
                </Button>
              </div>
              {clip === "denied" && (
                <p role="status" className="text-xs text-amber-700 dark:text-amber-400">
                  The browser blocked clipboard access. Click the link to select it, then copy it with ⌘C or Ctrl+C.
                </p>
              )}
              {commentObjectId && <Button asChild variant="outline" className="min-h-11"><a href={created}>Open saved-take review</a></Button>}
            </div>
          )}
          {onExport && !commentObjectId && (
            <Button variant="ghost" className="min-h-11 px-2 text-primary" disabled={state === "working" || currentUnknown} data-testid="share-to-export"
              onClick={() => { exporting.current = { takeId: pickedTake ?? null }; onOpenChange(false); }}>
              Export files instead
            </Button>
          )}
        </div>
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Links</h3>
          {takes.error && <p role="alert">Could not load takes. <Button variant="outline" onClick={() => void takes.refetch()}>Retry takes</Button></p>}
          {links.error && <p role="alert">Could not load review links. <Button variant="outline" onClick={() => void links.refetch()}>Retry links</Button></p>}
          {links.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
          {links.data?.length === 0 && <p className="text-sm text-muted-foreground">No links yet.</p>}
          <ul className="divide-y border rounded">
            {links.data?.map((l) => (
              <li key={l.id} className="p-2 text-sm flex items-start justify-between gap-2" data-testid="share-link-row">
                <div className="space-y-0.5">
                  <p className="font-medium flex items-center gap-2">
                    <StatusDot status={l.state === "active" ? "final" : "blockout"} />
                    {l.takeName} · {l.access}
                    {l.passwordProtected && " · password"}
                  </p>
                  <p className="text-xs text-muted-foreground font-mono">
                    {l.visitCount} visits · last opened {when(l.lastOpenedAt)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {l.state === "active" ? `Expires ${when(l.expiresAt)}` : l.state}
                    {l.latestDecision && ` · ${l.latestDecision === "approved" ? "Approved" : "Changes requested"}`}
                    {l.unresolvedComments > 0 && ` · ${l.unresolvedComments} open comments`}
                  </p>
                </div>
                {l.state === "active" && (
                  <Button size="sm" variant="ghost" disabled={state === "working"} onClick={() => revoke(l.id)}>
                    Revoke
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
        {showReview && sceneId && open && (
          <div className="pt-4">
            <ReviewSummary sceneId={sceneId} focus={focusReview} onOpenPlayback={onOpenPlayback} />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** Registers "Share for review" in the shortcut registry and command palette. */
export function useShareShortcut(open: () => void) {
  useShortcut({ id: "review-share", label: "Share for review", key: "mod+shift+s", run: open });
}
