/** Sounds of a project: upload, release, withdraw, and who may read the bytes (#1113). */
import type { Env } from "../env";
import { id, now } from "../lib/ids";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { cleanFileName, projectFilePrefix, putProjectFile, soundPreviewKey, usableProjectFile } from "./projectFiles";
import { measuresOf, projectMeasures } from "./sound-previews";
import { sha256Hex } from "../../shared/export/take-publication";
import { revokedProjectFiles } from "./file-scan";
import { MAX_PROJECT_STEMS, STEM_MEDIA_TYPE, stemRightsSchema, type ProjectStem, type ReviewStem, type StemMeasures, type StemRights } from "../../shared/sound/project-stems";
import { readWavInfo, type WavProblem } from "../../shared/sound/wav";
import { soundLayoutOf, stemsOf } from "../../shared/sound/layout";
import type { Scene } from "../../shared/scene";

const conflict = (message: string) => new ApiError(409, message);
const full = () => conflict(`A project can hold ${MAX_PROJECT_STEMS} sound versions, withdrawn ones included, and this one is full.`);

interface StemRow {
  project_id: string; user_id: string; asset_id: string; version: number; name: string; sha256: string;
  byte_length: number; sample_rate: number; channels: number; frames: number; bits_per_sample: number;
  rights: string | null; created_at: string; released_at: string | null; withdrawn_at: string | null;
}

const REFUSED: Record<WavProblem, string> = {
  not_wav: "This is not a WAV file. Export the sound as WAV and upload that.",
  no_format: "This WAV file does not say what format it holds. Export it again.",
  no_data: "This WAV file has no sound in it.",
  unsupported_encoding: "This WAV file is compressed or has an unusual bit depth. Export it as 16-, 24- or 32-bit PCM, or 32-bit float.",
  unsupported_sample_rate: "This WAV file has an unusual sample rate. Export it at 44.1 or 48 kHz.",
  truncated: "This WAV file is cut short. Export it again.",
};

const toStem = (r: StemRow, available: boolean, measures: StemMeasures | null): ProjectStem => ({
  assetId: r.asset_id, projectId: r.project_id, version: r.version, name: r.name, sha256: r.sha256,
  mediaType: STEM_MEDIA_TYPE, byteLength: r.byte_length, sampleRate: r.sample_rate, channels: r.channels,
  frames: r.frames, bitsPerSample: r.bits_per_sample,
  state: r.withdrawn_at ? "withdrawn" : r.released_at ? "released" : "draft",
  available,
  rights: r.rights ? stemRightsSchema.parse(JSON.parse(r.rights)) : null,
  createdAt: r.created_at, releasedAt: r.released_at, withdrawnAt: r.withdrawn_at,
  url: `/api/projects/${r.project_id}/sounds/${r.asset_id}/${r.version}/audio`,
  measures,
});

const available = async (env: Env, r: StemRow) => !!(await usableProjectFile(env, r.user_id, r.project_id, r.sha256));
const describe = async (env: Env, r: StemRow) => {
  const copy = await env.BUCKET.head(soundPreviewKey(r.user_id, r.project_id, r.sha256));
  return toStem(r, await available(env, r), copy && measuresOf(copy));
};

const byBytes = (env: Env, projectId: string, sha256: string) =>
  env.DB.prepare("SELECT * FROM sound_stem_versions WHERE project_id = ? AND sha256 = ? AND withdrawn_at IS NULL")
    .bind(projectId, sha256).first<StemRow>();

async function versionRow(env: Env, userId: string, projectId: string, assetId: string, version: number) {
  const row = await env.DB.prepare("SELECT * FROM sound_stem_versions WHERE project_id = ? AND user_id = ? AND asset_id = ? AND version = ?")
    .bind(projectId, userId, assetId, version).first<StemRow>();
  if (!row) throw notFound("Sound not found");
  return row;
}

