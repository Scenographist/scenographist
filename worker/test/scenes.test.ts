import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  registerUser,
  requestAs,
  request,
  json,
  resetDatabase,
  type TestUser,
  expireDeleted,
} from "./helpers";
import { writeScene, sceneRequest } from "../services/scene";
import {
  applyOps,
  validateScene,
  objectBox,
  combinedBox,
  distance,
  MAX_SCENE_OBJECTS,
  MAX_SCENE_BYTES,
  registerSceneSetting,
  type Scene,
  type SceneObjectInput,
} from "../../shared/scene";
import { z } from "zod";
const object = (id = "box", x = 0): SceneObjectInput => ({
  id,
  parentId: null,
  name: id,
  group: "set",
  role: "platform",
  kind: "box",
  params: {},
  position: { x, y: 0.5, z: 0 },
  size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 },
  status: "blockout",
  asset: null,
  material: null,
  notes: null,
  visible: true,
  locked: false,
});
let user: TestUser, other: TestUser, scene: Scene, projectId: string;
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("scene@example.test");
  other = await registerUser("other@example.test");
  const p = await requestAs(
    user,
    "/api/projects",
    json("POST", {
      title: "Orbital Opera",
      category: "stage-design",
      chatType: "concept",
      spatialConstraints: { width: 24, depth: 18, height: 12 },
    }),
  );
  projectId = ((await p.json()) as { id: string }).id;
  const s = await requestAs(
    user,
    `/api/projects/${projectId}/scenes`,
    json("POST", { title: "Orbital Opera, main stage" }),
  );
  expect(s.status).toBe(201);
  scene = (await s.json()) as Scene;
});
// New scenes start at the revision that recorded Take 1 (#10); offsets count edits after it.
const ops = (operations: unknown[], offset = 0) =>
  json("POST", { baseRevision: scene.revision + offset, ops: operations });
