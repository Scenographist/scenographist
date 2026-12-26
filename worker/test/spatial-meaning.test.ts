import { describe, expect, it } from "vitest";
import { ENTRANCE, placed, refused, sameLength, START } from "../../evals/spatial/meaning-key";
import { describeMeaning, meaningLocales, readLength, resolveMeaning, writeLength, type Instruction, type MeaningLocale, type Quantity, type Resolution } from "../../shared/spatial-meaning";
import type { Scene } from "../../shared/scene";
import { writeDxf } from "../services/export/dxf";
import { writeLayoutGlb } from "../services/export/glb";
import { writeIfc } from "../services/export/ifc";
import { writeLayoutUsda } from "../services/export/usda";
import { json, requestAs } from "./helpers";
import { edit, getScene } from "./scene-fixtures";
import { input, obj, sceneFor } from "./lens-helpers";

const scene = (): Scene => ({
  id: "s", projectId: "p", title: "Meaning", discipline: "stage", revision: 7, settings: {}, bounds: { width: 24, depth: 18, height: 12 },
  objects: [obj("crate", { position: { ...START } }), obj("entrance", { position: { ...ENTRANCE }, rotation: { x: 0, y: 90, z: 0 }, size: { width: 2, height: 1, depth: 0.4 } })],
});
type Offset = Extract<Instruction, { kind: "offset" }>;
const offset = (over: Partial<Offset> = {}): Offset => ({
  kind: "offset", original: { text: "1.2 m to the left", locale: "en" }, subject: "crate", basis: "stated", plusMinus: null,
  distance: { text: "1.2 m", locale: "en" }, direction: "left", observer: "audience", anchor: null, measure: null, ...over,
});
const coordinate = (axis: "x" | "y" | "z", value: Quantity): Instruction =>
  ({ kind: "coordinate", original: value, subject: "crate", basis: "stated", plusMinus: null, axis, value });
const ready = (r: Resolution) => {
  if (r.state !== "ready") throw new Error(JSON.stringify(r));
  return r;
};
const about = (r: Resolution) => (r.state === "clarify" ? r.questions.map((q) => q.about) : r.state);

describe("lengths across languages (#554)", () => {
  it.each(sameLength.flatMap(({ metres, written }) => written.map((q) => [q.locale, q.text, metres, q] as const)))("%s %s is %d m", (_l, _t, metres, q) => {
    expect(readLength(q)).toEqual({ ok: true, metres });
  });
  it.each(refused.map(({ quantity, reason }) => [quantity.locale, quantity.text, reason, quantity] as const))("%s %s asks about %s", (_l, _t, reason, q) => {
    expect(readLength(q)).toEqual({ ok: false, reason });
    expect(about(resolveMeaning(scene(), offset({ distance: q })))).toEqual([reason]);
  });
  it("writes a saved value so that reading it back never changes it", () => {
    for (const metres of [0, 1.2, -0.75, 1.2192, 12.345678901, 0.000001, -10000, 100])
      for (const locale of meaningLocales) expect(readLength({ text: writeLength(metres, locale), locale }), `${metres} ${locale}`).toEqual({ ok: true, metres });
    expect([writeLength(-1.2, "en"), writeLength(-1.2, "fr"), writeLength(-1.2, "ar"), writeLength(100, "tr")]).toEqual(["-1.2 m", "-1,2 m", "-١٫٢ م", "100 m"]);
  });
});

