/**
 * #140 "installer pack sheet linking review comments to the handoff" (#138),
 * traced from what an installer actually downloads. Synthetic fixture only.
 *
 * What the downloaded package holds today: the visitor route sheet's Stop ID
 * and a Source label naming the take by number. It holds no review comment,
 * reviewer name or review link. So the installer can find the right row for a
 * comment only with the owner's review view (`sourceTake.number`, `stopId`)
 * beside it; the package alone does not link to any comment. This pins both
 * halves, with a repeated zone, a removed stop and two takes with the same
 * name, plus restricted and revoked access.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { PackageReadiness } from "../services/export/readiness";
import { parseCsv } from "../services/export/csv";
import type { Scene } from "../../shared/scene";
import type { ReviewStopCarry } from "../../shared/review-stops";
import { experienceOp, type SavedExperiencePlan } from "../../shared/lens/experience/saved";
import { ROUTE_HEADER } from "../../shared/lens/experience/packs";
import { savedPreset } from "../../tests/fixtures/experience/saved-preset";

const NAME = "Walkthrough";
const PRIVATE_BODY = "Synthetic private note: anchor bolt 7 is loose";
const REVIEWER = "Synthetic Reviewer Q";
const ROUTE = "experience/visitor-route.csv";
let owner: TestUser, other: TestUser, scene: Scene, sent: { body: QueueBody }[];
type Take = { id: string; number: number; name: string };

beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser("installer-trace@example.invalid");
  other = await registerUser("not-the-owner@example.invalid");
  const p = await requestAs(owner, "/api/projects", json("POST", { title: "Synthetic", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(owner, `/api/projects/${projectId}/scenes`, json("POST", { title: "Hall" }))).json()) as Scene;
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...([...messages] as { body: QueueBody }[]));
    return {} as QueueSendBatchResponse;
  });
});
afterEach(() => vi.restoreAllMocks());

async function saveTake(plan: SavedExperiencePlan): Promise<Take> {
  scene = (await (await requestAs(owner, `/api/scenes/${scene.id}`)).json()) as Scene;
  expect((await requestAs(owner, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops: [experienceOp(plan)] }))).status).toBe(200);
  const take = await requestAs(owner, `/api/scenes/${scene.id}/takes`, json("POST", { name: NAME }));
  expect(take.status).toBe(201);
  return (await take.json()) as Take;
}
function batch(bodies: QueueBody[]) {
  const messages = bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
  return { queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>;
}
/** The package an installer downloads for one take: every stored file, as bytes. */
async function download(take: Take) {
  sent = [];
  const res = await requestAs(owner, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "stage", options: { takeId: take.id } }));
  expect(res.status).toBe(202);
  const { id } = (await res.json()) as { id: string };
  await handleQueueBatch(batch(sent.map((m) => m.body)), env);
  const r = (await (await requestAs(owner, `/api/exports/${id}/readiness`)).json()) as PackageReadiness;
  expect(r.ready).toBe(true);
  const files = new Map<string, string>();
  for (const f of r.files) {
    const object = await env.BUCKET.get(`users/${owner.id}/exports/${id}/${f.path}`);
    files.set(f.path, new TextDecoder("latin1").decode(await object!.arrayBuffer()));
  }
  const [header, ...rows] = parseCsv(files.get(ROUTE)!);
  expect(header).toEqual(ROUTE_HEADER);
  const at = (r: string[], h: string) => r[ROUTE_HEADER.indexOf(h)];
  return { id, files, rows: rows.map((r) => ({ stopId: at(r, "Stop ID"), stop: Number(at(r, "Stop")), zoneId: at(r, "Zone ID"), revisit: at(r, "Revisit"), source: at(r, "Source") })) };
}
/** The installer's lookup: a row whose Source names the comment's take number, at the comment's stop id. */
const rowFor = (rows: Awaited<ReturnType<typeof download>>["rows"], takeNumber: number, stopId: string) =>
  rows.filter((r) => r.stopId === stopId && r.source.startsWith(`take ${takeNumber} "`));

