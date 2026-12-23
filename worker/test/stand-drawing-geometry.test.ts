/**
 * #140 / #47: what an installer can recover from a frozen take's stand drawing
 * PDF and graphics schedule CSV, read from the stored files independently of
 * the writers. Synthetic fixture only.
 *
 * The PDF is read with a small content-stream reader written here (inflate,
 * then the `m`/`l`/`S` path, `RG`/`w`/`d` style and `Tm`/`Tj` text operators),
 * not with pdf-lib, which writes it. Every expectation is computed by hand
 * from the fixture below: a 14 × 9 m venue off the scene centre, a 2.5 m grid
 * from an offset origin, a graphic surface offset from the stand, a surface
 * turned 90°, and two surfaces with the same punctuated display name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { PackageReadiness } from "../services/export/readiness";
import { parseCsv } from "../services/export/csv";
import { experienceOp, type SavedExperiencePlan } from "../../shared/lens/experience/saved";
import type { Scene } from "../../shared/scene";
import { primitive } from "./scene-fixtures";

const PDF = "experience/stand-drawing.pdf", CSV = "experience/graphics-schedule.csv";
const DUPLICATE = 'Logo, "A" — main';
const VENUE = { minX: -6, maxX: 8, minZ: -3.5, maxZ: 5.5 };
const GRID = { origin: { x: 0.5, z: -0.25 }, spacing: 2.5 };
// id, name, centre (x, y, z), size (w, h, d), yaw, material
const OBJECTS: [string, string, [number, number, number], [number, number, number], number, string | null][] = [
  ["deck", "Stand deck", [1.3, 0.1, 1.1], [6, 0.2, 3], 0, "oak"],
  ["gfx-a", DUPLICATE, [3.1, 1.6, -0.37], [2.4, 1.2, 0.05], 0, "vinyl-matte"],
  ["gfx-b", DUPLICATE, [-1.45, 1.35, 2.35], [1.6, 2.2, 0.04], 90, "foamex; 5 mm"],
  ["gfx-c", "=SUM(A1)", [0.2, 2.9, 2.55], [3, 0.5, 0.03], 0, null],
];
function plan(): SavedExperiencePlan {
  return {
    version: 1, units: "m", profile: "exhibition-event",
    venue: [{ x: VENUE.minX, z: VENUE.minZ }, { x: VENUE.maxX, z: VENUE.minZ }, { x: VENUE.maxX, z: VENUE.maxZ }, { x: VENUE.minX, z: VENUE.maxZ }],
    grid: GRID,
    zones: [{ id: "zone-stand", name: 'Stand A, "north"', kind: "booth", outline: [{ x: -2, z: -0.5 }, { x: 4.5, z: -0.5 }, { x: 4.5, z: 2.7 }, { x: -2, z: 2.7 }], objectIds: ["deck"], notes: "" }],
    routes: [], pointsOfInterest: [], sequence: [],
    equipment: ["gfx-a", "gfx-b", "gfx-c"].map((objectId, i) => ({ id: `surface-${i + 1}`, objectId, zoneId: "zone-stand", kind: "graphics" as const, ratedWatts: null, powerSource: "unknown" as const, notes: "" })),
  } as SavedExperiencePlan;
}

// ---- An independent reader for the stored PDF ----
type Seg = { a: [number, number]; b: [number, number]; rgb: string; width: number; dash: string };
type Text = { x: number; y: number; text: string };
async function inflate(bytes: Uint8Array) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new TextDecoder("latin1").decode(await new Response(stream).arrayBuffer());
}
async function readPdf(bytes: Uint8Array) {
  const raw = new TextDecoder("latin1").decode(bytes), segs: Seg[] = [], texts: Text[] = [];
  for (const m of raw.matchAll(/<<([^<>]*\/FlateDecode[^<>]*)>>\s*stream\r?\n/g)) {
    if (/\/Type\s*\/(ObjStm|XRef)/.test(m[1])) continue;
    const start = m.index! + m[0].length, length = Number(/\/Length (\d+)/.exec(m[1])![1]);
    const content = await inflate(bytes.subarray(start, start + length));
    let rgb = "0 0 0", width = 1, dash = "", at: [number, number] = [0, 0], tm: [number, number] = [0, 0];
    const stack: string[] = [];
    for (const tok of content.match(/<[0-9A-Fa-f]*>|\[[^\]]*\]|\S+/g) ?? []) {
      if (/^(-?[\d.]+|<.*>|\[.*\])$/.test(tok)) { stack.push(tok); continue; }
      const n = (i: number) => Number(stack[stack.length - i]);
      if (tok === "RG") rgb = stack.slice(-3).join(" ");
      else if (tok === "w") width = n(1);
      else if (tok === "d") dash = stack[stack.length - 2];
      else if (tok === "m") at = [n(2), n(1)];
      else if (tok === "l") { const to: [number, number] = [n(2), n(1)]; segs.push({ a: at, b: to, rgb, width, dash }); at = to; }
      else if (tok === "Tm") tm = [n(2), n(1)];
      else if (tok === "Tj") texts.push({ x: tm[0], y: tm[1], text: stack[stack.length - 1].slice(1, -1).replace(/../g, (h) => String.fromCharCode(parseInt(h, 16))) });
      stack.length = 0;
    }
  }
  return { segs, texts };
}
/** Page points to scene metres, anchored only on the venue's outline and the stated scale. */
function sheetFrame(pdf: Awaited<ReturnType<typeof readPdf>>) {
  const scale = Number(/^Scale 1:(\d+)$/.exec(pdf.texts.find((t) => t.text.startsWith("Scale 1:"))!.text)![1]);
  const k = (72 / 25.4) * (1000 / scale); // points per scene metre
  // The venue outline is the first closed run of solid 1 pt black segments drawn.
  const outline = pdf.segs.filter((s) => s.rgb === "0 0 0" && s.width === 1 && s.dash === "[]").slice(0, 4);
  expect(outline[3].b, "venue outline closes").toEqual(outline[0].a);
  const xs = outline.flatMap((s) => [s.a[0], s.b[0]]), ys = outline.flatMap((s) => [s.a[1], s.b[1]]);
  // The plan is the upper drawing; its north (−Z) edge is the highest outline line.
  const left = Math.min(...xs), top = Math.max(...ys);
  return { scale, k, x: (px: number) => VENUE.minX + (px - left) / k, z: (py: number) => VENUE.minZ + (top - py) / k };
}
const close = (a: number, b: number) => Math.abs(a - b) < 0.001; // 1 mm in scene metres
const r3 = (v: number) => Math.round(v * 1000) / 1000;

