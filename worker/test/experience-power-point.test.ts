/**
 * #47 / #140: a power point entered by the documented convention (an
 * `installation` equipment row on a drawn floor box, `ratedWatts: null`,
 * `powerSource: unknown`, the supply written in notes; #47 comment
 * 7562075115, option (i)) followed through a frozen take into the stored
 * package an installer opens. Synthetic fixture only: no real site, supply
 * or device. No schema change and no owner choice among (i)–(iii) is implied.
 *
 * What it pins down: the notes arrive verbatim, coordinates keep their
 * declared metres whatever the display units, the evidence states are
 * assumed/missing (never measured), and no capacity or load is invented
 * from the notes anywhere in the package.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { PackageReadiness } from "../services/export/readiness";
import { parseCsv } from "../services/export/csv";
import { experienceOp } from "../../shared/lens/experience/saved";
import { GRAPHICS_HEADER } from "../../shared/lens/experience/packs";
import { POWER_AV_HEADER } from "../../shared/lens/experience/power-av";
import { analyzeExperience } from "../../shared/lens/experience/analysis";
import { defaultArchSettings } from "../../shared/lens/arch/schema";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { powerAvObjectInputs, powerAvPlan } from "../../tests/fixtures/experience/power-av";
import { pdfText } from "./pdf-text";

const AV = "experience/power-av-schedule.csv";
/** Authored notes, with a comma, quotes and units the writer must not interpret. */
const NOTES = 'Power point FB-1: 16 A single-phase, 230 V; "check RCD" (synthetic)';
const FLOOR_BOX: SceneObjectInput = {
  id: "floor-box-1", parentId: null, name: "Floor box FB-1", group: "set", role: "", kind: "box", params: {},
  position: { x: 2, y: 0.05, z: 1 }, size: { width: 0.3, height: 0.1, depth: 0.3 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
};
const POWER_POINT = { id: "eq-power-fb1", objectId: "floor-box-1", zoneId: "zone-entry", kind: "installation" as const, ratedWatts: null, powerSource: "unknown" as const, notes: NOTES };

let user: TestUser, scene: Scene, sent: { body: QueueBody }[];
type Take = { id: string; number: number; name: string };
const current = async () => (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
async function setOps(ops: unknown[]) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops }));
  expect(res.status, await res.clone().text()).toBe(200);
  scene = await current();
}
const planWithPowerPoint = (s: Scene, notes = NOTES) => {
  const plan = powerAvPlan(s);
  plan.equipment.push({ ...POWER_POINT, notes });
  return plan;
};

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("power-point@example.invalid");
  const p = await requestAs(user, "/api/projects", json("POST", { title: "Power point", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Synthetic stand", bounds: { width: 20, depth: 12, height: 8 } }))).json()) as Scene;
  await setOps([...powerAvObjectInputs(), FLOOR_BOX].map((object) => ({ type: "add", object })));
  await setOps([experienceOp(planWithPowerPoint(scene))]);
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...([...messages] as { body: QueueBody }[]));
    return {} as QueueSendBatchResponse;
  });
});
afterEach(() => vi.restoreAllMocks());

function batch(bodies: QueueBody[]) {
  const messages = bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
  return { queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>;
}
async function exportPack(options: Record<string, unknown>) {
  sent = [];
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "stage", options }));
  expect(res.status).toBe(202);
  const { id } = (await res.json()) as { id: string };
  await handleQueueBatch(batch(sent.map((m) => m.body)), env);
  return id;
}
/** Every stored object of a package, read from R2 rather than through the writers. */
async function storedFiles(id: string) {
  const prefix = `users/${user.id}/exports/${id}/`;
  const out = new Map<string, Uint8Array>();
  for (const o of (await env.BUCKET.list({ prefix })).objects) out.set(o.key.slice(prefix.length), new Uint8Array(await (await env.BUCKET.get(o.key))!.arrayBuffer()));
  return out;
}
const text = (b: Uint8Array) => new TextDecoder().decode(b);
function avRow(bytes: Uint8Array, device: string) {
  const [head, ...rows] = parseCsv(text(bytes));
  expect(head).toEqual(POWER_AV_HEADER);
  const row = rows.find((r) => r[0] === device);
  expect(row, device).toBeDefined();
  return Object.fromEntries(head.map((h, i) => [h, row![i]])) as Record<string, string>;
}