describe("installer view of review comments on a frozen take (#140, #138)", () => {
  it("finds the commented row only with the owner's review view; the package itself carries no comment", async () => {
    // Take 1: three stops, the entry zone visited twice (stop 1 and stop 3).
    const first = await saveTake(savedPreset(scene));
    const link = await requestAs(owner, `/api/scenes/${scene.id}/review-links`, json("POST", { access: "comment" }));
    expect(link.status).toBe(201);
    const { token, link: { id: linkId } } = (await link.json()) as { token: string; link: { id: string } };
    expect((await request(`/api/review/${token}/comments`, json("POST", { authorName: REVIEWER, body: PRIVATE_BODY, stopId: "stop-return" }))).status).toBe(201);

    // Take 2, with the same name: the revisit stop is removed.
    const plan = savedPreset(scene), route = plan.routes[0], i = route.stopIds.indexOf("stop-return");
    route.stopIds.splice(i, 1);
    route.zoneIds.splice(i, 1);
    const second = await saveTake(plan);
    expect([first.name, second.name]).toEqual([NAME, NAME]);
    expect(second.number).not.toBe(first.number);

    const pkg1 = await download(first), pkg2 = await download(second);

    // No comment text, reviewer name or review token is in any downloaded file.
    for (const pkg of [pkg1, pkg2]) for (const [path, body] of pkg.files) {
      expect(body, path).not.toContain(PRIVATE_BODY);
      expect(body, path).not.toContain(REVIEWER);
      expect(body, path).not.toContain(token);
      expect(body, path).not.toContain(linkId);
    }

    // Same take name, distinct labels: the take number tells the two packages apart.
    expect(pkg1.rows.every((r) => r.source.startsWith(`take ${first.number} "${NAME}"`))).toBe(true);
    expect(pkg2.rows.every((r) => r.source.startsWith(`take ${second.number} "${NAME}"`))).toBe(true);
    // Repeated zone: two rows share zone-entry; only the Stop ID tells them apart.
    expect(pkg1.rows.filter((r) => r.zoneId === "zone-entry").map((r) => [r.stopId, r.stop, r.revisit])).toEqual([["stop-arrival", 1, "no"], ["stop-return", 3, "yes"]]);

    // The owner's review view gives the installer the keys: source take number and stop id.
    const threads = ((await (await requestAs(owner, `/api/scenes/${scene.id}/review`)).json()) as { threads: { stop: ReviewStopCarry | null }[] }).threads;
    const stop = threads.find((t) => t.stop?.id === "stop-return")!.stop!;
    expect(stop).toMatchObject({ zoneId: "zone-entry", number: 3, removed: true, sourceTake: { id: first.id, number: first.number }, latestTake: { id: second.id } });
    // Matched by (take number, stop id): one row in the frozen take's package, none in the revised one.
    expect(rowFor(pkg1.rows, stop.sourceTake!.number, stop.id)).toEqual([expect.objectContaining({ stop: 3, zoneId: "zone-entry", revisit: "yes" })]);
    expect(rowFor(pkg2.rows, stop.sourceTake!.number, stop.id)).toEqual([]);
    expect(pkg2.rows.some((r) => r.stopId === stop.id)).toBe(false);
    // Matching by zone alone would be ambiguous: the entry zone has two rows.
    expect(pkg1.rows.filter((r) => r.zoneId === stop.zoneId)).toHaveLength(2);

    // Restricted: another account cannot read the owner's review threads or download the package.
    expect((await requestAs(other, `/api/scenes/${scene.id}/review`)).status).toBe(404);
    expect((await requestAs(other, `/api/exports/${pkg1.id}/files/${ROUTE}`)).status).toBe(404);
    // Revoked link: the comment is gone from the public link; the owner's download is unchanged and still carries no comment.
    expect((await requestAs(owner, `/api/review-links/${linkId}`, { method: "DELETE" })).status).toBeLessThan(300);
    expect((await request(`/api/review/${token}/comments`)).status).toBe(410);
    const after = await requestAs(owner, `/api/exports/${pkg1.id}/files/${ROUTE}`);
    expect(after.status).toBe(200);
    const text = await after.text();
    expect(text).toBe(pkg1.files.get(ROUTE));
    expect(text).not.toContain(PRIVATE_BODY);
  });
});
