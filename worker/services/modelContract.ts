/**
 * scenographist.model-service/v1 (#1169): what the product sends to a model
 * that Scenographist runs itself, and what comes back.
 *
 * docs/contracts/model-service.v1.json is the contract and
 * model-service-cases.v1.json its shared cases. The model repository holds the
 * same bytes, and both pin the same digests, so neither side changes it alone.
 * The cases keep the schemas below equal to the document.
 */
import { z } from "zod";
import { sha256Hex } from "../../shared/export/take-publication";

export const MODEL_CONTRACT = "scenographist.model-service/v1";
export const MODEL_CONTRACT_SHA256 = "d4818c9eaa0986478a6f3352371a2a8abb039e6f96c5478d848c1fc9eff10b01";
export const MODEL_CASES_SHA256 = "e9e29a215c25cc921fa80cb5a3098c24db4a963042ef4ae5f826de292d0ef918";
export const MAX_MODEL_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_LIFETIME_MS = 10 * 60_000;

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const hex = z.string().regex(/^[0-9a-f]{64}$/);
const whole = (min: number, max = Number.MAX_SAFE_INTEGER) => z.number().int().min(min).max(max);
/** JSON schema counts characters, not UTF-16 units. */
const text = (max: number, min = 0) => z.string().refine((s) => s.length <= 2 * max && [...s].length <= max && s.length >= min);
export const sceneToolName = z.enum(["scene.summary", "scene.find", "scene.object", "scene.distance"]);
export type SceneToolName = z.infer<typeof sceneToolName>;
const model = z.strictObject({ id, revision: hex });

export const modelRequestSchema = z.strictObject({
  contract: z.literal(MODEL_CONTRACT),
  kind: z.literal("request"),
  requestId: uuid,
  cancellationId: uuid,
  issuedAtMs: whole(0),
  expiresAtMs: whole(0),
  caller: z.strictObject({ accountId: id, projectId: id.nullable(), sessionId: id.nullable() }),
  scene: z.strictObject({ sceneId: id, baseRevision: whole(0), snapshotSha256: hex }).nullable(),
  context: z
    .array(
      z.strictObject({
        ref: id,
        kind: z.enum(["instruction", "scene", "brief", "transcript", "catalogue"]),
        mediaType: z.enum(["application/json", "text/plain"]),
        sha256: hex,
        text: text(1_000_000),
      }),
    )
    .min(1)
    .max(32),
  task: z.strictObject({ category: z.enum(["scene.command", "scene.question", "brief.breakdown", "request.plan"]), instructionRef: id }),
  model,
  budget: z.strictObject({
    maxInputTokens: whole(1, 1_048_576),
    maxOutputTokens: whole(1, 65_536),
    maxWallMs: whole(1, 600_000),
    maxMemoryBytes: whole(1, 2 ** 50),
    maxToolCalls: whole(0, 16),
  }),
  tools: z.array(sceneToolName).max(4).refine((t) => new Set(t).size === t.length),
  output: z.strictObject({ schemaId: id, schemaSha256: hex, schemaText: text(200_000, 2) }),
});
export type ModelRequest = z.infer<typeof modelRequestSchema>;

export const modelResponseSchema = z.strictObject({
  contract: z.literal(MODEL_CONTRACT),
  kind: z.literal("response"),
  requestId: uuid,
  requestSha256: hex,
  status: z.enum(["completed", "refused", "cancelled", "failed"]),
  output: z.strictObject({ text: text(1_000_000), sha256: hex }).nullable(),
  error: z.strictObject({ code: z.string().regex(/^[A-Z][A-Z_]{1,63}$/), message: text(300) }).nullable(),
  model,
  usage: z.strictObject({ inputTokens: whole(0), outputTokens: whole(0), wallMs: whole(0), toolCalls: whole(0, 16) }),
  evidence: z.strictObject({
    kind: z.enum(["fixture", "model"]),
    runtime: z.strictObject({ name: id, version: id }),
    profileSha256: hex,
    contextSha256: z.array(hex).max(32),
    tools: z.array(z.strictObject({ tool: sceneToolName, inputText: text(2000), resultSha256: hex })).max(16),
  }),
});
export type ModelResponse = z.infer<typeof modelResponseSchema>;