describe("frames of reference (#554)", () => {
  it.each(placed.map((p) => [p.direction, p.observer ?? "no observer", p.anchor ?? "itself", p] as const))("%s, %s, from %s", (_d, _o, _a, p) => {
    const r = ready(resolveMeaning(scene(), offset({ direction: p.direction as Offset["direction"], observer: p.observer as Offset["observer"], anchor: p.anchor, measure: p.anchor && "centres" })));
    expect(r.meaning.to).toEqual(p.to);
    expect(r.ops).toEqual([{ type: "move", id: "crate", position: p.to }]);
  });
  it("measures a clear gap from edge to edge", () => {
    // The turned entrance is 0.4 m across X and the crate is 1 m, so centres are 1.2 + 0.2 + 0.5 apart.
    const r = ready(resolveMeaning(scene(), offset({ anchor: "entrance", measure: "clear-gap" })));
    expect(r.meaning.to).toEqual({ x: -4.9, y: 0.5, z: -2 });
  });
  it("turns an object's own side with the object", () => {
    const s = scene();
    s.objects[1].rotation.y = 30;
    const r = ready(resolveMeaning(s, offset({ direction: "front", observer: "object", anchor: "entrance", measure: "centres", distance: { text: "2 m", locale: "en" } })));
    expect(r.meaning.to.x).toBeCloseTo(-3 + 1, 9);
    expect(r.meaning.to.z).toBeCloseTo(2 + Math.sqrt(3), 9);
  });
  it.each([
    ["unknown-observer", { observer: null }],
    ["ambiguous-direction", { direction: "front", observer: "audience" }],
    ["unknown-measure", { anchor: "entrance" }],
    ["unknown-object", { anchor: "ghost", measure: "centres" }],
    ["anchor-is-subject", { anchor: "crate", measure: "centres" }],
    ["negative-distance", { distance: { text: "-1 m", locale: "en" } }],
    ["negative-uncertainty", { plusMinus: { text: "-1 cm", locale: "en" } }],
    ["malformed", { direction: "widdershins" }],
  ])("asks about %s", (question, over) => {
    expect(about(resolveMeaning(scene(), offset(over as Partial<Offset>)))).toEqual([question]);
  });
  it("asks when an object is tilted, or a gap does not run along an axis", () => {
    const s = scene();
    s.objects[1].rotation = { x: 10, y: 0, z: 0 };
    expect(about(resolveMeaning(s, offset({ observer: "object", anchor: "entrance", measure: "centres" })))).toEqual(["tilted-object"]);
    s.objects[1].rotation = { x: 0, y: 30, z: 0 };
    expect(about(resolveMeaning(s, offset({ observer: "object", anchor: "entrance", measure: "clear-gap" })))).toEqual(["gap-needs-straight-axis"]);
  });
  it("asks every open question at once", () => {
    expect(about(resolveMeaning(scene(), offset({ observer: null, anchor: "entrance", distance: { text: "3", locale: "en" } })))).toEqual(["missing-unit", "unknown-measure", "unknown-observer"]);
  });
  it("sets negative coordinates from mixed units", () => {
    for (const q of sameLength[2].written) expect(ready(resolveMeaning(scene(), coordinate("x", q))).meaning.to).toEqual({ x: -0.75, y: 0.5, z: -2 });
    expect(ready(resolveMeaning(scene(), coordinate("z", { text: "-1 m 25 cm", locale: "en" }))).meaning.to.z).toBe(-1.25);
  });
});

describe("confirmation and the manual-edit checks (#554)", () => {
  const estimated = offset({ basis: "estimated", plusMinus: { text: "10 cm", locale: "en" } });
  it("holds an estimate until the designer agrees to that exact result", () => {
    const s = scene(), first = resolveMeaning(s, estimated);
    if (first.state !== "confirm") throw new Error(first.state);
    expect(first.meaning).toMatchObject({ plusMinusMetres: 0.1, confirmed: null });
    expect(ready(resolveMeaning(s, estimated, first.meaning.to)).meaning.confirmed).toEqual(first.meaning.to);
    s.objects[0].position.x = 2;
    expect(resolveMeaning(s, estimated, first.meaning.to).state).toBe("confirm");
  });
  it("is blocked by the same locks, bounds and overlaps as a manual move", () => {
    const locked = scene(), wide = offset({ distance: { text: "20 m", locale: "en" } });
    locked.objects[0].locked = true;
    expect(resolveMeaning(locked, offset())).toMatchObject({ state: "blocked", reasons: ["crate is locked: move refused"] });
    expect(resolveMeaning(scene(), wide)).toMatchObject({ state: "blocked", reasons: [expect.stringContaining("outside the playing area's footprint or height")] });
    const near = scene();
    near.objects.push(obj("post", { position: { x: -0.4, y: 0.5, z: -2 } }));
    expect(resolveMeaning(near, offset())).toMatchObject({ state: "blocked", reasons: ["Sibling objects in the same group overlap"] });
  });
  it("never changes the scene it reads", () => {
    const s = scene(), before = structuredClone(s);
    resolveMeaning(s, offset());
    expect(s).toEqual(before);
  });
});

