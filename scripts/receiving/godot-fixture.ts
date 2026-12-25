/**
 * Engine packages for the Godot receiver run (#377). Usage:
 *   node --import tsx scripts/receiving/godot-fixture.ts <export-fixtures>/contracts <out dir>
 *
 * Runs the production `glb-engine`, `engine-collision` and `engine-manifest`
 * contributors (plan, load and write, as the export queue does) for three scenes
 * and two targets:
 *   - contract: the frozen contract scene (`scene-snapshot.json`), five colliders;
 *   - walk: an original walkthrough level (floor, ramp to a landing, a solid wall,
 *     a wall with a 1 m gap, a door hosted in a single wall, a turned wall with two
 *     doors and a window, and two IDs that sanitize to the same node name).
 *   - lod: a fixed revision with two transformed instances, assigned material
 *     and a shared, separately delivered LOD1.
 * Targets: godot4 (the receiver under test) and ue5 (Unreal naming must not
 * change). Nothing here changes a scene or a writer. Writes <out>/<case>/<target>/
 * engine/* and <out>/plan.json with digests.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Scene, SceneObject } from "../../shared/scene";
import { defaultGamesSettings } from "../../shared/lens/games/schema";
import { writeLayoutGlb } from "../../worker/services/export/glb";
import { contributor, type ExportContext } from "../../worker/services/export/registry";
import "../../worker/services/export/contributors";

const [contracts, out] = process.argv.slice(2);
if (!contracts || !out) throw new Error("Usage: godot-fixture.ts <contracts dir> <out dir>");

const box = (id: string, over: Partial<SceneObject>): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "wall", params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false,
  ...over,
});

/**
 * The walkthrough level, metres, Y up; positions are box centres. A 0.3 m by
 * 1.8 m capsule should: climb the ramp (0.6 m over 3 m along +Z, 11.3°) onto
 * the landing; stop at the solid wall at x = 2.9; walk through the 1 m gap in
 * the wall at x = −3 (head height 2.1 m); walk through the 1 m door hosted in the
 * single wall at z = −4 from either side, and stop at that door's jamb; stop at the gap's jamb when its path overlaps the jamb by 0.1 m, and pass
 * when it clears the jamb by 0.05 m; and, dropped from 1 m, settle on the floor.
 */
export const walkScene: Scene = {
  id: "godot-walk", projectId: "godot-walk", title: "Godot walkthrough", discipline: "architecture",
  bounds: { width: 14, depth: 14, height: 4 }, revision: 1, settings: {},
  objects: [
    box("floor", { name: "Floor", kind: "platform", params: { deckThickness: 0.2 }, size: { width: 12, depth: 12, height: 0.2 }, position: { x: 0, y: -0.1, z: 0 } }),
    box("ramp", { name: "Ramp", kind: "ramp", size: { width: 2, depth: 3, height: 0.6 }, position: { x: 0, y: 0.3, z: 2.5 } }),
    box("landing", { name: "Landing", kind: "platform", params: { deckThickness: 0.1 }, size: { width: 2, depth: 2, height: 0.6 }, position: { x: 0, y: 0.3, z: 5 } }),
    box("wall-solid", { name: "Wall-noimp", size: { width: 0.2, depth: 4, height: 3 }, position: { x: 3, y: 1.5, z: 0 } }),
    box("gap-left", { name: "Gap wall left", size: { width: 0.2, depth: 3.5, height: 3 }, position: { x: -3, y: 1.5, z: -2.25 } }),
    box("gap-right", { name: "Gap wall right", size: { width: 0.2, depth: 3.5, height: 3 }, position: { x: -3, y: 1.5, z: 2.25 } }),
    box("gap-head", { name: "Gap header", size: { width: 0.2, depth: 1, height: 0.9 }, position: { x: -3, y: 2.55, z: 0 } }),
    box("door-wall", { name: "Door wall", size: { width: 4, depth: 0.2, height: 3 }, position: { x: 0, y: 1.5, z: -4 } }),
    box("door", { name: "Door", kind: "opening", parentId: "door-wall", params: { type: "door" }, size: { width: 1, depth: 0.2, height: 2.1 }, position: { x: 0, y: 1.05, z: -4 } }),
    // A wall running along Z and turned 25°, off the walk paths: one door down to
    // the floor, one raised 0.2 m, and a window, which must stay solid.
    box("turned-wall", { name: "Turned wall", size: { width: 0.25, depth: 5, height: 2.8 }, position: { x: -5, y: 1.4, z: -4 }, rotation: { x: 0, y: 25, z: 0 }, material: "Receiver plaster" }),
    ...([["turned-door-a", "door", -1.5, 1.05, 2.1], ["turned-door-b", "door", 0.5, 1.2, 2], ["turned-window", "window", 1.8, 1.6, 0.8]] as const).map(([id, type, s, y, height]) =>
      box(id, { name: id, kind: "opening", parentId: "turned-wall", params: { type }, size: { width: 0.25, depth: 0.9, height }, rotation: { x: 0, y: 25, z: 0 },
        position: { x: -5 + s * Math.sin(25 * Math.PI / 180), y, z: -4 + s * Math.cos(25 * Math.PI / 180) } })),
    // Edge cases, all off the walk paths except where a walk names them:
    // the post again, turned 45° (a second instance of the same glTF mesh under
    // another rotation); a beam with three different sizes, turned 20° (non-uniform
    // node scale under rotation); a 1 m-high slab the drop walk lands beside.
    box("post-turned", { name: "Post", kind: "column", size: { width: 0.3, depth: 0.3, height: 2 }, position: { x: 5, y: 1, z: 0 }, rotation: { x: 0, y: 45, z: 0 } }),
    box("beam", { name: "Plinth-colonly", kind: "column", size: { width: 2.5, depth: 0.4, height: 0.25 }, position: { x: -4.5, y: 0.125, z: 4 }, rotation: { x: 0, y: 20, z: 0 } }),
    // Two IDs that sanitize alike; both sit outside the walk paths.
    box("post-a", { name: "Frame", kind: "column", size: { width: 0.3, depth: 0.3, height: 2 }, position: { x: 5, y: 1, z: 5 } }),
    box("post_a", { name: "Frame", kind: "column", size: { width: 0.3, depth: 0.3, height: 2 }, position: { x: 5, y: 1, z: -5 } }),
  ],
};

