/**
 * Package receipts (#559). Each is written once beside the package's files, at
 * the next free number, so two issued in the same instant still have an order.
 * Owner only (404 otherwise). Reading one compares it with the stored files as
 * they are now; a file is only hashed again when it was replaced.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import type { Scene } from "../../shared/scene";
import {
  claimExpiry, claimRequestSchema, rightsChanged, packageReceiptSchema, PACKAGE_RECEIPT_FORMAT,
  receiptContent, receiptDigest, receiptRequestSchema, type PackageClaim, type PackageReceipt,
} from "../../shared/export/package-receipt";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import { displayUnitsFor } from "../../shared/units";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { rateLimit } from "../middleware/rateLimit";
import { packageExpiry } from "../services/export/lifetime";
import { currentDigests } from "../services/export/digests";
import { recorded } from "../services/export/receipt-index";
import { limitationsKey, packageLimitationsSchema } from "../services/export/limitations";
import {
  addClaim, append, claims, folder, held, inventory, laterReceipt, loadPackage as load, MAX_FILES, MAX_RECEIPT_BYTES, numbered, readReceipt, receiptProblems, revocation, sequences,
} from "../services/export/receipts";
import { parseTakeSource } from "../services/export/registry";
import { parseBody } from "./projects";

const root = "/api/exports/:id/receipts";
const now = () => new Date().toISOString();
const sequenceOf = (value: string) => {
  if (!/^[1-9]\d{0,5}$/.test(value)) throw notFound("Receipt not found");
  return Number(value);
};
const app = new Hono<AppEnv>();
app.use(root, async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });
app.use(`${root}/*`, async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });

app.post(root, rateLimit("RL_GENERATION"), async (c) => {
  const userId = c.get("userId"), request = await parseBody(await c.req.json().catch(() => null), receiptRequestSchema);
  const { pkg, files } = await load(c.env, userId, c.req.param("id"));
  const options = JSON.parse(pkg.options) as Record<string, unknown>, take = parseTakeSource(pkg.take_source);
  if (pkg.cancelled_at || pkg.status !== "succeeded" || !files.length) throw held("the package has not finished writing every file.");
  if ((await packageExpiry(c.env, pkg)).expired) throw held("it has expired. Export again.");
  if (!take) throw held(options.takeId ? "this older package did not record its take. Export that take again."
    : "it was exported from the live scene. Save a take and export that.");
  if (files.length > MAX_FILES) throw new ApiError(413, `A receipt covers at most ${MAX_FILES} files`);
  const unready = files.filter((f) => f.status !== "succeeded");
  if (unready.length) throw held(`${unready[0].path} was not written.`);
  const missing = request.requires.filter((p) => !files.some((f) => f.path === p));
  if (missing.length) throw held(`${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} required but not in the package.`);
  // Rights cover named files, so that a change expires only the claims on those.
  const rights = request.rights.map((r) => ({ ...r, files: Array.from(new Set(r.files ?? files.map((f) => f.path))).sort() }));
  const strangers = Array.from(new Set(rights.flatMap((r) => r.files))).filter((p) => !files.some((f) => f.path === p));
  if (strangers.length) throw held(`rights are stated for ${strangers.join(", ")}, which ${strangers.length === 1 ? "is" : "are"} not in the package.`);
  if (files.reduce((n, f) => n + (f.size_bytes ?? 0), 0) > MAX_RECEIPT_BYTES) throw new ApiError(413, "The package is too large for one receipt");

  const scene = JSON.parse(pkg.snapshot) as Scene;
  const stored = await inventory(c.env, files, displayUnitsFor(scene));
  if (stored.releases.size > 1) throw held("two releases of Scenographist wrote parts of this package. Export again.");
  // As the release that wrote the files stated them, never worked out again here.
  const saved = await c.env.BUCKET.get(limitationsKey(pkg.r2_prefix));
  if (!saved) throw held("its limitations were not saved when it was written. Export again.");
  const { release, limitations } = packageLimitationsSchema.parse(await saved.json());
  if (!stored.releases.has(release)) throw held("two releases of Scenographist wrote parts of this package. Export again.");
  const profile = options.engineWriterProfile ?? options.ifcWriterProfile ?? options.openingWriterProfile;
  const { takeId: _take, ...settings } = options;
  const body = {
    format: PACKAGE_RECEIPT_FORMAT as typeof PACKAGE_RECEIPT_FORMAT, packageId: pkg.id,
    recipient: request.recipient, purpose: request.purpose, receiver: request.receiver ?? null, requires: request.requires,
    source: { sceneId: pkg.scene_id, revision: take.revision, take: { id: take.id, number: take.number, name: take.name, sha256: await sha256Hex(canonicalJson(scene)) } },
    writer: { release: Array.from(stored.releases)[0], profile: typeof profile === "number" ? profile : null, settingsSha256: await sha256Hex(canonicalJson(settings)) },
    pack: pkg.kind, target: typeof options.target === "string" ? options.target : null,
    units: "scene in metres, Y up; each file states its own", files: stored.files,
    limitations, ...(rights.length ? { rights } : {}),
    receiverResult: "not run" as const, productionApproval: "not given" as const,
  };
  const ended = rights.flatMap((r) => (r.validUntil && r.validUntil < now().slice(0, 10) ? [r.validUntil] : []));
  if (ended.length) throw held(`the rights stated ended on ${ended[0]}.`);
  const content = canonicalJson(body), issued = await sequences(c.env, pkg);
  for (const n of [...issued].reverse()) {
    const earlier = await readReceipt(c.env, pkg, n);
    if (earlier && receiptContent(earlier.receipt) === content && !(await revocation(c.env, pkg, n)))
      return c.json({ ...earlier, reprint: true });
  }
  const receipt = await recorded(c.env, pkg, () => append(c.env, (n) => `${folder(pkg)}${numbered(n)}.json`, (issued.at(-1) ?? 0) + 1,
    (sequence) => packageReceiptSchema.parse({ ...body, sequence, issuedAt: now() })));
  return c.json({ receipt, digest: await receiptDigest(receipt), reprint: false }, 201);
});

app.get(root, async (c) => {
  const { pkg } = await load(c.env, c.get("userId"), c.req.param("id")), issued = await sequences(c.env, pkg);
  const receipts = await Promise.all(issued.map(async (n) => {
    const read = await readReceipt(c.env, pkg, n);
    return { sequence: n, digest: read!.digest, issuedAt: read!.receipt.issuedAt, recipient: read!.receipt.recipient, purpose: read!.receipt.purpose, revoked: await revocation(c.env, pkg, n) };
  }));
  return c.json({ latest: issued.at(-1) ?? null, receipts });
});

/** ?claimsFrom=<package>/<number> also judges an earlier receipt's claims against this one. */
app.get(`${root}/:sequence`, async (c) => {
  const userId = c.get("userId"), sequence = sequenceOf(c.req.param("sequence"));
  const { pkg, files } = await load(c.env, userId, c.req.param("id")), read = await readReceipt(c.env, pkg, sequence);
  if (!read) throw notFound("Receipt not found");
  const stored = await currentDigests(c.env, pkg, files), problems = receiptProblems(read.receipt, stored);
  let made: { claim: PackageClaim; on: PackageReceipt }[] = (await claims(c.env, pkg, sequence)).map((claim) => ({ claim, on: read.receipt }));
  const from = c.req.query("claimsFrom");
  if (from) {
    const [id, n, ...rest] = from.split("/");
    if (!n || rest.length) throw badRequest("claimsFrom is a package and a receipt number, such as exp_1/2");
    const earlier = (await load(c.env, userId, id)).pkg;
    const on = (await readReceipt(c.env, earlier, sequenceOf(n)))?.receipt;
    if (!on) throw notFound("Receipt not found");
    made = [...made, ...(await claims(c.env, earlier, Number(n))).map((claim) => ({ claim, on }))];
  }
  const revoked = await revocation(c.env, pkg, sequence), today = now().slice(0, 10);
  const later = made.length ? await laterReceipt(c.env, pkg, read.receipt) : null;
  return c.json({
    ...read, revoked, problems,
    state: revoked ? "revoked" : problems.length ? "held" : "current",
    claims: made.map(({ claim, on }) => {
      const expired = claimExpiry(claim, read.receipt, today, on);
      if (later) expired.push(...rightsChanged(claim.request.files, read.receipt, later).map((name) => `receipt ${later.sequence} states other rights for ${name}`));
      return { ...claim, state: revoked || problems.length ? "suspended" : expired.length ? "expired" : "current", reasons: expired };
    }),
  });
});

