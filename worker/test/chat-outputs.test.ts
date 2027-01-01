/** Deleting a chat or project removes the images its replies made (#1373). */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import app from "../index";
import type { Env } from "../env";
import { DELETED_DAYS } from "../../shared/schema";
import { deleteWithOutputs } from "../services/chat-outputs";
import { sweepDeleted } from "../services/deletions";
import { priceTable, spendCeiling } from "../services/pricing";
import { workspaceCreditBalance } from "../services/workspace-credits";
import { fundWallet, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene } from "./scene-fixtures";

// Synthetic: no price is approved, and an image needs one, a confirmation and credits (#838).
const PRICE = { kind: "image", provider: "workersai", quality: "draft" as const, credits: 3, minutes: 1 }, FUNDS = 100_000_000;
const fund = (who: TestUser) => fundWallet(who.id, FUNDS);

let user: TestUser, other: TestUser;
afterEach(() => { priceTable.splice(priceTable.indexOf(PRICE), 1); spendCeiling.approved = null; });
beforeEach(async () => {
  priceTable.push(PRICE);
  spendCeiling.approved = { accountCredits: 1000, totalCredits: 1000, days: 30 };
  await resetDatabase();
  user = await registerUser("chat-files@example.test");
  other = await registerUser("chat-files-other@example.test");
  await fund(user); await fund(other);
});

