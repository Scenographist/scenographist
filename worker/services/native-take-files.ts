/**
 * Copy the files a sealed take needs (#374), so a later delete or replacement
 * of the upload cannot change the take. A file is stored once for a project,
 * under its SHA-256, and is never held whole in memory: it is read once to
 * hash it and once to copy it, and the copy is refused if the bytes differ.
 */
import type { Scene } from '../../shared/scene';
import { objectFileKeys, objectsWithFiles, unmadeWorlds, type FrozenSceneFile } from '../../shared/native/frozen-scene';
import { nativeDigest } from '../../shared/native/recipe';
import type { Env } from '../env';
import { ApiError } from '../lib/errors';
import { isOwnerSceneMedia } from '../lib/scene-media-access';
import { nativeTakeProjectPrefix } from './projectFiles';
import { withStorageRoom } from './storage-limit';

export const FROZEN_FILE_LIMITS = { files: 100, bytes: 512 * 1024 * 1024, textures: 400, glbJson: 8 * 1024 * 1024 };
type Reason = 'missing' | 'unreadable' | 'outside-texture' | 'unmade';
const WHY: Record<Reason, string> = {
  missing: 'the file is missing',
  unreadable: 'the file is damaged',
  'outside-texture': 'the file needs a texture that is not inside it',
  unmade: 'its world has no finished file',
};
class Unusable extends Error {
  constructor(readonly reason: Reason) { super(WHY[reason]); }
}
const tooMuch = (what: string) => new ApiError(422, `This take needs ${what} than one frozen take can hold. Choose boxes for some objects, or split the scene.`);

export const frozenFileKey = (userId: string, projectId: string, digest: string) =>
  `${nativeTakeProjectPrefix(userId, projectId)}shared-files/${digest}`;