app.post(`${root}/:sequence/claims`, rateLimit("RL_GENERATION"), async (c) => {
  const request = await parseBody(await c.req.json().catch(() => null), claimRequestSchema), sequence = sequenceOf(c.req.param("sequence"));
  const { pkg } = await load(c.env, c.get("userId"), c.req.param("id")), read = await readReceipt(c.env, pkg, sequence);
  if (!read) throw notFound("Receipt not found");
  if (await revocation(c.env, pkg, sequence)) throw new ApiError(409, "This receipt was revoked");
  return c.json(await recorded(c.env, pkg, () => addClaim(c.env, pkg, read, request)), 201);
});

app.post(`${root}/:sequence/revoke`, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { reason?: unknown } | null, sequence = sequenceOf(c.req.param("sequence"));
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (!reason || reason.length > 500) throw badRequest("Give a reason of 1 to 500 characters");
  const { pkg } = await load(c.env, c.get("userId"), c.req.param("id"));
  if (!(await readReceipt(c.env, pkg, sequence))) throw notFound("Receipt not found");
  // The first reason stands; a repeat answers with it.
  await recorded(c.env, pkg, () => c.env.BUCKET.put(`${folder(pkg)}${numbered(sequence)}/revoked.json`, JSON.stringify({ at: now(), reason }), { onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: "application/json" } }));
  return c.json({ sequence, revoked: await revocation(c.env, pkg, sequence) });
});

export default app;
