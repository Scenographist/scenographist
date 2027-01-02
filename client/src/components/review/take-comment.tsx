import { useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { Scene } from "@shared/scene";
import type { Take } from "@shared/takes";
import type { JourneyCue } from "@shared/lens/experience/journey-views";
import type { PlaybackPin } from "@shared/playback/authoring";
import type { ReviewCueAnchor } from "@shared/playback/review-pin";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { RehearsalDock } from "../rehearsal/rehearsal-dock";
import { refreshReview } from "./owner-thread";
import { useSubmissionKey } from "./submission-key";

/** Said wherever the owner writes one: no review link shows it (#1091). */
export const OWNER_ONLY = "Only you see it.";

async function post(client: QueryClient, sceneId: string, takeId: string, body: object, key: string) {
  await apiRequest("POST", `/api/takes/${takeId}/review/comments`, body, { "Idempotency-Key": key });
  void refreshReview(client, sceneId);
}
const reason = (e: unknown) => serverReason(e instanceof Error ? e.message : "");

/**
 * #1091: posts a Field note as the account, on the scene's latest saved take.
 * Throws a sentence to show; a repeat of the same note posts once.
 */
export function useFieldComment(sceneId: string) {
  const client = useQueryClient();
  const submission = useSubmissionKey();
  return async (objectId: string, text: string) => {
    let take: Take | undefined;
    try {
      const saved = (await (await apiRequest("GET", `/api/scenes/${sceneId}/takes`)).json()) as { takes: Take[] };
      take = saved.takes.reduce<Take | undefined>((last, t) => (last && last.number > t.number ? last : t), undefined);
    } catch (e) { throw new Error(reason(e)); }
    if (!take) throw new Error("Save a take first. A comment stays with a saved take.");
    try {
      await post(client, sceneId, take.id, { body: text, objectId, anchor: { x: 0, y: 0, z: 0 } }, submission.keyFor(take.id, objectId, text));
    } catch (e) {
      const said = reason(e);
      throw new Error(said.startsWith("objectId:") ? `This object is not in ${take.name}. Save a take, then post again.` : said);
    }
    submission.release();
    return `Posted on ${take.name}. ${OWNER_ONLY}`;
  };
}

/** #1091: the Rehearsal dock on the live scene or a saved take, where a comment keeps its exact time. */
export function RehearsalReview({ scene, visitCue, openAt }: { scene: Scene; visitCue?: JourneyCue; openAt?: ReviewCueAnchor }) {
  const client = useQueryClient();
  const submission = useSubmissionKey();
  const [picked, setPicked] = useState(openAt?.takeId ?? "");
  const [text, setText] = useState("");
  const takes = useQuery<{ takes: Take[] }>({ queryKey: [`/api/scenes/${scene.id}/takes`] });
  const detail = useQuery<Take>({ queryKey: [`/api/takes/${picked}`], enabled: !!picked, staleTime: Infinity });
  const snapshot = picked ? detail.data?.snapshot : undefined;

  const pin = async (at: PlaybackPin) => {
    const body = text.trim();
    if (!body) throw new Error("Write your comment first.");
    if (!at.cueId) throw new Error("Choose a cue first.");
    const playback = { cueId: at.cueId, tick: at.tick };
    try { await post(client, scene.id, at.takeId, { body, playback }, submission.keyFor(at.takeId, playback, body)); }
    catch (e) { throw new Error(`Comment not confirmed. Your text is kept. ${reason(e)}`); }
    submission.release();
    setText("");
  };

  return (
    <div className="space-y-2 p-2">
      <label className="block text-xs">Rehearse
        <select className="ml-2 h-11 rounded border bg-background px-2" value={picked} onChange={(e) => setPicked(e.target.value)}>
          <option value="">Scene as it is now</option>
          {takes.data?.takes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          {picked && !takes.data?.takes.some((t) => t.id === picked) && <option value={picked}>{detail.data?.name ?? "Saved take"}</option>}
        </select>
      </label>
      {picked && (
        <label className="block text-xs">Comment on this take. {OWNER_ONLY}
          <Textarea rows={2} maxLength={4000} className="mt-1" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
      )}
      {picked && !snapshot ? (
        detail.error ? <p role="alert">Could not open this take. {reason(detail.error)}</p> : <p>Loading take…</p>
      ) : (
        <RehearsalDock key={picked || "live"} scene={scene} take={snapshot ? { id: picked, snapshot } : null} review={{ pin }}
          visitCue={picked ? undefined : visitCue} openAt={openAt?.takeId === picked ? openAt : undefined} />
      )}
    </div>
  );
}
