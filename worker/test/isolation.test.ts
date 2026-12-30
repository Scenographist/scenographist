import { describe, it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:test";
import { resetDatabase, registerUser, request, requestAs, json, type TestUser } from "./helpers";

beforeEach(resetDatabase);

/**
 * The audit's first critical finding: every project, chat, task and generation
 * endpoint was reachable without a session, and the schema had no ownership
 * column, so records could not be scoped to a user even in principle.
 *
 * These tests pin both halves — that anonymous callers are refused, and that an
 * authenticated user cannot reach another user's records by id.
 */

async function createProject(user: TestUser, title = "Hamlet Stage Design") {
  const res = await requestAs(
    user,
    "/api/projects",
    json("POST", {
      title,
      category: "stage-design",
      chatType: "concept",
      designIntent: { styles: ["minimalist"], mood: "stark", colorPalette: "monochrome", budgetLevel: "medium" },
      spatialConstraints: { width: 15, depth: 12, height: 8 },
    }),
  );
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; title: string };
}

async function createTask(user: TestUser, title = "Review lighting") {
  const res = await requestAs(user, "/api/tasks", json("POST", { title }));
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string };
}

describe("anonymous access", () => {
  const protectedRoutes: Array<[string, string]> = [
    ["GET", "/api/projects/proj-1/scenes"],
    ["POST", "/api/projects/proj-1/scenes"],
    ["GET", "/api/scenes/scene-1"],
    ["PUT", "/api/scenes/scene-1"],
    ["DELETE", "/api/scenes/scene-1"],
    ["POST", "/api/scenes/scene-1/ops"],
    ["GET", "/api/scenes/scene-1/ops"],
    ["GET", "/api/scenes/scene-1/live"],
    ["GET", "/api/projects"],
    ["POST", "/api/projects"],
    ["GET", "/api/projects/proj-1"],
    ["PATCH", "/api/projects/proj-1"],
    ["DELETE", "/api/projects/proj-1"],
    ["GET", "/api/projects/proj-1/chats"],
    ["POST", "/api/projects/proj-1/chats"],
    ["GET", "/api/projects/proj-1/versions"],
    ["PATCH", "/api/chats/chat-1"],
    ["DELETE", "/api/chats/chat-1"],
    ["GET", "/api/chats/chat-1/messages"],
    ["POST", "/api/chats/chat-1/messages"],
    ["GET", "/api/tasks"],
    ["POST", "/api/tasks"],
    ["GET", "/api/tasks/task-1"],
    ["PATCH", "/api/tasks/task-1"],
    ["PUT", "/api/tasks/task-1/active-sprint"],
    ["DELETE", "/api/tasks/task-1"],
    ["GET", "/api/sprints"],
    ["GET", "/api/sprints/sprint-1"],
    ["POST", "/api/assets"],
    // Dress (#9)
    ["GET", "/api/dress/options"],
    ["POST", "/api/scenes/scene-1/estimate"],
    ["POST", "/api/scenes/scene-1/dress"],
    ["POST", "/api/scenes/scene-1/dress-all"],
    ["GET", "/api/scenes/scene-1/dress/jobs"],
    ["GET", "/api/scenes/scene-1/objects/object-1/candidates"],
    ["POST", "/api/jobs/job-1/choose"],
    ["POST", "/api/jobs/job-1/retry"],
    ["POST", "/api/jobs/job-1/regenerate"],
    ["POST", "/api/jobs/job-1/measure"],
    // Takes (#10)
    ["GET", "/api/scenes/scene-1/takes"],
    ["POST", "/api/scenes/scene-1/takes"],
    ["GET", "/api/takes/take-1"],
    ["PATCH", "/api/takes/take-1"],
    ["POST", "/api/takes/take-1/restore"],
    ["POST", "/api/takes/take-1/branch"],
    ["POST", "/api/takes/take-1/approve"],
    ["GET", "/api/takes/take-1/diff/take-2"],
    // Command rail (#11)
    ["POST", "/api/scenes/scene-1/commands/propose"],
    ["POST", "/api/scenes/scene-1/commands/recheck"],
    ["POST", "/api/scenes/scene-1/commands/apply"],
    ["GET", "/api/scenes/scene-1/commands"],
    ["POST", "/api/commands/cmd-1/undo"],
    // World layer (#12)
    ["POST", "/api/scenes/scene-1/worlds"],
    ["GET", "/api/scenes/scene-1/worlds/estimate"],
    ["POST", "/api/scenes/scene-1/worlds/scans"],
    ["PUT", "/api/worlds/scans/upload"],
  ];

  it.each(protectedRoutes)("refuses %s %s without a session", async (method, path) => {
    const res = await request(path, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(method === "POST" || method === "PATCH" ? { body: "{}" } : {}),
    });
    expect(res.status).toBe(401);
  });
});

