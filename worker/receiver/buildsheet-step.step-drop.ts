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
 *  3. resizes the platform to 2.5 m wide and the stair to 3.3 m deep, freezes
 *     take B and downloads again: real changed-dimension output for the
 *     negative controls.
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

async function download(owner: Parameters<typeof requestAs>[0], sceneId: string, take: string) {
  expect((await requestAs(owner, `/api/scenes/${sceneId}/takes`, json("POST", { name: take }))).status).toBe(201);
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
      step: step.status === 200 ? await step.text() : await step.text().then((t) => t.slice(0, 300)),
    };
  }
  return out;
}

it("writes the build-sheet STEP drop: three template pieces, two takes", async () => {
  const owner = await registerUser("step-drop@example.test");
  const sceneId = (await createScene(owner)).id;
  const ok = (res: Response) => expect(res.status).toBe(200);
  ok(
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
  ok(
    await edit(owner, sceneId, [
      { type: "resize", id: "platform", size: { width: 2.5, depth: 1.2, height: 0.4 } },
      { type: "resize", id: "stair", size: { width: 1.2, depth: 3.3, height: 1.2 } },
    ]),
  );
  const b = await download(owner, sceneId, "STEP drop B");
  const sceneB = await (await requestAs(owner, `/api/scenes/${sceneId}`)).json();
  await expect(JSON.stringify({ pieces, scenes: { A: sceneA, B: sceneB }, takes: { A: a, B: b } }, null, 1)).toMatchFileSnapshot("./.out/buildsheet-step.json");
});