const assetKey = "users/u/models/receiver-source.glb";
const lodKey = "users/u/lods/receiver-lod.glb";
const lodScene: Scene = {
  ...walkScene,
  id: "godot-frozen-lod",
  title: "Frozen receiver LOD",
  revision: 11,
  discipline: "game",
  objects: [
    box("instance-a", { asset: assetKey, material: "Receiver oak", provenance: "visual_only",
      position: { x: -3, y: 1, z: 2 }, size: { width: 1, height: 2, depth: 0.5 }, rotation: { x: 0, y: 30, z: 0 } }),
    box("instance-b", { asset: assetKey, material: "Receiver oak", provenance: "visual_only",
      position: { x: 4, y: 0.5, z: -1 }, size: { width: 2, height: 1, depth: 0.5 }, rotation: { x: 0, y: -45, z: 0 } }),
  ],
  settings: {
    "lens-games": {
      ...defaultGamesSettings,
      lods: { "instance-a": [lodKey], "instance-b": [lodKey] },
      lodSources: { "instance-a": assetKey, "instance-b": assetKey },
    },
  },
};
const lodBytes = Uint8Array.from(writeLayoutGlb({
  ...lodScene, objects: [box("fixture-lod", { material: "Receiver oak" })],
}));

const sha = (b: string | Uint8Array) => createHash("sha256").update(b).digest("hex");
const snapshot = readFileSync(join(contracts, "scene-snapshot.json"));
const cases: Record<string, Scene> = { contract: JSON.parse(snapshot.toString("utf8")) as Scene, walk: walkScene, lod: lodScene };
const plan: Record<string, unknown> = { sceneSha256: { contract: sha(snapshot), walk: sha(JSON.stringify(walkScene)), lod: sha(JSON.stringify(lodScene)) }, files: [] };
for (const [name, scene] of Object.entries(cases)) {
  writeFileSync(join(mkdir(join(out, name)), "scene.json"), JSON.stringify(scene, null, 2));
  for (const target of ["godot4", "ue5", "unity6"]) {
    // The manifest looks up dress variants (FBX) for an object with an asset; this
    // read-only stub answers "no dress row". The R2 stand-in serves only the synthetic LOD bytes.
    const env = {
      DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) },
      BUCKET: {
        head: async (key: string) => key === lodKey ? { size: lodBytes.byteLength } : null,
        get: async (key: string) => key === lodKey ? { arrayBuffer: async () => lodBytes.buffer } : null,
      },
    };
    const ctx = { userId: "u", sceneId: scene.id, scene, options: { target, engineWriterProfile: 2 }, env } as unknown as ExportContext;
    for (const id of ["glb-engine", "engine-collision", "engine-manifest", "engine-lods"]) {
      const writer = contributor(id);
      if (!writer) throw new Error(`Missing production contributor ${id}`);
      const extra = await writer.load?.(ctx);
      for (const file of writer.plan(scene, extra)) {
        const bytes = await writer.write(file.path, scene, extra, ctx);
        const path = join(out, name, target, file.path);
        mkdir(dirname(path));
        writeFileSync(path, bytes);
        (plan.files as unknown[]).push({ case: name, target, path: file.path, writer: id, bytes: Buffer.byteLength(bytes), sha256: sha(bytes) });
      }
    }
  }
}
writeFileSync(join(out, "plan.json"), JSON.stringify(plan, null, 2));
console.log(`Wrote ${(plan.files as unknown[]).length} files to ${out}`);

function mkdir(path: string) {
  mkdirSync(path, { recursive: true });
  return path;
}
