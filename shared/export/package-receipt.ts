/**
 * The receipt issued with a handoff package (#559): which frozen take it came
 * from, who it is for, every file with its digest, and what has not been
 * checked. It never says a receiver accepted anything. That is a claim, made
 * later about named files in a named receiver build.
 */
import { z } from "zod";
import { canonicalJson, sha256Hex } from "./take-publication";

export const PACKAGE_RECEIPT_FORMAT = "scenographist.package-receipt/1";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const line = z.string().trim().min(1).max(200);
const path = z.string().min(1).max(300);

const receiver = z.object({ application: line, version: line, environment: line.optional() }).strict();
/** What the issuer says allows the media in these files to be used. Nobody checked it. */
const rights = z.object({ files: z.array(path).min(1).max(512), statement: z.string().trim().min(1).max(500), validUntil: z.iso.date().optional() }).strict();
export const receiptRequestSchema = z.object({
  recipient: line,
  purpose: line,
  /** The build the recipient will open it with, when known. Naming it proves nothing. */
  receiver: receiver.optional(),
  /** Files the recipient cannot do without. One that is missing stops the receipt. */
  requires: z.array(path).max(100).default([]),
  /** Without `files` it covers every file in the package. */
  rights: z.array(rights.partial({ files: true })).max(50).default([]),
}).strict();

const file = z.object({
  path, writer: line, bytes: z.number().int().nonnegative(), sha256: digest,
  format: line, units: line, fidelity: z.enum(["exact", "visual_only"]),
}).strict();
export const packageReceiptSchema = z.object({
  format: z.literal(PACKAGE_RECEIPT_FORMAT),
  packageId: line,
  sequence: z.number().int().positive(),
  issuedAt: z.iso.datetime(),
  recipient: line, purpose: line, receiver: receiver.nullable(), requires: z.array(path),
  source: z.object({
    sceneId: line, revision: z.number().int().nonnegative(),
    take: z.object({ id: line, number: z.number().int(), name: z.string(), sha256: digest }).strict(),
  }).strict(),
  writer: z.object({ release: z.string().nullable(), profile: z.number().int().nullable(), settingsSha256: digest }).strict(),
  pack: line, target: z.string().nullable(),
  units: line,
  files: z.array(file).min(1).max(512),
  /** What the package leaves out or approximates, as the writers stated it. */
  limitations: z.array(z.string().max(2000)),
  /** Absent when none were stated, as on every receipt issued before rights were recorded. */
  rights: z.array(rights).min(1).optional(),
  receiverResult: z.literal("not run"),
  productionApproval: z.literal("not given"),
}).strict();
export type PackageReceipt = z.infer<typeof packageReceiptSchema>;

export const receiptDigest = (receipt: PackageReceipt) => sha256Hex(canonicalJson(receipt));
/** Everything but when and in which order it was issued: equal content is a reprint, not a new issue. */
export function receiptContent({ sequence: _s, issuedAt: _i, ...content }: PackageReceipt) {
  return canonicalJson(content);
}

const ascii = (bytes: Uint8Array, end = 65536) => new TextDecoder("latin1").decode(bytes.subarray(0, end));
/** Format and version as the file's own bytes state them. */
export function statedFormat(name: string, bytes: Uint8Array, member?: (name: string) => Uint8Array | undefined): string {
  const ext = name.split(".").pop()!.toLowerCase(), head = ascii(bytes);
  const found = (label: string, pattern: RegExp) => {
    const match = pattern.exec(head);
    return match ? `${label} ${match.slice(1).join(".")}` : null;
  };
  const version = ext === "glb" && bytes.length >= 12 && head.startsWith("glTF")
    ? `glTF binary ${new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true)}`
    : ext === "usda" ? found("USD text", /^#usda (\S+)/)
    : ext === "ifc" ? found("STEP", /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/)?.replace("STEP ", "") ?? null
    : ext === "dxf" ? found("DXF", /\$ACADVER\s+1\s+(\S+)/)
    : ext === "pdf" ? found("PDF", /^%PDF-(\d\.\d)/)
    : ext === "step" || ext === "stp" ? found("STEP", /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/)
    : ext === "json" ? found("JSON", /"(?:format|contract|schema)"\s*:\s*"([^"]{1,120})"/) ?? found("JSON schema version", /"(?:schemaVersion|version)"\s*:\s*(\d+)/)
    : ext === "mvr" ? (() => {
      const xml = member?.("GeneralSceneDescription.xml");
      const v = xml && /verMajor="(\d+)"\s+verMinor="(\d+)"/.exec(ascii(xml));
      return v ? `MVR ${v[1]}.${v[2]}` : null;
    })()
    : null;
  return version ?? `${ext.toUpperCase()}, version not stated in the file`;
}

