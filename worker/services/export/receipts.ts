/**
 * How package receipts are stored (#559): each is written once beside the
 * package's files at the next free number, with its claims and its revocation
 * in a folder of the same number. routes/export-receipts.ts serves them.
 */
import { unzipSync } from "fflate";
import type { Env } from "../../env";
import {
  packageClaimSchema, packageReceiptSchema, receiptDigest, statedFormat, type ClaimRequest, type PackageReceipt,
} from "../../../shared/export/package-receipt";
import { sha256Hex } from "../../../shared/export/take-publication";
import type { displayUnitsFor } from "../../../shared/units";
import { fileUnits } from "../../../shared/export/file-units";
import { ApiError, badRequest, notFound } from "../../lib/errors";
import { hashStream, rememberDigest, type DigestRow, type Digests } from "./digests";
import { WRITER_RELEASE } from "./handler";
import type { LifetimeRow } from "./lifetime";

/** Hashing reads every stored byte; larger packages have to be split. */
export const MAX_RECEIPT_BYTES = 256 * 1024 * 1024;
export const MAX_FILES = 512, MAX_RECEIPTS = 200;
const READ_WHOLE = 16 * 1024 * 1024;

export type PackageRow = LifetimeRow & { user_id: string; scene_id: string; kind: string; options: string; snapshot: string; status: string; cancelled_at: string | null; updated_at: string; take_source?: string | null };
export type FileRow = DigestRow & { path: string; writer: string; fidelity: string; status: string; size_bytes: number | null };

export async function packageFiles(env: Env, packageId: string) {
  return (await env.DB.prepare(
    "SELECT id, path, writer, fidelity, status, size_bytes, r2_key, sha256, sha256_version FROM export_files WHERE package_id = ? ORDER BY path LIMIT ?",
  ).bind(packageId, MAX_FILES + 1).all<FileRow>()).results;
}
export async function loadPackage(env: Env, userId: string, id: string) {
  const pkg = await env.DB.prepare("SELECT * FROM export_packages WHERE id = ? AND user_id = ?").bind(id, userId).first<PackageRow>();
  if (!pkg) throw notFound("Package not found");
  return { pkg, files: await packageFiles(env, pkg.id) };
}
export const folder = (pkg: PackageRow) => `${pkg.r2_prefix}receipts/`;
export const numbered = (n: number) => String(n).padStart(6, "0");
export const held = (reason: string) => new ApiError(409, `No receipt: ${reason}`);

/** Read every stored file once: its real length, digest, stated format and the release that wrote it. */
export async function inventory(env: Env, files: FileRow[], display: ReturnType<typeof displayUnitsFor>) {
  const out: PackageReceipt["files"] = [], releases = new Set<string | null>();
  for (const f of files) {
    const object = await env.BUCKET.get(f.r2_key);
    if (!object) throw held(`${f.path} is no longer stored. Export again.`);
    releases.add(object.customMetadata?.[WRITER_RELEASE] ?? null);
    let sha256: string, format: string;
    if (object.size <= READ_WHOLE) {
      const bytes = new Uint8Array(await object.arrayBuffer());
      sha256 = await sha256Hex(bytes);
      format = statedFormat(f.path, bytes, (name) => {
        try { return unzipSync(bytes, { filter: (m) => m.name === name && m.originalSize <= READ_WHOLE })[name]; } catch { return undefined; }
      });
    } else {
      sha256 = await hashStream(object.body);
      const head = await env.BUCKET.get(f.r2_key, { range: { offset: 0, length: 65536 } });
      format = statedFormat(f.path, new Uint8Array(await head!.arrayBuffer()));
    }
    if (object.size !== f.size_bytes) throw held(`${f.path} is not the size that was written. Export again.`);
    await rememberDigest(env, f, sha256, object.version);
    out.push({ path: f.path, writer: f.writer, bytes: object.size, sha256, format, units: fileUnits(f.writer, f.path, display), fidelity: f.fidelity === "exact" ? "exact" : "visual_only" });
  }
  return { files: out, releases };
}