/** Every version, newest first. The caller has checked that the project is the user's. */
export async function listStems(env: Env, userId: string, projectId: string): Promise<ProjectStem[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM sound_stem_versions WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC, asset_id, version DESC",
  ).bind(projectId, userId).all<StemRow>();
  if (!results.length) return [];
  const files = new Set<string>(), prefix = projectFilePrefix(userId, projectId);
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix, cursor });
    for (const o of page.objects) files.add(o.key.slice(prefix.length));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const [revoked, measures] = await Promise.all([revokedProjectFiles(env, userId, projectId), projectMeasures(env, userId, projectId)]);
  return results.map((r) => toStem(r, files.has(r.sha256) && !revoked.has(r.sha256), measures.get(r.sha256) ?? null));
}

/**
 * Keep a WAV as a project file and record it as a draft. With `assetId` it is
 * the next version of that sound. The same bytes again answer with the version
 * that has them, so a retry never makes a second sound.
 */
export async function addStem(
  env: Env, input: { userId: string; projectId: string; bytes: ArrayBuffer; name: string; assetId?: string },
): Promise<{ stem: ProjectStem; created: boolean }> {
  const { userId, projectId } = input;
  const info = readWavInfo(new Uint8Array(input.bytes));
  if ("problem" in info) throw new ApiError(415, REFUSED[info.problem], { reason: info.problem });
  if (info.channels > 2)
    throw new ApiError(415, `This WAV file has ${info.channels} channels. Export it as mono or stereo.`, { reason: "unsupported_channels" });
  if (!info.frames) throw new ApiError(415, REFUSED.no_data, { reason: "no_data" });
  if (input.assetId && !(await env.DB.prepare("SELECT 1 FROM sound_stem_versions WHERE project_id = ? AND user_id = ? AND asset_id = ?")
    .bind(projectId, userId, input.assetId).first())) throw notFound("Sound not found");

  // Before the file is kept: a refused upload must leave nothing in Files. The same bytes again are not a new version.
  const held = await env.DB.prepare("SELECT COUNT(*) AS n FROM sound_stem_versions WHERE project_id = ?").bind(projectId).first<{ n: number }>();
  if (held!.n >= MAX_PROJECT_STEMS && !(await byBytes(env, projectId, await sha256Hex(new Uint8Array(input.bytes))))) throw full();
  const { file } = await putProjectFile(env, { userId, projectId, bytes: input.bytes, contentType: STEM_MEDIA_TYPE, name: input.name });
  const assetId = input.assetId ?? id("stem");
  // One statement, so two uploads at once cannot take the same number or pass the limit together.
  const added = await env.DB.prepare(`
    INSERT INTO sound_stem_versions (project_id, user_id, asset_id, version, name, sha256, byte_length, sample_rate, channels, frames, bits_per_sample, created_at)
    SELECT p.id, p.user_id, ?1, (SELECT COALESCE(MAX(version), 0) + 1 FROM sound_stem_versions WHERE project_id = p.id AND asset_id = ?1), ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
    FROM projects p
    WHERE p.id = ?10 AND p.user_id = ?11 AND (SELECT COUNT(*) FROM sound_stem_versions WHERE project_id = p.id) < ?12
    ON CONFLICT DO NOTHING
  `).bind(assetId, cleanFileName(input.name), file.id, input.bytes.byteLength, info.sampleRate, info.channels, info.frames,
    info.bitsPerSample, now(), projectId, userId, MAX_PROJECT_STEMS).run();
  const row = await byBytes(env, projectId, file.id);
  if (!row) throw full();
  if (input.assetId && row.asset_id !== input.assetId)
    throw conflict(`This file is already in the project as "${row.name}".`);
  return { stem: await describe(env, row), created: added.meta.changes > 0 };
}

const sameRights = (stored: string | null, rights: StemRights) => stored === JSON.stringify(rights);

