/**
 * Writer input for the MVR fixture-identity probe (#144/#148). From the concert
 * rig in tests/fixtures/mvr/rigs.json, each written nested (default) and flat:
 *   identity-base      the rig as it is;
 *   identity-edited    fixture-0 renamed, the object list reversed, and the wash
 *                      (fixture-2) moved from the rig group to the bar. Stored
 *                      transforms are world-space, so the move keeps its pose;
 *   identity-replaced  fixture-1 deleted and added again as fixture-9: the same
 *                      name, type, mode, patch and pose under a new object id.
 * The writer derives each UUID from the scene id and object id
 * (generalSceneDescription in shared/export/mvr.ts).
 * Usage: npx tsx scripts/receiving/mvr-identity-fixture.ts <out dir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import rigs from "../../tests/fixtures/mvr/rigs.json" with { type: "json" };
import "../../shared/registrations";
import { sceneSchema } from "../../shared/scene";
import { rigMvr } from "../../shared/export/mvr";

const out = process.argv[2];
if (!out) throw new Error("usage: mvr-identity-fixture.ts <out dir>");
mkdirSync(out, { recursive: true });
const concert = rigs.find((r) => r.id === "concert");
if (!concert) throw new Error("concert rig missing from rigs.json");
type Obj = Record<string, any>;
const base = () => structuredClone(concert.scene) as { objects: Obj[] };
const byId = (s: { objects: Obj[] }, id: string) => {
  const o = s.objects.find((x) => x.id === id);
  if (!o) throw new Error(`concert rig has no ${id}`);
  return o;
};

const edited = base();
byId(edited, "fixture-0").name = "concert key light (renamed)";
byId(edited, "fixture-2").parentId = "bar";
edited.objects.reverse();

const replaced = base();
const old = byId(replaced, "fixture-1");
replaced.objects = replaced.objects.filter((o) => o.id !== "fixture-1");
replaced.objects.push({ ...structuredClone(old), id: "fixture-9" });

for (const [name, s] of [["identity-base", base()], ["identity-edited", edited], ["identity-replaced", replaced]] as const) {
  const scene = sceneSchema.parse(s);
  writeFileSync(join(out, `${name}.mvr`), rigMvr(scene));
  writeFileSync(join(out, `${name}-flat.mvr`), rigMvr(scene, { hierarchy: "flat" }));
}
console.log(`identity-base, -edited and -replaced (nested and flat) written to ${out}`);
