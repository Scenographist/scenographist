// Package receipts (#559): issue, reprint, hold, claim, revoke and offline check.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene } from "./scene-fixtures";
import { obj } from "./lens-helpers";
import { handleQueueBatch, type QueueBody } from "../queue";
import { WRITER_RELEASE } from "../services/export/handler";
import { claimExpiry, packageClaimSchema, statedFormat, verifyPackageReceipt, type PackageReceipt } from "../../shared/export/package-receipt";
import type { Scene, SceneOp } from "../../shared/scene";

let user: TestUser, other: TestUser, scene: Scene, take: string, queued: QueueBody[];
const run = async () => {
  while (queued.length) {
    const messages = queued.splice(0).map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
    await handleQueueBatch({ queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>, env);
  }
};
const post = (path: string, body: object, as = user) => requestAs(as, path, json("POST", body));
async function pack(options: object = { takeId: take }, kind = "bim", write = true) {
  const res = await post(`/api/scenes/${scene.id}/exports`, { kind, options });
  expect(res.status).toBe(202);
  const { id } = (await res.json()) as { id: string };
  if (write) await run();
  return id;
}
const ask = { recipient: "Workshop", purpose: "Set out walls" };
const issue = (id: string, over: object = {}) => post(`/api/exports/${id}/receipts`, { ...ask, ...over });
type Issued = { receipt: PackageReceipt; digest: string; reprint: boolean };
const issued = async (id: string, over: object = {}) => (await (await issue(id, over)).json()) as Issued;
const read = async (id: string, n = 1, query = "") => (await (await requestAs(user, `/api/exports/${id}/receipts/${n}${query}`)).json()) as
  { state: string; problems: string[]; revoked: unknown; claims: { state: string; reasons: string[]; request: { aspect: string } }[] };
const keyOf = async (id: string, path: string) => (await env.DB.prepare("SELECT r2_key FROM export_files WHERE package_id = ? AND path = ?").bind(id, path).first<string>("r2_key"))!;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("receipts@example.test");
  other = await registerUser("receipts-other@example.test");
  queued = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    for (const m of messages) queued.push(m.body as QueueBody);
    return {} as QueueSendBatchResponse;
  });
  scene = await createScene(user);
  const { provenance: _p, ...deck } = obj("deck", { name: "Deck", size: { width: 2, depth: 2, height: 1 }, position: { x: 0, y: 0.5, z: 0 } });
  expect((await edit(user, scene.id, [{ type: "add", object: deck } as SceneOp])).status).toBe(200);
  scene = await getScene(user, scene.id);
  take = ((await (await post(`/api/scenes/${scene.id}/takes`, { name: "Opening" })).json()) as { id: string }).id;
});
afterEach(() => vi.restoreAllMocks());

