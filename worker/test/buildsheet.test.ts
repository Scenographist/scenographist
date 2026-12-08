import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { registerUser, requestAs, json, resetDatabase, type TestUser } from "./helpers";
import { writeScene } from "../services/scene";
import { TEMPLATES, steppedPlatformProblem } from "../services/buildsheet/templates";
import { cutListCsv } from "../services/buildsheet/csv";
import { explodedShapes } from "../services/buildsheet/views";
import { stepFile, stepReal } from "../services/buildsheet/step";
import { PDFDocument } from "pdf-lib";
import { defaultBlockoutSettings, type Scene, type SceneObjectInput } from "../../shared/scene";

const object = (over: Partial<SceneObjectInput> = {}): SceneObjectInput => ({
  id: "platform-a",
  parentId: null,
  name: "Platform A",
  group: "set",
  role: "platform",
  kind: "platform",
  params: { deckThickness: 0.1 },
  position: { x: 0, y: 0.5, z: 0 },
  size: { width: 4, depth: 3, height: 1 },
  rotation: { x: 0, y: 0, z: 0 },
  status: "blockout",
  asset: null,
  material: null,
  notes: null,
  visible: true,
  locked: false,
  ...over,
});

let user: TestUser, other: TestUser, scene: Scene;
const sheetUrl = (objectId: string, suffix = "") =>
  `/api/scenes/${scene.id}/objects/${objectId}/build-sheet${suffix}`;

async function snapshot() {
  return (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
}
async function addObjects(objects: SceneObjectInput[], origin: "drawn" | "generated asset" = "drawn") {
  const current = await snapshot();
  const res = await writeScene(
    env,
    user.id,
    scene.id,
    { baseRevision: current.revision, ops: objects.map((o) => ({ type: "add" as const, object: o })) },
    "test",
    origin,
  );
  expect(res.status).toBe(200);
}
function parseCsv(text: string) {
  const rows: string[][] = [];
  for (const line of text.trim().split("\r\n")) {
    const cells: string[] = [];
    let cur = "",
      quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') (cur += '"'), i++;
        else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") cells.push(cur), (cur = "");
      else cur += ch;
    }
    cells.push(cur);
    rows.push(cells);
  }
  return rows;
}
async function counts() {
  const jobs = await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{ n: number }>();
  return jobs!.n;
}

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("builder@example.test");
  other = await registerUser("other-builder@example.test");
  const p = await requestAs(
    user,
    "/api/projects",
    json("POST", { title: "Orbital Opera", category: "stage-design", chatType: "concept" }),
  );
  const projectId = ((await p.json()) as { id: string }).id;
  const s = await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Orbital Opera" }));
  scene = (await s.json()) as Scene;
});

