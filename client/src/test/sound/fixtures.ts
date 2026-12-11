/**
 * Local adapters and numeric fixtures for the spatial sound tests (#387).
 * The authority and byte store stand in for S05's released-asset contract,
 * which does not exist yet; they implement only the S10 ports. Audio is
 * silence or single-sample impulses, written as 16-bit PCM WAV.
 */
import { sha256Hex } from "@shared/export/take-publication";
import type { Scene, SceneObject } from "@shared/scene";
import type { SoundLayout } from "@shared/sound/layout";
import type {
  AssetAuthority,
  AssetBytes,
  ReleasedAssetReference,
} from "@shared/sound/ports";
import { signals } from "@shared/sound/offline";
import { encodeWav16 } from "@shared/sound/wav";

export const PROJECT = "proj_sound";
export const OWNER = "user_owner";
export const OUTSIDER = "user_outsider";

export interface StoredAsset {
  reference: ReleasedAssetReference;
  bytes: Uint8Array | null;
  released: boolean;
}

export async function stemAsset(
  assetId: string,
  channels: Float32Array[],
  sampleRate = 48000,
  version = 1,
): Promise<StoredAsset> {
  const bytes = encodeWav16(channels, sampleRate);
  return {
    reference: {
      assetId,
      projectId: PROJECT,
      version,
      sha256: await sha256Hex(bytes),
      mediaType: "audio/wav",
      byteLength: bytes.byteLength,
    },
    bytes,
    released: true,
  };
}

/** S05 stand-in: members of PROJECT may read released versions; everyone else is refused. */
export function localS05(assets: StoredAsset[], members = [OWNER]) {
  const calls: string[] = [];
  const find = (assetId: string, version: number) =>
    assets.find(
      (a) => a.reference.assetId === assetId && a.reference.version === version,
    );
  const authority: AssetAuthority = {
    async decide({ actorId, projectId, assetId, version }) {
      calls.push(`decide:${actorId}:${assetId}@${version}`);
      if (projectId !== PROJECT || !members.includes(actorId))
        return { allowed: false, reason: "not_project_member" };
      const a = find(assetId, version);
      if (!a) return { allowed: false, reason: "asset_not_found" };
      if (!a.released)
        return { allowed: false, reason: "version_not_released" };
      return { allowed: true };
    },
  };
  const store: AssetBytes = {
    async read(assetId, version) {
      calls.push(`read:${assetId}@${version}`);
      return find(assetId, version)?.bytes ?? null;
    },
  };
  return { authority, store, calls };
}

export const MONO_IMPULSE = () => [signals.impulse(4800, 0, 0.5)];
export const STEREO_SILENCE = () => [
  signals.silence(9600),
  signals.silence(9600),
];

export function object(
  id: string,
  position: { x: number; y: number; z: number },
  rotation = { x: 0, y: 0, z: 0 },
): SceneObject {
  return {
    id,
    parentId: null,
    name: id,
    group: "set",
    role: "",
    kind: "box",
    params: {},
    position,
    size: { width: 1, depth: 1, height: 1 },
    rotation,
    status: "blockout",
    asset: null,
    material: null,
    notes: null,
    visible: true,
    locked: false,
    provenance: "exact",
  } as SceneObject;
}

export function scene(objects: SceneObject[], sound?: SoundLayout): Scene {
  return {
    id: "scene_sound",
    projectId: PROJECT,
    title: "Sound fixture",
    discipline: "stage",
    bounds: { width: 20, depth: 20, height: 6 },
    revision: 7,
    settings: sound ? { sound } : {},
    objects,
  };
}

export const TIME_BASE = {
  ticksPerSecond: 48000 * 25,
  frameRate: { numerator: 25, denominator: 1 },
};