describe("issuing", () => {
  it("names the take, recipient, purpose, writer, units, limits and every file as stored, and claims no receiver", async () => {
    const id = await pack(), res = await issue(id, { receiver: { application: "Bonsai", version: "0.8.4" } });
    expect(res.status).toBe(201);
    const { receipt, digest } = (await res.json()) as Issued;
    expect(receipt).toMatchObject({
      packageId: id, sequence: 1, ...ask, receiver: { application: "Bonsai", version: "0.8.4" },
      source: { sceneId: scene.id, revision: scene.revision, take: { id: take, name: "Opening", sha256: expect.stringMatching(/^[a-f0-9]{64}$/) } },
      receiverResult: "not run", productionApproval: "not given",
    });
    expect(receipt.limitations.join(" ")).toContain("IFC");
    expect(Object.fromEntries(receipt.files.map((f) => [f.path, [f.format, f.units]]))).toMatchObject({
      "bim/scene.ifc": ["IFC4", "metres, Z up"], "bim/scene.dxf": ["DXF AC1009", "metres, Z up"], "bim/schedule.csv": ["CSV, version not stated in the file", "metres"],
    });
    // The download, checked with nothing but the receipt and its digest.
    const files = new Map<string, Uint8Array>();
    for (const f of receipt.files) files.set(f.path, new Uint8Array(await (await requestAs(user, `/api/exports/${id}/files/${f.path}`)).arrayBuffer()));
    expect(await verifyPackageReceipt(receipt, digest, files)).toMatchObject({ ok: true, problems: [] });
    const swapped = files.get("bim/scene.dxf")!.slice();
    swapped[swapped.length - 3] ^= 1;
    files.set("bim/scene.dxf", swapped).set("extra.txt", new Uint8Array(1)).delete("bim/schedule.csv");
    expect((await verifyPackageReceipt(receipt, digest, files)).problems).toEqual([
      "bim/scene.dxf: contents differ from the receipt", "bim/schedule.csv: missing", "extra.txt: not on the receipt",
    ]);
    await expect(verifyPackageReceipt({ ...receipt, purpose: "Fabrication" }, digest, files)).rejects.toThrow("does not match the digest");
  });

  it("gives a repeat the same receipt, another purpose the next number, and orders two issued at once", async () => {
    const id = await pack(), first = await issued(id);
    const again = await issue(id);
    expect([again.status, await again.json()]).toEqual([200, { ...first, reprint: true }]);
    vi.setSystemTime(new Date());
    const both = await Promise.all([issued(id, { purpose: "Cost" }), issued(id, { purpose: "Review" })]);
    vi.useRealTimers();
    expect(both[0].receipt.issuedAt).toBe(both[1].receipt.issuedAt);
    expect(both.map((r) => r.receipt.sequence).sort()).toEqual([2, 3]);
    const list = (await (await requestAs(user, `/api/exports/${id}/receipts`)).json()) as { latest: number; receipts: { sequence: number }[] };
    expect([list.latest, list.receipts.map((r) => r.sequence)]).toEqual([3, [1, 2, 3]]);
  });

  it("repeats the limitations saved with the files, whatever a later release would say", async () => {
    const id = await pack(), key = (await keyOf(id, "bim/scene.dxf")).replace("bim/scene.dxf", "limitations.json");
    const saved = (await (await env.BUCKET.get(key))!.json()) as { release: string | null; limitations: string[] };
    expect((await issued(id)).receipt.limitations).toEqual(saved.limitations);
    // Stands for a package an older release wrote, with its own wording.
    const old = await pack(), oldKey = (await keyOf(old, "bim/scene.dxf")).replace("bim/scene.dxf", "limitations.json");
    await env.BUCKET.put(oldKey, JSON.stringify({ ...saved, limitations: ["As the older release put it"] }));
    const first = await issued(old);
    expect(first.receipt.limitations).toEqual(["As the older release put it"]);
    expect(await issued(old)).toEqual({ ...first, reprint: true });
    await env.BUCKET.put(oldKey, JSON.stringify({ release: "another", limitations: [] }));
    expect(((await (await issue(old, { purpose: "Cost" })).json()) as { error: string }).error).toContain("two releases");
    await env.BUCKET.delete(oldKey);
    expect(((await (await issue(old, { purpose: "Cost" })).json()) as { error: string }).error).toContain("limitations were not saved");
  });

  it("keeps the take the package was made from through a rename and a later edit", async () => {
    const id = await pack({ takeId: take }, "bim", false), rest = queued.splice(1);
    await run();
    expect((await requestAs(user, `/api/takes/${take}`, json("PATCH", { name: "Renamed" }))).status).toBe(200);
    expect((await edit(user, scene.id, [{ type: "remove", id: "deck" }])).status).toBe(200);
    queued.push(...rest);
    await run();
    expect((await issued(id)).receipt.source).toMatchObject({ revision: scene.revision, take: { name: "Opening" } });
  });

  it("holds an unfinished package, a live-scene package, a missing requirement and parts from two releases", async () => {
    const reason = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];
    const waiting = await pack({ takeId: take }, "bim", false);
    expect(await reason(await issue(waiting))).toEqual([409, "No receipt: the package has not finished writing every file."]);
    await run();
    expect(await reason(await issue(await pack({})))).toEqual([409, "No receipt: it was exported from the live scene. Save a take and export that."]);
    expect(await reason(await issue(waiting, { requires: ["bim/scene.ifc", "bim/plan.pdf"] }))).toEqual([409, "No receipt: bim/plan.pdf is required but not in the package."]);
    const key = await keyOf(waiting, "bim/scene.dxf"), bytes = await (await env.BUCKET.get(key))!.arrayBuffer();
    await env.BUCKET.put(key, bytes, { customMetadata: { [WRITER_RELEASE]: "later" } });
    expect(await reason(await issue(waiting))).toEqual([409, "No receipt: two releases of Scenographist wrote parts of this package. Export again."]);
    await env.BUCKET.delete(key);
    expect(await reason(await issue(waiting))).toEqual([409, "No receipt: bim/scene.dxf is no longer stored. Export again."]);
    expect((await env.BUCKET.list({ prefix: key.replace("bim/scene.dxf", "receipts/") })).objects).toEqual([]);
  });

  it("belongs to the package's owner", async () => {
    const id = await pack();
    await issued(id);
    expect((await issue(id, {})).status).toBe(200);
    expect((await post(`/api/exports/${id}/receipts`, ask, other)).status).toBe(404);
    for (const path of ["", "/1"]) expect((await requestAs(other, `/api/exports/${id}/receipts${path}`)).status).toBe(404);
    for (const n of ["0", "2", "1e3", "abc"]) expect((await requestAs(user, `/api/exports/${id}/receipts/${n}`)).status).toBe(404);
  });
});