describe("build sheet templates", () => {
  it("exports a deck-only platform without a degenerate frame solid", () => {
    const p = TEMPLATES.platform({ kind: "platform", size: { width: .5, depth: .25, height: .018 },
      params: { deckThickness: .018 }, material: null });
    expect(p.primitives.map(part => part.name)).toEqual(["Deck"]);
    expect(p.parts.map(part => part.name)).toEqual(["Deck"]);
    const text = stepFile({ name: "Deck only", primitives: p.primitives, timestamp: "2026-12-08T00:00:00Z" });
    expect(text.match(/MANIFOLD_SOLID_BREP/g)).toHaveLength(1);
  });
  it("stepped platform yields fixed parts, sizes and totals", () => {
    const r = TEMPLATES.stepped_platform({
      kind: "stepped_platform",
      size: { width: 2, depth: 2, height: 0.6 },
      params: { steps: 3, treadDepth: 0.3, riserHeight: 0.2, thickness: 0.018 },
      material: null,
    });
    expect(r.parts.map((p) => [p.name, p.quantity, p.lengthM, p.widthM])).toEqual([
      ["Tread", 3, 2, 0.3],
      ["Riser", 3, 2, 0.2],
      ["Top deck", 1, 2, 1.1],
      ["Side panel", 2, 2, 0.6],
      ["Back panel", 1, 2, 0.6],
    ]);
    // 1.8 + 1.2 + 2.2 + 2.4 + 1.2 = 8.8 m2 -> 3 sheets of 2.9768 m2
    expect(r.totals.sheetAreaM2).toBe(8.8);
    expect(r.totals.sheets).toBe(3);
    expect(r.totals.weightKg).toBeCloseTo(8.8 * 0.018 * 600, 1);
    expect(r.dimensions.map((d) => d.key)).toEqual([
      "overall_width",
      "overall_depth",
      "overall_height",
      "tread_depth",
      "riser_height",
      "thickness",
    ]);
  });
  it("rejects riser height times steps beyond the overall height", () => {
    expect(
      steppedPlatformProblem({ size: { width: 2, depth: 2, height: 0.5 }, steps: 3, treadDepth: 0.3, riserHeight: 0.2, thickness: 0.018 }),
    ).toMatch(/overall height/);
  });
  it("platform reads #7 deckThickness; stair reads riser and going", () => {
    const p = TEMPLATES.platform({ kind: "platform", size: { width: 4, depth: 3, height: 1 }, params: { deckThickness: 0.1 }, material: null });
    expect(p.dimensions.find((d) => d.key === "deck_thickness")!.valueM).toBe(0.1);
    expect(p.parts.find((x) => x.name === "Deck")!.thicknessM).toBe(0.1);
    expect(p.parts.find((x) => x.name === "Front and back rail")!.widthM).toBeCloseTo(0.9, 9);
    const s = TEMPLATES.stair({ kind: "stair", size: { width: 1, depth: 1.25, height: 1 }, params: { riser: 0.2, going: 0.25 }, material: null });
    expect(s.parts.find((x) => x.name === "Tread")!.quantity).toBe(5);
    expect(s.dimensions.find((d) => d.key === "tread_depth")!.valueM).toBe(0.25);
    expect(s.dimensions.find((d) => d.key === "riser_height")!.valueM).toBe(0.2);
  });
});

