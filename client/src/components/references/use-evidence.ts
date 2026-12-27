/** Every call the Knowledge pages make to a project's private references (docs/project-evidence.md). */
import { useCallback } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import type { FileReference, ProjectFile } from "@shared/files";
import type {
  CitedEvidence, EvidenceConflict, EvidenceItem, EvidenceSearch, EvidenceSource, EvidenceSourceDetail,
  correctEvidence, newApproval, newEvidence, resolveEvidence, reviewEvidence,
} from "@shared/project-evidence";
import type { Scene } from "@shared/scene";
import { projectFilesKey } from "@/components/project/project-files-panel";
import { useDebounce } from "@/hooks/use-debounce";
import { loadBriefDraft } from "@/lib/brief-draft-client";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { shownAccount } from "@/lib/shown-account";
import { splitNames } from "./statement-words";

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
/** Files that no reference uses now. Those of earlier versions stay in the list; `earlier` names them. */
export function useFreeFiles(projectId: string, sourcesQuery: ReturnType<typeof useSources>, filesQuery: ReturnType<typeof useProjectFiles>) {
  const sources = sourcesQuery.data, files = filesQuery.data, earlier = useEarlierFiles(projectId, sources);
  const used = new Set(sources?.map((source) => source.fileId));
  return {
    files: sources && earlier.names && files?.filter((file) => file.status !== "withdrawn" && !used.has(file.id)),
    earlier: earlier.names,
    failed: (!files && (filesQuery.isError || filesQuery.isPaused)) || earlier.failed,
    retry: () => {
      if (!files) void filesQuery.refetch();
      // Its history also fails when a reference was removed elsewhere: the list then says so.
      if (earlier.failed) { void sourcesQuery.refetch(); earlier.retry(); }
    },
  };
}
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

export const sourceKey = (projectId: string, sourceId: string) => [...evidenceKey(projectId), "source", sourceId];
/** One reference with its versions, statements and decisions. Read again when the tab comes back: another one may have changed it. */
export const useSource = (projectId: string, sourceId: string) =>
  useQuery({ queryKey: sourceKey(projectId, sourceId), queryFn: () => loadSource(projectId, sourceId), staleTime: 0, refetchOnWindowFocus: true });

const write = async <T>(account: string | undefined, method: string, url: string, body?: unknown) => {
  const text = await (await apiRequest(method, url, body, shownAccount(account))).text();
  return (text ? JSON.parse(text) : undefined) as T;
};
export type NewStatement = z.input<typeof newEvidence>;
export type Correction = z.input<typeof correctEvidence>;
/** Both are safe to repeat with the same body: its operation id gives the first answer again. */
export const addStatement = (account: string | undefined, projectId: string, body: NewStatement) =>
  write<EvidenceItem>(account, "POST", base(projectId), body);
export const correctStatement = (account: string | undefined, projectId: string, itemId: string, body: Correction) =>
  write<EvidenceItem>(account, "POST", `${base(projectId)}/${encodeURIComponent(itemId)}/correct`, body);
/** These two carry no operation id, so after a lost answer the reference is read to see what was saved. */
export const reviewStatement = (account: string | undefined, projectId: string, itemId: string, body: z.input<typeof reviewEvidence>) =>
  write<EvidenceItem>(account, "POST", `${base(projectId)}/${encodeURIComponent(itemId)}/review`, body);
export type UseDecision = z.input<typeof newApproval>;
export const recordUse = (account: string | undefined, projectId: string, sourceId: string, body: UseDecision) =>
  write<EvidenceSourceDetail>(account, "POST", `${base(projectId)}/sources/${encodeURIComponent(sourceId)}/approvals`, body);

export const removeSource = (account: string | undefined, projectId: string, sourceId: string) =>
  write<void>(account, "DELETE", `${base(projectId)}/sources/${encodeURIComponent(sourceId)}`);
const fileUrl = (projectId: string, fileId: string) => `/api/projects/${encodeURIComponent(projectId)}/files/${fileId}`;
export const loadFileUses = async (projectId: string, fileId: string) =>
  (await (await apiRequest("GET", `${fileUrl(projectId, fileId)}/uses`)).json() as { usedBy: FileReference[] }).usedBy;
/** Only after its uses were shown: `confirm=used` says so. */
export const deleteFile = (account: string | undefined, projectId: string, fileId: string) =>
  write<void>(account, "DELETE", `${fileUrl(projectId, fileId)}?confirm=used`);
