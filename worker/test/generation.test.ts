import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { env } from "cloudflare:test";
import app from "../index";
import { resetDatabase, registerUser, request, requestAs, json, type TestUser } from "./helpers";
import { priceTable, spendCeiling } from "../services/pricing";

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

describe("image iteration", () => {
  // Synthetic: no real price or ceiling is approved, and without them the route refuses (generation-authorization.test.ts).
  const price = { kind: "image", provider: "workersai", quality: "draft" as const, credits: 3, minutes: 1 };
  beforeEach(() => { priceTable.push(price); spendCeiling.approved = { accountCredits: 10, totalCredits: 10, days: 30 }; });
  afterEach(() => { priceTable.splice(priceTable.indexOf(price), 1); spendCeiling.approved = null; vi.restoreAllMocks(); });
  const iterate = async (user: TestUser, projectId: string) => {
    await env.DB.prepare("INSERT INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?, 10000000)").bind(user.id).run();
    return requestAs(user, "/api/iterate", json("POST", { projectId, basePrompt: "A low stage", changes: "Add two columns",
      confirm: { credits: price.credits, operationId: crypto.randomUUID() } }));
  };
  const model = (images: (string | undefined)[], refined = "") => {
    const prompts: string[] = [];
    vi.spyOn(env.AI, "run").mockImplementation((async (_name: string, input: { prompt?: string }) => {
      if (input.prompt === undefined) return { response: refined }; // the text model that refines a prompt
      prompts.push(input.prompt);
      return { image: images.shift() };
    }) as unknown as typeof env.AI.run);
    return prompts;
  };
  const versions = async (projectId: string) => (await env.DB.prepare("SELECT * FROM project_versions WHERE project_id = ?").bind(projectId).all()).results;

  it("asks for the change, stores the picture for its owner and records one version", async () => {
    const alice = await registerUser("alice@example.com"), bob = await registerUser("bob@example.com");
    const project = await createProject(alice), before = await versions(project.id);
    const prompts = model([btoa("synthetic picture")]);
    const res = await iterate(alice, project.id);
    const body = (await res.json()) as { success: boolean; result: { url: string }; version: { id: string } };
    expect([res.status, body.success]).toEqual([200, true]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("A low stage");
    expect(prompts[0]).toContain("Add two columns");
    expect(await (await requestAs(alice, body.result.url)).text()).toBe("synthetic picture");
    expect((await requestAs(bob, body.result.url)).status).toBe(403);
    const added = (await versions(project.id)).filter((v) => !before.some((b) => b.id === v.id));
    expect(added.map((v) => v.id)).toEqual([body.version.id]);
  });

  it("sends the refined prompt when the text model gives one, and says what was iterated", async () => {
    const alice = await registerUser("alice@example.com"), project = await createProject(alice);
    const prompts = model([btoa("synthetic picture")], "A refined synthetic prompt");
    const res = await iterate(alice, project.id);
    const { version } = (await res.json()) as { version: { id: string } };
    expect(prompts).toEqual(["A refined synthetic prompt"]);
    expect((await versions(project.id)).find((v) => v.id === version.id)?.description).toContain("Add two columns");
  });

  it("records no version when the model returns no picture", async () => {
    const alice = await registerUser("alice@example.com"), project = await createProject(alice), before = await versions(project.id);
    const prompts = model([undefined]);
    const res = await iterate(alice, project.id);
    expect(res.status).toBe(503);
    expect(prompts).toHaveLength(1); // the model was asked; this is not the refusal for a missing price
    expect(await versions(project.id)).toEqual(before);
  });
});

it.each(["/api/generate", "/api/iterate"])("counts one %s request once against the generation limit", async (path) => {
  const alice = await registerUser("alice@example.test"), project = await createProject(alice);
  const keys: string[] = [];
  const counting = { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: keys.length <= 2 }; } };
  const send = () => app.fetch(new Request(`https://example.com${path}`, {
    ...json("POST", path === "/api/iterate" ? { projectId: project.id, basePrompt: "a", changes: "b" } : { prompt: "a", mode: "Image" }),
    headers: { "Content-Type": "application/json", Cookie: alice.cookie },
  }), { ...env, RL_GENERATION: counting } as unknown as typeof env);
  // Nothing has a price here, so a request the limiter lets through answers 503.
  expect([(await send()).status, (await send()).status, (await send()).status]).toEqual([503, 503, 429]);
  expect(keys).toEqual(Array(3).fill(`RL_GENERATION:user:${alice.id}`));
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
