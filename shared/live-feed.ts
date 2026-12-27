/** What an account's own live channel says (#1144). Ids and states only: a page reads the record itself. */
export const FEED_TOPICS = ["job", "breakdown", "export"] as const;
export type FeedTopic = (typeof FEED_TOPICS)[number];
export interface FeedChange {
  topic: FeedTopic;
  id: string;
  status: string;
  progress?: number;
  sceneId?: string | null;
}
/**
 * hello: connected, where the numbering stands, and how many ms ago the last change was (null: never one). change: one state change; numbers only go up.
 * reset: some changes were missed and are no longer kept, so read everything again.
 */
export type FeedMessage = { type: "hello"; seq: number; ago: number | null } | { type: "reset"; seq: number } | ({ type: "change"; seq: number } & FeedChange);