export const loadCitation = async (projectId: string, itemId: string) =>
  await (await apiRequest("GET", `${base(projectId)}/${encodeURIComponent(itemId)}/citation`)).json() as CitedEvidence;

/** Every pair of sizes in the project that disagree. The server names them whatever is searched for. */
const loadConflicts = async (projectId: string) => (await (await apiRequest("GET", base(projectId))).json() as EvidenceSearch).conflicts;
export const useConflicts = (projectId: string, enabled: boolean) =>
  useQuery({ queryKey: [...evidenceKey(projectId), "conflicts"], queryFn: () => loadConflicts(projectId), enabled, staleTime: 0 });

/** Two statements, null for one that is not found, and all that disagrees in the project. */
export interface Pair { sides: (CitedEvidence | null)[]; conflicts: EvidenceConflict[] }
export const loadPair = async (projectId: string, a: string, b: string): Promise<Pair> => {
  const one = (itemId: string) => loadCitation(projectId, itemId).catch((error) => { if (errorStatus(error) === 404) return null; throw error; });
  const [first, second, conflicts] = await Promise.all([one(a), one(b), loadConflicts(projectId)]);
  return { sides: [first, second], conflicts };
};
export const pairKey = (projectId: string, a: string, b: string) => [...evidenceKey(projectId), "pair", a, b];
export const usePair = (projectId: string, a: string, b: string) =>
  useQuery({ queryKey: pairKey(projectId, a, b), queryFn: () => loadPair(projectId, a, b), staleTime: 0, refetchOnWindowFocus: true });
export type Resolution = z.input<typeof resolveEvidence>;
/** Safe to repeat with the same body: both changes are saved, or neither. */
export const resolvePair = (account: string | undefined, projectId: string, body: Resolution) =>
  write<{ keep: EvidenceItem; drop: EvidenceItem }>(account, "POST", `${base(projectId)}/resolve`, body);

/** What the newest statements of the project are about, so that a name is written the same way twice. */
export const useProjectNames = (projectId: string, enabled: boolean) =>
  useQuery({
    queryKey: [...evidenceKey(projectId), "names"], enabled, staleTime: 0,
    queryFn: async () => (await (await apiRequest("GET", base(projectId))).json() as EvidenceSearch).results.flatMap(({ item }) => item.decision.outputIds),
  });
/** Names of the objects in a project's scenes, read only when somebody asks for them. A comma stands between names, so none may hold one. */
export const loadObjectNames = async (projectId: string) => {
  const scenes = await (await apiRequest("GET", `/api/projects/${encodeURIComponent(projectId)}/scenes`)).json() as Scene[];
  return Array.from(new Set(scenes.flatMap((scene) => scene.objects.map((object) => splitNames(object.name).join(" "))).filter(Boolean)));
};

/** What became of a change that was not acknowledged, and what to say about it. */
export interface Failure {
  /** lost: it may be saved. changed: another tab was first. early: too many requests, refused before it was read. Otherwise nothing was saved. */
  kind: "lost" | "changed" | "account" | "early" | "gone" | "refused";
  message: string;
  /** Statements that the server named as the reason, when a size conflicts. */
  conflicts: { evidence: string[]; valuesMetres: number[] }[];
}
export function failureOf(error: unknown): Failure {
  const status = errorStatus(error), text = error instanceof Error ? error.message : "";
  if (status === undefined || status >= 500) return { kind: "lost", message: "The answer did not arrive.", conflicts: [] };
  if (status === 401) return {
    kind: "account", conflicts: [],
    message: `${/another account/.test(text) ? "This browser is now signed in to another account." : "Your session has ended."} Nothing was saved. Sign in to this page’s account in a new tab, then try again: what you typed stays here.`,
  };
  if (status === 404) return { kind: "gone", conflicts: [], message: "It was not found. It may have been removed, or you are signed in to another account now. What you typed stays here." };
  let details: unknown;
  try { details = JSON.parse(text.replace(/^\d{3}:\s*/, "")).details; } catch { /* no details to read */ }
  const changed = status === 409 && !!details && !Array.isArray(details) || /changed since you opened/.test(text);
  return { kind: changed ? "changed" : status === 429 ? "early" : "refused", message: serverReason(text), conflicts: Array.isArray(details) ? details : [] };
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