async function streamDigest(body: ReadableStream): Promise<string> {
  const digest = new crypto.DigestStream('SHA-256');
  await body.pipeTo(digest);
  return Array.from(new Uint8Array(await digest.digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The images of a GLB with their digests, read by range so a large mesh is not loaded. */
async function textures(env: Env, key: string, head: R2Object): Promise<FrozenSceneFile['textures']> {
  const part = async (offset: number, length: number) => {
    if (!(offset >= 0 && length > 0 && offset + length <= head.size)) throw new Unusable('unreadable');
    const object = await env.BUCKET.get(key, { range: { offset, length }, onlyIf: { etagMatches: head.etag } });
    if (!object || !('body' in object)) throw new Unusable('missing');
    return new Uint8Array(await object.arrayBuffer());
  };
  const lead = await part(0, 20), view = new DataView(lead.buffer, lead.byteOffset, 20), jsonLength = view.getUint32(12, true);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== head.size
    || view.getUint32(16, true) !== 0x4e4f534a || jsonLength > FROZEN_FILE_LIMITS.glbJson) throw new Unusable('unreadable');
  type Gltf = { images?: { uri?: unknown; bufferView?: unknown; mimeType?: unknown }[]; bufferViews?: { buffer?: unknown; byteOffset?: number; byteLength?: number }[]; buffers?: { uri?: unknown }[] };
  let doc: Gltf;
  try {
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(await part(20, jsonLength))) as Gltf;
  } catch (error) {
    throw error instanceof Unusable ? error : new Unusable('unreadable');
  }
  const outside = (uri: unknown) => uri !== undefined && !(typeof uri === 'string' && uri.startsWith('data:'));
  if (doc.buffers?.some(buffer => outside(buffer.uri))) throw new Unusable('unreadable');
  const out: FrozenSceneFile['textures'] = [];
  for (const [image, source] of (doc.images ?? []).entries()) {
    if (out.length >= FROZEN_FILE_LIMITS.textures) throw tooMuch('more textures');
    if (outside(source.uri)) throw new Unusable('outside-texture');
    let bytes: Uint8Array, mediaType = typeof source.mimeType === 'string' ? source.mimeType : 'application/octet-stream';
    if (typeof source.uri === 'string') {
      const match = /^data:([^;,]+);base64,(.*)$/s.exec(source.uri);
      if (!match) throw new Unusable('unreadable');
      mediaType = match[1];
      try { bytes = Uint8Array.from(atob(match[2]), c => c.charCodeAt(0)); } catch { throw new Unusable('unreadable'); }
    } else {
      const slice = typeof source.bufferView === 'number' ? doc.bufferViews?.[source.bufferView] : undefined;
      if (!slice || slice.buffer !== 0 || doc.buffers?.[0]?.uri !== undefined) throw new Unusable('unreadable');
      bytes = await part(28 + jsonLength + (slice.byteOffset ?? 0), slice.byteLength ?? 0);
    }
    if (!bytes.length) throw new Unusable('unreadable');
    out.push({ image, sha256: await nativeDigest(bytes), byteLength: bytes.byteLength, mediaType });
  }
  return out;
}

/** Copy every file the snapshot needs, or refuse and name each object whose file cannot be used. */
export async function freezeSceneFiles(env: Env, userId: string, snapshot: Scene, proxies: ReadonlySet<string>): Promise<Map<string, FrozenSceneFile>> {
  const needing = objectsWithFiles(snapshot), unmade = unmadeWorlds(snapshot), known = new Set([...needing, ...unmade].map(object => object.id));
  const stranger = [...proxies].find(id => !known.has(id));
  if (stranger !== undefined) throw new ApiError(422, `Only an object with a file can become a box: ${stranger}`);
  const wanted = new Map<string, { objectId: string; name: string }[]>();
  for (const object of needing) if (!proxies.has(object.id)) for (const { key } of objectFileKeys(object)) {
    wanted.set(key, [...(wanted.get(key) ?? []), { objectId: object.id, name: object.name }]);
  }
  if (wanted.size > FROZEN_FILE_LIMITS.files) throw tooMuch('more files');
  const heads = new Map<string, R2Object>(), unusable: { objectId: string; name: string; reason: Reason }[] = unmade
    .filter(object => !proxies.has(object.id)).map(object => ({ objectId: object.id, name: object.name, reason: 'unmade' }));
  let total = 0;
  const refuse = (key: string, reason: Reason) => {
    for (const object of wanted.get(key)!) if (!unusable.some(item => item.objectId === object.objectId)) unusable.push({ ...object, reason });
  };
  for (const key of wanted.keys()) {
    const head = isOwnerSceneMedia(userId, key, snapshot.projectId) ? await env.BUCKET.head(key) : null;
    if (!head?.size) refuse(key, 'missing');
    else { heads.set(key, head); total += head.size; }
  }
  if (total > FROZEN_FILE_LIMITS.bytes) throw tooMuch('more data');
  const files = new Map<string, FrozenSceneFile>(), read = new Map<string, R2Object>();
  let images = 0;
  for (const [key, head] of heads) {
    try {
      const mediaType = /\.glb$/i.test(key) ? 'model/gltf-binary' : head.httpMetadata?.contentType ?? 'application/octet-stream';
      const inside = mediaType === 'model/gltf-binary' ? await textures(env, key, head) : [];
      images += inside.length;
      if (images > FROZEN_FILE_LIMITS.textures) throw tooMuch('more textures');
      const object = await env.BUCKET.get(key, { onlyIf: { etagMatches: head.etag } });
      if (!object || !('body' in object)) throw new Unusable('missing');
      files.set(key, { sha256: await streamDigest(object.body), byteLength: head.size, mediaType, textures: inside });
      read.set(key, head);
    } catch (error) {
      if (!(error instanceof Unusable)) throw error;
      refuse(key, error.reason);
    }
  }
  if (unusable.length) {
    const [first] = unusable, more = unusable.length - 1;
    throw new ApiError(422, `This take cannot be frozen: ${first.name}, ${WHY[first.reason]}${more ? `, and ${more} more` : ''}.`,
      { reason: 'frozen_files', objects: unusable });
  }
  const absent = new Map<string, { key: string; head: R2Object; file: FrozenSceneFile }>();
  for (const [key, file] of files) {
    const stored = absent.has(file.sha256) ? null : await env.BUCKET.head(frozenFileKey(userId, snapshot.projectId, file.sha256));
    if (stored?.size !== file.byteLength) absent.set(file.sha256, { key, head: read.get(key)!, file });
  }
  const copyAll = async () => {
    for (const { key, head, file } of absent.values()) {
      const object = await env.BUCKET.get(key, { onlyIf: { etagMatches: head.etag } });
      if (!object || !('body' in object)) throw new ApiError(409, 'A file changed while the take was being frozen. Try again.');
      await env.BUCKET.put(frozenFileKey(userId, snapshot.projectId, file.sha256), object.body, {
        sha256: file.sha256, httpMetadata: { contentType: file.mediaType },
      });
    }
  };
  if (absent.size) await withStorageRoom(env, userId, [...absent.values()].reduce((sum, item) => sum + item.file.byteLength, 0), copyAll);
  return files;
}

/** Whether the stored copy still has the frozen length and digest. */
export async function frozenFileIntact(env: Env, userId: string, projectId: string, file: Pick<FrozenSceneFile, 'sha256' | 'byteLength'>) {
  const object = await env.BUCKET.get(frozenFileKey(userId, projectId, file.sha256));
  return !!object && object.size === file.byteLength && await streamDigest(object.body) === file.sha256;
}

/** The stored copy as a stream, checked first. */
export async function openFrozenFile(env: Env, userId: string, projectId: string, file: FrozenSceneFile) {
  const head = await env.BUCKET.head(frozenFileKey(userId, projectId, file.sha256));
  const bad = new ApiError(409, `Frozen input is missing or corrupt: ${file.sha256}`);
  if (!head || !await frozenFileIntact(env, userId, projectId, file)) throw bad;
  const object = await env.BUCKET.get(head.key, { onlyIf: { etagMatches: head.etag } });
  if (!object || !('body' in object)) throw bad;
  return object.body;
}