describe("a power point entered as installation + notes, in a frozen pack (#47, #140)", () => {
  it("reaches the installer verbatim, in metres, assumed/missing, with no capacity or load invented", async () => {
    // Display units switch to imperial before the take: exchange columns must stay in metres.
    await setOps([{ type: "set scene setting", key: "lens-arch", value: { ...defaultArchSettings, units: "imperial" } }]);
    const takeRes = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "Power pass" }));
    expect(takeRes.status).toBe(201);
    const take = (await takeRes.json()) as Take;
    const frozen = scene;
    const id = await exportPack({ takeId: take.id });
    const files = await storedFiles(id);

    // Readiness: the schedule is ready, declares metres and watts, and names the frozen take.
    const r = (await (await requestAs(user, `/api/exports/${id}/readiness`)).json()) as PackageReadiness;
    expect(r.source.take).toMatchObject({ id: take.id, number: take.number, name: "Power pass", revision: frozen.revision });
    expect(r.units.display).toBe("imperial");
    expect(r.files.find((f) => f.path === AV)).toMatchObject({ state: "ready", units: "metres and watts" });

    // The Power/AV schedule row an installer reads.
    const row = avRow(files.get(AV)!, "eq-power-fb1");
    expect(row).toMatchObject({
      "Object ID": "floor-box-1", Device: "Floor box FB-1", Kind: "installation", "Zone ID": "zone-entry",
      "X (m)": "2", "Y (m)": "0.05", "Z (m)": "1",
      "Location evidence": "assumed",
      "Rated power (W)": "", "Power evidence": "missing", "Power basis": "",
      "Throw/range": "Not applicable", "Throw/range min (m)": "", "Throw/range max (m)": "", "Throw/range evidence": "not applicable",
      Notes: NOTES,
      Source: `take ${take.number} "Power pass", scene revision ${frozen.revision}`,
    });
    // Evidence is never measured for it, and the only question is the generic draw-rating one (#47 b).
    expect(Object.values(row)).not.toContain("measured");
    expect(row["Unresolved questions"]).toBe("Rated power (W) for Floor box FB-1 is unknown: supply the manufacturer rating or an owner estimate");
    // The quoted, comma-bearing notes are CSV-quoted in the stored bytes, not split.
    expect(text(files.get(AV)!)).toContain('"Power point FB-1: 16 A single-phase, 230 V; ""check RCD"" (synthetic)"');

    // No capacity is invented: no supply column, and 16 A / 230 V appears only inside the Notes cell.
    expect(POWER_AV_HEADER.some((h) => /supply|capacity|circuit|outlet|power point|amp/i.test(h))).toBe(false);
    // The notes reach exactly two stored files: the schedule and the saved plan (#133), which keeps them as authored.
    expect([...files.keys()].filter((path) => text(files.get(path)!).includes(JSON.stringify(NOTES).slice(1, -1)) || text(files.get(path)!).includes("16 A")).sort())
      .toEqual(["experience/plan.json", AV]);
    const saved = JSON.parse(text(files.get("experience/plan.json")!)) as { units: string; equipment: (typeof POWER_POINT)[] };
    expect(saved.units).toBe("m");
    expect(saved.equipment.find((e) => e.id === POWER_POINT.id)).toEqual(POWER_POINT);
    for (const [path, bytes] of files) {
      if (path.endsWith(".pdf")) continue;
      expect(text(bytes), path).not.toMatch(/3680|3\.68 ?kW/);
    }
    // The power point adds no watts to the saved plan's indicative load.
    const plan = planWithPowerPoint(frozen);
    const without = { ...plan, equipment: plan.equipment.filter((e) => e.id !== POWER_POINT.id) };
    expect(analyzeExperience(plan, frozen).indicativePower.knownRatedWatts).toBe(analyzeExperience(without, frozen).indicativePower.knownRatedWatts);

    // Other installer files: it is not a graphic surface, and the stand drawing carries no capacity text.
    expect(parseCsv(text(files.get("experience/graphics-schedule.csv")!)).map((r) => r[GRAPHICS_HEADER.indexOf("Surface ID")])).not.toContain("eq-power-fb1");
    for (const path of [...files.keys()].filter((p) => p.endsWith(".pdf"))) {
      const { text: pdf } = await pdfText(files.get(path)!);
      expect(pdf, path).not.toContain("16 A");
      expect(pdf, path).not.toMatch(/3680|capacity/i);
    }

    // A live edit of the notes and position after the take leaves the frozen row as it was.
    scene = await current();
    await setOps([{ type: "move", id: "floor-box-1", position: { x: 3, y: 0.05, z: 2 } }]);
    await setOps([experienceOp(planWithPowerPoint(scene, "Power point FB-1: 32 A three-phase (synthetic, live)"))]);
    expect(await storedFiles(id)).toEqual(files);
    const live = avRow((await storedFiles(await exportPack({})))!.get(AV)!, "eq-power-fb1");
    expect(live).toMatchObject({ "X (m)": "3", "Z (m)": "2", Notes: "Power point FB-1: 32 A three-phase (synthetic, live)", "Rated power (W)": "", "Power evidence": "missing" });
    expect(live.Source).toBe(`live scene, revision ${scene.revision}`);
  });
});
