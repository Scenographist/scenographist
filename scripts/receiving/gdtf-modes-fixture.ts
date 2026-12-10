/**
 * Writer input for the GDTF multi-mode probe (#144/#148): the concert rig from
 * tests/fixtures/mvr/rigs.json, flat, with two fixtures per profile that name
 * different modes. Both moving heads use 18 degrees, so they share
 * Scenographist@Generic_Moving_Head_18deg.gdtf, with "Generic 3ch" (1.1) and
 * "Show 3ch" (1.510). A second wash, "Studio 1ch" at 2.512, shares the 36-degree
 * wash profile with "Generic 1ch" (2.1). The writer sorts mode names, so each
 * second mode is not its profile's first mode: a receiver that falls back to the
 * first mode shows it by name.
 * Usage: npx tsx scripts/receiving/gdtf-modes-fixture.ts <out dir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import rigs from "../../tests/fixtures/mvr/rigs.json" with { type: "json" };
import "../../shared/registrations";
import { sceneSchema } from "../../shared/scene";
import { rigMvr } from "../../shared/export/mvr";

const out = process.argv[2];
if (!out) throw new Error("usage: gdtf-modes-fixture.ts <out dir>");
mkdirSync(out, { recursive: true });
const concert = rigs.find((r) => r.id === "concert");
if (!concert) throw new Error("concert rig missing from rigs.json");
const scene = structuredClone(concert.scene) as { objects: Array<Record<string, any>> };
const byId = (id: string) => {
  const o = scene.objects.find((x) => x.id === id);
  if (!o) throw new Error(`concert rig has no ${id}`);
  return o;
};
Object.assign(byId("fixture-1").params, { beamAngle: 18, mode: "Show 3ch" });
const wash = structuredClone(byId("fixture-2"));
wash.id = "fixture-3";
wash.name = "concert wash 4";
wash.position = { ...wash.position, x: 7 };
Object.assign(wash.params, { mode: "Studio 1ch", channel: 4, universe: 2, address: 512, offset: 7 });
scene.objects.push(wash);
const flat = sceneSchema.parse({ ...scene, objects: scene.objects.map((o) => ({ ...o, parentId: null })) });
writeFileSync(join(out, "multimode-flat.mvr"), rigMvr(flat, { hierarchy: "flat" }));
writeFileSync(join(out, "multimode-flat.scene.json"), JSON.stringify(flat));
console.log(`multimode-flat.mvr written to ${out}`);
