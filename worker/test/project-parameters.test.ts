/** A project's parameters and instructions are saved, and a chat reply reads them (#1085). */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import app from "../index";
import type { Env } from "../env";
import type { Project } from "../../shared/schema";
import { describeApplied, INSTRUCTIONS_READ, projectPrompt } from "../../shared/project-parameters";
import { priceTable, spendCeiling } from "../services/pricing";
import { json, registerUser, requestAs, resetDatabase, TEST_ORIGIN, type TestUser } from "./helpers";

let user: TestUser, id: string;
const intent = {
  styles: ["industrial"], secondaryStyles: ["organic"], atmosphericStyles: ["immersive"], excludedStyles: ["art-deco"],
  mood: "low", colorPalette: "muted", colorMood: "nocturnal", density: "dense", cameraView: "eye-level", subcategory: "Opera", budgetLevel: "high",
  materials: { primary: ["wood"], accents: ["mirror"] }, lighting: { type: "cinematic", time: "dusk" },
};
const patch = (body: unknown, as = user) => requestAs(as, `/api/projects/${id}`, json("PATCH", body));
const saved = async () => (await (await requestAs(user, `/api/projects/${id}`)).json()) as Project;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("parameters@example.test");
  id = ((await (await requestAs(user, "/api/projects", json("POST", { title: "Hall", category: "stage-design", chatType: "concept" }))).json()) as Project).id;
});

describe("saving", () => {
  it("keeps every parameter for the next visit", async () => {
    expect((await patch({ designIntent: intent, spatialConstraints: { width: 12, audienceCapacity: 300 } })).status).toBe(200);
    expect(await saved()).toMatchObject({ designIntent: intent, spatialConstraints: { width: 12, audienceCapacity: 300 } });
  });

  it("changes only what is sent, also for two saves at once", async () => {
    await patch({ designIntent: intent, spatialConstraints: { width: 12, depth: 8 } });
    await Promise.all([
      patch({ designIntent: { cameraView: "isometric" } }),
      patch({ designIntent: { styles: [], materials: { primary: ["stone"] } } }),
      patch({ spatialConstraints: { width: null, height: 5 } }),
    ]);
    const now = await saved();
    expect(now.designIntent).toEqual({ ...intent, cameraView: "isometric", styles: [], materials: { primary: ["stone"], accents: ["mirror"] } });
    expect(now.spatialConstraints).toEqual({ depth: 8, height: 5 });
  });

  it.each([
    { designIntent: { sound: "loud" } }, { designIntent: { lighting: { colour: "red" } } }, { designIntent: { styles: ["a\nb"] } },
    { designIntent: { styles: Array(21).fill("x") } }, { designIntent: { cameraView: "x".repeat(61) } }, { designIntent: { styles: null } },
    { spatialConstraints: { width: 0 } }, { spatialConstraints: { volume: 3 } },
  ])("refuses %j and keeps what was saved", async (body) => {
    await patch({ designIntent: intent });
    expect((await patch(body)).status).toBe(400);
    expect((await saved()).designIntent).toEqual(intent);
  });

  it("is refused for another person", async () => {
    expect((await patch({ designIntent: intent }, await registerUser("parameters-other@example.test"))).status).toBe(404);
    expect((await saved()).designIntent.styles).toEqual([]);
  });
});

describe("the reply", () => {
  // Synthetic: no image price or spend ceiling is approved.
  const price = { kind: "image", provider: "workersai", quality: "draft" as const, credits: 3, minutes: 1 };
  beforeEach(async () => {
    priceTable.push(price);
    spendCeiling.approved = { accountCredits: 100, totalCredits: 100, days: 30 };
    await env.DB.prepare("INSERT INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?, 100000000)").bind(user.id).run();
  });
  afterEach(() => { priceTable.splice(priceTable.indexOf(price), 1); spendCeiling.approved = null; });

  async function say() {
    const asked: string[] = [];
    const target = { ...env, EXECUTION_POLICY: "hosted-legacy", AI: { run: async (name: string, input: { prompt?: string; messages?: { content: string }[] }) => {
      if (name.includes("flux")) return { image: btoa("synthetic") };
      asked.push(input.messages![1].content);
      return { response: "refined" };
    } } } as unknown as Env;
    const chat = (await (await requestAs(user, `/api/projects/${id}/chats`, json("POST", { title: "Chat" }))).json()) as { id: string };
    const context = createExecutionContext();
    const res = await app.fetch(new Request(`${TEST_ORIGIN}/api/chats/${chat.id}/messages`, {
      ...json("POST", { content: "A long table", confirm: { credits: price.credits, operationId: crypto.randomUUID() } }), headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: user.cookie },
    }), target, context);
    await waitOnExecutionContext(context);
    expect(res.status).toBe(201);
    return { prompt: asked[0], ...((await res.json()) as { applied: unknown; assistantMessage: { content: string } }) };
  }

  it("is made from the saved parameters and instructions, and says so", async () => {
    await patch({ designIntent: intent, spatialConstraints: { width: 12 }, instructions: "Keep the\n\n\u0007aisle  clear." });
    const { prompt, applied, assistantMessage } = await say();
    for (const part of ["User request: A long table", "avoid these styles: art-deco", "Main materials: wood", "Width: 12 m", "Camera: eye-level", "Project instructions: Keep the aisle clear."]) expect(prompt).toContain(part);
    expect(applied).toEqual({ parameters: ["styles", "size", "materials", "lighting", "camera", "colour", "subcategory"], instructions: { read: 21, of: 21 } });
    expect(assistantMessage.content).toContain("saved styles, size, materials, lighting, camera, colour, subcategory and instructions.");
  });

  it("says when the project had nothing to add", async () => {
    const { prompt, applied, assistantMessage } = await say();
    expect(prompt).toMatch(/User request: A long table"}<\/data>$/);
    expect(applied).toEqual({ parameters: [], instructions: null });
    expect(assistantMessage.content).toContain("only your message was used");
  });

  it("reads the start of long instructions and says how much", () => {
    const project = { designIntent: { styles: [], mood: "", colorPalette: "", budgetLevel: "medium" as const }, spatialConstraints: {}, instructions: "🎭".repeat(2000) };
    const { context, applied } = projectPrompt(project);
    expect(context).toBe(`Project instructions: ${"🎭".repeat(INSTRUCTIONS_READ)}`);
    expect(describeApplied(applied)).toContain("Only the first 600 of 2,000 characters");
  });
});
