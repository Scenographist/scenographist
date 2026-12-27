/** Every call the Knowledge pages make to a project's private references (docs/project-evidence.md). */
import { useCallback } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProjectFile } from "@shared/files";
import type { EvidenceSearch, EvidenceSource, EvidenceSourceDetail } from "@shared/project-evidence";
import { projectFilesKey } from "@/components/project/project-files-panel";
import { useDebounce } from "@/hooks/use-debounce";
import { loadBriefDraft } from "@/lib/brief-draft-client";
import { apiRequest } from "@/lib/queryClient";

const base = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/evidence`;
const evidenceKey = (projectId: string) => ["/api/projects", projectId, "evidence"] as const;

/** All of them: a project keeps at most 200, and a file is "other" only when no page names it. */
async function allSources(projectId: string): Promise<EvidenceSource[]> {
  const sources: EvidenceSource[] = [];
  let next: string | null = null;
  do {
    const page: { sources: EvidenceSource[]; next: string | null } =
      await (await apiRequest("GET", `${base(projectId)}/sources${next ? `?cursor=${encodeURIComponent(next)}` : ""}`)).json();
    sources.push(...page.sources);
    next = page.next;
  } while (next);
  return sources;
}

// Files, Draw and other tabs change these lists too, so each visit reads them again.
export const useSources = (projectId: string) =>
  useQuery({ queryKey: [...evidenceKey(projectId), "sources"], queryFn: () => allSources(projectId), staleTime: 0 });
export const loadSource = async (projectId: string, sourceId: string) =>
  await (await apiRequest("GET", `${base(projectId)}/sources/${encodeURIComponent(sourceId)}`)).json() as EvidenceSourceDetail;
/** Files of earlier versions, with the name of their reference. The list route gives only the current file. */
export const useEarlierFiles = (projectId: string, sources: EvidenceSource[] = []) =>
  useQueries({
    queries: sources.filter((source) => source.version > 1).map((source) => ({
      // Not under evidenceKey: the history up to one version never changes, so a refresh need not read it again.
      queryKey: ["/api/projects", projectId, "evidence-history", source.id, source.version],
      queryFn: () => loadSource(projectId, source.id), staleTime: Infinity,
    })),
    combine: (all) => ({
      names: all.every((one) => one.data) ? new Map(all.flatMap(({ data }) => data!.versions.map((v) => [v.fileId, data!.name] as const))) : undefined,
      failed: all.some((one) => !one.data && (one.isError || one.isPaused)),
      retry: () => all.forEach((one) => { if (!one.data) void one.refetch(); }),
    }),
  });
export const useProjectFiles = (projectId: string) =>
  useQuery<ProjectFile[]>({ queryKey: projectFilesKey(projectId), staleTime: 0 });
/** The brief keeps its own statements; null when the project has no saved brief. */
export const useBriefStatements = (projectId: string) =>
  useQuery({ queryKey: [...evidenceKey(projectId), "brief"], queryFn: async () => (await loadBriefDraft(projectId))?.assertions ?? [], staleTime: 0 });

export const foldedWords = (text: string) => Array.from(new Set(text.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean)));
/** The server's own limits on a search. */
export const searchFits = (text: string) => foldedWords(text).length <= 8 && text.trim().length <= 200;

/** Waits until typing stops: each search checks every reference's file. */
export function useStatementSearch(projectId: string, text: string) {
  const asked = useDebounce(text.trim(), 400);
  const query = useQuery<EvidenceSearch>({
    queryKey: [...evidenceKey(projectId), "search", asked],
    queryFn: async () => (await apiRequest("GET", `${base(projectId)}?q=${encodeURIComponent(asked)}`)).json(),
    enabled: !!asked && searchFits(asked), staleTime: 0,
  });
  return { ...query, current: asked === text.trim() };
}

/** Safe to repeat: the same file gives the same reference. `added` is false when it was there already. */
export async function addSource(projectId: string, fileId: string) {
  const res = await apiRequest("POST", `${base(projectId)}/sources`, { fileId });
  return { source: await res.json() as EvidenceSource, added: res.status === 201 };
}
/** Safe to repeat with the same `baseVersion`. */
export async function addVersion(projectId: string, sourceId: string, baseVersion: number, fileId: string) {
  return await (await apiRequest("POST", `${base(projectId)}/sources/${encodeURIComponent(sourceId)}/versions`, { baseVersion, fileId })).json() as EvidenceSourceDetail;
}

/** Read both lists afresh. A first read still running may have started before the change, so it is dropped. */
export function useRefreshReferences(projectId: string) {
  const client = useQueryClient();
  return useCallback(async () => {
    const keys = [evidenceKey(projectId), projectFilesKey(projectId)];
    await Promise.all(keys.map((queryKey) => client.cancelQueries({ queryKey })));
    await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })));
  }, [client, projectId]);
}