describe("cross-user isolation", () => {
  it("does not list another user's projects", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");

    await createProject(alice, "Alice's project");

    const res = await requestAs(bob, "/api/projects");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it("does not let user B read user A's project by id", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");
    const project = await createProject(alice);

    const res = await requestAs(bob, `/api/projects/${project.id}`);
    // 404 rather than 403: a 403 would confirm the id exists.
    expect(res.status).toBe(404);
  });

  it("does not let user B modify user A's project", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");
    const project = await createProject(alice);

    const patch = await requestAs(
      bob,
      `/api/projects/${project.id}`,
      json("PATCH", { title: "Owned by Bob now" }),
    );
    expect(patch.status).toBe(404);

    // And the record is untouched.
    const check = await requestAs(alice, `/api/projects/${project.id}`);
    expect(((await check.json()) as { title: string }).title).toBe("Hamlet Stage Design");
  });

  it("does not let user B delete user A's project", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");
    const project = await createProject(alice);

    expect((await requestAs(bob, `/api/projects/${project.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await requestAs(alice, `/api/projects/${project.id}`)).status).toBe(200);
  });

  it("does not let user B read user A's chats or messages", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");
    const project = await createProject(alice);

    const chatRes = await requestAs(
      alice,
      `/api/projects/${project.id}/chats`,
      json("POST", { title: "Concepts" }),
    );
    const chat = (await chatRes.json()) as { id: string };

    expect((await requestAs(bob, `/api/projects/${project.id}/chats`)).status).toBe(404);
    expect((await requestAs(bob, `/api/chats/${chat.id}/messages`)).status).toBe(404);
    expect(
      (await requestAs(bob, `/api/chats/${chat.id}`, json("PATCH", { title: "Hijacked" }))).status,
    ).toBe(404);
  });

  it("does not let user B read or modify user A's task", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");
    const task = await createTask(alice);

    expect((await requestAs(bob, `/api/tasks/${task.id}`)).status).toBe(404);
    expect(
      (await requestAs(bob, `/api/tasks/${task.id}`, json("PATCH", { title: "Mine" }))).status,
    ).toBe(404);
    expect((await requestAs(bob, `/api/tasks/${task.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await requestAs(bob, "/api/tasks")).status).toBe(200);
    expect(await (await requestAs(bob, "/api/tasks")).json()).toEqual([]);
  });

  it("does not let a task attach itself to another user's project", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");
    const project = await createProject(alice);

    const res = await requestAs(
      bob,
      "/api/tasks",
      json("POST", { title: "Probe", projectId: project.id }),
    );
    expect(res.status).toBe(400);
  });

  it("assigns a backlog task to an owned active sprint once without replacing a concurrent assignment", async () => {
    const owner = await registerUser("sprint-owner@example.test");
    const other = await registerUser("sprint-other@example.test");
    const task = await createTask(owner);
    await env.DB.batch([
      ["first", owner.id, "active"], ["second", owner.id, "active"],
      ["completed", owner.id, "completed"], ["foreign", other.id, "active"],
    ].map(([id, userId, status]) => env.DB.prepare(`
      INSERT INTO sprints (id,user_id,name,start_date,end_date,status) VALUES (?, ?, ?, '2026-12-01', '2026-12-31', ?)
    `).bind(id, userId, id, status)));
    const assign = (user: TestUser, sprintId: string) => requestAs(user, `/api/tasks/${task.id}/active-sprint`, json("PUT", { sprintId }));
    expect((await assign(other, "foreign")).status).toBe(404);
    expect((await assign(owner, "foreign")).status).toBe(409);
    expect((await assign(owner, "completed")).status).toBe(409);

    const results = await Promise.all([assign(owner, "first"), assign(owner, "second")]);
    expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
    const saved = await results.find((response) => response.ok)!.json() as { sprintId: string };
    expect(await (await assign(owner, saved.sprintId)).json()).toEqual(saved);
    expect(await (await requestAs(owner, `/api/tasks/${task.id}`)).json()).toEqual(saved);
  });

  it("does not serve another user's asset", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");

    const upload = await requestAs(alice, "/api/assets", {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    });
    expect(upload.status).toBe(201);
    const { url } = (await upload.json()) as { url: string };

    expect((await requestAs(alice, url)).status).toBe(200);
    expect((await requestAs(bob, url)).status).toBe(403);
  });
});

