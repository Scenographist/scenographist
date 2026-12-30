/**
 * Calls a model that Scenographist runs itself, for the command rail and the
 * brief breakdown (#1170).
 *
 * Nothing here is connected yet. No environment setting, binding, address or
 * approved model exists, so the defaults in sceneCommands.ts and breakdown.ts
 * stay as they are and refuse. When the owner approves a model and where it
 * runs (#1183, #1184), createApp receives the two functions below.
 *
 * There is no second provider to fall back to. An answer is only a proposal:
 * the rail plans it against the scene again and the breakdown stays a draft.
 */
import { ApiError, serviceUnavailable } from "../lib/errors";
import { sha256Hex } from "../../shared/export/take-publication";
import {
  MAX_MODEL_BODY_BYTES,
  MODEL_CONTRACT,
  MODEL_HEADERS,
  modelSignatureMatches,
  readModelRequest,
  readModelResponse,
  signModelMessage,
  type ModelRequest,
  type SceneToolName,
} from "./modelContract";
import { receiptsHold, type FrozenScene } from "./modelSceneTools";
import { COMMAND_JSON_SCHEMA, COMMAND_SYSTEM, type CommandModel } from "./sceneCommands";
import { BREAKDOWN_JSON_SCHEMA, BREAKDOWN_SYSTEM, decodeBreakdownResponse, type BreakdownModel } from "./breakdown";

export interface ModelService {
  /** Sends one request to the service. The host is only a name: the transport decides where it goes. */
  fetch(request: Request): Promise<Response>;
  keyId: string;
  key: Uint8Array;
  model: ModelRequest["model"];
  /** Which evidence may be used. A fixture answer must never reach a person as a model's work. */
  accepts: "model" | "fixture";
  budget: Omit<ModelRequest["budget"], "maxToolCalls">;
}

export interface Ask {
  requestId?: string;
  caller: ModelRequest["caller"];
  category: ModelRequest["task"]["category"];
  instruction: string;
  guidance: string;
  data?: { ref: string; kind: "brief" | "catalogue"; json: unknown }[];
  scene?: { sceneId: string; baseRevision: number; snapshot: FrozenScene };
  tools?: SceneToolName[];
  output: { id: string; schema: unknown };
  signal?: AbortSignal;
}

const REQUESTS = "/v1/requests";
const CANCELLATIONS = "/v1/cancellations";
const unavailable = () => serviceUnavailable("The model is unavailable; try again");
const unusable = () => new ApiError(502, "The model returned no usable answer; nothing was changed");

async function send(service: ModelService, path: string, body: string, signal?: AbortSignal) {
  const envelope = { keyId: service.keyId, timestampMs: String(Date.now()), nonce: crypto.randomUUID() };
  const response = await service.fetch(
    new Request(`https://model.internal${path}`, {
      method: "POST",
      redirect: "manual",
      signal,
      headers: {
        "content-type": "application/json",
        [MODEL_HEADERS.keyId]: envelope.keyId,
        [MODEL_HEADERS.timestampMs]: envelope.timestampMs,
        [MODEL_HEADERS.nonce]: envelope.nonce,
        [MODEL_HEADERS.signature]: await signModelMessage(service.key, "request", path, envelope, body),
      },
      body,
    }),
  );
  return { response, envelope };
}

/** Reads at most the contract's limit, whatever length the other side claims. */
async function readText(response: Response): Promise<string | null> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_MODEL_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new Blob(chunks).text();
}

