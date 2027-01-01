/**
 * The production SpeckleReadClient (#1125). It has never been run against a
 * real Speckle server: worker/test/speckle-client.test.ts uses a stubbed fetch,
 * and the live run is an owner gate (docs/speckle-import.md).
 *
 * Two requests, both by exact id, both to the connection's own host:
 *  - POST https://<host>/graphql                       project.model.version
 *  - GET  https://<host>/objects/<project>/<object>    the object and all it references
 *
 * The host must be on the approved list, by exact name. https only, no port, no
 * redirect is followed, and each request has a size and a time limit. The token
 * goes in one header; it is never put in a URL, an error or a log.
 */
import { z } from "zod";
import type { Env } from "../env";
import { untilAbort } from "../lib/providerHttp";
import { MAX_VERTEX_COORDINATES, type SpeckleObject } from "../../shared/speckle-mapping";
import { SPECKLE_ID, SpeckleReadError, speckleHosts, type SpeckleReadClient } from "./speckle-import";

export const VERSION_TIMEOUT_MS = 20_000;
export const OBJECTS_TIMEOUT_MS = 60_000;
export const MAX_VERSION_BYTES = 256 * 1024;
/** Counted after decompression. A Worker has 128 MB for the text and the objects read from it. */
export const MAX_OBJECTS_BYTES = 24 * 1024 * 1024;
const OBJECT_ID = /^[A-Za-z0-9]{1,64}$/;

export interface SpeckleClientOptions {
  allowedHosts: readonly string[];
  token: string | null;
  fetch?: typeof fetch;
  /** Tests shorten these. */
  timeoutMs?: number;
  maxObjectsBytes?: number;
}

const VERSION_QUERY = `query Version($projectId: String!, $modelId: String!, $versionId: String!) {
  project(id: $projectId) { id model(id: $modelId) { id version(id: $versionId) {
    id referencedObject message createdAt sourceApplication
  } } }
}`;
const versionAnswer = z.object({
  errors: z.array(z.object({ extensions: z.object({ code: z.string().optional() }).nullish() })).nullish(),
  data: z.object({
    project: z.object({
      id: z.string(),
      model: z.object({
        id: z.string(),
        version: z.object({
          id: z.string(),
          referencedObject: z.string().nullable(),
          message: z.string().nullish(),
          createdAt: z.string().nullish(),
          sourceApplication: z.string().nullish(),
        }).nullable(),
      }).nullable(),
    }).nullable(),
  }).nullish(),
});
const REFUSED = /FORBIDDEN|UNAUTHENTICATED|UNAUTHORIZED/;

export function createSpeckleClient(options: SpeckleClientOptions): SpeckleReadClient {
  const send = options.fetch ?? fetch;

  async function readJson(host: string, path: string, init: RequestInit, timeoutMs: number, maxBytes: number): Promise<unknown> {
    if (!options.allowedHosts.includes(host)) throw new SpeckleReadError("host_not_allowed");
    const signal = AbortSignal.timeout(options.timeoutMs ?? timeoutMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, body: string;
    try {
      const response = await untilAbort(send(`https://${host}${path}`, {
        ...init, signal, redirect: "manual",
        headers: { ...init.headers, Accept: "application/json", ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}) },
      }), signal);
      reader = response.body?.getReader();
      // Any redirect, even to the same host: neither address should ever send one.
      if (response.redirected || (response.status >= 300 && response.status < 400)) throw new SpeckleReadError("redirected");
      if (response.status === 401 || response.status === 403) throw new SpeckleReadError("access_refused");
      if (!response.ok || !reader) throw new SpeckleReadError("unavailable");
      if (Number(response.headers.get("Content-Length") ?? 0) > maxBytes) throw new SpeckleReadError("too_large", maxBytes);
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
      let length = 0;
      body = "";
      for (;;) {
        const part = await untilAbort(reader.read(), signal);
        if (part.done) break;
        length += part.value.length;
        if (length > maxBytes) throw new SpeckleReadError("too_large", maxBytes);
        body += text.decode(part.value, { stream: true });
      }
      body += text.decode();
    } catch (e) {
      // Not awaited: a server that hangs could hold this up too.
      void reader?.cancel().catch(() => undefined);
      if (e instanceof SpeckleReadError) throw e;
      // The original error can name the address; only its kind leaves here.
      throw new SpeckleReadError(signal.aborted ? "timeout" : "unavailable");
    }
    try {
      return JSON.parse(body);
    } catch {
      throw new SpeckleReadError("unreadable");
    }
  }

  return {
    async getVersion({ host, projectId, modelId, versionId }) {
      if (![projectId, modelId, versionId].every((id) => SPECKLE_ID.test(id))) throw new SpeckleReadError("unreadable");
      const answer = versionAnswer.safeParse(await readJson(host, "/graphql", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: VERSION_QUERY, variables: { projectId, modelId, versionId } }),
      }, VERSION_TIMEOUT_MS, MAX_VERSION_BYTES));
      if (!answer.success) throw new SpeckleReadError("unreadable");
      const { data, errors } = answer.data;
      const codes = (errors ?? []).map((e) => e.extensions?.code ?? "");
      if (codes.some((code) => REFUSED.test(code))) throw new SpeckleReadError("access_refused");
      if (codes.some((code) => !code.endsWith("NOT_FOUND"))) throw new SpeckleReadError("unavailable");
      const project = data?.project, version = project?.model?.version;
      if (!project?.model || !version?.referencedObject) return null;
      return { ...version, referencedObject: version.referencedObject, projectId: project.id, modelId: project.model.id };
    },
    async getObjectClosure({ host, projectId }, objectId) {
      if (!SPECKLE_ID.test(projectId) || !OBJECT_ID.test(objectId)) throw new SpeckleReadError("unreadable");
      const objects = await readJson(host, `/objects/${projectId}/${objectId}`, { method: "GET" }, OBJECTS_TIMEOUT_MS, options.maxObjectsBytes ?? MAX_OBJECTS_BYTES);
      if (!Array.isArray(objects)) throw new SpeckleReadError("unreadable");
      return joinChunks(objects as SpeckleObject[]);
    },
  };
}

/**
 * Speckle's connectors store long vertex lists as references to DataChunk
 * objects ({ data: [...] }). Put the numbers back where the mapping reads them.
 */
function joinChunks(objects: SpeckleObject[]): SpeckleObject[] {
  const byId = new Map(objects.map((o) => [o?.id, o]));
  let total = 0;
  for (const o of objects) {
    if (!Array.isArray(o?.vertices) || !o.vertices.some((v) => v && typeof v === "object")) continue;
    const joined: unknown[] = [];
    for (const v of o.vertices as unknown[]) {
      const ref = (v as { referencedId?: unknown } | null)?.referencedId;
      const data = typeof ref === "string" ? byId.get(ref)?.data : undefined;
      if (!Array.isArray(data)) throw new SpeckleReadError("unreadable");
      total += data.length;
      // One chunk can be named many times, so the size of the answer does not bound this.
      if (total > MAX_VERTEX_COORDINATES) throw new SpeckleReadError("too_large", MAX_VERTEX_COORDINATES);
      for (const n of data) joined.push(n);
    }
    o.vertices = joined;
  }
  return objects;
}

export const speckleClient = (env: Env, token: string | null) => createSpeckleClient({ allowedHosts: speckleHosts(env), token });