/** Check delivered files against a receipt whose digest came by another route. No network. */
export async function verifyPackageReceipt(raw: unknown, expectedDigest: string, files: ReadonlyMap<string, Uint8Array>) {
  const receipt = packageReceiptSchema.parse(raw);
  if (await receiptDigest(receipt) !== digest.parse(expectedDigest)) throw new Error("This receipt does not match the digest you were given");
  const problems: string[] = [], listed = new Set<string>();
  for (const f of receipt.files) {
    if (listed.has(f.path)) problems.push(`${f.path}: listed twice`);
    listed.add(f.path);
    const bytes = files.get(f.path);
    if (!bytes) problems.push(`${f.path}: missing`);
    else if (bytes.byteLength !== f.bytes) problems.push(`${f.path}: ${bytes.byteLength} bytes, receipt says ${f.bytes}`);
    else if (await sha256Hex(bytes) !== f.sha256) problems.push(`${f.path}: contents differ from the receipt`);
  }
  files.forEach((_, name) => { if (!listed.has(name)) problems.push(`${name}: not on the receipt`); });
  for (const name of receipt.requires) if (!listed.has(name)) problems.push(`${name}: required but not on the receipt`);
  return { ok: !problems.length, problems, receipt };
}

/** One thing somebody checked, in one receiver, on named files. It says nothing about the others. */
export const CLAIM_ASPECTS = ["geometry", "openings", "collision", "materials", "lights", "cameras", "patch", "sound", "cues", "schedule", "drawing", "metadata"] as const;
export const claimRequestSchema = z.object({
  aspect: z.enum(CLAIM_ASPECTS),
  files: z.array(path).min(1).max(100),
  receiver: receiver.required({ environment: true }),
  test: z.string().trim().min(1).max(500),
  result: z.enum(["passed", "failed", "inconclusive"]),
  observedLoss: z.string().trim().min(1).max(1000),
  /** Software checks and synthetic fixtures are never a professional review. */
  evidence: z.enum(["software", "professional review", "physical installation"]),
  reviewer: line,
  validUntil: z.iso.date().optional(),
}).strict();
export type ClaimRequest = z.infer<typeof claimRequestSchema>;
export const packageClaimSchema = z.object({
  request: claimRequestSchema,
  /** Who typed it: the package's owner, or the recipient through a package link. Never a tool. */
  source: z.enum(["owner", "recipient"]).default("owner"),
  /** The link a recipient's claim came through, and whom the owner made it for. Nobody checked who used it. */
  link: z.object({ id: line, recipient: line }).strict().optional(),
  recordedAt: z.iso.datetime(),
  basis: z.object({
    receipt: digest, files: z.record(path, digest), settingsSha256: digest, profile: z.number().int().nullable(),
  }).strict(),
}).strict();
export type PackageClaim = z.infer<typeof packageClaimSchema>;

const rightsOf = (receipt: PackageReceipt, name: string) => (receipt.rights ?? []).filter((r) => r.files.includes(name)).map(({ files: _f, ...stated }) => stated);
/** The files both receipts name whose stated rights differ. Not stated is a difference from stated. */
export function rightsChanged(files: readonly string[], from: PackageReceipt, to: PackageReceipt): string[] {
  const has = (r: PackageReceipt, name: string) => r.files.some((f) => f.path === name);
  const stated = (r: PackageReceipt, name: string) => canonicalJson(rightsOf(r, name).map((x) => canonicalJson(x)).sort());
  return files.filter((name) => has(from, name) && has(to, name) && stated(from, name) !== stated(to, name));
}
/** The stated rights that have ended, one line for each file. */
export function rightsEnded(files: readonly string[], receipt: PackageReceipt, today: string): string[] {
  return files.flatMap((name) => rightsOf(receipt, name).filter((r) => r.validUntil && r.validUntil < today).map((r) => `the rights stated for ${name} ended on ${r.validUntil}`));
}

/** Why a claim no longer holds for a receipt. Empty while it does. `on` is the receipt it was made on, when that is another one. */
export function claimExpiry(claim: PackageClaim, receipt: PackageReceipt, today: string, on = receipt): string[] {
  const now = new Map(receipt.files.map((f) => [f.path, f.sha256])), { basis, request } = claim, reasons: string[] = [];
  for (const [name, sha] of Object.entries(basis.files)) if (now.get(name) !== sha) reasons.push(`${name} ${now.has(name) ? "has changed" : "is not in this package"}`);
  if (basis.profile !== receipt.writer.profile) reasons.push("the writer profile has changed");
  if (basis.settingsSha256 !== receipt.writer.settingsSha256) reasons.push("the export settings have changed");
  const to = receipt.receiver, from = request.receiver;
  if (to && (to.application !== from.application || to.version !== from.version)) reasons.push(`it was made in ${from.application} ${from.version}, not ${to.application} ${to.version}`);
  if (to?.environment && to.environment !== from.environment) reasons.push(`it was made on ${from.environment}, not ${to.environment}`);
  const named = Object.keys(basis.files);
  reasons.push(...rightsChanged(named, on, receipt).map((name) => `the rights stated for ${name} have changed`), ...rightsEnded(named, receipt, today));
  if (request.validUntil && request.validUntil < today) reasons.push(`it was valid until ${request.validUntil}`);
  return reasons;
}
