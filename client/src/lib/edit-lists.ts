import type { QueryClient } from "@tanstack/react-query";

/**
 * Reads every open list of a scene's edits again.
 * A list on its first read is stopped first: invalidating alone joins that read,
 * and what was saved after it was sent would stay out of the list.
 */
export async function refreshEdits(client: QueryClient, sceneId: string): Promise<void> {
  const lists = { predicate: ({ queryKey: [key] }: { queryKey: readonly unknown[] }) => typeof key === "string" && key.startsWith(`/api/scenes/${sceneId}/ops?`) };
  await client.cancelQueries(lists);
  await client.invalidateQueries(lists);
}