/** Release one version with the owner's statement of rights. The statement cannot be changed afterwards. */
export async function releaseStem(env: Env, userId: string, projectId: string, assetId: string, version: number, rights: StemRights) {
  const row = await versionRow(env, userId, projectId, assetId, version);
  if (row.withdrawn_at) throw conflict("This version was withdrawn. Upload the sound again to use it.");
  if (!(await available(env, row))) throw conflict("The file of this sound is no longer in the project. Upload it again.");
  await env.DB.prepare(`
    UPDATE sound_stem_versions SET rights = ?, released_at = ?
    WHERE project_id = ? AND user_id = ? AND asset_id = ? AND version = ? AND released_at IS NULL AND withdrawn_at IS NULL
  `).bind(JSON.stringify(rights), now(), projectId, userId, assetId, version).run();
  const after = await versionRow(env, userId, projectId, assetId, version);
  if (after.withdrawn_at) throw conflict("This version was withdrawn. Upload the sound again to use it.");
  if (!sameRights(after.rights, rights))
    throw conflict("This version is already released with other rights. Withdraw it and upload the sound again to change them.");
  return describe(env, after);
}

/** Stop every use of one version. Takes that hold it stay as they are, without its sound. */
export async function withdrawStem(env: Env, userId: string, projectId: string, assetId: string, version: number) {
  await versionRow(env, userId, projectId, assetId, version);
  await env.DB.prepare(`
    UPDATE sound_stem_versions SET withdrawn_at = COALESCE(withdrawn_at, ?)
    WHERE project_id = ? AND user_id = ? AND asset_id = ? AND version = ?
  `).bind(now(), projectId, userId, assetId, version).run();
  return describe(env, await versionRow(env, userId, projectId, assetId, version));
}

/** The digest of a sound an owner may listen to: a draft or a released version, never a withdrawn one. */
export async function ownerStem(env: Env, userId: string, projectId: string, assetId: string, version: number) {
  const row = await versionRow(env, userId, projectId, assetId, version);
  if (row.withdrawn_at || !(await available(env, row))) throw notFound("Sound not found");
  return row.sha256;
}

/** What a review link may play now: the sounds its frozen take uses that are released. The others are left out without a word. */
export async function reviewStems(env: Env, userId: string, projectId: string, take: Pick<Scene, "settings">): Promise<ReviewStem[]> {
  const layout = soundLayoutOf(take), used = new Set(layout.state === "present" ? layout.layout.emitters.flatMap(stemsOf).map((s) => `${s.assetId} ${s.version} ${s.sha256}`) : []);
  if (!used.size) return [];
  return (await listStems(env, userId, projectId))
    .filter((s) => s.state === "released" && s.available && used.has(`${s.assetId} ${s.version} ${s.sha256}`))
    .map(({ assetId, version, sha256, mediaType, byteLength }) => ({ assetId, version, sha256, mediaType, byteLength }));
}

/**
 * The digest of a sound a reviewer may listen to. The frozen take must use exactly
 * this version, and it must be released now. Every other case is one answer,
 * so a link does not tell a draft from a sound that never existed.
 */
export async function reviewStem(
  env: Env, userId: string, projectId: string, take: Pick<Scene, "settings">, assetId: string, version: number,
) {
  const layout = soundLayoutOf(take);
  const used = layout.state === "present" ? layout.layout.emitters.flatMap(stemsOf).filter((s) => s.assetId === assetId && s.version === version) : [];
  if (!used.length) throw notFound("Sound not found");
  const row = await versionRow(env, userId, projectId, assetId, version);
  if (!row.released_at || row.withdrawn_at || !used.some((s) => s.sha256 === row.sha256) || !(await available(env, row))) throw notFound("Sound not found");
  return row.sha256;
}

/** A version number from a path. */
export function stemVersion(raw: string): number {
  if (!/^[1-9]\d{0,5}$/.test(raw)) throw badRequest("Invalid sound version");
  return Number(raw);
}
