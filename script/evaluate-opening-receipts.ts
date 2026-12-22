import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openingScheduleCsv } from "../shared/lens/arch/openings";
import { sceneObjectSchema, type Scene } from "../shared/scene";
import { openingScheduleReceipt } from "../scripts/intelligence/opening-receipts.mjs";

const [out, testedSha] = process.argv.slice(2);
if (!out || !/^[0-9a-f]{40}$/.test(testedSha ?? "")) {
  throw new Error("Usage: evaluate-opening-receipts.ts <output-directory> <tested-sha>");
}

const fixtureDir = new URL("../scripts/intelligence/fixtures/opening-receipt/", import.meta.url);
const fixtureBytes = await readFile(new URL("opening-fixture.json", fixtureDir));
const expectedBytes = await readFile(new URL("opening-expected.csv", fixtureDir));
const fixture = JSON.parse(fixtureBytes.toString("utf-8"));
const object = (id: string, kind: "wall" | "opening", name: string, xyz: number[], whd: number[]) => {
  const [x, y, z] = xyz;
  const [width, height, depth] = whd;
  return sceneObjectSchema.parse({
    id, kind, name, parentId: kind === "wall" ? null : "wall",
    params: kind === "wall" ? {} : { type: "window" },
    position: { x, y, z }, size: { width, height, depth },
    rotation: { x: 0, y: 0, z: 0 }, group: "set", role: "", status: "blockout",
    asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact",
  });
};
const scene = {
  objects: [
    object("wall", "wall", "Fixture wall", fixture.wall.position, fixture.wall.size),
    ...fixture.openings.map(({ id, position }: { id: string; position: number[] }) =>
      object(id, "opening", "Boundary opening", position, fixture.openingSize)),
  ],
} satisfies Pick<Scene, "objects">;
const scheduleBytes = Buffer.from(openingScheduleCsv(scene as Scene, { revision: fixture.revision, take: null }));
const env = process.env;
const receipt = openingScheduleReceipt({
  fixtureBytes, expectedBytes, scheduleBytes, testedSha,
  measuredAt: new Date().toISOString(),
  repository: env.GITHUB_REPOSITORY ?? "Scenographist/scenographist",
  run: env.GITHUB_ACTIONS === "true"
    ? { id: env.GITHUB_RUN_ID, attempt: Number(env.GITHUB_RUN_ATTEMPT), job: env.GITHUB_JOB }
    : null,
});
await mkdir(out, { recursive: true });
await writeFile(join(out, "opening-schedule.csv"), scheduleBytes);
await writeFile(join(out, "opening-schedule-receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
console.log(`opening schedule: ${receipt.outcome}, ${receipt.measurements.length} comparisons`);
process.exitCode = receipt.outcome === "passed" ? 0 : 1;
