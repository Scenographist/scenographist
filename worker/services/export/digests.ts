/**
 * The SHA-256 of a package's stored files, without reading them each time. R2
 * gives every upload its own version, so a digest kept with the version it was
 * read from holds until the object is replaced.
 */
import type { Env } from "../../env";

export interface DigestRow {
  id: string;
  path: string;
  r2_key: string;
  sha256?: string | null;
  sha256_version?: string | null;
}
export interface StoredDigest { bytes: number; sha256: string; version: string }
/** By path. A file that is not stored has no entry. */
export type Digests = Map<string, StoredDigest>;

export async function hashStream(body: ReadableStream) {
  const stream = new crypto.DigestStream("SHA-256");
  await body.pipeTo(stream);
  return Array.from(new Uint8Array(await stream.digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function rememberDigest(env: Env, file: DigestRow, sha256: string, version: string) {
  if (file.sha256 === sha256 && file.sha256_version === version) return;
  await env.DB.prepare("UPDATE export_files SET sha256 = ?, sha256_version = ? WHERE id = ?").bind(sha256, version, file.id).run();
}

export async function currentDigests(env: Env, pkg: { r2_prefix: string }, files: DigestRow[]): Promise<Digests> {
  const stored = new Map<string, { size: number; version: string }>(), out: Digests = new Map();
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix: pkg.r2_prefix, cursor });
    for (const o of page.objects) stored.set(o.key, { size: o.size, version: o.version });
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  for (const f of files) {
    const known = stored.get(f.r2_key);
    if (!known) continue;
    if (f.sha256 && f.sha256_version === known.version) {
      out.set(f.path, { bytes: known.size, sha256: f.sha256, version: known.version });
      continue;
    }
    const object = await env.BUCKET.get(f.r2_key);
    if (!object) continue;
    const sha256 = await hashStream(object.body);
    await rememberDigest(env, f, sha256, object.version);
    out.set(f.path, { bytes: object.size, sha256, version: object.version });
  }
  return out;
}
