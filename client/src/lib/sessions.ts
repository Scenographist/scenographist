/** Work sessions on screen (#1368): how they are read, named and opened. Never the sign-in. */
import type { QueryClient } from "@tanstack/react-query";
import { errorStatus, serverReason } from "@/lib/request-reason";
import type { ListedSession } from "@shared/session-api";

/** Why a request failed. The usual words for a missing sign-in say "your session has ended", which means another thing here. */
export const sessionReason = (error: unknown) =>
  errorStatus(error) === 401 ? "You are signed out. Sign in again." : serverReason((error as Error).message);

const LIST = "/api/sessions";
/** The query key of one list, which is also its address. */
export const sessionsKey = (query: Record<string, string>) => [`${LIST}?${new URLSearchParams(query)}`];
export const refreshSessions = (client: QueryClient) =>
  client.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith(LIST) });

/** The three newest, in the rail and on a phone in More. Another tab or device may have changed them meanwhile. */
export const recentSessions = { queryKey: sessionsKey({ limit: "3" }), staleTime: 30_000, refetchOnWindowFocus: true };
export const recentNote = (s: ListedSession) => s.sceneDeleted ? "Scene deleted" : s.waiting ? "1 proposal waiting" : s.sceneTitle ?? "No scene";

export const newSessionHref = (sceneId?: string) => `/sessions/new${sceneId ? `?scene=${encodeURIComponent(sceneId)}` : ""}`;

/** Where a session opens: its scene in the Studio, or the page that says what became of it. */
export function sessionHref(s: ListedSession): string {
  if (s.origin === "chat") return `/projects/${encodeURIComponent(s.projectId)}/conversations?chat=${encodeURIComponent(s.id)}`;
  if (s.sceneDeleted) return "/recently-deleted";
  if (!s.sceneId || !s.sceneTitle) return `/projects/${encodeURIComponent(s.projectId)}`;
  return `/studio/${encodeURIComponent(s.sceneId)}?session=${encodeURIComponent(s.id)}`;
}
export const sessionPlace = (s: ListedSession) => [s.projectTitle, s.sceneTitle].filter(Boolean).join(" / ");
export function sessionNote(s: ListedSession): string {
  if (s.origin === "chat") return "Project chat. Opens on its project’s page";
  if (s.sceneDeleted) return "Its scene is in Recently deleted. Opens that page";
  if (!s.sceneTitle) return "It has no scene any more. Opens its project";
  return s.waiting ? "1 proposal waiting for you" : "Nothing waiting";
}