describe("changing language (#554)", () => {
  const original = { text: "Entrance'ın 1,20 m soluna", locale: "tr" as const };
  const meaning = () => ready(resolveMeaning(scene(), offset({ original, distance: { text: "1,20 m", locale: "tr" }, plusMinus: { text: "5 cm", locale: "tr" } }))).meaning;
  it("shows the saved value in each language and leaves the saved record alone", () => {
    const m = meaning(), saved = JSON.stringify(m);
    const shown = Object.fromEntries(meaningLocales.map((l) => [l, describeMeaning(m, l)])) as Record<MeaningLocale, ReturnType<typeof describeMeaning>>;
    expect(shown.en.text).toBe("\u20681.2 m\u2069, left, as the audience sees it, ± \u20680.05 m\u2069");
    expect(shown.fr.text).toBe("\u20681,2 m\u2069, à gauche, vu du public, ± \u20680,05 m\u2069");
    expect(shown.tr.text).toBe("\u20681,2 m\u2069, sola, seyirciye göre, ± \u20680,05 m\u2069");
    expect(shown.ar).toMatchObject({ dir: "rtl", text: "\u2068١٫٢ م\u2069، إلى اليسار، من منظور الجمهور، ± \u2068٠٫٠٥ م\u2069" });
    for (const l of meaningLocales) expect(shown[l].original).toEqual({ ...original, dir: "ltr" });
    expect(JSON.stringify(m)).toBe(saved);
  });
  it("keeps performer and audience apart even where the word for left is the same", () => {
    const performer = ready(resolveMeaning(scene(), offset({ observer: "performer" }))).meaning;
    for (const l of meaningLocales) expect(describeMeaning(performer, l).text).not.toBe(describeMeaning({ ...meaning(), plusMinusMetres: null }, l).text);
  });
  it("survives a JSON round trip with the same meaning", () => {
    const m = meaning(), back = JSON.parse(JSON.stringify(m));
    expect(ready(resolveMeaning(scene(), back.instruction)).meaning).toEqual(m);
  });
});

it("gives one saved scene and one export for the same instruction in four languages (#554)", async () => {
  const made = await sceneFor("meaning@example.com", "stage"), id = made.scene.id;
  const { provenance: _p, ...entrance } = scene().objects[1];
  expect((await edit(made.user, id, [{ type: "add", object: input("crate", { position: START }) }, { type: "add", object: entrance }])).status).toBe(200);
  const written: Quantity[] = [{ text: "1.2 m", locale: "en" }, { text: "120 cm", locale: "en" }, { text: "1,20 m", locale: "fr" }, { text: "1200 mm", locale: "tr" }, { text: "١٫٢ م", locale: "ar" }];
  const results: unknown[] = [];
  for (const distance of written) {
    const live = await getScene(made.user, id);
    const r = ready(resolveMeaning(live, offset({ original: distance, distance, anchor: "entrance", measure: "centres" })));
    expect((await requestAs(made.user, `/api/scenes/${id}/ops`, json("POST", { baseRevision: r.meaning.baseRevision, ops: r.ops }))).status).toBe(200);
    const saved = { ...(await getScene(made.user, id)), revision: 0 };
    expect(saved.objects.find((o) => o.id === "crate")!.position).toEqual({ x: -4.2, y: 0.5, z: -2 });
    results.push({ objects: saved.objects, dxf: writeDxf(saved), usda: writeLayoutUsda(saved), glb: writeLayoutGlb(saved), ifc: writeIfc(saved, "2026-12-22T00:00:00Z") });
    // Put it back so each language starts from the same place.
    expect((await edit(made.user, id, [{ type: "move", id: "crate", position: START }])).status).toBe(200);
  }
  for (const r of results) expect(r).toEqual(results[0]);
});