let user: TestUser, scene: Scene, sent: { body: QueueBody }[];
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("stand-drawing@example.invalid");
  const p = await requestAs(user, "/api/projects", json("POST", { title: "Stand", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Synthetic stand", bounds: { width: 20, depth: 12, height: 8 } }))).json()) as Scene;
  await setOps(OBJECTS.map(([id, name, [x, y, z], [w, h, d], yaw, material]) => ({
    type: "add", object: primitive("box", id, { name, group: "set", position: { x, y, z }, size: { width: w, height: h, depth: d }, rotation: { x: 0, y: yaw, z: 0 }, material }),
  })));
  await setOps([experienceOp(plan())]);
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...([...messages] as { body: QueueBody }[]));
    return {} as QueueSendBatchResponse;
  });
});
afterEach(() => vi.restoreAllMocks());

const current = async () => (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
async function setOps(ops: unknown[]) {
  scene = await current();
  const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops }));
  expect(res.status, await res.clone().text()).toBe(200);
  scene = await current();
}
async function exported(takeId?: string) {
  sent = [];
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "stage", options: takeId ? { takeId } : {} }));
  expect(res.status).toBe(202);
  const { id } = (await res.json()) as { id: string };
  const messages = sent.map((m, i) => ({ id: `m${i}`, timestamp: new Date(), body: m.body, attempts: 1, ack() {}, retry() {} }));
  await handleQueueBatch({ queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>, env);
  const r = (await (await requestAs(user, `/api/exports/${id}/readiness`)).json()) as PackageReadiness;
  const get = async (path: string) => new Uint8Array(await (await env.BUCKET.get(`users/${user.id}/exports/${id}/${path}`))!.arrayBuffer());
  const pdf = await get(PDF), csv = new TextDecoder().decode(await get(CSV));
  return { readiness: r, pdfBytes: pdf, pdf: await readPdf(pdf), csv };
}
/** Plan rectangles in metres: every closed run of four solid segments of one colour. */
function planRects(pdf: Awaited<ReturnType<typeof readPdf>>, f: ReturnType<typeof sheetFrame>, rgb: string, dash = "[]") {
  const segs = pdf.segs.filter((s) => s.rgb === rgb && s.dash === dash);
  const rects: { minX: number; maxX: number; minZ: number; maxZ: number }[] = [];
  for (let i = 0; i + 3 < segs.length; i++) {
    const run = segs.slice(i, i + 4);
    if (!run.every((s, j) => j === 0 || (s.a[0] === run[j - 1].b[0] && s.a[1] === run[j - 1].b[1]))) continue;
    if (run[3].b[0] !== run[0].a[0] || run[3].b[1] !== run[0].a[1]) continue;
    const xs = run.map((s) => f.x(s.a[0])), zs = run.map((s) => f.z(s.a[1]));
    rects.push({ minX: r3(Math.min(...xs)), maxX: r3(Math.max(...xs)), minZ: r3(Math.min(...zs)), maxZ: r3(Math.max(...zs)) });
  }
  return rects;
}

