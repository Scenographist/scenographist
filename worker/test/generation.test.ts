import { describe, it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:test";
import { resetDatabase, registerUser, request, requestAs, json, type TestUser } from "./helpers";

beforeEach(resetDatabase);

async function createProject(user: TestUser) {
  const res = await requestAs(
    user,
    "/api/projects",
    json("POST", { title: "Stage", category: "stage-design", chatType: "concept" }),
  );
  return (await res.json()) as { id: string };
}

describe("generation access control", () => {
  it("refuses anonymous generation", async () => {
    const res = await request("/api/generate", json("POST", { prompt: "a set", mode: "Image" }));
    expect(res.status).toBe(401);
  });

  it("refuses anonymous iteration", async () => {
    const res = await request(
      "/api/iterate",
      json("POST", { projectId: "proj-1", basePrompt: "a", changes: "b" }),
    );
    expect(res.status).toBe(401);
  });

  it("refuses anonymous job polling", async () => {
    expect((await request("/api/generate/jobs")).status).toBe(401);
    expect((await request("/api/generate/jobs/job-1")).status).toBe(401);
  });

  it("does not let a user generate against another user's project", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");
    const project = await createProject(alice);

    const res = await requestAs(
      bob,
      "/api/generate",
      json("POST", { prompt: "a set", mode: "Image", projectId: project.id }),
    );
    expect(res.status).toBe(404);
  });

  it("does not let a user iterate on another user's project", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");
    const project = await createProject(alice);

    const res = await requestAs(
      bob,
      "/api/iterate",
      json("POST", { projectId: project.id, basePrompt: "a", changes: "b" }),
    );
    expect(res.status).toBe(404);
  });
});

describe("generation validation", () => {
  it("rejects an empty prompt", async () => {
    const alice = await registerUser("alice@example.com");
    const res = await requestAs(alice, "/api/generate", json("POST", { prompt: "", mode: "Image" }));
    expect(res.status).toBe(400);
  });

  it("rejects an unknown mode", async () => {
    const alice = await registerUser("alice@example.com");
    const res = await requestAs(
      alice,
      "/api/generate",
      json("POST", { prompt: "a set", mode: "Hologram" }),
    );
    expect(res.status).toBe(400);
  });

  it("rejects unknown fields", async () => {
    const alice = await registerUser("alice@example.com");
    const res = await requestAs(
      alice,
      "/api/generate",
      json("POST", { prompt: "a set", mode: "Image", callbackUrl: "https://evil.example" }),
    );
    expect(res.status).toBe(400);
  });

  it("reports video as unavailable rather than pretending", async () => {
    const alice = await registerUser("alice@example.com");
    const res = await requestAs(
      alice,
      "/api/generate",
      json("POST", { prompt: "a set", mode: "Video" }),
    );
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/not available/i);
  });
});

describe("3D job lifecycle", () => {
  it("reports 3D as unconfigured when no provider key is set", async () => {
    // MESHY_API_KEY is deliberately absent in tests, so this exercises the
    // guard rather than calling a real provider.
    const alice = await registerUser("alice@example.com");
    const res = await requestAs(
      alice,
      "/api/generate",
      json("POST", { prompt: "a throne", mode: "3D" }),
    );
    expect(res.status).toBe(503);
  });

  it("lists only the caller's own jobs", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");

    // Insert a job for alice directly, standing in for a queued generation.
    await env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, mode, status, prompt, created_at, updated_at)
       VALUES ('job-alice', ?, '3D', 'running', 'a throne', datetime('now'), datetime('now'))`,
    )
      .bind(alice.id)
      .run();

    const aliceJobs = (await (await requestAs(alice, "/api/generate/jobs")).json()) as unknown[];
    expect(aliceJobs).toHaveLength(1);

    const bobJobs = (await (await requestAs(bob, "/api/generate/jobs")).json()) as unknown[];
    expect(bobJobs).toEqual([]);
  });

  it("does not expose another user's job by id", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");

    await env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, mode, status, prompt, created_at, updated_at)
       VALUES ('job-alice', ?, '3D', 'running', 'a throne', datetime('now'), datetime('now'))`,
    )
      .bind(alice.id)
      .run();

    expect((await requestAs(alice, "/api/generate/jobs/job-alice")).status).toBe(200);
    expect((await requestAs(bob, "/api/generate/jobs/job-alice")).status).toBe(404);
  });

  it("surfaces a finished job's asset URL", async () => {
    const alice = await registerUser("alice@example.com");

    await env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, mode, status, prompt, r2_key, created_at, updated_at)
       VALUES ('job-done', ?, '3D', 'succeeded', 'a throne', ?, datetime('now'), datetime('now'))`,
    )
      .bind(alice.id, `users/${alice.id}/models/job-done.glb`)
      .run();

    const body = (await (
      await requestAs(alice, "/api/generate/jobs/job-done")
    ).json()) as { status: string; url: string };

    expect(body.status).toBe("succeeded");
    expect(body.url).toBe(`/api/assets/users/${alice.id}/models/job-done.glb`);
  });

  it("surfaces a failed job's error", async () => {
    const alice = await registerUser("alice@example.com");

    await env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, mode, status, prompt, error, created_at, updated_at)
       VALUES ('job-bad', ?, '3D', 'failed', 'a throne', '3D generation timed out', datetime('now'), datetime('now'))`,
    )
      .bind(alice.id)
      .run();

    const body = (await (
      await requestAs(alice, "/api/generate/jobs/job-bad")
    ).json()) as { status: string; error: string };

    expect(body.status).toBe("failed");
    expect(body.error).toBe("3D generation timed out");
  });
});
