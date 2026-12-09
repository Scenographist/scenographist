// #134: the draft client keeps one mutation id across retries and reports
// conflicts instead of overwriting. Synthetic responses only.
import { expect, it, vi } from "vitest";
import { discardBriefDraft, loadBriefDraft, saveBriefDraft } from "./brief-draft-client";

const draft = (version: number, brief = "Synthetic brief") => ({
  projectId: "proj-1", version, brief, discipline: "stage", references: [], fields: {}, updatedAt: "2026-12-09T11:00:00Z",
});
const reply = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
const content = { brief: "Synthetic brief", discipline: "stage" as const, references: [], fields: {} };

it("reports a lost response as uncertain and retries with the same mutation id", async () => {
  const sent: any[] = [];
  const fetcher = vi.fn((_: RequestInfo | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init!.body)));
    return sent.length === 1 ? Promise.reject(new TypeError("Failed to fetch")) : reply(200, { draft: draft(1), replayed: true });
  }) as unknown as typeof fetch;
  const first = await saveBriefDraft("proj-1", 0, content, undefined, fetcher);
  expect(first.kind).toBe("uncertain");
  const retry = await saveBriefDraft("proj-1", 0, content, (first as { mutationId: string }).mutationId, fetcher);
  expect(retry).toMatchObject({ kind: "saved", replayed: true, draft: { version: 1 } });
  expect(sent[0].mutationId).toBe(sent[1].mutationId);
  expect(sent[0]).toMatchObject({ baseVersion: 0, brief: "Synthetic brief" });
});

it("returns the other tab's draft on a conflict", async () => {
  const fetcher = vi.fn(() => reply(409, { error: "changed", details: { draft: draft(3, "From tab A") } })) as unknown as typeof fetch;
  expect(await saveBriefDraft("proj-1", 2, content, "mut-tab-b", fetcher)).toEqual({ kind: "conflict", current: draft(3, "From tab A") });
});

it("treats server errors as uncertain and validation errors as refused", async () => {
  expect((await saveBriefDraft("proj-1", 0, content, "mut-x", vi.fn(() => reply(503, { error: "busy" })) as any)).kind).toBe("uncertain");
  expect(await saveBriefDraft("proj-1", 0, content, "mut-x", vi.fn(() => reply(400, { error: "Reference image must belong to you" })) as any))
    .toEqual({ kind: "refused", status: 400, error: "Reference image must belong to you" });
});

it("loads nothing for a project without a draft and discards by version", async () => {
  expect(await loadBriefDraft("proj-1", vi.fn(() => reply(404, { error: "No draft" })) as any)).toBeNull();
  const fetcher = vi.fn((input: RequestInfo | URL) => reply(String(input).endsWith("version=2") ? 204 : 409));
  expect(await discardBriefDraft("proj-1", 2, fetcher as any)).toBe(true);
  expect(await discardBriefDraft("proj-1", 1, fetcher as any)).toBe(false);
});
