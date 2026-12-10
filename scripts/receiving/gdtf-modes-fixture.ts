/**
 * Writer input for the GDTF multi-mode probe (#144/#148): the concert rig from
 * tests/fixtures/mvr/rigs.json, flat, with two fixtures per profile that name
 * different modes. Both moving heads use 18 degrees, so they share
 * Scenographist@Generic_Moving_Head_18deg.gdtf, with "Generic 3ch" (1.1) and
 * "Show 3ch" (1.510). A second wash, "Studio 1ch" at 2.512, shares the 36-degree
 * wash profile with "Generic 1ch" (2.1). The writer sorts mode names, so each
 * second mode is not its profile's first mode: a receiver that falls back to the
 * first mode shows it by name. The same rig is also written nested (the
 * default, mvrHierarchy "nested").
 *
 * Ordinary input: each of the five rigs, nested and flat, with every fixture's
 * mode set to the Stage lens default for its type ("1ch", "3ch" for a moving
 * head; fixtureDefaults in client/src/components/lens/stage.tsx), as
 * <id>-appdefault.mvr and <id>-appdefault-flat.mvr.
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
const multimode = sceneSchema.parse(scene);
writeFileSync(join(out, "multimode-flat.mvr"), rigMvr(multimode, { hierarchy: "flat" }));
writeFileSync(join(out, "multimode-nested.mvr"), rigMvr(multimode));

// The Stage lens's default mode per type (client/src/components/lens/stage.tsx).
const appDefault: Record<string, string> = { profile: "1ch", fresnel: "1ch", wash: "1ch", "moving head": "3ch" };
for (const rig of rigs) {
  const s = structuredClone(rig.scene) as { objects: Array<Record<string, any>> };
  for (const o of s.objects) if (o.kind === "fixture") o.params.mode = appDefault[o.params.type];
  const parsed = sceneSchema.parse(s);
  writeFileSync(join(out, `${rig.id}-appdefault.mvr`), rigMvr(parsed));
  writeFileSync(join(out, `${rig.id}-appdefault-flat.mvr`), rigMvr(parsed, { hierarchy: "flat" }));
}
console.log(`multimode and ${rigs.length} app-default rigs (nested and flat) written to ${out}`);
