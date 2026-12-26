// A World generating when its scene or project is deleted: after a restore it is stopped, not "Generating…" for ever.
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { overrideProvider } from "../services/providers";
import { cancelJob } from "../services/jobs";
let user: TestUser, sceneId: string, projectId: string; const undo: (() => unknown)[] = [];
const settings = env as unknown as Record<string, string | undefined>;
beforeEach(async () => {
  await resetDatabase(); user = await registerUser("wd@example.test");
  const s = await createScene(user); sceneId = s.id; projectId = s.projectId;
  await edit(user, sceneId, [{ type: "add", object: primitive("platform", "deck") }]);
  undo.push(overrideProvider("worldlabs", { termsStatus: "confirmed", checkedOn: "2026-12-25", doc: "worldlabs" }));
  settings.WORLDLABS_API_KEY = "synthetic";
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async () => undefined as never);
});
afterEach(() => { vi.restoreAllMocks(); while (undo.length) undo.pop()!(); delete settings.WORLDLABS_API_KEY; });
it.each(["cancel", "scenes", "projects"])("a World that was generating can be tried again after: %s", async (how) => {
  const r = await requestAs(user, `/api/scenes/${sceneId}/worlds`, json("POST", { source: "text", prompt: "a city", quality: "draft" }));
  expect(r.status).toBe(202); const job = ((await r.json()) as any).job;
  if (how === "cancel") await cancelJob(env, user.id, job.id);
  else {
    const id = how === "scenes" ? sceneId : projectId;
    expect((await requestAs(user, `/api/${how}/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await requestAs(user, `/api/deleted/${how}/${id}/restore`, json("POST", {}))).status).toBe(204);
  }
  expect(await env.DB.prepare("SELECT status FROM generation_jobs").first("status")).toBe("cancelled");
  const w = (await getScene(user, sceneId)).objects.find((o) => o.kind === "world") as any;
  expect(w.params.state).toBe("failed");
});
