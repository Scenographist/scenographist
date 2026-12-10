/**
 * #6: the owner preview check in docs/breakdown-evaluation.md, replayed offline
 * with the two recorded responses it names. This pins the requests the recipe
 * sends, the fields it records and the accepted outcomes; it is not a live run.
 * No AI binding is invoked.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import cases from "../../evals/breakdown/cases.json";
import compatibility from "../../evals/breakdown/compatibility.json";
import { createApp } from "../index";
import { BREAKDOWN_MODEL, decodeBreakdownResponse } from "../services/breakdown";
import type { Breakdown } from "../../shared/breakdown";
import { json, registerUser, resetDatabase, type TestUser } from "./helpers";

type Case = { id: string; brief: string; discipline: string; fixedDimensions: unknown; response: unknown };
const structured = (cases as Case[]).find((c) => c.id === "theatre")!;
const refusal = (compatibility as unknown as Case[]).find((c) => c.id === "venue-no-place-or-objects")!;
let user: TestUser, calls = 0;
const responses = new Map<string, unknown>([[structured.brief, structured.response], [refusal.brief, refusal.response]]);
const app = createApp(async (_env, breakdown) => { calls++; return decodeBreakdownResponse(structuredClone(responses.get(breakdown.brief))); });
const call = (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers); headers.set("Cookie", user.cookie);
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
};
// The recipe's jq record, field for field.
function record(step: string, http: number, b: Breakdown) {
  const valid = b.status === "draft"
    ? b.rows.length > 0 && b.rows.every((r) => r.element.length > 0 && ["set", "prop", "light", "people"].includes(r.type) && r.quantity >= 1
      && r.size.width > 0 && r.size.depth > 0 && r.size.height > 0 && typeof r.material === "string"
      && ((r.source !== null && r.assumed === false) || (r.source === null && r.assumed === true)))
    : null;
  return { step, http, creates: 1, id: b.id, status: b.status, modelId: b.modelId, durationMs: b.durationMs, error: b.error, quotedCredits: b.quotedCredits, rows: b.rows.length, rowsValid: valid };
}
async function run(step: string, projectId: string, c: Case) {
  const body = Object.fromEntries(Object.entries({ projectId, brief: c.brief, discipline: c.discipline, fixedDimensions: c.fixedDimensions }).filter(([, v]) => v !== null));
  const created = await call("/api/breakdowns", json("POST", body));
  const payload = (await created.json()) as { id?: string; details?: { breakdownId?: string } };
  const id = payload.id ?? payload.details?.breakdownId;
  expect(id).toBeTruthy();
  return record(step, created.status, (await (await call(`/api/breakdowns/${id}`)).json()) as Breakdown);
}

beforeEach(async () => {
  await resetDatabase(); calls = 0;
  user = await registerUser("preview-recipe@example.test");
});

it("records the accepted structured and refusal outcomes the preview check expects, with one model call each", async () => {
  const health = (await (await call("/api/health")).json()) as { environment: unknown; timestamp: string };
  expect(Object.keys(health)).toEqual(expect.arrayContaining(["environment", "timestamp"]));
  const quote = (await (await call("/api/breakdowns/price?references=0")).json()) as { state: string; credits: number; model: string };
  expect(quote).toMatchObject({ state: "known", credits: 1, model: BREAKDOWN_MODEL });
  expect(calls).toBe(0);
  const project = (await (await call("/api/projects", json("POST", { title: "Breakdown preview check", category: "stage-design", chatType: "concept" }))).json()) as { id: string };

  const draft = await run("structured", project.id, structured);
  expect(draft).toMatchObject({ http: 201, status: "draft", modelId: BREAKDOWN_MODEL, error: null, quotedCredits: 1, rows: 2, rowsValid: true });
  expect(Number.isInteger(draft.durationMs) && draft.durationMs! >= 0).toBe(true);

  const refused = await run("refusal", project.id, refusal);
  expect(refused).toMatchObject({ http: 422, status: "failed", modelId: BREAKDOWN_MODEL, error: "Brief is missing: place, objects, sizes", quotedCredits: 1, rows: 0, rowsValid: null });
  expect(Number.isInteger(refused.durationMs)).toBe(true);
  expect(calls).toBe(2);
});