describe("build sheet routes", () => {
  it("visual-only object is blocked and offers no files", async () => {
    await addObjects([object({ id: "gen", kind: "box", params: {}, name: "Generated" })], "generated asset");
    const res = await requestAs(user, sheetUrl("gen"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { state: string; reason: string };
    expect(body.state).toBe("blocked");
    expect(body.reason).toMatch(/visual only/);
    expect((await requestAs(user, sheetUrl("gen", ".csv"))).status).toBe(409);
    expect((await requestAs(user, sheetUrl("gen", ".pdf"))).status).toBe(409);
  });

  it("exact platform and stair get sheets on first GET without the object changing", async () => {
    await addObjects([
      object(),
      object({ id: "stair-a", name: "Stair A", kind: "stair", params: { riser: 0.2, going: 0.25 }, position: { x: 0, y: 0.5, z: 5 }, size: { width: 1, depth: 1.25, height: 1 } }),
    ]);
    const before = await snapshot();
    const res = await requestAs(user, sheetUrl("platform-a"));
    const sheet = (await res.json()) as any;
    expect(sheet.state).toBe("ready");
    expect(sheet.dimensions.slice(0, 3).map((d: any) => Math.round(d.valueM * 1000))).toEqual([4000, 3000, 1000]);
    expect(sheet.dimensions.every((d: any) => d.checked === false)).toBe(true);
    expect(sheet.piece.fidelity).toBe("exact");
    // A new scene starts with its first take (#10); the title block names it.
    expect(sheet.takeName).toBe("Take 1");
    expect(sheet.step.available).toBe(true); // #33: exact template pieces get STEP
    const stair = (await (await requestAs(user, sheetUrl("stair-a"))).json()) as any;
    expect(stair.state).toBe("ready");
    expect(stair.parts.find((p: any) => p.name === "Tread").quantity).toBe(5);
    expect(await snapshot()).toEqual(before);
  });

  it("exact kind with no template returns the unavailable reason", async () => {
    await addObjects([object({ id: "plain", kind: "box", params: {} })]);
    const body = (await (await requestAs(user, sheetUrl("plain"))).json()) as any;
    expect(body.state).toBe("unavailable");
    expect(body.reason).toMatch(/No build-sheet template/);
  });

  it("checks persist with the user, and a parameter change resets affected checks", async () => {
    await addObjects([object()]);
    await requestAs(user, sheetUrl("platform-a"));
    for (const key of ["overall_width", "overall_height"]) {
      const r = await requestAs(user, sheetUrl("platform-a", `/dimensions/${key}`), json("PATCH", { checked: true }));
      expect(r.status).toBe(200);
    }
    let sheet = (await (await requestAs(user, sheetUrl("platform-a"))).json()) as any;
    const width = sheet.dimensions.find((d: any) => d.key === "overall_width");
    expect(width.checked).toBe(true);
    expect(width.checkedBy).toBe(user.id);
    expect(sheet.uncheckedCount).toBe(3);
    // Resize the height in Studio: height resets, width stays checked.
    const current = await snapshot();
    await requestAs(
      user,
      `/api/scenes/${scene.id}/ops`,
      json("POST", { baseRevision: current.revision, ops: [{ type: "resize", id: "platform-a", size: { width: 4, depth: 3, height: 0.8 } }, { type: "move", id: "platform-a", position: { x: 0, y: 0.4, z: 0 } }] }),
    );
    sheet = (await (await requestAs(user, sheetUrl("platform-a"))).json()) as any;
    expect(sheet.dimensions.find((d: any) => d.key === "overall_width").checked).toBe(true);
    expect(sheet.dimensions.find((d: any) => d.key === "overall_height").checked).toBe(false);
    expect(sheet.parts.find((p: any) => p.name === "Front and back rail").widthM).toBeCloseTo(0.7, 6);
    expect(
      (await requestAs(user, sheetUrl("platform-a", "/dimensions/nope"), json("PATCH", { checked: true }))).status,
    ).toBe(404);
  });

  it("rebuild-exact replaces a generated object with exact geometry of the entered size", async () => {
    await addObjects([object({ id: "gen", kind: "box", params: {}, name: "Stepped platform A" })], "generated asset");
    const form = { size: { width: 2, depth: 2, height: 0.6 }, steps: 3, treadDepth: 0.3, riserHeight: 0.2, thickness: 0.018 };
    const res = await requestAs(user, sheetUrl("gen", "/rebuild-exact"), json("POST", form));
    expect(res.status).toBe(200);
    const sheet = (await res.json()) as any;
    expect(sheet.state).toBe("ready");
    expect(sheet.dimensions.every((d: any) => !d.checked)).toBe(true);
    const after = (await snapshot()).objects.find((o) => o.id === "gen")!;
    expect(after.kind).toBe("stepped_platform");
    expect(after.provenance).toBe("exact");
    expect(after.size).toEqual(form.size);
    expect(after.position.y).toBeCloseTo(0.3, 9);
    // A parameter change regenerates the parts and resets the affected checks only.
    await requestAs(user, sheetUrl("gen", "/dimensions/overall_width"), json("PATCH", { checked: true }));
    await requestAs(user, sheetUrl("gen", "/dimensions/tread_depth"), json("PATCH", { checked: true }));
    const changed = (await (await requestAs(user, sheetUrl("gen", "/rebuild-exact"), json("POST", { ...form, treadDepth: 0.25 }))).json()) as any;
    expect(changed.dimensions.find((d: any) => d.key === "overall_width").checked).toBe(true);
    expect(changed.dimensions.find((d: any) => d.key === "tread_depth").checked).toBe(false);
    expect(changed.parts.find((p: any) => p.name === "Top deck").widthM).toBeCloseTo(1.25, 6);
  });

  it("invalid parameters return 400", async () => {
    await addObjects([object()]);
    const form = { size: { width: 2, depth: 2, height: 0.5 }, steps: 3, treadDepth: 0.3, riserHeight: 0.2, thickness: 0.018 };
    expect((await requestAs(user, sheetUrl("platform-a", "/rebuild-exact"), json("POST", { ...form, steps: 0 }))).status).toBe(400);
    expect((await requestAs(user, sheetUrl("platform-a", "/rebuild-exact"), json("POST", form))).status).toBe(400);
    expect((await requestAs(user, sheetUrl("platform-a", "/rebuild-exact"), json("POST", { ...form, extra: 1 }))).status).toBe(400);
  });

  it("rebuild passes scene-graph violations through unchanged", async () => {
    await addObjects([object(), object({ id: "other", name: "Other", position: { x: 0, y: 0.5, z: 5 }, size: { width: 1, depth: 1, height: 1 } })]);
    const res = await requestAs(
      user,
      sheetUrl("other", "/rebuild-exact"),
      json("POST", { size: { width: 4, depth: 8, height: 0.6 }, steps: 3, treadDepth: 0.3, riserHeight: 0.2, thickness: 0.018 }),
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as any;
    expect(body.details.map((v: any) => v.code)).toContain("overlap");
  });

  it("rebuild on a locked object returns the object-locked violation unchanged", async () => {
    await addObjects([object({ locked: true })]);
    const before = await snapshot();
    const res = await requestAs(
      user,
      sheetUrl("platform-a", "/rebuild-exact"),
      json("POST", { size: { width: 2, depth: 2, height: 0.6 }, steps: 3, treadDepth: 0.3, riserHeight: 0.2, thickness: 0.018 }),
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as any;
    expect(body.details.map((v: any) => v.code)).toContain("object-locked");
    expect(await snapshot()).toEqual(before);
  });

  it("rebuild on a structure-locked scene returns the structure-locked violation unchanged", async () => {
    await addObjects([object()]);
    const current = await snapshot();
    const lock = await requestAs(
      user,
      `/api/scenes/${scene.id}/ops`,
      json("POST", {
        baseRevision: current.revision,
        ops: [{ type: "set scene setting", key: "blockout", value: { ...defaultBlockoutSettings, structureLocked: true } }],
      }),
    );
    expect(lock.status).toBe(200);
    const before = await snapshot();
    const res = await requestAs(
      user,
      sheetUrl("platform-a", "/rebuild-exact"),
      json("POST", { size: { width: 2, depth: 2, height: 0.6 }, steps: 3, treadDepth: 0.3, riserHeight: 0.2, thickness: 0.018 }),
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as any;
    expect(body.details.map((v: any) => v.code)).toContain("structure-locked");
    expect(await snapshot()).toEqual(before);
  });

  it("the title block's take name is the latest take's name (#10)", async () => {
    await addObjects([object()]);
    await env.DB.prepare("DELETE FROM takes WHERE scene_id=?").bind(scene.id).run();
    expect(((await (await requestAs(user, sheetUrl("platform-a"))).json()) as any).takeName).toBeNull();
    for (const name of ["First look", "Dress run"])
      expect((await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name }))).status).toBeLessThan(300);
    const sheet = (await (await requestAs(user, sheetUrl("platform-a"))).json()) as any;
    expect(sheet.takeName).toBe("Dress run");
    const pdf = await PDFDocument.load(new Uint8Array(await (await requestAs(user, sheetUrl("platform-a", ".pdf"))).arrayBuffer()));
    expect(pdf.getKeywords()).toContain("take:Dress run");
  });

  it("another user's scene and piece return 404", async () => {
    await addObjects([object()]);
    await requestAs(user, sheetUrl("platform-a"));
    expect((await requestAs(other, sheetUrl("platform-a"))).status).toBe(404);
    expect((await requestAs(other, sheetUrl("platform-a", ".csv"))).status).toBe(404);
    expect((await requestAs(other, sheetUrl("platform-a", ".pdf"))).status).toBe(404);
    expect(
      (await requestAs(other, sheetUrl("platform-a", "/dimensions/overall_width"), json("PATCH", { checked: true }))).status,
    ).toBe(404);
    expect((await requestAs(user, sheetUrl("missing"))).status).toBe(404);
  });

  it("CSV parses back to the table rows and states fidelity; PDF marks it on its face", async () => {
    await addObjects([object()]);
    const sheet = (await (await requestAs(user, sheetUrl("platform-a"))).json()) as any;
    await requestAs(user, sheetUrl("platform-a", "/dimensions/overall_width"), json("PATCH", { checked: true }));
    const res = await requestAs(user, sheetUrl("platform-a", ".csv"));
    expect(res.headers.get("content-type")).toMatch(/text\/csv/);
    const rows = parseCsv(await res.text());
    expect(rows[0]).toContain("Geometry: exact");
    expect(rows[1][1]).toMatch(/Overall depth 3000 mm \(UNCHECKED\)/);
    expect(rows[1][1]).not.toMatch(/Overall width/);
    const body = rows.slice(3);
    expect(body.length).toBe(sheet.parts.length);
    expect(body.map((r) => Number(r[2]))).toEqual(sheet.parts.map((p: any) => p.quantity));
    expect(body[0].slice(3, 6).map(Number)).toEqual([4000, 3000, 100]);
    const pdf = await requestAs(user, sheetUrl("platform-a", ".pdf"));
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    // One PDF writer: pdf-lib via shared/export/drawing.ts.
    const doc = await PDFDocument.load(new Uint8Array(await pdf.arrayBuffer()));
    // Drawing, exploded view (#33), cut list.
    expect(doc.getPageCount()).toBe(3);
    expect(doc.getTitle()).toBe("Build sheet: Platform A");
    expect(doc.getSubject()).toMatch(/^EXACT/);
    const keywords = doc.getKeywords() ?? "";
    expect(keywords).toContain("provenance:exact");
    expect(keywords).toContain("scale:1:20");
    expect(keywords).toMatch(/exploded-scale:1:\d+/);
    expect(keywords).toContain("take:");
    expect(keywords).toContain("unchecked-dimension:overall_depth");
    expect(keywords).not.toContain("unchecked-dimension:overall_width");
    // STEP (#33): written in the Worker from the exact primitives, millimetres, Z up.
    const step = await requestAs(user, sheetUrl("platform-a", ".step"));
    expect(step.status).toBe(200);
    expect(step.headers.get("content-type")).toBe("model/step");
    const text = await step.text();
    expect(text.startsWith("ISO-10303-21;")).toBe(true);
    expect(text).toContain("AUTOMOTIVE_DESIGN");
    expect(text).toContain("SI_UNIT(.MILLI.,.METRE.)");
    expect((text.match(/MANIFOLD_SOLID_BREP\(/g) ?? []).length).toBe(sheet.primitives.length);
    expect((text.match(/ADVANCED_FACE\(/g) ?? []).length).toBe(6 * sheet.primitives.length);
    expect(text).toMatch(/unchecked dimension/);
    expect(sheet.step.available).toBe(true);
  });

  it("creates no queue message or generation job", async () => {
    await addObjects([object()]);
    const before = await counts();
    await requestAs(user, sheetUrl("platform-a"));
    await requestAs(
      user,
      sheetUrl("platform-a", "/rebuild-exact"),
      json("POST", { size: { width: 2, depth: 2, height: 0.6 }, steps: 3, treadDepth: 0.3, riserHeight: 0.2, thickness: 0.018 }),
    );
    await requestAs(user, sheetUrl("platform-a", ".csv"));
    await requestAs(user, sheetUrl("platform-a", ".pdf"));
    expect(await counts()).toBe(before);
  });

  it("csv serialiser quotes cells with commas", () => {
    const text = cutListCsv({
      sceneTitle: "A, B",
      pieceName: "P",
      fidelity: "visual_only",
      parts: [],
      dimensions: [],
    });
    expect(text.split("\r\n")[0]).toBe('# Cut list,"A, B",P,Geometry: visual only,Lengths in mm');
  });
});

describe("STEP writer (#33)", () => {
  it("writes closed boxes in millimetres with Z up and outward faces", () => {
    const text = stepFile({
      name: "Deck's piece",
      primitives: [{ name: "Deck", center: { x: 0, y: 0.95, z: 1.5 }, size: { width: 4, depth: 3, height: 0.1 } }],
      timestamp: "2026-12-07T00:00:00",
    });
    // Apostrophes are doubled in Part 21 strings.
    expect(text).toContain("'Deck''s piece'");
    // x stays x, depth (z) becomes Y, up (y) becomes Z: corners (-2000,0,900) and (2000,3000,1000).
    expect(text).toContain("CARTESIAN_POINT('',(-2000.,0.,900.))");
    expect(text).toContain("CARTESIAN_POINT('',(2000.,3000.,1000.))");
    // Twelve edges, each used by two faces in opposite senses.
    const edges = text.match(/EDGE_CURVE\(/g) ?? [];
    expect(edges.length).toBe(12);
    const senses = (text.match(/ORIENTED_EDGE\('',\*,\*,#\d+,\.(T|F)\.\)/g) ?? []).map((m) => m.endsWith(".T.)"));
    expect(senses.filter(Boolean).length).toBe(12);
    expect(senses.filter((x) => !x).length).toBe(12);
    // Every entity reference resolves.
    const ids = new Set(Array.from(text.matchAll(/^#(\d+)=/gm), (m) => m[1]));
    for (const m of text.matchAll(/#(\d+)/g)) expect(ids.has(m[1])).toBe(true);
  });
  it("formats reals with a decimal point and no negative zero", () => {
    expect(stepReal(4000)).toBe("4000.");
    expect(stepReal(-0)).toBe("0.");
    expect(stepReal(12.5)).toBe("12.5");
  });
});

describe("exploded view shapes (#33)", () => {
  it("draws every cut-list part flat at scale with its balloon number and quantity", () => {
    const o: SceneObjectInput = { id: "p", parentId: null, name: "P", group: "set", role: "", kind: "platform",
      params: { deckThickness: 0.05 }, position: { x: 0, y: 0.5, z: 0 }, size: { width: 4, depth: 3, height: 1 },
      rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false } as SceneObjectInput;
    const t = TEMPLATES.platform(o as any);
    const shapes = explodedShapes({ ...t, parts: t.parts }, 50);
    const texts = shapes.filter((s) => s.type === "text").map((s) => (s as any).text as string);
    expect(texts.some((x) => x.startsWith("EXPLODED ASSEMBLY"))).toBe(true);
    expect(texts.some((x) => x.startsWith("PARTS LAID FLAT"))).toBe(true);
    for (const part of t.parts) {
      expect(texts).toContain(String(part.partNo));
      expect(texts.some((x) => x.startsWith(`x${part.quantity}  ${Math.round(part.lengthM * 1000)} mm x`))).toBe(true);
      // A closed four-point rectangle exactly length x width (metres) for the part.
      expect(
        shapes.some((s) => {
          if (s.type !== "poly" || !s.closed || s.points.length !== 4) return false;
          const xs = s.points.map((p) => p.x), ys = s.points.map((p) => p.y);
          return Math.abs(Math.max(...xs) - Math.min(...xs) - part.lengthM) < 1e-9 && Math.abs(Math.max(...ys) - Math.min(...ys) - part.widthM) < 1e-9;
        }),
      ).toBe(true);
    }
  });
});
