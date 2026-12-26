import { env } from "cloudflare:test";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { GEOMETRY_FILES, PACKAGE_INFO_FORMAT, PACKAGE_INFO_PATH } from "../../shared/export/package-info";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import { requestedOptions } from "../routes/exports";
import { handleExportMessage } from "../services/export/handler";
import type { PackKind } from "../services/export/registry";
import { json, registerUser, requestAs, type TestUser } from "./helpers";
import { createScene, edit, primitive } from "./scene-fixtures";

type Info = ReturnType<typeof import("../../shared/export/package-info").packageInfo>;
async function run(id: string) {
  const { results } = await env.DB.prepare("SELECT id FROM export_files WHERE package_id = ?").bind(id).all<{ id: string }>();
  for (const f of results) await handleExportMessage({ kind: "export", packageId: id, fileId: f.id }, env as never);
  await handleExportMessage({ kind: "export", packageId: id, final: true }, env as never);
}
async function build(user: TestUser, sceneId: string, kind: PackKind, options: Record<string, unknown>) {
  const made = await requestAs(user, `/api/scenes/${sceneId}/exports`, json("POST", { kind, options }));
  expect(made.status).toBe(202);
  const { id } = await made.json() as { id: string };
  await run(id);
  const zip = await requestAs(user, `/api/exports/${id}/archive`);
  expect(zip.status).toBe(200);
  return { id, files: unzipSync(new Uint8Array(await zip.arrayBuffer())) };
}
const read = (files: Record<string, Uint8Array>) => JSON.parse(strFromU8(files[PACKAGE_INFO_PATH])) as Info;

async function setup(name: string) {
  const user = await registerUser(`${name}@example.test`), scene = await createScene(user);
  const size = { width: 1, height: 1, depth: 1 }, lamp = { type: "profile", mode: "1ch", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "", positionId: null, offset: 0, focus: { x: 0, y: 0, z: 0 }, beamAngle: 20 };
  await edit(user, scene.id, [
    primitive("box", "crate", { status: "draft", size, position: { x: 1, y: 0.5, z: 2 } }),
    primitive("box", "crate-mock", { size, position: { x: 4, y: 0.5, z: 2 } }),
    { ...primitive("box", "crate-lamp"), kind: "fixture", group: "lights", role: "fixture", status: "draft", params: lamp, size: { width: 0.3, height: 0.4, depth: 0.3 }, position: { x: 0, y: 5, z: 2 } },
  ].map((object) => ({ type: "add", object })));
  const taken = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "A" }));
  expect(taken.status).toBe(201);
  return { user, sceneId: scene.id, takeId: ((await taken.json()) as { id: string }).id };
}

describe("package-info.json (#543)", () => {
  it("states the source, writer, frames, objects and limits in every pack", async () => {
    const { user, sceneId, takeId } = await setup("info-packs");
    const take = (await env.DB.prepare("SELECT number, snapshot, scene_revision FROM takes WHERE id = ?").bind(takeId).first<{ number: number; snapshot: string; scene_revision: number }>())!;
    for (const [kind, options] of [["previs", {}], ["stage", {}], ["bim", {}], ["engine", { target: "godot4" }]] as const) {
      const { id, files } = await build(user, sceneId, kind, { ...options, takeId }), info = read(files);
      expect(info).toMatchObject({
        format: PACKAGE_INFO_FORMAT,
        source: { sceneId, sceneRevision: take.scene_revision, take: { id: takeId, number: take.number, name: "A" }, snapshotSha256: await sha256Hex(canonicalJson(JSON.parse(take.snapshot))) },
        writer: { application: "Scenographist", profiles: { packageInfo: 1 } },
        package: { kind, settings: options }, sceneFrame: { units: "m", upAxis: "Y", handedness: "right" },
      });
      // Every file, itself included, and nothing that is not there.
      expect(info.files.map((f) => f.path).sort()).toEqual(Object.keys(files).sort());
      expect(info.objects.map((o) => [o.id, o.provenance.geometry])).toEqual(["crate", "crate-mock", "crate-lamp"].map((o) => [o, "scene primitive"]));
      const saved = await env.BUCKET.get(`users/${user.id}/exports/${id}/limitations.json`);
      expect({ release: info.writer.release, limitations: info.limitations }).toEqual(await saved!.json());
      // Nothing that names the account or where a file is stored.
      expect(strFromU8(files[PACKAGE_INFO_PATH])).not.toMatch(new RegExp(`${user.id}|users/|${user.email}`));
    }
  });
  it("says an object ID can be found only where it can", async () => {
    const { user, sceneId, takeId } = await setup("info-ids"), seen: Record<string, boolean> = {};
    for (const [kind, options] of [["previs", {}], ["stage", {}], ["bim", {}], ["engine", { target: "godot4" }]] as const) {
      const { files } = await build(user, sceneId, kind, { ...options, takeId });
      for (const f of read(files).files) if (GEOMETRY_FILES[f.writer]) {
        const text = strFromU8(f.path.endsWith(".mvr") ? unzipSync(files[f.path])["GeneralSceneDescription.xml"] : files[f.path]);
        seen[f.writer] ||= text.includes("crate"); // a pack's USD root only names its layers
      }
    }
    expect(Object.keys(seen).sort()).toEqual(Object.keys(GEOMETRY_FILES).sort());
    for (const [writer, found] of Object.entries(seen)) expect([writer, found]).toEqual([writer, GEOMETRY_FILES[writer].objectId !== null]);
  });
  it("gives the same bytes again, and follows the package's options", async () => {
    const { user, sceneId, takeId } = await setup("info-same");
    const [a, b, less] = [await build(user, sceneId, "stage", { takeId }), await build(user, sceneId, "stage", { takeId }), await build(user, sceneId, "stage", { takeId, blockout: "omit" })];
    expect(a.files[PACKAGE_INFO_PATH]).toEqual(b.files[PACKAGE_INFO_PATH]);
    expect(read(less.files).objects.map((o) => o.id)).toEqual(["crate", "crate-lamp"]);
    expect(read(less.files).limitations.join()).toContain("left out by the package options");
    expect(read(less.files).source.snapshotSha256).toBe(read(a.files).source.snapshotSha256);
  });
  it("adds nothing to a package planned before it, or to an engine request without a target", async () => {
    const { user, sceneId, takeId } = await setup("info-old");
    const made = await requestAs(user, `/api/scenes/${sceneId}/exports`, json("POST", { kind: "stage", options: { takeId } }));
    const { id } = await made.json() as { id: string };
    await env.DB.batch([
      env.DB.prepare("UPDATE export_packages SET options = json_remove(options, '$.packageInfoProfile') WHERE id = ?").bind(id),
      env.DB.prepare("DELETE FROM export_files WHERE package_id = ? AND writer = 'package-info'").bind(id),
    ]);
    await run(id);
    const now = await build(user, sceneId, "stage", { takeId }), old = unzipSync(new Uint8Array(await (await requestAs(user, `/api/exports/${id}/archive`)).arrayBuffer()));
    const { [PACKAGE_INFO_PATH]: added, ...rest } = now.files;
    expect(added).toBeDefined();
    expect(old).toEqual(rest);
    expect((await build(user, sceneId, "engine", { takeId })).files).not.toHaveProperty([PACKAGE_INFO_PATH]);
    expect(requestedOptions('{"takeId":"t","ifcWriterProfile":2,"packageInfoProfile":1}')).toEqual({ takeId: "t" });
  });
});
