import { useEffect, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { connectLiveFeed, liveFeed } from "@/lib/live-feed";

/** Once, for the signed-in app. */
export function useLiveFeed(userId: string | undefined) {
  const client = useQueryClient();
  useEffect(() => (userId ? connectLiveFeed(client) : undefined), [client, userId]);
}
/** For a page that polls: it draws again when the connection comes or goes, so `pollEvery` is asked anew. */
export const useLive = () => useSyncExternalStore(liveFeed.subscribe, liveFeed.connected);
