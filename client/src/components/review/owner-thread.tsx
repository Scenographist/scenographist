import { useId, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest } from "@/lib/queryClient";
import { relativeTime } from "@/lib/relative-time";
import { serverReason } from "@/lib/request-reason";
import type { ReviewStopCarry } from "@shared/review-stops";
import { formatTimecode } from "@shared/playback/authoring";
import type { ReviewCueAnchor } from "@shared/playback/review-pin";
import { stopText } from "./stop-comment";
import { useSubmissionKey } from "./submission-key";

export interface OwnerThreadData {
  id: string;
  /** Null for the owner's own comment on a take, which no link shows. */
  linkId?: string | null;
  pinNumber: number | null;
  authorName: string;
  byOwner?: boolean;
  body: string;
  resolvedAt: string | null;
  createdAt: string;
  outOfDate: boolean;
  takeName: string;
  stop?: ReviewStopCarry | null;
  playback?: ReviewCueAnchor | null;
  replies: { id: string; authorName?: string; byOwner?: boolean; body?: string }[];
}
/** Everything in Studio that counts or lists review comments. */
export const refreshReview = (client: QueryClient, sceneId: string) =>
  Promise.all(["review", "takes"].map((part) => client.invalidateQueries({ queryKey: [`/api/scenes/${sceneId}/${part}`] })));
export const iso = (at: string) => (/^\d{4}-\d{2}-\d{2} \d/.test(at) ? `${at.replace(" ", "T")}Z` : at);
/** The owner's words carry this mark; a name typed on a link never does. */
export const OwnerMark = () => <StatusLabel>Owner</StatusLabel>;

/** One thread in Studio, where the signed-in owner replies, resolves and reopens (#1090). */
export function OwnerThread({ sceneId, thread: t, onOpenPlayback }: { sceneId: string; thread: OwnerThreadData; onOpenPlayback?: (at: ReviewCueAnchor) => void }) {
  const client = useQueryClient();
  const field = useId();
  const [reply, setReply] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const submission = useSubmissionKey();
  const about = t.pinNumber ? `pin ${t.pinNumber}` : t.byOwner ? `your comment “${t.body.slice(0, 40)}”` : `the comment by ${t.authorName}`;

  async function send(action: "replies" | "resolve" | "reopen") {
    if (working) return;
    const text = reply.trim();
    setWorking(true);
    setError("");
    try {
      await apiRequest("POST", `/api/scenes/${sceneId}/review/threads/${t.id}/${action}`, action === "replies" ? { body: text } : {},
        action === "replies" ? { "Idempotency-Key": submission.keyFor(t.id, text) } : {});
      if (action === "replies") { submission.release(); setReply(""); }
      await refreshReview(client, sceneId);
    } catch (e) {
      const what = { replies: "Reply not confirmed. Your text is kept.", resolve: "Not resolved.", reopen: "Not reopened." }[action];
      setError(`${what} ${serverReason(e instanceof Error ? e.message : "")}`);
    } finally {
      setWorking(false);
    }
  }

  return (
    <li className="p-2 text-sm space-y-1" data-testid="review-thread">
      <p className="break-words">
        {t.pinNumber ? `Pin ${t.pinNumber} · ` : ""}
        {t.stop ? `${stopText(t.stop)} · ` : ""}
        <span className="font-medium">{t.byOwner ? "You" : t.authorName}</span>: {t.body}
      </p>
      <p className="text-xs text-muted-foreground font-mono">
        {t.takeName} · {relativeTime(iso(t.createdAt))}
        {t.replies.length ? ` · ${t.replies.length} ${t.replies.length === 1 ? "reply" : "replies"}` : ""}
        {t.outOfDate && " · Out of date"}
        {t.resolvedAt && " · Resolved"}
        {t.linkId === null && " · Only you see this"}
      </p>
      {t.replies.filter((r) => r.body).map((r) => (
        <p key={r.id} className="border-l pl-3 break-words"><span className="text-muted-foreground">{r.byOwner ? "You" : r.authorName}: </span>{r.body}</p>
      ))}
      {t.playback && onOpenPlayback && (
        <Button size="sm" variant="outline" className="min-h-11" onClick={() => onOpenPlayback(t.playback!)}>Open at {formatTimecode(t.playback.tick, t.playback.frameRate)}</Button>
      )}
      {t.resolvedAt ? (
        <Button size="sm" variant="outline" className="min-h-11" aria-label={`Reopen ${about}`} aria-disabled={working || undefined} onClick={() => void send("reopen")}>Reopen</Button>
      ) : (
        <form className="space-y-1" onSubmit={(e) => { e.preventDefault(); if (reply.trim()) void send("replies"); }}>
          <label className="sr-only" htmlFor={field}>Reply to {about}</label>
          <Textarea id={field} rows={2} maxLength={4000} placeholder="Reply" value={reply} readOnly={working}
            onChange={(e) => { setReply(e.target.value); if (!e.target.value.trim()) submission.release(); }} />
          <div className="flex gap-2">
            <Button size="sm" className="min-h-11" type="submit" disabled={!reply.trim()} aria-disabled={working || undefined}>{working ? "Sending…" : "Reply"}</Button>
            <Button size="sm" className="min-h-11" type="button" variant="outline" aria-label={`Resolve ${about}`} aria-disabled={working || undefined} onClick={() => void send("resolve")}>Resolve</Button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </li>
  );
}