const add = (o = object()) => ({ type: "add", object: o });
async function snapshot() {
  return (await (
    await requestAs(user, `/api/scenes/${scene.id}`)
  ).json()) as Scene;
}
function message(ws: WebSocket) {
  return new Promise<any>((resolve) =>
    ws.addEventListener(
      "message",
      (e) => resolve(JSON.parse(e.data as string)),
      { once: true },
    ),
  );
}
describe("scene ownership and schema", () => {
  it("scopes all scene and project scene routes", async () => {
    for (const [path, init] of [
      [`/api/projects/${projectId}/scenes`, {}],
      [`/api/projects/${projectId}/scenes`, json("POST", {})],
      [`/api/scenes/${scene.id}`, {}],
      [
        `/api/scenes/${scene.id}`,
        json("PUT", { baseRevision: scene.revision, objects: [] }),
      ],
      [`/api/scenes/${scene.id}`, { method: "DELETE" }],
      [`/api/scenes/${scene.id}/ops`, {}],
      [`/api/scenes/${scene.id}/ops`, ops([add()])],
      [`/api/scenes/${scene.id}/live`, { headers: { Upgrade: "websocket" } }],
    ] as [string, RequestInit][]) {
      expect((await request(path, init)).status).toBe(401);
      expect((await requestAs(other, path, init)).status).toBe(404);
    }
  });
  it("defaults stage discipline and dimensions, allows explicit game", async () => {
    expect(scene.discipline).toBe("stage");
    expect(scene.bounds).toEqual({ width: 24, depth: 18, height: 12 });
    const res = await requestAs(
      user,
      `/api/projects/${projectId}/scenes`,
      json("POST", { discipline: "game" }),
    );
    expect(((await res.json()) as Scene).discipline).toBe("game");
  });
  it("rejects unknown fields, provenance, origin, params and settings", async () => {
    for (const candidate of [
      { ...object(), provenance: "exact" },
      { ...object(), origin: "drawn" },
      { ...object(), extra: true },
      { ...object(), kind: "unknown" },
      { ...object(), params: { bad: true } },
    ])
      expect(
        (
          await requestAs(
            user,
            `/api/scenes/${scene.id}/ops`,
            ops([add(candidate)]),
          )
        ).status,
      ).toBe(400);
    expect(
      (
        await requestAs(
          user,
          `/api/scenes/${scene.id}/ops`,
          ops([{ type: "set scene setting", key: "unknown", value: true }]),
        )
      ).status,
    ).toBe(400);
  });
});
describe("validated atomic operations", () => {
  it("persists transforms, rejects stale edits and reports history", async () => {
    expect(
      (await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([add()])))
        .status,
    ).toBe(200);
    const res = await requestAs(
      user,
      `/api/scenes/${scene.id}/ops`,
      ops(
        [
          { type: "move", id: "box", position: { x: 3, y: 0.5, z: 2 } },
          { type: "set material", id: "box", material: "steel" },
          { type: "set notes", id: "box", notes: "confirmed" },
        ],
        1,
      ),
    );
    expect(res.status).toBe(200);
    expect((await snapshot()).objects[0]).toMatchObject({
      position: { x: 3, y: 0.5, z: 2 },
      material: "steel",
      notes: "confirmed",
      provenance: "exact",
    });
    expect(
      (
        await requestAs(
          user,
          `/api/scenes/${scene.id}/ops`,
          ops([{ type: "rename", id: "box", name: "stale" }], 1),
        )
      ).status,
    ).toBe(409);
    const log = (await (
      await requestAs(user, `/api/scenes/${scene.id}/ops?since=${scene.revision + 1}&objectId=box`)
    ).json()) as any[];
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      revision: scene.revision + 2,
      userId: user.id,
      source: "http",
    });
  });
  it("never partially writes invalid bounds, size or overlap batches", async () => {
    for (const objects of [
      [object("a", 100)],
      [{ ...object(), size: { width: 0, height: 1, depth: 1 } }],
      [object("a"), object("b")],
    ]) {
      const res = await requestAs(
        user,
        `/api/scenes/${scene.id}/ops`,
        ops(objects.map((o) => add(o))),
      );
      expect(res.status).toBe(422);
      expect(((await res.json()) as any).details.length).toBeGreaterThan(0);
      expect((await snapshot()).revision).toBe(scene.revision);
    }
    expect((await snapshot()).objects).toHaveLength(0);
  });
  it("derives model and generated-asset provenance, rejects foreign assets", async () => {
    expect(
      (
        await writeScene(
          env,
          user.id,
          scene.id,
          { baseRevision: scene.revision, ops: [add() as any] },
          "model-layout",
          "model-proposed",
        )
      ).status,
    ).toBe(200);
    expect((await snapshot()).objects[0].provenance).toBe("visual only");
    expect(
      (
        await requestAs(
          user,
          `/api/scenes/${scene.id}/ops`,
          ops(
            [
              {
                type: "set asset",
                id: "box",
                asset: `users/${other.id}/foreign.glb`,
              },
            ],
            1,
          ),
        )
      ).status,
    ).toBe(400);
    const key = `users/${user.id}/models/generated.glb`;
    await env.DB.prepare(
      "INSERT INTO generation_jobs(id,user_id,mode,status,prompt,r2_key,created_at,updated_at) VALUES('gen',?,'3D','succeeded','test',?,datetime('now'),datetime('now'))",
    )
      .bind(user.id, key)
      .run();
    const res = await requestAs(
      user,
      `/api/scenes/${scene.id}/ops`,
      ops([add({ ...object("generated", 3), asset: key })], 1),
    );
    expect(res.status).toBe(200);
    expect(
      (await snapshot()).objects.find((o) => o.id === "generated")?.provenance,
    ).toBe("visual only");
  });
  it("clears DO, log and D1 on project deletion", async () => {
    await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([add()]));
    expect(
      (
        await requestAs(user, `/api/projects/${projectId}`, {
          method: "DELETE",
        })
      ).status,
    ).toBe(204);
    expect((await requestAs(user, `/api/scenes/${scene.id}`)).status).toBe(404);
    await expireDeleted();
    const log = await env.DB.prepare(
      "SELECT count(*) AS n FROM scene_operations WHERE scene_id=?",
    )
      .bind(scene.id)
      .first<{ n: number }>();
    expect(log?.n).toBe(0);
  });
  it("keeps editing free of generation jobs and queue calls", async () => {
    await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([add()]));
    expect(
      (
        await env.DB.prepare(
          "SELECT count(*) AS n FROM generation_jobs",
        ).first<{ n: number }>()
      )?.n,
    ).toBe(0);
  });
});
it("broadcasts to two hibernating connections and ignores reviewer writes", async () => {
  const res = await requestAs(user, `/api/scenes/${scene.id}/live`, {
    headers: { Upgrade: "websocket" },
  });
  const a = res.webSocket!;
  a.accept();
  const res2 = await requestAs(user, `/api/scenes/${scene.id}/live`, {
    headers: { Upgrade: "websocket" },
  });
  const b = res2.webSocket!;
  b.accept();
  const linkResponse = await requestAs(user, `/api/scenes/${scene.id}/review-links`, json("POST", { access: "view" }));
  expect(linkResponse.status).toBe(201);
  const { token } = await linkResponse.json() as { token: string };
  const readOnly = await request(`/api/review/${token}/live`, { headers: { Upgrade: "websocket" } });
  expect(readOnly.status).toBe(101);
  const reviewer = readOnly.webSocket!;
  reviewer.accept();
  reviewer.send(
    JSON.stringify({ baseRevision: scene.revision, ops: [add(object("ignored"))] }),
  );
  const received = message(b);
  a.send(JSON.stringify({ baseRevision: scene.revision, ops: [add()] }));
  expect(await received).toMatchObject({
    revision: scene.revision + 1,
    userId: user.id,
    source: "socket",
  });
  expect((await snapshot()).objects.map((o) => o.id)).toEqual(["box"]);
  a.close(1000);
  b.close(1000);
  reviewer.close(1000);
});
it("validates rotated boxes, hierarchy, maxima and combined geometry in pure code", () => {
  const s = applyOps(scene, [add() as any]);
  expect(objectBox(s.objects[0]).max.y).toBe(1);
  expect(combinedBox(s.objects)?.min.x).toBe(-0.5);
  expect(distance({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 })).toBe(5);
  s.objects[0].parentId = "missing";
  expect(validateScene(s).some((v) => v.code === "missing-parent")).toBe(true);
  s.objects[0].parentId = "box";
  expect(validateScene(s).some((v) => v.code === "parent-cycle")).toBe(true);
  s.objects[0].position.x = Infinity;
  expect(validateScene(s).some((v) => v.code === "non-finite")).toBe(true);
  const many = {
    ...scene,
    objects: Array.from({ length: MAX_SCENE_OBJECTS + 1 }, (_, i) => ({
      ...object(String(i)),
      provenance: "exact" as const,
    })),
  };
  expect(validateScene(many).some((v) => v.code === "object-count")).toBe(true);
  const large = { ...scene, title: "a".repeat(MAX_SCENE_BYTES) };
  expect(validateScene(large).some((v) => v.code === "document-size")).toBe(
    true,
  );
});

