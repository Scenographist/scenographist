/** #146 attachToDraft against a scripted fetch: the paths the worker e2e cannot force. */
import { describe, expect, it } from "vitest";
import { attachToDraft } from "./drive-draft";

const ref = { kind: "file" as const, fileId: "a".repeat(64) };
const draft = (version: number, n = 0) => ({
  projectId: "p1", version, brief: "Synthetic", discipline: null, fields: {}, updatedAt: "2026-12-09T12:00:00.000Z",
  references: Array.from({ length: n }, (_, i) => ({ ref: { kind: "file", fileId: String(i).repeat(64).slice(0, 64) }, status: "ready", key: "k" })),
});
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function scripted(steps: ((init?: RequestInit) => Response | Promise<Response>)[]) {
  const seen: RequestInit[] = [];
  const fetcher = (async (_url: string, init?: RequestInit) => {
    seen.push(init ?? {});
    const step = steps.shift();
    if (!step) throw new Error("unexpected request");
    return step(init);
  }) as typeof fetch;
  return { fetcher, seen };
}
const bodyOf = (init: RequestInit) => JSON.parse(String(init.body));

describe("attachToDraft", () => {
  it("retries an uncertain save once with the same mutation id", async () => {
    const { fetcher, seen } = scripted([
      () => reply(200, draft(1)),
      () => { throw new Error("network down"); },
      () => reply(200, { draft: draft(2, 1), replayed: true }),
    ]);
    expect((await attachToDraft("p1", ref, fetcher)).kind).toBe("saved");
    expect(bodyOf(seen[1]).mutationId).toBe(bodyOf(seen[2]).mutationId);
    expect(bodyOf(seen[2]).references).toEqual([ref]);
  });

  it("starts a new draft at version 0 when none exists", async () => {
    const { fetcher, seen } = scripted([() => reply(404, { error: "No draft" }), () => reply(201, { draft: draft(1, 1), replayed: false })]);
    expect((await attachToDraft("p1", ref, fetcher)).kind).toBe("saved");
    expect(bodyOf(seen[1])).toMatchObject({ baseVersion: 0, brief: "", discipline: null, references: [ref] });
  });

  it("does not write to a full draft", async () => {
    const { fetcher, seen } = scripted([() => reply(200, draft(4, 6))]);
    expect((await attachToDraft("p1", ref, fetcher)).kind).toBe("full");
    expect(seen).toHaveLength(1);
  });

  it("gives up after repeated conflicts", async () => {
    const conflict = () => reply(409, { error: "Conflict", details: { draft: draft(9) } });
    const { fetcher } = scripted([() => reply(200, draft(1)), conflict, () => reply(200, draft(2)), conflict]);
    expect(await attachToDraft("p1", ref, fetcher, 2)).toEqual({ kind: "gave-up", reason: "conflict" });
  });

  it("never reports saved without an acknowledged save: two lost responses reload, and an applied save reads as already", async () => {
    const lost = () => { throw new Error("network down"); };
    const applied = { ...draft(2), references: [{ ref, status: "ready", key: "k" }] };
    const { fetcher, seen } = scripted([() => reply(200, draft(1)), lost, lost, () => reply(200, applied)]);
    expect((await attachToDraft("p1", ref, fetcher)).kind).toBe("already");
    expect(seen).toHaveLength(4);
    // Nothing ever acknowledged: the result is gave-up, not saved.
    const never = scripted([() => reply(200, draft(1)), lost, lost, () => reply(200, draft(1)), lost, () => reply(503, { error: "busy" })]);
    expect(await attachToDraft("p1", ref, never.fetcher, 2)).toEqual({ kind: "gave-up", reason: "uncertain" });
  });

  it("passes a refusal through", async () => {
    const { fetcher } = scripted([() => reply(200, draft(1)), () => reply(400, { error: "Only PNG, JPEG or WebP images" })]);
    expect(await attachToDraft("p1", ref, fetcher)).toEqual({ kind: "refused", status: 400, error: "Only PNG, JPEG or WebP images" });
  });
});
