import { expect, it } from "vitest";
import { sessionFromChat, sessionRef, sessionSchema } from "../../shared/sessions";
import { MemorySessions } from "./fixtures/session-store";
import { sessionContract } from "./session-contract";

sessionContract("in memory, for tests", async () => {
  const owned = new Set(["a/project-a", "a/project-a/scene-a", "a/project-a2", "b/project-b"]);
  const store = new MemorySessions((owner, project, scene) => owned.has(`${owner}/${project}`) && (scene === null || owned.has(`${owner}/${project}/${scene}`)));
  return {
    store, a: "a", b: "b", projectA: "project-a", projectA2: "project-a2", projectB: "project-b", sceneA: "scene-a",
    later: (ms) => store.later(ms),
    forget: async (owner, project) => { owned.delete(`${owner}/${project}`); },
    loseScene: async (owner, project, scene) => { owned.delete(`${owner}/${project}/${scene}`); },
    handOver: async (from, to, project) => { owned.delete(`${from}/${project}`); owned.add(`${to}/${project}`); },
    backup: async () => { const rows = structuredClone(store.rows); return async () => { store.rows = rows; }; },
  };
});

it("reads an existing chat as a session with its own id, and invents no scene, model or usage", () => {
  const session = sessionFromChat({ id: "chat-1", projectId: "project-a", title: "Old chat", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" }, 3);
  expect(sessionSchema.parse(session)).toMatchObject({ id: "chat-1", sceneId: null, origin: "chat", model: null, lastActiveAt: "2026-01-02T00:00:00.000Z", usage: { turns: 3, credits: 0 } });
});
it("names an object only together with its scene, since two scenes may use the same object id", () => {
  expect(sessionRef.safeParse({ kind: "object", id: "bench" }).success).toBe(false);
  expect(sessionRef.safeParse({ kind: "object", id: "bench", sceneId: "scene-a" }).success).toBe(true);
});