it("validates replacement metadata through the same Durable Object write path", async () => {
 const res=await requestAs(user,`/api/scenes/${scene.id}`,json("PUT",{baseRevision:scene.revision,title:"Replaced scene",discipline:"game",bounds:{width:30,depth:20,height:10},objects:[object()]}));
 expect(res.status).toBe(200);
 expect(await snapshot()).toMatchObject({title:"Replaced scene",discipline:"game",revision:scene.revision+1,bounds:{width:30,depth:20,height:10}});
 const bad=await requestAs(user,`/api/scenes/${scene.id}`,json("PUT",{baseRevision:scene.revision+1,bounds:{width:0.1,depth:0.1,height:0.1},objects:[object()]}));
 expect(bad.status).toBe(422);expect((await snapshot()).revision).toBe(scene.revision+1);
 const log=await (await requestAs(user,`/api/scenes/${scene.id}/ops?since=${scene.revision}`)).json() as any[];
 expect(log[0].snapshotRequired).toBe(true);
});
it("returns typed cap violations and keeps a capped service operation history", async () => {
 const res=await requestAs(user,`/api/scenes/${scene.id}/ops`,ops(Array.from({length:MAX_SCENE_OBJECTS+1},(_,i)=>add(object(String(i))))));
 expect(res.status).toBe(422);expect((await res.json() as any).details.some((v:any)=>v.code==="object-count")).toBe(true);
 await writeScene(env,user.id,scene.id,{baseRevision:scene.revision,ops:[add() as any]},"history-test","drawn");
 for(let revision=1;revision<=101;revision++)expect((await writeScene(env,user.id,scene.id,{baseRevision:scene.revision+revision,ops:[{type:"set notes",id:"box",notes:String(revision)}]},"history-test","drawn")).status).toBe(200);
 const log=await (await requestAs(user,`/api/scenes/${scene.id}/ops?since=${scene.revision}`)).json() as any[];
 expect(log).toHaveLength(100);expect(log[0].revision).toBe(scene.revision+3);expect(log[99].revision).toBe(scene.revision+102);
});

it("refuses finite inputs whose derived rotation or bounds overflow", async () => {
  const response = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([add({
    ...object(), rotation: { x: Number.MAX_VALUE, y: 0, z: 0 },
  })]));
  expect(response.status).toBe(422);
  expect((await response.json() as { details: { code: string }[] }).details.some((v) => v.code === "non-finite")).toBe(true);
  expect((await snapshot()).revision).toBe(scene.revision);
});
