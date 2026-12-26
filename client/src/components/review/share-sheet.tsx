import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { useShortcut } from "@/lib/shortcuts";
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
import { ReviewSummary } from "./review-summary";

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
  const takeList = [...(takes.data?.takes ?? [])].sort((a, b) => b.number - a.number);
  const [takeId, setTakeId] = useState<string | undefined>();
  useEffect(() => setTakeId(undefined), [target]);
  const currentTake = takeList.find((t) => t.current) ?? takeList[0];
  const shared = takeList.find((t) => t.id === takeId) ?? currentTake;
  const pickedTake = shared?.id, newestTake = takeList[0];
  const commentTake = useQuery<Take>({
    queryKey: [`/api/takes/${encodeURIComponent(pickedTake ?? "")}`],
    enabled: open && !!commentObjectId && !!pickedTake,
  });
  // Which take is current is known only once this opening has read the list.
  const currentUnknown = !takeId && takes.isFetching;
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
    if (!target || pending.current || commentBlocked || currentUnknown) return;
    pending.current = true;
    const requestScope = scope.current;
    setState("working");
    setError("");
    setCreateFailed(false);
    try {
      const res = await apiRequest("POST", `/api/scenes/${target}/review-links`, {
        access: commentObjectId ? "comment" : access,
        ...(pickedTake ? { takeId: pickedTake } : {}),
        ...(EXPIRY[expiry] ? { expiresInHours: EXPIRY[expiry] } : {}),
        ...(password ? { password } : {}),
      });
      const body = (await res.json()) as { path: string };
      void client.invalidateQueries({ queryKey: [`/api/scenes/${target}/review-links`] });
      if (scope.current !== requestScope) return;
      const url = `${location.origin}${body.path}${commentObjectId ? `?object=${encodeURIComponent(commentObjectId)}` : ""}`;
      setCreated(url);
      setPassword("");
      await copy(url, requestScope);
    } catch (e) {
      if (scope.current !== requestScope) return;
      setState("failed");
      setCreateFailed(true);
      setError(e instanceof Error ? serverReason(e.message) : "Could not create the link");
    } finally {
      if (scope.current === requestScope) {
        pending.current = false;
        setState((state) => state === "working" ? "idle" : state);
      }
    }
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
              <Select value={pickedTake} onValueChange={setTakeId} disabled={state === "working"}>
                <SelectTrigger id="share-take" data-testid="share-take">
                  <SelectValue placeholder={takes.isLoading ? "Loading takes…" : "Current take"} />
                </SelectTrigger>
                <SelectContent>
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
              {shared && newestTake && shared.id !== newestTake.id && (
                <p className="text-xs text-muted-foreground" data-testid="share-older">
                  This link shows {shared.name}{shared.current ? ", the current take" : ""}. {newestTake.name} is newer.
                </p>
              )}
              {takes.data && takeList.length === 0 && (
                <p className="text-xs text-muted-foreground">{commentObjectId ? "No takes yet. Close this sheet and save a take with T before commenting." : "No takes yet. Creating a link saves one from the scene as it is now."}</p>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="share-access">Access</Label>
              <Select value={commentObjectId ? "comment" : access} onValueChange={(v) => setAccess(v as "view" | "comment")} disabled={state === "working" || !!commentObjectId}>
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
              <Select value={expiry} onValueChange={(v) => setExpiry(v as keyof typeof EXPIRY)} disabled={state === "working"}>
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
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 4 characters"
            />
          </div>
          <Button
            className="w-full aria-disabled:opacity-50"
            // Busy stays focusable: disabling the focused button would drop
            // focus out of the sheet. The pending guard ignores a second press.
            aria-disabled={state === "working" || undefined}
            disabled={!target || takes.isLoading || currentUnknown || !!takes.error || commentBlocked || (password.length > 0 && password.length < 4)}
            onClick={create}
            data-testid="share-create"
          >
            {state === "working" ? "Creating link…" : createFailed ? "Retry" : "Create link"}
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
            <ReviewSummary sceneId={sceneId} focus={focusReview} />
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