describe("input validation", () => {
  it("rejects an id injected through a project update", async () => {
    const alice = await registerUser("alice@example.com");
    const project = await createProject(alice);

    // The Express schema used .passthrough(), so this was merged into the
    // stored record and desynced its id from the key indexing it.
    const res = await requestAs(
      alice,
      `/api/projects/${project.id}`,
      json("PATCH", { title: "Renamed", id: "proj-hijacked" }),
    );
    expect(res.status).toBe(400);

    const check = await requestAs(alice, `/api/projects/${project.id}`);
    expect(check.status).toBe(200);
  });

  it("rejects an unknown field on a chat update", async () => {
    const alice = await registerUser("alice@example.com");
    const project = await createProject(alice);
    const chat = (await (
      await requestAs(alice, `/api/projects/${project.id}/chats`, json("POST", { title: "A" }))
    ).json()) as { id: string };

    const res = await requestAs(
      alice,
      `/api/chats/${chat.id}`,
      json("PATCH", { title: "B", projectId: "proj-somewhere-else" }),
    );
    expect(res.status).toBe(400);
  });

  it("rejects an over-long message", async () => {
    const alice = await registerUser("alice@example.com");
    const project = await createProject(alice);
    const chat = (await (
      await requestAs(alice, `/api/projects/${project.id}/chats`, json("POST", { title: "A" }))
    ).json()) as { id: string };

    const res = await requestAs(
      alice,
      `/api/chats/${chat.id}/messages`,
      json("POST", { content: "x".repeat(10_001) }),
    );
    expect(res.status).toBe(400);
  });

  it("rejects a data-URL attachment rather than storing a base64 blob", async () => {
    const alice = await registerUser("alice@example.com");
    const project = await createProject(alice);
    const chat = (await (
      await requestAs(alice, `/api/projects/${project.id}/chats`, json("POST", { title: "A" }))
    ).json()) as { id: string };

    const res = await requestAs(
      alice,
      `/api/chats/${chat.id}/messages`,
      json("POST", {
        content: "See attached",
        attachments: [
          {
            id: "f1",
            name: "sketch.png",
            type: "image",
            size: 12,
            url: "data:image/png;base64,iVBORw0KGgo=",
          },
        ],
      }),
    );
    expect(res.status).toBe(400);
  });
});

describe("deleting a conversation", () => {
  it("removes its messages and the project's copy of the latest one, for its owner only", async () => {
    const owner = await registerUser("owner@example.test"), other = await registerUser("other@example.test");
    const project = await createProject(owner);
    const chat = async (title: string) => ((await (await requestAs(owner, `/api/projects/${project.id}/chats`, json("POST", { title }))).json()) as { id: string }).id;
    const kept = await chat("Kept"), gone = await chat("Gone");
    const say = (id: string, chatId: string, content: string, at: string) =>
      env.DB.prepare("INSERT INTO chat_messages (id, chat_id, project_id, user_id, role, content, created_at) VALUES (?, ?, ?, ?, 'user', ?, ?)")
        .bind(id, chatId, project.id, owner.id, content, at).run();
    await say("m-kept", kept, "An older brief", "2026-12-01T00:00:00.000Z");
    await say("m-gone", gone, "A newer brief", "2026-12-02T00:00:00.000Z");
    await env.DB.prepare("UPDATE projects SET last_message = 'A newer brief' WHERE id = ?").bind(project.id).run();
    const lastMessage = async () => ((await (await requestAs(owner, `/api/projects/${project.id}`)).json()) as { lastMessage?: string }).lastMessage;

    expect((await requestAs(other, `/api/chats/${gone}`, { method: "DELETE" })).status).toBe(404);
    expect(await lastMessage()).toBe("A newer brief");

    expect((await requestAs(owner, `/api/chats/${gone}`, { method: "DELETE" })).status).toBe(204);
    expect((await env.DB.prepare("SELECT id FROM chat_messages").all<{ id: string }>()).results).toEqual([{ id: "m-kept" }]);
    expect(await lastMessage()).toBe("An older brief");
    expect((await requestAs(owner, `/api/chats/${gone}`, { method: "DELETE" })).status).toBe(404);
    expect((await requestAs(owner, `/api/chats/${kept}`, { method: "DELETE" })).status).toBe(204);
    expect(await lastMessage()).toBeUndefined();
  });
});
