/**
 * #134 server-side brief drafts: owner-only compare-and-set. Each acceptance
 * case is its own test. Synthetic 1×1 PNG bytes and synthetic text only; the
 * breakdown model is a local fake, never a provider.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../index";
import { expireDeleted, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { breakdownRequestFromDraft, type BriefDraft } from "../../shared/brief-draft";
import { validateBreakdownReferences } from "../services/breakdown-references";
import cases from "../../evals/breakdown/cases.json";

const png = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII="),
  (c) => c.charCodeAt(0),
);
/** Distinct bytes with a valid PNG signature, so hashes differ. */
const pngNamed = (tag: string) => {
  const tail = new TextEncoder().encode(tag);
  const out = new Uint8Array(png.length + tail.length);
  out.set(png);
  out.set(tail, png.length);
  return out;
};
const BRIEF = cases[0].brief;

let owner: TestUser, other: TestUser, projectId: string;
const url = () => `/api/projects/${projectId}/brief-draft`;

beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser("drafts@example.test");
  other = await registerUser("other-drafts@example.test");
  projectId = await newProject(owner);
});

async function newProject(user: TestUser) {
  const res = await requestAs(user, "/api/projects", json("POST", { title: "Synthetic hall", category: "stage-design", chatType: "concept" }));
  return ((await res.json()) as { id: string }).id;
}
async function uploadAsset(bytes: Uint8Array, user = owner) {
  const res = await requestAs(user, "/api/assets", { method: "POST", body: bytes, headers: { "Content-Type": "image/png" } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { key: string }).key;
}
async function uploadFile(bytes: Uint8Array, type = "image/png", project = projectId, user = owner) {
  const res = await requestAs(user, `/api/projects/${project}/files`, {
    method: "POST", body: bytes, headers: { "Content-Type": type, "X-Filename": "synthetic" },
  });
  expect([200, 201]).toContain(res.status);
  return ((await res.json()) as { id: string }).id;
}
const body = (baseVersion: number, mutationId: string, extra: Record<string, unknown> = {}) => ({
  baseVersion, mutationId, brief: BRIEF, discipline: "stage", references: [], fields: {}, ...extra,
});
async function put(b: unknown, user = owner) {
  const res = await requestAs(user, url(), json("PUT", b));
  return { status: res.status, body: (await res.json()) as any };
}
async function get(user = owner) {
  const res = await requestAs(user, url());
  return { status: res.status, draft: res.status === 200 ? ((await res.json()) as BriefDraft) : null };
}

describe("lost acknowledgement and idempotent retry", () => {
  it("applies a retried save once when its response was lost", async () => {
    const first = await put(body(0, "mut-create-1", { brief: `${BRIEF} First pass.` }));
    expect(first.status).toBe(201);
    expect(first.body.draft.version).toBe(1);
    // The browser never saw that 201 and retries the identical request.
    const retry = await put(body(0, "mut-create-1", { brief: `${BRIEF} First pass.` }));
    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({ replayed: true, draft: { version: 1, brief: `${BRIEF} First pass.` } });
    // An update's lost acknowledgement replays the same way.
    expect((await put(body(1, "mut-update-2", { brief: `${BRIEF} Second pass.` }))).body.draft.version).toBe(2);
    const again = await put(body(1, "mut-update-2", { brief: `${BRIEF} Second pass.` }));
    expect(again.body).toMatchObject({ replayed: true, draft: { version: 2 } });
    expect((await get()).draft).toMatchObject({ version: 2, brief: `${BRIEF} Second pass.` });
  });

  it("treats a retried discard of an already-deleted draft as done", async () => {
    await put(body(0, "mut-create-1"));
    expect((await requestAs(owner, `${url()}?version=1`, { method: "DELETE" })).status).toBe(204);
    expect((await requestAs(owner, `${url()}?version=1`, { method: "DELETE" })).status).toBe(204);
    expect((await get()).status).toBe(404);
  });
});

describe("stale-tab refusal", () => {
  it("refuses a save based on an older version and returns the current draft", async () => {
    await put(body(0, "mut-create-1"));
    // Tabs A and B both opened version 1. A saves first.
    expect((await put(body(1, "mut-tab-a", { brief: `${BRIEF} From tab A.` }))).status).toBe(200);
    const stale = await put(body(1, "mut-tab-b", { brief: `${BRIEF} From tab B.` }));
    expect(stale.status).toBe(409);
    expect(stale.body.details.draft).toMatchObject({ version: 2, brief: `${BRIEF} From tab A.` });
    expect((await get()).draft).toMatchObject({ version: 2, brief: `${BRIEF} From tab A.` });
    // A second create from a tab that never saw the draft is stale too.
    expect((await put(body(0, "mut-tab-c"))).status).toBe(409);
    // A stale discard is refused and keeps the draft.
    expect((await requestAs(owner, `${url()}?version=1`, { method: "DELETE" })).status).toBe(409);
    expect((await get()).status).toBe(200);
  });

  it("lets exactly one of two simultaneous saves from the same version win", async () => {
    await put(body(0, "mut-create-1"));
    for (let round = 1; round <= 5; round++) {
      const results = await Promise.all([
        put(body(round, `mut-race-a-${round}`, { brief: `${BRIEF} A${round}` })),
        put(body(round, `mut-race-b-${round}`, { brief: `${BRIEF} B${round}` })),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const winner = results.find((r) => r.status === 200)!.body.draft.brief;
      expect((await get()).draft).toMatchObject({ version: round + 1, brief: winner });
    }
  });

  it("refuses a save to a draft another tab discarded", async () => {
    await put(body(0, "mut-create-1"));
    await requestAs(owner, `${url()}?version=1`, { method: "DELETE" });
    const stale = await put(body(1, "mut-late"));
    expect(stale.status).toBe(409);
    expect(stale.body.details.draft).toBeNull();
  });
});

describe("two references reopened after a browser restart", () => {
  it("restores every field and both references from the server alone", async () => {
    // Fixture: the first reference is saved, the second upload is interrupted
    // before the Worker stores it, then the browser restarts.
    const asset = await uploadAsset(pngNamed("first"));
    const saved = await put(body(0, "mut-one-ref", {
      references: [{ kind: "asset", key: asset }],
      fixedDimensions: { width: 12, depth: 8, height: 5 },
      fields: { audience: "Families, 200 at a time", units: "ft", dwell: "20 minutes", access: "Step-free route", deliverables: "Plan and AV schedule" },
    }));
    expect(saved.status).toBe(201);

    // After the restart the client has only its session cookie and project id.
    const reopened = (await get()).draft!;
    expect(reopened.references).toEqual([{ ref: { kind: "asset", key: asset }, status: "ready", key: asset }]);
    expect(reopened).toMatchObject({
      version: 1, brief: BRIEF, discipline: "stage", fixedDimensions: { width: 12, depth: 8, height: 5 },
      fields: { audience: "Families, 200 at a time", units: "ft", dwell: "20 minutes", access: "Step-free route", deliverables: "Plan and AV schedule" },
    });

    // Retry only the missing second reference, as a project file this time.
    const fileId = await uploadFile(pngNamed("second"));
    const both = await put({
      ...body(reopened.version, "mut-two-refs", { fixedDimensions: reopened.fixedDimensions, fields: reopened.fields }),
      references: [...reopened.references.map((r) => r.ref), { kind: "file", fileId }],
    });
    expect(both.status).toBe(200);

    const restarted = (await get()).draft!;
    expect(restarted.references.map((r) => [r.ref.kind, r.status])).toEqual([["asset", "ready"], ["file", "ready"]]);
    const fileKey = `users/${owner.id}/projects/${projectId}/files/${fileId}`;
    expect(restarted.references[1].key).toBe(fileKey);

    // The draft submits both references to the existing breakdown route.
    const model = vi.fn(async () => cases[0].response);
    const res = await createApp(model).fetch(
      new Request("https://example.com/api/breakdowns", {
        ...json("POST", breakdownRequestFromDraft(restarted)),
        headers: { "Content-Type": "application/json", Cookie: owner.cookie },
      }),
      env,
    );
    expect(res.status).toBe(201);
    expect(((await res.json()) as { referenceKeys: string[] }).referenceKeys).toEqual([asset, fileKey]);
  });

  it("reports a reference deleted after saving as missing instead of dropping it", async () => {
    const fileId = await uploadFile(pngNamed("doomed"));
    await put(body(0, "mut-file", { references: [{ kind: "file", fileId }] }));
    expect((await requestAs(owner, `/api/projects/${projectId}/files/${fileId}?confirm=used`, { method: "DELETE" })).status).toBe(204);
    const draft = (await get()).draft!;
    expect(draft.references).toEqual([{ ref: { kind: "file", fileId }, status: "missing", key: null }]);
    expect(breakdownRequestFromDraft(draft).referenceKeys).toEqual([]);
  });
});

describe("all-empty optional fields", () => {
  it("stores nothing for empty fields and submits exactly today's breakdown body", async () => {
    const saved = await put(body(0, "mut-empty", { fields: { audience: "", dwell: "   ", access: "", deliverables: "" } }));
    expect(saved.status).toBe(201);
    const draft = (await get()).draft!;
    expect(draft.fields).toEqual({});
    expect("fixedDimensions" in draft).toBe(false);
    // Byte-identical to the body new-scene-sheet.tsx posts today with no references.
    const today = { projectId, brief: BRIEF, discipline: "stage", referenceKeys: [] };
    expect(JSON.stringify(breakdownRequestFromDraft(draft))).toBe(JSON.stringify(today));
  });

  it("accepts a draft with no brief or discipline yet, so typing can be saved early", async () => {
    const saved = await put(body(0, "mut-blank", { brief: "", discipline: null }));
    expect(saved.status).toBe(201);
    expect((await get()).draft).toMatchObject({ brief: "", discipline: null, references: [], fields: {} });
  });
});

describe("ownership and reference resolution", () => {
  it("answers 404 to another user for every route", async () => {
    await put(body(0, "mut-create-1"));
    expect((await get(other)).status).toBe(404);
    expect((await put(body(1, "mut-intruder"), other)).status).toBe(404);
    expect((await requestAs(other, `${url()}?version=1`, { method: "DELETE" })).status).toBe(404);
    expect((await get()).draft!.version).toBe(1);
  });

  it("refuses references outside the owner's uploads and this project", async () => {
    const theirs = await uploadAsset(pngNamed("theirs"), other);
    const elsewhere = await newProject(owner);
    const elsewhereFile = await uploadFile(pngNamed("elsewhere"), "image/png", elsewhere);
    const pdf = await uploadFile(new TextEncoder().encode("%PDF-1.4 synthetic"), "application/pdf");
    const mine = await uploadAsset(pngNamed("mine"));
    for (const refs of [
      [{ kind: "asset", key: theirs }],
      [{ kind: "asset", key: `users/${owner.id}/projects/${projectId}/brief-draft.json` }],
      [{ kind: "asset", key: `users/${owner.id}/../${other.id}/x.png` }],
      [{ kind: "asset", key: "https://example.com/evil.png" }],
      // A file id from another of the owner's projects does not resolve here.
      [{ kind: "file", fileId: elsewhereFile }],
      // Files may hold PDFs; a breakdown reference may not.
      [{ kind: "file", fileId: pdf }],
      [{ kind: "asset", key: mine }, { kind: "asset", key: mine }],
    ]) {
      expect((await put(body(0, "mut-refused", { references: refs }))).status, JSON.stringify(refs)).toBe(400);
    }
    expect((await get()).status).toBe(404);
    expect((await put(body(0, "mut-limit", { references: Array(7).fill({ kind: "asset", key: mine }) }))).status).toBe(400);
  });

  it("deletes the draft with its project", async () => {
    await put(body(0, "mut-create-1"));
    expect(await env.BUCKET.head(`users/${owner.id}/projects/${projectId}/brief-draft.json`)).not.toBeNull();
    expect((await requestAs(owner, `/api/projects/${projectId}`, { method: "DELETE" })).status).toBe(204);
    expect(await env.BUCKET.head(`users/${owner.id}/projects/${projectId}/brief-draft.json`)).not.toBeNull();
    await expireDeleted();
    expect(await env.BUCKET.head(`users/${owner.id}/projects/${projectId}/brief-draft.json`)).toBeNull();
  });

  it("does not list the draft among the project's Files", async () => {
    await put(body(0, "mut-create-1"));
    const files = (await (await requestAs(owner, `/api/projects/${projectId}/files`)).json()) as unknown[];
    expect(files).toEqual([]);
  });
});

describe("saving a draft that holds a missing reference", () => {
  it("still saves other edits and keeps the missing reference visible", async () => {
    const keep = await uploadAsset(pngNamed("keep"));
    const fileId = await uploadFile(pngNamed("doomed-later"));
    const first = await put(body(0, "mut-two-refs-held", { references: [{ kind: "asset", key: keep }, { kind: "file", fileId }] }));
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    await requestAs(owner, `/api/projects/${projectId}/files/${fileId}?confirm=used`, { method: "DELETE" });
    const draft = (await get()).draft!;
    const edited = await put(body(draft.version, "mut-edit-brief", { brief: `${BRIEF} Edited.`, references: draft.references.map((r) => r.ref) }));
    expect(edited.status).toBe(200);
    expect(edited.body.draft.references.map((r: any) => r.status)).toEqual(["ready", "missing"]);
  });
});

describe("recovering a draft whose reference became unavailable (#134)", () => {
  const FIELDS = { audience: "Families, 200 at a time", dwell: "20 minutes", access: "Step-free route throughout" };
  const DIMS = { width: 24, depth: 16, height: 6 };
  async function heldDraft() {
    const keep = await uploadAsset(pngNamed("recover-keep"));
    const doomed = pngNamed("recover-doomed");
    const fileId = await uploadFile(doomed);
    const refs = [{ kind: "asset", key: keep }, { kind: "file", fileId }];
    expect((await put(body(0, "mut-recover-1", { references: refs, fields: FIELDS, fixedDimensions: DIMS }))).status).toBe(201);
    expect((await requestAs(owner, `/api/projects/${projectId}/files/${fileId}?confirm=used`, { method: "DELETE" })).status).toBe(204);
    return { keep, doomed, fileId, refs };
  }

  it("reopens with the reference missing and every unrelated field intact", async () => {
    const { keep, fileId } = await heldDraft();
    const draft = (await get()).draft!;
    expect(draft).toMatchObject({ projectId, version: 1, brief: BRIEF, discipline: "stage", fields: FIELDS, fixedDimensions: DIMS });
    expect(draft.references).toEqual([
      { ref: { kind: "asset", key: keep }, status: "ready", key: keep },
      { ref: { kind: "file", fileId }, status: "missing", key: null },
    ]);
    expect(breakdownRequestFromDraft(draft).referenceKeys).toEqual([keep]);
  });

  it("edits another field, replays the save once, and refuses a stale tab with the current draft", async () => {
    const { refs } = await heldDraft();
    const edit = body(1, "mut-recover-edit", { references: refs, fields: { ...FIELDS, dwell: "25 minutes" }, fixedDimensions: DIMS });
    const saved = await put(edit);
    expect(saved.status).toBe(200);
    expect(saved.body.draft).toMatchObject({ version: 2, fields: { ...FIELDS, dwell: "25 minutes" }, fixedDimensions: DIMS });
    // The response was lost; the same mutation is retried and applies once.
    const replay = await put(edit);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ replayed: true, draft: { version: 2 } });
    // A tab still on version 1 is refused and shown the current draft.
    const stale = await put(body(1, "mut-recover-stale", { references: refs, brief: "Another tab" }));
    expect(stale.status).toBe(409);
    expect(stale.body.details.draft).toMatchObject({ version: 2, brief: BRIEF, fields: { ...FIELDS, dwell: "25 minutes" } });
    expect(stale.body.details.draft.references.map((r: any) => r.status)).toEqual(["ready", "missing"]);
    expect((await get()).draft).toMatchObject({ version: 2, brief: BRIEF });
  });

  it("recovers by dropping the missing reference, without losing unrelated fields", async () => {
    const { keep } = await heldDraft();
    const dropped = await put(body(1, "mut-recover-drop", { references: [{ kind: "asset", key: keep }], fields: FIELDS, fixedDimensions: DIMS }));
    expect(dropped.status).toBe(200);
    const draft = (await get()).draft!;
    expect(draft).toMatchObject({ version: 2, brief: BRIEF, fields: FIELDS, fixedDimensions: DIMS });
    expect(draft.references.map((r) => [r.key, r.status])).toEqual([[keep, "ready"]]);
  });

  it("recovers by restoring the same file to this project, and the reference reads ready again", async () => {
    const { keep, doomed, fileId } = await heldDraft();
    expect(await uploadFile(doomed)).toBe(fileId); // Files are addressed by content
    const draft = (await get()).draft!;
    expect(draft.references.map((r) => r.status)).toEqual(["ready", "ready"]);
    expect(breakdownRequestFromDraft(draft).referenceKeys).toEqual([keep, draft.references[1].key]);
    expect(draft.references[1].key).toContain(`/projects/${projectId}/`);
  });

  it("does not resolve the missing file from another project that holds the same bytes", async () => {
    const { doomed, fileId, refs } = await heldDraft();
    const original = projectId;
    const elsewhere = await newProject(owner);
    expect(await uploadFile(doomed, "image/png", elsewhere)).toBe(fileId); // same content, same id, other project
    // The original draft still reads it missing, and a save keeps it missing.
    expect((await get()).draft!.references.map((r) => r.status)).toEqual(["ready", "missing"]);
    const saved = await put(body(1, "mut-recover-noleak", { references: refs, brief: `${BRIEF} Again.` }));
    expect(saved.status).toBe(200);
    expect(saved.body.draft.references[1]).toEqual({ ref: { kind: "file", fileId }, status: "missing", key: null });
    // The other project's draft starts empty and cannot borrow the original's file.
    projectId = elsewhere;
    expect((await get()).status).toBe(404);
    const theirs = await put(body(0, "mut-recover-there", { references: refs }));
    expect(theirs.status).toBe(201); // its own copy of the bytes resolves here, keyed to this project
    expect(theirs.body.draft.references.map((r: any) => r.key)).toEqual([refs[0].key, expect.stringContaining(`/projects/${elsewhere}/`)]);
    projectId = original;
    expect((await get()).draft!.references[1].status).toBe("missing");
  });
});

it("treats a file whose safety check was withdrawn as missing, and refuses it as a new reference (#363)", async () => {
  const fileId = await uploadFile(pngNamed("withdrawn"));
  const ref = { kind: "file", fileId };
  expect((await put(body(0, "withdrawn-check-1", { references: [ref] }))).status).toBe(201);
  expect((await get()).draft?.references).toMatchObject([{ status: "ready" }]);
  await env.DB.prepare(`INSERT INTO project_media_versions (project_id,tenant_id,source_id,revision,digest,byte_length,policy_version,verifier,state,created_at,updated_at)
    VALUES (?,?,'project-file:synthetic:image/png',?,?,1,'v1','synthetic','revoked',1,1)`).bind(projectId, owner.id, fileId, fileId).run();
  expect((await get()).draft?.references).toMatchObject([{ status: "missing" }]);
  // The draft can still be saved with it, as with a deleted file; another project cannot start using it.
  expect((await put(body(1, "withdrawn-check-2", { references: [ref] }))).status).toBe(200);
  const key = `users/${owner.id}/projects/${projectId}/files/${fileId}`;
  await expect(validateBreakdownReferences(env, owner.id, [key])).rejects.toMatchObject({ status: 422, details: { reason: "file_rejected" } });
});
