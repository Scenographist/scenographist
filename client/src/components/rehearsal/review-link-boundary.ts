import type { Score } from "@shared/playback/score";
import { pinOperationKey, pinRequest } from "@shared/playback/review-pin";
import type { ReviewBoundary } from "./rehearsal-panel";

/**
 * #386: the rehearsal panel's review boundary over an existing comment link
 * (`/api/review/:token/comments`). One operation key per submission. A lost
 * response is retried once with the same key, so the service replays rather
 * than storing twice.
 */
export function reviewLinkBoundary(opts: { token: string; linkTakeId: string; score: Score; authorName: string; body: () => string; key?: () => string }): ReviewBoundary {
  return {
    async pin(pin) {
      const req = pinRequest(pin, opts.score, opts.linkTakeId, { authorName: opts.authorName, body: opts.body() });
      if (!req.ok) throw new Error(req.error);
      const key = (opts.key ?? pinOperationKey)();
      const send = () => fetch(`/api/review/${encodeURIComponent(opts.token)}/comments`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(req.body),
      });
      let res: Response;
      try { res = await send(); } catch { res = await send(); }
      if (!res.ok) throw new Error(`Review comment not saved (${res.status})`);
    },
  };
}