/** What a schema cannot say. The service makes the same checks, in the same order. */
export async function requestProblem(r: ModelRequest): Promise<string | null> {
  if (r.expiresAtMs <= r.issuedAtMs || r.expiresAtMs - r.issuedAtMs > MAX_LIFETIME_MS) return "LIFETIME_REFUSED";
  const refs = new Map(r.context.map((c) => [c.ref, c]));
  if (refs.size !== r.context.length) return "CONTEXT_REF_REPEATED";
  for (const c of r.context) if ((await sha256Hex(c.text)) !== c.sha256) return "CONTEXT_DIGEST_MISMATCH";
  if (refs.get(r.task.instructionRef)?.kind !== "instruction") return "INSTRUCTION_MISSING";
  const scenes = r.context.filter((c) => c.kind === "scene");
  if (scenes.length > 1 || (scenes[0]?.sha256 ?? null) !== (r.scene?.snapshotSha256 ?? null)) return "SCENE_MISMATCH";
  if (r.scene && r.caller.projectId === null) return "PROJECT_MISSING";
  if (r.task.category.startsWith("scene.") && !r.scene) return "SCENE_MISSING";
  if (r.tools.length > 0 !== r.budget.maxToolCalls > 0) return "TOOL_BUDGET_MISMATCH";
  if (r.tools.length && !r.scene) return "SCENE_MISSING";
  if ((await sha256Hex(r.output.schemaText)) !== r.output.schemaSha256) return "OUTPUT_SCHEMA_MISMATCH";
  return null;
}

/** Whether an answer belongs to this request and says one thing. */
export async function responseProblem(r: ModelResponse, request: ModelRequest, requestText: string): Promise<string | null> {
  if (r.requestId !== request.requestId || r.requestSha256 !== (await sha256Hex(requestText))) return "RESPONSE_FOR_ANOTHER_REQUEST";
  if (r.model.id !== request.model.id || r.model.revision !== request.model.revision) return "MODEL_MISMATCH";
  if ((r.status === "completed") !== (r.output !== null) || (r.status === "completed") !== (r.error === null)) return "STATUS_MISMATCH";
  if (r.output && (await sha256Hex(r.output.text)) !== r.output.sha256) return "OUTPUT_DIGEST_MISMATCH";
  const { usage, evidence } = r;
  const { budget } = request;
  if (
    r.status === "completed" &&
    (usage.inputTokens > budget.maxInputTokens ||
      usage.outputTokens > budget.maxOutputTokens ||
      usage.wallMs > budget.maxWallMs ||
      usage.toolCalls > budget.maxToolCalls)
  )
    return "BUDGET_EXCEEDED";
  if (evidence.contextSha256.join() !== request.context.map((c) => c.sha256).join()) return "CONTEXT_MISMATCH";
  if (evidence.tools.length !== usage.toolCalls || evidence.tools.some((t) => !request.tools.includes(t.tool))) return "TOOL_EVIDENCE_MISMATCH";
  return null;
}

/** The code of the first problem, or null and the document. */
export async function readModelRequest(value: unknown) {
  const parsed = modelRequestSchema.safeParse(value);
  return parsed.success ? requestProblem(parsed.data) : "CONTRACT_VIOLATION";
}
export async function readModelResponse(value: unknown, request: ModelRequest, requestText: string): Promise<{ problem: string } | { problem: null; response: ModelResponse }> {
  const parsed = modelResponseSchema.safeParse(value);
  if (!parsed.success) return { problem: "CONTRACT_VIOLATION" };
  const problem = await responseProblem(parsed.data, request, requestText);
  return problem ? { problem } : { problem: null, response: parsed.data };
}

export interface Envelope {
  keyId: string;
  timestampMs: string;
  nonce: string;
}
export const MODEL_HEADERS = {
  keyId: "x-sceno-key-id",
  timestampMs: "x-sceno-timestamp",
  nonce: "x-sceno-nonce",
  signature: "x-sceno-signature",
} as const;
const hmac = (key: Uint8Array, use: "sign" | "verify") => {
  if (key.byteLength < 32) throw new Error("a model service key needs at least 32 bytes");
  return crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, [use]);
};
const signed = async (direction: "request" | "response", path: string, e: Envelope, body: string) =>
  new TextEncoder().encode([MODEL_CONTRACT, direction, path, e.keyId, e.timestampMs, e.nonce, await sha256Hex(body)].join("\n"));
const toHex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((n) => n.toString(16).padStart(2, "0")).join("");

/** One signature per direction, path and nonce, so none can stand in for another. */
export async function signModelMessage(key: Uint8Array, direction: "request" | "response", path: string, e: Envelope, body: string) {
  return toHex(await crypto.subtle.sign("HMAC", await hmac(key, "sign"), await signed(direction, path, e, body)));
}
export async function modelSignatureMatches(key: Uint8Array, direction: "request" | "response", path: string, e: Envelope, body: string, signature: string) {
  if (!/^[0-9a-f]{64}$/.test(signature)) return false;
  const bytes = Uint8Array.from(signature.match(/../g)!, (h) => parseInt(h, 16));
  return crypto.subtle.verify("HMAC", await hmac(key, "verify"), bytes, await signed(direction, path, e, body));
}
