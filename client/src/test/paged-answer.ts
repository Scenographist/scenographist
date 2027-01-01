import type { DashboardScene, ProjectListItem } from "@shared/schema";

/**
 * What the server says to `path?limit=…` for a list of these rows, in their own
 * order: the filters and the pages of worker/routes/dashboard.ts and projects.ts.
 */
export function pagedAnswer(url: string, rows: readonly object[]) {
  const query = new URL(url, "http://paged.test").searchParams;
  const all = rows as readonly (DashboardScene & ProjectListItem)[], text = (query.get("q") ?? "").trim().toLowerCase();
  const found = all.filter((row) => row.title.toLowerCase().includes(text)
    && ["category", "status", "discipline", "stage"].every((name) => !query.has(name) || row[name as "status"] === query.get(name))
    && (!query.has("format") || row.handoffFormats.includes(query.get("format")!)));
  const from = Number(query.get("cursor") ?? 0), to = from + Number(query.get("limit"));
  return Response.json({ items: found.slice(from, to), next: to < found.length ? String(to) : null, total: found.length, formats: Array.from(new Set(all.flatMap((row) => row.handoffFormats ?? []))).sort() });
}
/** The two lists of the Studio home, answered in pages from the whole list that `whole` gives; every other address as it is. */
export async function answerPaged(url: string, whole: (url: string) => Response | Promise<Response>) {
  const [path] = url.split("?limit=");
  if (path === url || !["/api/projects", "/api/dashboard/scenes"].includes(path)) return whole(url);
  const answer = await whole(path);
  return answer.ok ? pagedAnswer(url, await answer.json()) : answer;
}