describe("after issue", () => {
  const claim = (over: object = {}) => ({
    aspect: "geometry", files: ["bim/scene.ifc"], receiver: { application: "IfcOpenShell", version: "0.9.0", environment: "Linux" },
    test: "Compared wall extents", result: "passed", observedLoss: "None in geometry", evidence: "software", reviewer: "Export check", ...over,
  });

  it("finds a same-size substitution when the receipt is read, and suspends what was claimed", async () => {
    const id = await pack();
    await issued(id);
    expect((await post(`/api/exports/${id}/receipts/1/claims`, claim())).status).toBe(201);
    expect(await read(id)).toMatchObject({ state: "current", problems: [], claims: [{ state: "current" }] });
    const key = await keyOf(id, "bim/scene.ifc"), bytes = new Uint8Array(await (await env.BUCKET.get(key))!.arrayBuffer());
    bytes[bytes.length - 40] ^= 1;
    await env.BUCKET.put(key, bytes);
    expect(await read(id)).toMatchObject({ state: "held", problems: ["bim/scene.ifc: contents differ from the receipt"], claims: [{ state: "suspended" }] });
  });

  it("keeps a claim to its own aspect and files, and expires only those that a new package changes", async () => {
    const first = await pack();
    await issued(first);
    for (const c of [claim(), claim({ aspect: "schedule", files: ["bim/schedule.csv"] }), claim({ aspect: "metadata", files: ["bim/scene.dxf"], validUntil: "2020-01-01" })])
      expect((await post(`/api/exports/${first}/receipts/1/claims`, c)).status).toBe(201);
    expect((await read(first)).claims.map((c) => [c.request.aspect, c.state])).toEqual([["geometry", "current"], ["schedule", "current"], ["metadata", "expired"]]);
    expect((await post(`/api/exports/${first}/receipts/1/claims`, claim({ files: ["bim/plan.pdf"] }))).status).toBe(400);
    expect((await post(`/api/exports/${first}/receipts/1/claims`, claim({ evidence: "certified" }))).status).toBe(400);

    // Moving the deck changes its place in the IFC, and nothing in the schedule.
    expect((await edit(user, scene.id, [{ type: "move", id: "deck", position: { x: 1, y: 0.5, z: 0 } }])).status).toBe(200);
    take = ((await (await post(`/api/scenes/${scene.id}/takes`, { name: "Second" })).json()) as { id: string }).id;
    const second = await pack({ takeId: take });
    await issued(second);
    const judged = (await read(second, 1, `?claimsFrom=${first}/1`)).claims;
    expect(judged.map((c) => [c.request.aspect, c.state])).toEqual([["geometry", "expired"], ["schedule", "current"], ["metadata", "expired"]]);
    expect(judged[0].reasons).toEqual(["bim/scene.ifc has changed"]);

    await issued(second, { receiver: { application: "IfcOpenShell", version: "0.10.0" } });
    expect((await read(second, 2, `?claimsFrom=${first}/1`)).claims[1].reasons).toEqual(["it was made in IfcOpenShell 0.9.0, not IfcOpenShell 0.10.0"]);
  });

  it("expires a claim for each thing it was made under, and gives that one reason (#559)", async () => {
    const receiver = { application: "IfcOpenShell", version: "0.9.0", environment: "Ubuntu 24.04" };
    const first = await pack(), { receipt } = await issued(first, { receiver });
    const made = packageClaimSchema.parse(await (await post(`/api/exports/${first}/receipts/1/claims`, claim({ receiver, validUntil: "2030-01-01" }))).json());
    const today = "2026-12-27", writer = (over: object) => ({ ...receipt, writer: { ...receipt.writer, ...over } });
    expect(claimExpiry(made, receipt, today)).toEqual([]);
    expect(claimExpiry(made, writer({ profile: receipt.writer.profile! + 1 }), today)).toEqual(["the writer profile has changed"]);
    expect(claimExpiry(made, writer({ settingsSha256: "0".repeat(64) }), today)).toEqual(["the export settings have changed"]);
    expect(claimExpiry(made, { ...receipt, receiver: { ...receiver, environment: "Windows 11" } }, today)).toEqual(["it was made on Ubuntu 24.04, not Windows 11"]);
    expect(claimExpiry(made, { ...receipt, receiver: { ...receiver, application: "Bonsai" } }, today)).toEqual(["it was made in IfcOpenShell 0.9.0, not Bonsai 0.9.0"]);
    expect(claimExpiry(made, receipt, "2030-01-02")).toEqual(["it was valid until 2030-01-01"]);

    // The same take with another option: the IFC is the same bytes, and the claim still has to be made again.
    const second = await pack({ takeId: take, usdProfile: "look-v1" });
    expect((await issued(second, { receiver })).receipt.files.find((f) => f.path === "bim/scene.ifc")).toEqual(receipt.files.find((f) => f.path === "bim/scene.ifc"));
    expect((await read(second, 1, `?claimsFrom=${first}/1`)).claims).toMatchObject([{ state: "expired", reasons: ["the export settings have changed"] }]);
  });

  it("states rights for named files, and expires only the claims on those when they change or end (#559)", async () => {
    const id = await pack(), ifc = "bim/scene.ifc", rights = (statement: string, validUntil?: string) => ({ rights: [{ files: [ifc], statement, ...(validUntil && { validUntil }) }] });
    const plain = await issued(id);
    // Unchanged for a receipt that states none, so its digest is what an earlier release gives.
    expect("rights" in plain.receipt).toBe(false);
    const licensed = await issued(id, rights("Licence 12, tour only", "2099-06-30"));
    expect(licensed).toMatchObject({ reprint: false, receipt: { sequence: 2, rights: [{ files: [ifc], statement: "Licence 12, tour only", validUntil: "2099-06-30" }] } });
    expect(await issued(id, rights("Licence 12, tour only", "2099-06-30"))).toMatchObject({ reprint: true, digest: licensed.digest });
    for (const n of [1, 2]) for (const c of [claim(), claim({ aspect: "schedule", files: ["bim/schedule.csv"] })])
      expect((await post(`/api/exports/${id}/receipts/${n}/claims`, c)).status).toBe(201);
    const states = async (n: number, query = "") => (await read(id, n, query)).claims.map((c) => [c.request.aspect, c.state, ...c.reasons]);
    const schedule = ["schedule", "current"];
    // First stated after the check on receipt 1: that check was made without them.
    expect(await states(1)).toEqual([["geometry", "expired", `receipt 2 states other rights for ${ifc}`], schedule]);
    expect(await states(2)).toEqual([["geometry", "current"], schedule]);
    expect(await states(2, `?claimsFrom=${id}/1`)).toEqual([["geometry", "current"], schedule, ["geometry", "expired", `the rights stated for ${ifc} have changed`], schedule]);

    // Another recipient's terms are their own. The same recipient's new terms count until they are revoked.
    await issued(id, { ...rights("Licence 40"), recipient: "Venue" });
    expect(await states(2)).toEqual([["geometry", "current"], schedule]);
    await issued(id, rights("Licence 12 withdrawn, preview only"));
    expect(await states(2)).toEqual([["geometry", "expired", `receipt 4 states other rights for ${ifc}`], schedule]);
    await post(`/api/exports/${id}/receipts/4/revoke`, { reason: "Typed in error" });
    expect(await states(2)).toEqual([["geometry", "current"], schedule]);

    const made = packageClaimSchema.parse({ request: claim(), recordedAt: "2026-12-27T00:00:00.000Z", basis: { receipt: licensed.digest, files: { [ifc]: licensed.receipt.files.find((f) => f.path === ifc)!.sha256 }, settingsSha256: licensed.receipt.writer.settingsSha256, profile: licensed.receipt.writer.profile } });
    expect(claimExpiry(made, licensed.receipt, "2099-06-30")).toEqual([]);
    expect(claimExpiry(made, licensed.receipt, "2099-07-01")).toEqual([`the rights stated for ${ifc} ended on 2099-06-30`]);
    expect(claimExpiry(made, plain.receipt, "2026-12-27", licensed.receipt)).toEqual([`the rights stated for ${ifc} have changed`]);
  });

  it("covers every file when none are named, and refuses rights that ended, name nothing or name another file (#559)", async () => {
    const id = await pack(), { receipt } = await issued(id, { rights: [{ statement: "Our own work" }] });
    expect(receipt.rights).toEqual([{ statement: "Our own work", files: receipt.files.map((f) => f.path).sort() }]);
    const refused = async (rights: object[]) => { const res = await issue(id, { rights }); return [res.status, ((await res.json()) as { error: string }).error]; };
    expect(await refused([{ statement: "Licence 1", validUntil: "2020-01-01" }])).toEqual([409, "No receipt: the rights stated ended on 2020-01-01."]);
    expect(await refused([{ statement: "Licence 1", files: ["bim/plan.pdf"] }])).toEqual([409, "No receipt: rights are stated for bim/plan.pdf, which is not in the package."]);
    expect((await refused([{ statement: " ", validUntil: "2099-01-01" }]))[0]).toBe(400);
  });

  it("revokes once, keeps the record, and issues a new receipt afterwards", async () => {
    const id = await pack(), first = await issued(id);
    expect((await post(`/api/exports/${id}/receipts/1/revoke`, {})).status).toBe(400);
    for (const reason of ["Wrong recipient", "Second thoughts"])
      expect(await (await post(`/api/exports/${id}/receipts/1/revoke`, { reason })).json()).toMatchObject({ revoked: { reason: "Wrong recipient" } });
    expect(await read(id)).toMatchObject({ state: "revoked", digest: first.digest });
    expect((await post(`/api/exports/${id}/receipts/1/claims`, claim())).status).toBe(409);
    expect(await issued(id)).toMatchObject({ reprint: false, receipt: { sequence: 2 } });
  });
});