export async function readReceipt(env: Env, pkg: PackageRow, sequence: number) {
  const object = await env.BUCKET.get(`${folder(pkg)}${numbered(sequence)}.json`);
  if (!object) return null;
  const receipt = packageReceiptSchema.parse(await object.json());
  return { receipt, digest: await receiptDigest(receipt) };
}
export async function sequences(env: Env, pkg: PackageRow) {
  const listing = await env.BUCKET.list({ prefix: folder(pkg), delimiter: "/", limit: 1000 });
  return listing.objects.flatMap((o) => /\/(\d{6})\.json$/.exec(o.key)?.[1] ?? []).map(Number).sort((a, b) => a - b);
}
export async function revocation(env: Env, pkg: PackageRow, sequence: number) {
  const object = await env.BUCKET.get(`${folder(pkg)}${numbered(sequence)}/revoked.json`);
  return object ? (await object.json()) as { at: string; reason: string } : null;
}
/** The newest receipt of this package, still standing, that told the same recipient something later for the same purpose. */
export async function laterReceipt(env: Env, pkg: PackageRow, receipt: PackageReceipt) {
  for (const n of (await sequences(env, pkg)).filter((x) => x > receipt.sequence).reverse()) {
    const next = (await readReceipt(env, pkg, n))?.receipt;
    if (next && next.recipient === receipt.recipient && next.purpose === receipt.purpose && !(await revocation(env, pkg, n))) return next;
  }
  return null;
}
export async function claims(env: Env, pkg: PackageRow, sequence: number) {
  const { objects } = await env.BUCKET.list({ prefix: `${folder(pkg)}${numbered(sequence)}/claims/`, limit: MAX_RECEIPTS });
  const read = await Promise.all(objects.map((o) => env.BUCKET.get(o.key)));
  return (await Promise.all(read.flatMap((o) => (o ? [o.json()] : [])))).map((c) => packageClaimSchema.parse(c));
}
/** Written once at the first free number; a lost race takes the next. */
export async function append<T>(env: Env, key: (n: number) => string, first: number, make: (n: number) => T): Promise<T> {
  for (let n = first; n <= MAX_RECEIPTS; n++) {
    const value = make(n);
    if (await env.BUCKET.put(key(n), JSON.stringify(value), { onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: "application/json" } })) return value;
  }
  throw new ApiError(409, `This package already has ${MAX_RECEIPTS} records`);
}

/**
 * Store one claim on the files as the receipt names them. An owner's is stored
 * without a source, as before there was one, so an older release still reads it.
 */
export async function addClaim(env: Env, pkg: PackageRow, on: { receipt: PackageReceipt; digest: string }, request: ClaimRequest, link?: { id: string; recipient: string }) {
  const { receipt, digest } = on, digests = new Map(receipt.files.map((f) => [f.path, f.sha256]));
  const unknown = request.files.filter((p) => !digests.has(p));
  if (unknown.length) throw badRequest(`${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not on this receipt`);
  const stored = {
    request, recordedAt: new Date().toISOString(), ...(link ? { source: "recipient" as const, link } : {}),
    basis: { receipt: digest, files: Object.fromEntries(request.files.map((p) => [p, digests.get(p)!])), settingsSha256: receipt.writer.settingsSha256, profile: receipt.writer.profile },
  };
  const claim = packageClaimSchema.parse(stored);
  await append(env, (n) => `${folder(pkg)}${numbered(receipt.sequence)}/claims/${numbered(n)}.json`, 1, () => stored);
  return claim;
}

/** How the stored files differ from what a receipt says. Empty while they match. */
export function receiptProblems(receipt: PackageReceipt, stored: Digests): string[] {
  return receipt.files.flatMap((f) => {
    const now = stored.get(f.path);
    return !now ? [`${f.path}: no longer stored`]
      : now.bytes !== f.bytes || now.sha256 !== f.sha256 ? [`${f.path}: contents differ from the receipt`] : [];
  });
}

/** The newest receipt nobody revoked: what the recipient was last told. */
export async function currentReceipt(env: Env, pkg: PackageRow) {
  for (const n of (await sequences(env, pkg)).reverse()) if (!(await revocation(env, pkg, n))) return readReceipt(env, pkg, n);
  return null;
}
