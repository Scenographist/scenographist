// The GLB checker (#1100) against real packages, with the real validator.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
// @ts-expect-error the package has no types
import * as validator from "gltf-validator";
import app from "../index";
import { TEST_ORIGIN, requestAs } from "./helpers";
import { packageFixture, type PackageFixture } from "./package-fixture";
// @ts-expect-error a plain script without types
import { runGlb } from "../../scripts/export-validation/glb-runner.mjs";

const SECRET = "synthetic-checker-secret-0123456789";
let f: PackageFixture, id: string, glb: string;
type Read = { summary: { state: string }; results: { path: string; result: string; tool: string; toolVersion: string; checks: object[]; id: string }[] };
const read = () => f.get<Read>(`/api/exports/${id}/validation`);
const local = (url: string, init?: RequestInit) => app.fetch(new Request(url, init), env);
const run = (over: object = {}) => runGlb({ origin: TEST_ORIGIN.replace("http:", "https:"), secret: SECRET, packageId: id, validator, fetch: local, ...over }) as Promise<{ path: string; result: string; errors: number }[]>;

beforeEach(async () => {
  f = await packageFixture();
  env.EXPORT_VALIDATION_SECRET = SECRET;
  id = await f.pack("engine");
  glb = (await f.stored(id)).find((p) => p.endsWith(".glb"))!;
  expect((await requestAs(f.user, `/api/exports/${id}/validation`, { method: "POST" })).status).toBe(202);
});
afterEach(() => { vi.restoreAllMocks(); delete env.EXPORT_VALIDATION_SECRET; });

/** Point the first node at a mesh that does not exist, and pad the JSON back to its length. */
async function breakGlb() {
  const key = f.prefix(id) + glb, bytes = new Uint8Array(await (await env.BUCKET.get(key))!.arrayBuffer());
  const length = new DataView(bytes.buffer).getUint32(12, true), json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length)));
  json.nodes.find((n: { mesh?: number }) => n.mesh !== undefined).mesh = 9999;
  const text = new TextEncoder().encode(JSON.stringify(json)), padded = Math.ceil(text.length / 4) * 4, rest = bytes.subarray(20 + length);
  const out = new Uint8Array(20 + padded + rest.length), view = new DataView(out.buffer);
  out.set(bytes.subarray(0, 20)); out.fill(32, 20, 20 + padded); out.set(text, 20); out.set(rest, 20 + padded);
  view.setUint32(8, out.length, true); view.setUint32(12, padded, true);
  await env.BUCKET.put(key, out);
}

it("reports a package's own GLB passed, with the tool's version, and the rest of the package unchecked", async () => {
  const lines = await run();
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.every((l) => l.result === "passed" && l.errors === 0)).toBe(true);
  const now = await read();
  expect(now.results).toHaveLength(lines.length);
  expect(now.results[0]).toMatchObject({ tool: "Khronos glTF Validator", toolVersion: validator.version() });
  expect(validator.version()).toMatch(/^\d+\.\d+\.\d+/);
  // An engine package also holds files this tool cannot read.
  expect(now.summary.state).toBe("partial");
  await f.receipt(id, { requires: lines.map((l) => l.path) });
  expect((await read()).summary.state).toBe("validated");
});

it("reports a GLB with a known error as failed, and says which error", async () => {
  await breakGlb();
  expect((await run()).find((l) => l.path === glb)).toMatchObject({ result: "failed" });
  const now = await read(), failed = now.results.find((r) => r.path === glb)!;
  expect([now.summary.state, failed.result]).toEqual(["failed", "failed"]);
  expect(await f.get(`/api/exports/${id}/validation/${failed.id}`)).toMatchObject({ findings: expect.arrayContaining([expect.objectContaining({ severity: "error", code: "UNRESOLVED_REFERENCE" })]) });
});

it("leaves the package not yet checked when anything goes wrong", async () => {
  const at = (part: string, answer: () => Promise<Response>) => (url: string, init?: RequestInit) => (url.includes(part) ? answer() : local(url, init));
  const outages: object[] = [
    { fetch: async () => { throw new Error("unreachable"); } },
    { fetch: at("/files/", async () => new Response("busy", { status: 503 })) },
    { fetch: at("/files/", async () => new Response("glTF")) },
    { fetch: at("/results", async () => new Response(null, { status: 502 })) },
    { fetch: at("/validation-runner/", async () => new Response(null, { status: 302, headers: { Location: "https://elsewhere.example.test" } })) },
    { validator: { version: validator.version, validateBytes: async () => { throw new Error("crashed"); } } },
    { validator: { version: validator.version, validateBytes: async () => ({ issues: {} }) } },
    { validator: { version: () => "", validateBytes: validator.validateBytes } },
    { secret: "wrong" },
    { origin: "http://elsewhere.example.test" },
  ];
  await expect(run(outages[6])).rejects.toThrow("The validator did not finish its report");
  for (const over of outages) await expect(run(over), JSON.stringify(Object.keys(over))).rejects.toThrow();
  expect(await read()).toMatchObject({ summary: { state: "not-yet" }, results: [] });
});
