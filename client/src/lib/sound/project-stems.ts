/**
 * A project's released sounds as the sound module's ports (#1113): what
 * `loadTakeSound` and `TakeSoundView` ask before anything is decoded. The list
 * is read again for every question, so a sound withdrawn meanwhile is refused.
 */
import { MAX_PROJECT_FILE_BYTES } from "@shared/files";
import { STEM_MEDIA_TYPE, WAV_TYPES, projectStemSchema, reviewStemSchema, stemReference, type ProjectStem, type ReviewStem, type StemRights } from "@shared/sound/project-stems";
import type { AssetAuthority, AssetBytes } from "@shared/sound/ports";
import type { ReleaseAdapter } from "@shared/sound/take-sound";

/** How long a list may take. A running preview waits for it, so no answer has to count as a failed one. */
export const LIST_LIMIT_MS = 10_000;
async function readList(url: string, init: RequestInit, what: string): Promise<unknown> {
  let status: number;
  try {
    const res = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(LIST_LIMIT_MS) });
    if (res.ok) return await res.json();
    status = res.status;
  } catch { throw new Error(`${what} could not be read.`); }
  throw new Error(`${what} could not be read (${status}).`);
}

export const readProjectStems = async (projectId: string): Promise<ProjectStem[]> =>
  projectStemSchema.array().parse(await readList(soundsOf(projectId), { credentials: "include" }, "The project's sounds"));

/** A sound to play: its small copy, or the WAV when there is no copy. The server checks each request. */
const bytesAt = (base: string, init: RequestInit): AssetBytes => {
  const ask = (assetId: string, version: number, as: string) => fetch(`${base}/${encodeURIComponent(assetId)}/${version}/${as}`, init);
  return {
    preview: async (assetId, version) => {
      const res = await ask(assetId, version, "preview");
      return res.ok ? { sha256: res.headers.get("X-Sound-Sha256") ?? "", bytes: new Uint8Array(await res.arrayBuffer()) } : null;
    },
    read: async (assetId, version) => {
      const res = await ask(assetId, version, "audio");
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`The sound could not be read (${res.status}).`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
};

export function projectStemPorts(projectId: string): { releases: ReleaseAdapter; authority: AssetAuthority; bytes: AssetBytes } {
  const find = async (assetId: string, version: number) =>
    (await readProjectStems(projectId)).find((s) => s.assetId === assetId && s.version === version);
  return {
    releases: {
      lookup: async (project, stem) => {
        const found = project === projectId ? await find(stem.assetId, stem.version) : undefined;
        return found ? stemReference(found) : null;
      },
    },
    authority: {
      decide: async ({ projectId: project, assetId, version }) => {
        if (project !== projectId) return { allowed: false, reason: "not_project_member" };
        const found = await find(assetId, version);
        if (!found) return { allowed: false, reason: "asset_not_found" };
        return found.state === "released" ? { allowed: true } : { allowed: false, reason: "version_not_released" };
      },
    },
    bytes: bytesAt(soundsOf(projectId), { credentials: "include" }),
  };
}

const soundsOf = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/sounds`;
async function changed(url: string, init: RequestInit): Promise<ProjectStem> {
  const res = await fetch(url, { method: "POST", credentials: "include", ...init }), body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error((body as { error?: string } | null)?.error ?? `The sound could not be saved (${res.status}).`);
  return projectStemSchema.parse(body);
}
/** Upload a WAV as a new draft. The same file again answers with the sound that has it, so a retry is safe. */
export async function addProjectStem(projectId: string, file: File) {
  if (!WAV_TYPES.includes(file.type) && !/\.wav$/i.test(file.name)) throw new Error("Sounds must be WAV files.");
  if (file.size > MAX_PROJECT_FILE_BYTES) throw new Error(`Larger than ${MAX_PROJECT_FILE_BYTES / 1024 / 1024} MB.`);
  return changed(soundsOf(projectId), { body: file, headers: { "Content-Type": STEM_MEDIA_TYPE, "X-Filename": encodeURIComponent(file.name) } });
}
const versionUrl = (s: ProjectStem, action: string) => `${soundsOf(s.projectId)}/${encodeURIComponent(s.assetId)}/${s.version}/${action}`;
export const releaseProjectStem = (s: ProjectStem, rights: StemRights) =>
  changed(versionUrl(s, "release"), { body: JSON.stringify(rights), headers: { "Content-Type": "application/json" } });
export const withdrawProjectStem = (s: ProjectStem) => changed(versionUrl(s, "withdraw"), {});

/** The project a reviewer's sounds are said to be in. The real one is not told to them. */
export const REVIEW_PROJECT = "review";
/**
 * What a review link may play, as the sound module's ports (#1114). `current` reads
 * the list, for every load and every Play. The questions of one load share its answer,
 * also when it failed. The server checks every file too.
 */
export function reviewStemPorts(token: string, grant: string): ReturnType<typeof projectStemPorts> & { current: () => Promise<ReviewStem[]> } {
  const base = `/api/review/${encodeURIComponent(token)}/sounds`, init: RequestInit = { credentials: "omit", cache: "no-store", headers: grant ? { "X-Review-Grant": grant } : {} };
  let list: Promise<ReviewStem[]> | undefined;
  const current = () => {
    list = readList(base, init, "The take's sound").then((found) => reviewStemSchema.array().parse(found));
    return list;
  };
  const find = async (assetId: string, version: number) => {
    return (await (list ?? current())).find((s) => s.assetId === assetId && s.version === version);
  };
  return {
    current,
    releases: { lookup: async (_project, stem) => { const s = await find(stem.assetId, stem.version); return s ? { ...s, projectId: REVIEW_PROJECT } : null; } },
    authority: { decide: async ({ assetId, version }) => ((await find(assetId, version)) ? { allowed: true } : { allowed: false, reason: "asset_not_found" }) },
    bytes: bytesAt(base, init),
  };
}
