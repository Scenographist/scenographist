/**
 * Build-sheet STEP drop for the #148 STEP template check. Like stored-drop, it
 * is not part of the worker suite. It runs only through
 * scripts/receiving/run_step_templates.sh, using vitest.step-receiver.config.ts.
 *
 * Against local, disposable D1 and the real routes, it:
 *  1. builds a synthetic scene with the three template kinds: a platform, a
 *     stair with landing, and a stepped platform. Their sizes and params are
 *     scripts/export-validation/template-cases.json, so the authored oracles
 *     there apply. Each is placed and rotated in the scene, to show the build
 *     sheet is piece-local. It also adds a visual-only platform, which the build
 *     sheet must block, and a box, which has no template;
 *  2. freezes take A and downloads each piece's STEP with
 *     GET /api/scenes/:id/objects/:objectId/build-sheet.step, plus the sheet JSON;
 *  3. downloads every piece again with no edit and no new take (a repeat export);
 *  4. resizes the platform to 2.5 m wide and the stair to 3.3 m deep, freezes
 *     take B and downloads again;
 *  5. changes the stair's riser to 0.24 m and the stepped platform's height to
 *     1.2 m, freezes take C and downloads again. Takes B and C are real
 *     changed-dimension output for the negative controls.
 *
 * workerd cannot write to the host, so the result goes out through
 * toMatchFileSnapshot, with -u, to worker/receiver/.out/buildsheet-step.json
 * (gitignored). Generated ids and the header timestamp change every run. The
 * host check never relies on them, only on geometry and solid names.
 */
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { json, registerUser, requestAs } from "../test/helpers";
import { writeScene } from "../services/scene";
import { createScene, edit, primitive } from "../test/scene-fixtures";
import cases from "../../scripts/export-validation/template-cases.json";

const pieces = [
  { id: "platform", case: "platform", position: { x: -3, y: 0.2, z: 1 }, rotation: { x: 0, y: 30, z: 0 } },
  { id: "stair", case: "stair-landing", position: { x: 2, y: 0.6, z: -2 }, rotation: { x: 0, y: -90, z: 0 } },
  { id: "stepped", case: "stepped-landing", position: { x: 5, y: 0.5, z: 3 }, rotation: { x: 0, y: 0, z: 0 } },
];

/** Freeze a take (unless take is null, for a repeat export) and download every piece. */
async function download(owner: Parameters<typeof requestAs>[0], sceneId: string, take: string | null) {
  if (take) expect((await requestAs(owner, `/api/scenes/${sceneId}/takes`, json("POST", { name: take }))).status).toBe(201);
  const out: Record<string, unknown> = {};
  for (const id of [...pieces.map((p) => p.id), "generated", "box"]) {
    const url = `/api/scenes/${sceneId}/objects/${id}/build-sheet`;
    const sheet = await requestAs(owner, url);
    const body = (await sheet.json()) as Record<string, unknown>;
    const step = await requestAs(owner, `${url}.step`);
    out[id] = {
      sheetState: body.state,
      reason: body.reason ?? null,
      primitives: body.primitives ?? null,
      stepStatus: step.status,
      contentType: step.headers.get("content-type"),
      contentDisposition: step.headers.get("content-disposition"),
      path: `GET /api/scenes/:id/objects/${id}/build-sheet.step`,
      step: step.status === 200 ? await step.text() : await step.text().then((t) => t.slice(0, 300)),
    };
  }
  return out;
}

it("writes the build-sheet STEP drop: three template pieces, two takes", async () => {
  const owner = await registerUser("step-drop@example.test");
  const sceneId = (await createScene(owner)).id;
  const ok = async (res: Response) => expect(res.status, await res.clone().text()).toBe(200);
  await ok(
    await edit(owner, sceneId, [
      ...pieces.map((p) => {
        const c = cases.find((x) => x.name === p.case)!;
        return { type: "add", object: primitive(c.kind, p.id, { name: p.case, size: c.size, params: c.params, position: p.position, rotation: p.rotation }) };
      }),
      { type: "add", object: primitive("box", "box", { name: "Plain box", position: { x: 8, y: 1, z: -6 } }) },
    ]),
  );
  // A platform that arrives as a generated asset is visual only; the sheet must block it.
  const current = (await (await requestAs(owner, `/api/scenes/${sceneId}`)).json()) as { revision: number };
  const generated = await writeScene(env, owner.id, sceneId,
    { baseRevision: current.revision, ops: [{ type: "add", object: primitive("platform", "generated", { name: "Generated platform", position: { x: -8, y: 1, z: -6 } }) }] },
    "receiver drop", "generated asset");
  expect(generated.status, await generated.clone().text()).toBe(200);
  const a = await download(owner, sceneId, "STEP drop A");
  const sceneA = await (await requestAs(owner, `/api/scenes/${sceneId}`)).json();
  // Repeat export of the same sheet with no edit and no new take.
  const again = await download(owner, sceneId, null);
  await ok(
    await edit(owner, sceneId, [
      { type: "resize", id: "platform", size: { width: 2.5, depth: 1.2, height: 0.4 } },
      { type: "resize", id: "stair", size: { width: 1.2, depth: 3.3, height: 1.2 } },
    ]),
  );
  const b = await download(owner, sceneId, "STEP drop B");
  const sceneB = await (await requestAs(owner, `/api/scenes/${sceneId}`)).json();
  // Take C: the stair's rise changes (riser 0.2 -> 0.24 m, so 5 steps) and the
  // stepped platform gets taller (1.0 -> 1.2 m); the platform keeps take B's size.
  await ok(
    await edit(owner, sceneId, [
      { type: "set params", id: "stair", params: { riser: 0.24, going: 0.3 } },
      { type: "resize", id: "stepped", size: { width: 2, depth: 2, height: 1.2 } },
      { type: "move", id: "stepped", position: { x: 5, y: 0.6, z: 3 } }, // keeps it standing on the floor
    ]),
  );
  const c = await download(owner, sceneId, "STEP drop C");
  const sceneC = await (await requestAs(owner, `/api/scenes/${sceneId}`)).json();
  await expect(JSON.stringify({ pieces, scenes: { A: sceneA, B: sceneB, C: sceneC }, takes: { A: a, "A again": again, B: b, C: c } }, null, 1)).toMatchFileSnapshot("./.out/buildsheet-step.json");
});