/** A synthetic image model: every reply gets new bytes. */
const model = (during: () => Promise<unknown> = async () => {}) => ({
  ...env, EXECUTION_POLICY: "hosted-legacy",
  AI: { run: async (name: string) => {
    if (!name.includes("flux")) return { response: "refined" };
    await during();
    return { image: btoa("synthetic image") };
  } },
}) as unknown as Env;
async function say(as: TestUser, chat: string, target = model(), operationId: string = crypto.randomUUID()) {
  const context = createExecutionContext();
  const res = await app.fetch(new Request(`https://test/api/chats/${chat}/messages`, {
    ...json("POST", { content: "A synthetic hall", confirm: { credits: PRICE.credits, operationId } }),
    headers: { "Content-Type": "application/json", Origin: "https://test", Cookie: as.cookie },
  }), target, context);
  await waitOnExecutionContext(context);
  return res;
}
const made = async (res: Response) => {
  expect(res.status).toBe(201);
  const { assistantMessage } = (await res.json()) as { assistantMessage: { outputs: { url: string }[] } };
  return assistantMessage.outputs[0].url.replace("/api/assets/", "");
};
const project = async (as = user) =>
  ((await (await requestAs(as, "/api/projects", json("POST", { title: "Same name", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
const chat = async (projectId: string, as = user) =>
  ((await (await requestAs(as, `/api/projects/${projectId}/chats`, json("POST", { title: "Chat" }))).json()) as { id: string }).id;
const remove = async (path: string, as = user) => (await requestAs(as, path, { method: "DELETE" })).status;
const files = async (as: TestUser) => (await env.BUCKET.list({ prefix: `users/${as.id}/` })).objects.map((o) => o.key).sort();
const messages = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_messages").first<{ n: number }>())!.n;

it("removes a deleted chat's images and rows, and no other chat's or person's", async () => {
  const here = await project(), theirs = await project(other);
  const going = await chat(here), staying = await chat(here), foreign = await chat(theirs, other);
  const gone = [await made(await say(user, going)), await made(await say(user, going))];
  const kept = await made(await say(user, staying)), foreignFile = await made(await say(other, foreign));
  expect(await files(user)).toEqual([...gone, kept].sort());

  expect(await remove(`/api/chats/${going}`, other)).toBe(404);
  expect(await files(user)).toHaveLength(3);
  expect(await remove(`/api/chats/${going}`)).toBe(204);
  expect(await files(user)).toEqual([kept]);
  expect(await files(other)).toEqual([foreignFile]);
  expect(await messages()).toBe(4);
  // Queue keeps each line, and names a file only while it is there.
  const lines = (await env.DB.prepare("SELECT r2_key, output_keys FROM generation_jobs WHERE user_id = ? ORDER BY r2_key").bind(user.id).all()).results;
  expect(lines).toEqual([...gone.map(() => ({ r2_key: null, output_keys: "[]" })), { r2_key: kept, output_keys: JSON.stringify([kept]) }]);
  // What the deleted images cost stays on the account.
  expect(await workspaceCreditBalance(env.DB, user.id)).toMatchObject({ reserved: 0, spent: 9_000_000 });
});

it("leaves nothing a person wrote behind in Queue, also for a picture that failed", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const going = await chat(await project());
  await made(await say(user, going));
  await say(user, going, model(async () => { throw new Error("no picture"); }));
  expect(await remove(`/api/chats/${going}`)).toBe(204);
  const { results } = await env.DB.prepare("SELECT * FROM generation_jobs WHERE user_id = ?").bind(user.id).all();
  expect(results.map((r) => r.status).sort()).toEqual(["failed", "succeeded"]);
  expect(JSON.stringify(results)).not.toContain("synthetic hall");
  errors.mockRestore();
});

it("keeps a project's images while it can be restored, and removes them with it for good", async () => {
  const here = await project(), elsewhere = await project();
  await made(await say(user, await chat(here)));
  const kept = await made(await say(user, await chat(elsewhere)));
  expect(await remove(`/api/projects/${here}`)).toBe(204);
  expect(await files(user)).toHaveLength(2);
  expect(await sweepDeleted(env, Date.now() + (DELETED_DAYS + 1) * 86_400_000)).toEqual({ deleted: 1, failed: 0 });
  expect(await files(user)).toEqual([kept]);
});

it("keeps an image that a scene, a take, a render or another chat still uses", async () => {
  const here = await project(), going = await chat(here), staying = await chat(here), scene = await createScene(user);
  const [inScene, inTake, inJob, inChat, unused] = await Promise.all([1, 2, 3, 4, 5].map(async () => made(await say(user, going))));
  await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", {}));
  await env.DB.batch([
    env.DB.prepare("UPDATE scenes SET graph = json_set(graph, '$.settings.reference', ?) WHERE id = ?").bind(inScene, scene.id),
    env.DB.prepare("UPDATE takes SET snapshot = json_set(snapshot, '$.settings.reference', ?) WHERE scene_id = ?").bind(inTake, scene.id),
    env.DB.prepare("INSERT INTO generation_jobs (id, user_id, status, prompt, request_json) VALUES ('job-uses', ?, 'succeeded', 'x', ?)").bind(user.id, JSON.stringify({ image: inJob })),
    env.DB.prepare("INSERT INTO chat_messages (id, chat_id, project_id, user_id, role, content, attachments) VALUES ('msg-uses', ?, ?, ?, 'user', 'x', ?)")
      .bind(staying, here, user.id, JSON.stringify([{ url: inChat }])),
  ]);
  expect(await remove(`/api/chats/${going}`)).toBe(204);
  expect(await files(user)).toEqual([inScene, inTake, inJob, inChat].sort());
  expect(await env.BUCKET.head(unused)).toBeNull();
});

it("never deletes a file that is not the person's own generated image, whatever a row says", async () => {
  const here = await project(), going = await chat(here), foreign = await made(await say(other, await chat(await project(other), other)));
  const mine = `users/${user.id}/projects/${here}/files/${"a".repeat(64)}`;
  await env.BUCKET.put(mine, "project file");
  const urls = [foreign, mine, `users/${user.id}/../${foreign}`, "", null].map((key) => ({ url: key && `/api/assets/${key}` }));
  await env.DB.batch([JSON.stringify(urls), "not json", '{"url":1}', "[null, 3]"].map((outputs, i) =>
    env.DB.prepare("INSERT INTO chat_messages (id, chat_id, project_id, user_id, role, content, outputs) VALUES (?, ?, ?, ?, 'assistant', 'x', ?)")
      .bind(`msg-odd-${i}`, going, here, user.id, outputs)));
  expect(await remove(`/api/chats/${going}`)).toBe(204);
  expect(await files(user)).toEqual([mine]);
  expect(await files(other)).toEqual([foreign]);
});

it("finishes an interrupted deletion when it is asked again", async () => {
  const going = await chat(await project());
  await made(await say(user, going));
  const failing = { DB: env.DB, BUCKET: { list: env.BUCKET.list.bind(env.BUCKET), delete: async () => { throw new Error("storage down"); } } as unknown as R2Bucket };
  const row = [env.DB.prepare("DELETE FROM project_chats WHERE id = ?").bind(going)];
  await expect(deleteWithOutputs(failing, user.id, { chat: going }, row)).rejects.toThrow("storage down");
  expect([await messages(), (await files(user)).length]).toEqual([2, 1]);
  expect(await remove(`/api/chats/${going}`)).toBe(204);
  expect([await messages(), (await files(user)).length]).toEqual([0, 0]);
});

it("removes a reply saved while the files were being deleted", async () => {
  const here = await project(), going = await chat(here), first = await made(await say(user, going));
  let late = "";
  const racing = { DB: env.DB, BUCKET: { list: env.BUCKET.list.bind(env.BUCKET), delete: async (keys: string[]) => {
    if (!late) late = await made(await say(user, going));
    await env.BUCKET.delete(keys);
  } } as unknown as R2Bucket };
  await deleteWithOutputs(racing, user.id, { chat: going }, [env.DB.prepare("DELETE FROM project_chats WHERE id = ?").bind(going)]);
  expect(late).not.toBe(first);
  expect(await files(user)).toEqual([]);
});

it("leaves no image when the chat is deleted while its reply is being made", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const going = await chat(await project());
  const res = await say(user, going, model(() => remove(`/api/chats/${going}`)));
  expect(res.status).toBe(404);
  expect(await workspaceCreditBalance(env.DB, user.id)).toEqual({ available: FUNDS, reserved: 0, spent: 0 });
  expect(await files(user)).toEqual([]);
  expect(await messages()).toBe(0);
  errors.mockRestore();
});

/** The reply's INSERT ends without an answer, saved or not. `unreadable`: nor can the reply be looked up. */
const answerLost = ({ saved = true, unreadable = false }) => ({
  ...model(),
  DB: {
    batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
    prepare: (sql: string) => {
      const real = env.DB.prepare(sql), insert = sql.includes("'assistant'"), lookUp = sql.includes("chat_messages WHERE id = ?");
      if (!insert && !(lookUp && unreadable)) return real;
      return { bind: (...values: unknown[]) => ({ first: async () => {
        if (insert && saved) await real.bind(...values).first();
        throw new Error("The answer was lost");
      } }) };
    },
  },
}) as unknown as Env;
const replies = async () => (await env.DB.prepare("SELECT outputs FROM chat_messages WHERE role = 'assistant'").all<{ outputs: string }>()).results;
const incurred = () => env.DB.prepare("SELECT incurred_microcredits AS n FROM workspace_credit_reservations").first("n");

it("keeps the image of a saved reply when the answer to saving it was lost, and charges once", async () => {
  const here = await chat(await project()), operation = crypto.randomUUID();
  const res = await say(user, here, answerLost({}), operation);
  const image = await made(res.clone() as Response);
  expect(await files(user)).toEqual([image]);
  expect(await (await requestAs(user, `/api/assets/${image}`)).text()).toBe("synthetic image");
  expect(await replies()).toEqual([{ outputs: expect.stringContaining(image) }]);
  const paid = { available: FUNDS - 3_000_000, reserved: 0, spent: 3_000_000 };
  expect(await workspaceCreditBalance(env.DB, user.id)).toEqual(paid);
  // The same request again: shows that reply, nothing made or charged.
  const again = await say(user, here, model(), operation);
  expect([again.status, await again.json()]).toEqual([200, { ...(await res.json()) as object, applied: null, replayed: true }]);
  expect([await files(user), await messages(), await workspaceCreditBalance(env.DB, user.id)]).toEqual([[image], 2, paid]);
});

it("removes the image and charges nothing when the reply was not saved", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  expect((await say(user, await chat(await project()), answerLost({ saved: false }))).status).toBe(500);
  expect([await files(user), await replies(), await incurred()]).toEqual([[], [], 3_000_000]);
  expect(await workspaceCreditBalance(env.DB, user.id)).toEqual({ available: FUNDS, reserved: 0, spent: 0 });
  errors.mockRestore();
});

it.each([true, false])("keeps the image and holds the credits when nobody can tell whether the reply was saved (it was: %s)", async (saved) => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const here = await chat(await project()), operation = crypto.randomUUID();
  expect((await say(user, here, answerLost({ saved, unreadable: true }), operation)).status).toBe(500);
  const held = { available: FUNDS - 3_000_000, reserved: 3_000_000, spent: 0 };
  expect([(await files(user)).length, (await replies()).length, await workspaceCreditBalance(env.DB, user.id)]).toEqual([1, saved ? 1 : 0, held]);
  // Once the database answers, a saved reply is shown; without one the outcome stays unknown.
  expect((await say(user, here, model(), operation)).status).toBe(saved ? 200 : 409);
  expect([(await files(user)).length, await workspaceCreditBalance(env.DB, user.id)]).toEqual([1, held]);
  errors.mockRestore();
});

it("shows and charges a saved reply also when its chat cannot be marked as updated", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const here = await chat(await project());
  await env.DB.prepare("CREATE TRIGGER refuse_touch BEFORE UPDATE ON project_chats BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
  try {
    const key = await made(await say(user, here));
    expect(await files(user)).toEqual([key]);
  } finally { await env.DB.prepare("DROP TRIGGER refuse_touch").run(); vi.restoreAllMocks(); }
  expect([await messages(), await workspaceCreditBalance(env.DB, user.id)]).toEqual([2, expect.objectContaining({ reserved: 0, spent: 3_000_000 })]);
});