describe("frozen stand drawing and graphics schedule, read back as an installer would (#140, #47)", () => {
  it("draws the venue, grid, stand and offset surfaces at the stated scale, and keeps them after a live edit", async () => {
    const take = (await (await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "Stand v3" }))).json()) as { id: string; number: number };
    const frozenRevision = scene.revision;
    // Live edit after the take: move and rename the offset surface.
    await setOps([{ type: "move", id: "gfx-a", position: { x: 5.6, y: 1.6, z: -0.37 } }, { type: "rename", id: "gfx-a", name: "Logo moved" }]);
    const frozen = await exported(take.id), live = await exported();
    expect(frozen.readiness.files.find((f) => f.path === PDF)).toMatchObject({ state: "ready", units: expect.stringMatching(/metres/) });

    const f = sheetFrame(frozen.pdf);
    expect(f.scale).toBe(50);
    const text = frozen.pdf.texts.map((t) => t.text);
    expect(text).toContain(`Units: metres · Source: take ${take.number} "Stand v3", scene revision ${frozenRevision} · Venue grid C/R from the saved origin`);

    // Venue: 14 × 9 m, not square, drawn at 1:50.
    const venue = frozen.pdf.segs.filter((s) => s.rgb === "0 0 0" && s.width === 1 && s.dash === "[]").slice(0, 4);
    expect(venue.map((s) => r3(Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) / f.k)).sort()).toEqual([14, 14, 9, 9].sort());

    // Grid: grey dashed lines exactly at origin + n × spacing, labelled C/R by index.
    const grid = frozen.pdf.segs.filter((s) => s.rgb === "0.6 0.6 0.6");
    const columns = grid.filter((s) => s.a[0] === s.b[0]).map((s) => r3(f.x(s.a[0])));
    const rows = grid.filter((s) => s.a[1] === s.b[1]).map((s) => r3(f.z(s.a[1])));
    expect(columns).toEqual([-2, -1, 0, 1, 2, 3].map((c) => r3(GRID.origin.x + c * GRID.spacing)));
    expect(rows).toEqual([-1, 0, 1, 2].map((r) => r3(GRID.origin.z + r * GRID.spacing)));
    for (const c of [-2, 3]) expect(text).toContain(`C${c}`);
    for (const r of [-1, 2]) expect(text).toContain(`R${r}`);
    const spacingPt = frozen.pdf.texts.filter((t) => /^C-?\d$/.test(t.text)).map((t) => t.x);
    for (let i = 1; i < spacingPt.length; i++) expect(close((spacingPt[i] - spacingPt[i - 1]) / f.k, GRID.spacing)).toBe(true);

    // Stand footprint: the deck plus the surfaces, x −1.7 … 4.3, z −0.4 … 3.15 (gfx-b is turned 90°: 1.6 m along Z).
    expect(planRects(frozen.pdf, f, "0 0 0", "[11.338582677165356 2.834645669291339 2.834645669291339 2.834645669291339]")).toEqual([{ minX: -1.7, maxX: 4.3, minZ: -0.4, maxZ: 3.15 }]);
    expect(text).toEqual(expect.arrayContaining(["Stand width 6.00 m", "Stand depth 3.55 m", "Height 3.15 m"]));
    expect(text).toContain("Set-out: stand corner (x -1.70 m, z -0.40 m) is 0.30 m east and 0.15 m north of grid C-1/R0; grid spacing 2.50 m.");

    // Plan outlines of each object, including the offset surface in front of the deck and the turned one.
    const outlines = planRects(frozen.pdf, f, "0.25 0.25 0.25").filter((r) => r.maxZ > VENUE.minZ && r.minZ < VENUE.maxZ && r.minZ > -1 - 1e-9);
    expect(outlines).toEqual(expect.arrayContaining([
      { minX: -1.7, maxX: 4.3, minZ: -0.4, maxZ: 2.6 }, // deck
      { minX: 1.9, maxX: 4.3, minZ: -0.395, maxZ: -0.345 }, // gfx-a, offset 25 mm north of the deck edge
      { minX: -1.47, maxX: -1.43, minZ: 1.55, maxZ: 3.15 }, // gfx-b, yaw 90
      { minX: -1.3, maxX: 1.7, minZ: 2.535, maxZ: 2.565 }, // gfx-c
    ]));

    // The drawing labels surfaces by display name only (WinAnsi: "—" becomes "-"), so the two "Logo" surfaces
    // read the same on the sheet. Their schedule row still finds exactly one drawn outline by its X/Z centre.
    expect(frozen.pdf.texts.filter((t) => t.text === 'Logo, "A" - main')).toHaveLength(4); // 2 plan + 2 elevation labels
    expect(frozen.pdf.texts.some((t) => t.text.includes("surface-") || t.text.includes("gfx-"))).toBe(false);
    const [header, ...schedule] = parseCsv(frozen.csv), col = (r: string[], h: string) => Number(r[header.indexOf(h)]);
    for (const row of schedule) {
      const hits = outlines.filter((o) => close((o.minX + o.maxX) / 2, col(row, "X (m)")) && close((o.minZ + o.maxZ) / 2, col(row, "Z (m)")));
      expect(hits, row[0]).toHaveLength(1);
    }

    // Front elevation (looking north): the ground line is the long black line below the plan; heights are from it.
    const below = f.z(venue[2].a[1]) > VENUE.maxZ - 1e-6 ? venue[2].a[1] : Math.min(...venue.map((s) => s.a[1]));
    const grounds = frozen.pdf.segs.filter((s) => s.rgb === "0 0 0" && s.width === 1 && s.dash === "[]" && s.a[1] === s.b[1] && s.a[1] < below
      && close(f.x(Math.min(s.a[0], s.b[0])), VENUE.minX) && close(f.x(Math.max(s.a[0], s.b[0])), VENUE.maxX));
    expect(grounds).toHaveLength(1);
    const ground = grounds[0];
    // Closed elevation rectangles below the plan: X across, height above the ground line.
    const elevation = planRects({ ...frozen.pdf, segs: frozen.pdf.segs.filter((s) => s.a[1] < below) }, f, "0.25 0.25 0.25");
    const box = (x0: number, x1: number) => {
      const hit = elevation.filter((r) => close(r.minX, x0) && close(r.maxX, x1));
      expect(hit, `${x0}…${x1}`).toHaveLength(1);
      // planRects reads Z = (top − y)/k from the plan's top edge; height above ground is the difference from the ground line.
      const g = f.z(ground.a[1]);
      return [r3(g - hit[0].maxZ), r3(g - hit[0].minZ)];
    };
    expect(box(1.9, 4.3)).toEqual([1, 2.2]); // gfx-a: 1.6 ± 0.6
    expect(box(-1.3, 1.7)).toEqual([2.65, 3.15]); // gfx-c: 2.9 ± 0.25

    // After the live edit the frozen take's drawing is unchanged; the live drawing moves the surface.
    const again = await exported(take.id);
    expect(again.pdfBytes).toEqual(frozen.pdfBytes);
    const lf = sheetFrame(live.pdf);
    expect(planRects(live.pdf, lf, "0.25 0.25 0.25")).toEqual(expect.arrayContaining([{ minX: 4.4, maxX: 6.8, minZ: -0.395, maxZ: -0.345 }]));
    expect(live.pdf.texts.map((t) => t.text)).toContain("Stand width 8.50 m");
    expect(live.pdf.texts.some((t) => t.text.includes("live scene"))).toBe(true);
  });

  it("schedules each surface by stable id with its size, material and placement, through duplicate names and punctuation", async () => {
    const take = (await (await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "Stand v3" }))).json()) as { id: string; number: number };
    const frozenRevision = scene.revision;
    await setOps([{ type: "move", id: "gfx-a", position: { x: 5.6, y: 1.6, z: -0.37 } }, { type: "rename", id: "gfx-a", name: "Logo moved" }]);
    const frozen = await exported(take.id), live = await exported();
    const [header, ...rows] = parseCsv(frozen.csv);
    expect(rows.every((r) => r.length === header.length)).toBe(true);
    const table = rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
    expect(table.map((r) => [r["Surface ID"], r["Object ID"], r.Surface])).toEqual([
      ["surface-1", "gfx-a", DUPLICATE], ["surface-2", "gfx-b", DUPLICATE], ["surface-3", "gfx-c", "'=SUM(A1)"],
    ]);
    expect(table.map((r) => [r["Width (m)"], r["Height (m)"], r["Depth (m)"], r["Material key"], r["Yaw (deg)"]])).toEqual([
      ["2.4", "1.2", "0.05", "vinyl-matte", "0"], ["1.6", "2.2", "0.04", "foamex; 5 mm", "90"], ["3", "0.5", "0.03", "", "0"],
    ]);
    expect(table.map((r) => [r["X (m)"], r["Y (m)"], r["Z (m)"], r.Grid, r["Grid offset X (m)"], r["Grid offset Z (m)"]])).toEqual([
      ["3.1", "1.6", "-0.37", "C1/R0", "0.1", "-0.12"], ["-1.45", "1.35", "2.35", "C-1/R1", "0.55", "0.1"], ["0.2", "2.9", "2.55", "C0/R1", "-0.3", "0.3"],
    ]);
    expect(new Set(table.map((r) => r.Zone))).toEqual(new Set(['Stand A, "north"']));
    expect(new Set(table.map((r) => r.Source))).toEqual(new Set([`take ${take.number} "Stand v3", scene revision ${frozenRevision}`]));
    // The live schedule moves and renames surface-1 under the same id; the frozen one does not.
    const liveRow = parseCsv(live.csv).find((r) => r[0] === "surface-1")!;
    expect([liveRow[2], liveRow[10]]).toEqual(["Logo moved", "5.6"]);
    expect(table[0]["X (m)"]).toBe("3.1");
  });
});