export async function askModel(service: ModelService, ask: Ask): Promise<string> {
  const { budget } = service;
  const issuedAtMs = Date.now();
  const item = async (ref: string, kind: ModelRequest["context"][number]["kind"], mediaType: "application/json" | "text/plain", text: string) => ({
    ref, kind, mediaType, sha256: await sha256Hex(text), text,
  });
  const scene = ask.scene && (await item("scene", "scene", "application/json", JSON.stringify(ask.scene.snapshot)));
  const schemaText = JSON.stringify(ask.output.schema);
  const tools = ask.scene ? (ask.tools ?? []) : [];
  const request: ModelRequest = {
    contract: MODEL_CONTRACT,
    kind: "request",
    requestId: ask.requestId ?? crypto.randomUUID(),
    cancellationId: crypto.randomUUID(),
    issuedAtMs,
    // The answer is worth nothing once the caller has stopped waiting for it.
    expiresAtMs: issuedAtMs + budget.maxWallMs,
    caller: ask.caller,
    scene: ask.scene && scene ? { sceneId: ask.scene.sceneId, baseRevision: ask.scene.baseRevision, snapshotSha256: scene.sha256 } : null,
    context: [
      await item("instruction", "instruction", "text/plain", ask.instruction),
      await item("guidance", "catalogue", "text/plain", ask.guidance),
      ...(scene ? [scene] : []),
      ...(await Promise.all((ask.data ?? []).map((d) => item(d.ref, d.kind, "application/json", JSON.stringify(d.json))))),
    ],
    task: { category: ask.category, instructionRef: "instruction" },
    model: service.model,
    budget: { ...budget, maxToolCalls: tools.length ? 8 : 0 },
    tools,
    output: { schemaId: ask.output.id, schemaSha256: await sha256Hex(schemaText), schemaText },
  };
  if (await readModelRequest(request)) throw unavailable();
  const body = JSON.stringify(request);
  if (new TextEncoder().encode(body).byteLength > MAX_MODEL_BODY_BYTES) throw new ApiError(413, "This scene or brief is too large for the model");

  const stop = AbortSignal.any([AbortSignal.timeout(budget.maxWallMs), ...(ask.signal ? [ask.signal] : [])]);
  let text: string | null;
  let sent: Awaited<ReturnType<typeof send>>;
  try {
    stop.throwIfAborted();
    sent = await send(service, REQUESTS, body, stop);
    if (sent.response.status !== 200) {
      await sent.response.body?.cancel();
      throw unavailable();
    }
    text = await readText(sent.response);
  } catch (error) {
    // Closing the connection should stop the run. A carrier in between might not pass that on, so say it too.
    if (stop.aborted) {
      const cancellation = { contract: MODEL_CONTRACT, kind: "cancellation", cancellationId: request.cancellationId, accountId: ask.caller.accountId };
      await send(service, CANCELLATIONS, JSON.stringify(cancellation), AbortSignal.timeout(2000)).then((s) => s.response.body?.cancel(), () => {});
    }
    throw error instanceof ApiError ? error : unavailable();
  }
  const signature = sent.response.headers.get(MODEL_HEADERS.signature) ?? "";
  // Checked before a byte of it is read as JSON.
  if (text === null || !(await modelSignatureMatches(service.key, "response", REQUESTS, sent.envelope, text, signature))) throw unusable();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw unusable();
  }
  const read = await readModelResponse(value, request, body);
  if (read.problem !== null) throw unusable();
  const { response } = read;
  if (response.evidence.kind !== service.accepts || !(await receiptsHold(ask.scene?.snapshot ?? null, response.evidence.tools))) throw unusable();
  if (response.status === "failed" && response.error?.code === "OUTPUT_SCHEMA") throw unusable();
  if (response.status !== "completed" || !response.output) throw unavailable();
  return response.output.text;
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw unusable();
  }
};

export const firstPartyCommandModel =
  (service: ModelService): CommandModel =>
  async (_env, { instruction, mentions, scene, tools }, run) => {
    if (!run) throw unavailable();
    return parsed(
      await askModel(service, {
        caller: { accountId: run.userId, projectId: run.projectId, sessionId: null },
        category: "scene.command",
        instruction,
        guidance: COMMAND_SYSTEM,
        data: [{ ref: "scene-tools", kind: "catalogue", json: { mentions, tools } }],
        scene: { sceneId: run.sceneId, baseRevision: run.baseRevision, snapshot: scene },
        // They answer from what was sent. For part of a scene the counts and "not found" would be wrong.
        tools: scene.others || scene.notShown ? [] : ["scene.summary", "scene.find", "scene.object", "scene.distance"],
        output: { id: "scenographist.command.v1", schema: COMMAND_JSON_SCHEMA },
        signal: run.signal,
      }),
    );
  };

export const firstPartyBreakdownModel =
  (service: ModelService): BreakdownModel =>
  async (_env, breakdown, run) => {
    // No first-party model reads pictures yet, and leaving them out silently would be a wrong answer.
    if (run.images.length || !run.accountId) throw unavailable();
    const { brief, discipline, fixedDimensions } = breakdown;
    return decodeBreakdownResponse(
      await askModel(service, {
        caller: { accountId: run.accountId, projectId: breakdown.projectId, sessionId: null },
        category: "brief.breakdown",
        instruction: "Extract the brief into the element table.",
        guidance: BREAKDOWN_SYSTEM,
        data: [{ ref: "brief", kind: "brief", json: { brief, discipline, fixedDimensions } }],
        output: { id: "scenographist.breakdown.v1", schema: BREAKDOWN_JSON_SCHEMA },
        signal: run.signal,
      }),
    );
  };
