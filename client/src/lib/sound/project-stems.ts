/**
 * A project's released sounds as the sound module's ports (#1113): what
 * `loadTakeSound` and `TakeSoundView` ask before anything is decoded. The list
 * is read again for every question, so a sound withdrawn meanwhile is refused.
 */
import { projectStemSchema, stemReference, type ProjectStem } from "@shared/sound/project-stems";
import type { AssetAuthority, AssetBytes } from "@shared/sound/ports";
import type { ReleaseAdapter } from "@shared/sound/take-sound";

export async function readProjectStems(projectId: string): Promise<ProjectStem[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sounds`, { credentials: "include", cache: "no-store" });
  if (!res.ok) throw new Error(`The project's sounds could not be read (${res.status}).`);
  return projectStemSchema.array().parse(await res.json());
}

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
    bytes: {
      read: async (assetId, version) => {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sounds/${encodeURIComponent(assetId)}/${version}/audio`, { credentials: "include" });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`The sound could not be read (${res.status}).`);
        return new Uint8Array(await res.arrayBuffer());
      },
    },
  };
}