it("reads a format's version from the bytes, and says when a file does not state one", () => {
  const text = (s: string) => new TextEncoder().encode(s);
  expect(statedFormat("a.usda", text("#usda 1.0\n"))).toBe("USD text 1.0");
  expect(statedFormat("a.pdf", text("%PDF-1.7\n"))).toBe("PDF 1.7");
  expect(statedFormat("a.json", text('{"format":"scenographist.x/1"}'))).toBe("JSON scenographist.x/1");
  expect(statedFormat("a.glb", new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]))).toBe("glTF binary 2");
  expect(statedFormat("a.mvr", new Uint8Array(4), () => text('<GeneralSceneDescription verMajor="1" verMinor="6">'))).toBe("MVR 1.6");
  for (const name of ["a.glb", "a.ifc", "a.mvr", "a.ply"]) expect(statedFormat(name, text("nothing"))).toBe(`${name.slice(2).toUpperCase()}, version not stated in the file`);
});

it("says that an older package did not record its take, not that it came from the live scene", async () => {
  const id = await pack();
  await env.DB.prepare("UPDATE export_packages SET take_source = NULL WHERE id = ?").bind(id).run();
  const got = (await (await requestAs(user, `/api/exports/${id}`)).json()) as { source: { take: { recorded: boolean } } };
  expect(got.source.take.recorded).toBe(false);
  const res = await issue(id);
  expect(res.status).toBe(409);
  expect(await res.text()).toContain("did not record its take");
});
