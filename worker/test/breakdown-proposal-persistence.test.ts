/**
 * Proposal persistence (#6, after #408): reopen, reload, refused edits, lost
 * acknowledgements and manual drafts. Every model here is an injected stub or
 * a fake binding that counts calls: no Workers AI request, no credit.
 * Fixture results, not acceptance.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../index";
import { decodeBreakdownResponse, type BreakdownModel } from "../services/breakdown";
import { confirmDimension, proposalFromModel, type Proposal } from "../../shared/breakdown-proposal";
import { MANUAL_BREAKDOWN_MODEL, type Breakdown } from "../../shared/breakdown";
import { json, registerUser, resetDatabase, type TestUser } from "./helpers";

const brief =
  "🎭 Gallery of echoes. The foyer is 12 m wide and 8 m deep. Place two plywood platforms, each 3 m wide, 2 m deep and 1 m high, in the main hall. Add four chorus markers, each 0.5 m wide, 0.5 m deep and 1.75 m high.";
const rows = [
  { element: "Platform", type: "set", quantity: 2, size: { width: 3, depth: 2, height: 1 }, material: "plywood", sourcePhrase: "two plywood platforms" },
  { element: "Chorus marker", type: "people", quantity: 4, size: { width: 0.5, depth: 0.5, height: 1.75 }, material: "grey", sourcePhrase: "four chorus markers" },
];
const header = { period: "contemporary", mood: "hushed", palette: ["#223344"], performerCount: 4 };
const modelProposal = {
  rooms: [
    { name: "Main hall", sourcePhrase: "in the main hall", size: { width: 20, depth: null } },
    { name: "Foyer", sourcePhrase: "The foyer is 12 m wide and 8 m deep", size: { width: 12, depth: 8, height: 4 } },
  ],
  placements: ["Main hall", "Main hall"],
  ambience: [{ room: "Foyer", descriptors: ["hushed"], note: "Visitors arrive in near silence." }],
  cues: [{ room: "Main hall", label: "Chorus enters" }],
};
const generated = { header, rows, missing: [], proposal: modelProposal };

let user: TestUser, projectId: string;
const stub = vi.fn<BreakdownModel>(async () => decodeBreakdownResponse(structuredClone(generated)));
const app = createApp(stub);
type Read = Breakdown & { proposalIssues: string[]; error?: string; details?: unknown };
const call = (path: string, init: RequestInit = {}, target: typeof env = env, using = app) => {
  const headers = new Headers(init.headers);
  headers.set("Cookie", user.cookie);
  headers.set("cf-connecting-ip", `203.0.113.12-${crypto.randomUUID()}`);
  return using.fetch(new Request(`https://example.com${path}`, { ...init, headers }), target);
};
const read = async (id: string) => (await (await call(`/api/breakdowns/${id}`)).json()) as Read;
const patch = async (id: string, body: unknown) => {
  const res = await call(`/api/breakdowns/${id}`, json("PATCH", body));
  return { status: res.status, body: (await res.json()) as Read };
};
async function generatedDraft() {
  const res = await call("/api/breakdowns", json("POST", { projectId, brief, discipline: "stage" }));
  expect(res.status).toBe(201);
  return (await res.json()) as Read;
}
/** A fake binding that counts calls; it is never meant to be reached. */
const counting = () => {
  let runs = 0;
  const target = { ...env, AI: { run: async () => { runs++; throw new Error("no model expected"); } } } as unknown as typeof env;
  return { target, runs: () => runs };
};

beforeEach(async () => {
  await resetDatabase();
  stub.mockClear();
  user = await registerUser("persistence@example.test");
  const p = await call("/api/projects", json("POST", { title: "Echoes", category: "stage-design", chatType: "concept" }));
  projectId = ((await p.json()) as { id: string }).id;
});

describe("reopen and reload", () => {
  it("reopens a draft stored before the proposal column existed (NULL), edits it and adds a hand-written proposal", async () => {
    const made = await generatedDraft();
    // What migration 0023 leaves on an older row: the column is present and NULL.
    await env.DB.prepare("UPDATE breakdowns SET proposal=NULL WHERE id=?").bind(made.id).run();
    const reopened = await read(made.id);
    expect(reopened).toMatchObject({ status: "draft", proposal: null, proposalIssues: [] });
    const renamed = await patch(made.id, { header: { ...header, mood: "quiet" }, expectedUpdatedAt: reopened.updatedAt });
    expect(renamed.status).toBe(200);
    expect(renamed.body.proposal).toBeNull();
    const handWritten: Proposal = {
      version: 1,
      rooms: [{ id: "room-hall", label: "Hall", width: { value: 20, basis: "confirmed", source: null }, depth: { value: null, basis: "unresolved", source: null }, height: { value: null, basis: "unresolved", source: null }, source: null }],
      objects: [{ row: 0, roomId: "room-hall" }],
      ambience: [],
      cues: [],
    };
    const added = await patch(made.id, { proposal: handWritten, expectedUpdatedAt: renamed.body.updatedAt });
    expect(added.status).toBe(200);
    expect((await read(made.id)).proposal).toEqual(handWritten);
  });

  it("keeps every optional field of an approved proposal through reload and unrelated edits", async () => {
    const made = await generatedDraft();
    const p: Proposal = {
      ...made.proposal!,
      // Unplaced object, room without source text, a cue that names an S09 cue id, an empty ambience note.
      objects: [{ row: 0, roomId: "room-main-hall" }, { row: 1, roomId: null }],
      rooms: [...made.proposal!.rooms, { id: "room-annex", label: "Annex", width: { value: 4, basis: "confirmed", source: null }, depth: { value: null, basis: "unresolved", source: null }, height: { value: 2.4, basis: "suggested", source: null }, source: null }],
      ambience: [...made.proposal!.ambience, { roomId: "room-annex", descriptors: [], note: "" }],
      cues: [{ ...made.proposal!.cues[0], cueId: "cue:chorus-enters.1" }],
    };
    const saved = await patch(made.id, { proposal: p, expectedUpdatedAt: made.updatedAt });
    expect(saved.status).toBe(200);
    const header2 = await patch(made.id, { header: { ...header, palette: ["#223344", "#ffeedd"] }, expectedUpdatedAt: saved.body.updatedAt });
    const rows2 = await patch(made.id, { rows: [rows[0], { ...rows[1], quantity: 3 }], expectedUpdatedAt: header2.body.updatedAt });
    expect(rows2.status).toBe(200);
    const reloaded = await read(made.id);
    expect(reloaded.proposal).toEqual(p);
    expect(reloaded.proposalIssues).toEqual([]);
  });
});

describe("what reaches the scene", () => {
  it("refuses an operation-like field in a proposal edit and commits only the rows' add operations on confirm", async () => {
    const made = await generatedDraft();
    const injected = await patch(made.id, { proposal: { ...made.proposal!, operations: [{ type: "remove", id: "everything" }] }, expectedUpdatedAt: made.updatedAt });
    expect(injected.status).toBe(400);
    const cueOp = await patch(made.id, { proposal: { ...made.proposal!, cues: [{ roomId: "room-main-hall", label: "Go", cueId: null, op: "delete" }] }, expectedUpdatedAt: made.updatedAt });
    expect(cueOp.status).toBe(400);
    const unchanged = await read(made.id);
    expect(unchanged.proposal).toEqual(made.proposal);
    expect(unchanged.updatedAt).toBe(made.updatedAt);
    const confirmed = await call(`/api/breakdowns/${made.id}/confirm`, json("POST", { expectedUpdatedAt: made.updatedAt }));
    expect(confirmed.status).toBe(200);
    const scene = (await confirmed.json()) as { revision: number; objects: { name: string }[] };
    // Two platforms and four chorus markers: rows only. Rooms, ambience and cues are not scene objects.
    expect(scene.objects.map((o) => o.name).sort()).toEqual(
      ["Chorus marker 1", "Chorus marker 2", "Chorus marker 3", "Chorus marker 4", "Platform 1", "Platform 2"],
    );
    // The objects, then Take 1 made current.
    expect(scene.revision).toBe(2);
  });

  it("refuses an edit whose supplied dimension no longer matches its cited brief text, and confirms the corrected one", async () => {
    const made = await generatedDraft();
    const foyer = made.proposal!.rooms.find((r) => r.id === "room-foyer")!;
    expect(foyer.width).toMatchObject({ value: 12, basis: "supplied" });
    const stale: Proposal = { ...made.proposal!, rooms: made.proposal!.rooms.map((r) => (r.id === "room-foyer" ? { ...r, width: { ...r.width, value: 13 } } : r)) };
    const refused = await patch(made.id, { proposal: stale, expectedUpdatedAt: made.updatedAt });
    expect(refused.status).toBe(422);
    expect(refused.body.details).toEqual(["Room room-foyer width is marked supplied but the brief does not state 13 m there"]);
    // A source range moved past the brief is stale too.
    const moved: Proposal = { ...made.proposal!, rooms: made.proposal!.rooms.map((r) => (r.id === "room-foyer" ? { ...r, source: { start: brief.length - 2, end: brief.length + 5 } } : r)) };
    expect((await patch(made.id, { proposal: moved, expectedUpdatedAt: made.updatedAt })).body.details).toEqual(["Room room-foyer source runs past the end of the brief"]);
    // The designer's own value is recorded as confirmed, not supplied.
    const corrected: Proposal = { ...made.proposal!, rooms: made.proposal!.rooms.map((r) => (r.id === "room-foyer" ? { ...r, width: { value: 13, basis: "confirmed", source: null } } : r)) };
    const saved = await patch(made.id, { proposal: corrected, expectedUpdatedAt: made.updatedAt });
    expect(saved.status).toBe(200);
    expect((await call(`/api/breakdowns/${made.id}/confirm`, json("POST", { expectedUpdatedAt: saved.body.updatedAt }))).status).toBe(200);
  });

  it("keeps a missing source dimension unresolved through edit, confirm and reload, and refuses a 'supplied' value without source", async () => {
    const made = await generatedDraft();
    const hall = () => made.proposal!.rooms.find((r) => r.id === "room-main-hall")!;
    expect(hall().depth).toEqual({ value: null, basis: "unresolved", source: null });
    expect(hall().height).toEqual({ value: null, basis: "unresolved", source: null });
    const invented = { ...made.proposal!, rooms: made.proposal!.rooms.map((r) => (r.id === "room-main-hall" ? { ...r, depth: { value: 15, basis: "supplied", source: null } } : r)) };
    expect((await patch(made.id, { proposal: invented, expectedUpdatedAt: made.updatedAt })).status).toBe(400);
    const confirmed = await call(`/api/breakdowns/${made.id}/confirm`, json("POST", { expectedUpdatedAt: made.updatedAt }));
    expect(confirmed.status).toBe(200);
    const after = await read(made.id);
    expect(after.status).toBe("confirmed");
    expect(after.proposal!.rooms.find((r) => r.id === "room-main-hall")).toMatchObject({
      depth: { value: null, basis: "unresolved" }, height: { value: null, basis: "unresolved" },
    });
  });
});

describe("lost responses and refused edits", () => {
  it("answers a confirm retried after a lost acknowledgement with the same scene when a proposal is stored", async () => {
    const made = await generatedDraft();
    const p = confirmDimension(made.proposal!, "room-main-hall", "depth", 15).proposal;
    const saved = await patch(made.id, { proposal: p, expectedUpdatedAt: made.updatedAt });
    const first = await call(`/api/breakdowns/${made.id}/confirm`, json("POST", { expectedUpdatedAt: saved.body.updatedAt }));
    expect(first.status).toBe(200);
    const scene = (await first.json()) as { id: string; objects: { id: string }[] };
    // The acknowledgement was lost; the client sends the same confirm with the stamp it reviewed.
    const again = await call(`/api/breakdowns/${made.id}/confirm`, json("POST", { expectedUpdatedAt: saved.body.updatedAt }));
    expect(again.status).toBe(200);
    const replay = (await again.json()) as { id: string; objects: { id: string }[] };
    expect(replay.id).toBe(scene.id);
    expect(replay.objects.map((o) => o.id)).toEqual(scene.objects.map((o) => o.id));
    const after = await read(made.id);
    expect(after).toMatchObject({ status: "confirmed", sceneId: scene.id, proposal: p });
    expect(stub).toHaveBeenCalledTimes(1);
  });

  it("keeps the latest accepted edit when later updates are refused as invalid or stale", async () => {
    const made = await generatedDraft();
    const accepted = confirmDimension(made.proposal!, "room-main-hall", "depth", 15).proposal;
    const first = await patch(made.id, { proposal: accepted, rows: [rows[0], { ...rows[1], quantity: 5 }], expectedUpdatedAt: made.updatedAt });
    expect(first.status).toBe(200);
    // Invalid: places a row in a room that does not exist.
    const invalid = await patch(made.id, { proposal: { ...accepted, objects: [{ row: 0, roomId: "room-gone" }] }, expectedUpdatedAt: first.body.updatedAt });
    expect(invalid.status).toBe(422);
    // Stale: a different edit sent against the stamp before the accepted one.
    const stale = await patch(made.id, { rows: [rows[0]], expectedUpdatedAt: made.updatedAt });
    expect(stale.status).toBe(409);
    const after = await read(made.id);
    expect(after.proposal).toEqual(accepted);
    expect(after.rows.map((r) => r.quantity)).toEqual([2, 5]);
    expect(after.updatedAt).toBe(first.body.updatedAt);
  });
});

describe("manual drafts without assistance", () => {
  it("creates, edits and confirms a hand-written draft with no binding and zero model calls", async () => {
    const plain = createApp(); // the default model, which would reach env.AI if called
    const { target, runs } = counting();
    const withoutAI = { ...env, AI: undefined } as unknown as typeof env;
    const proposal = proposalFromModel(modelProposal, brief, rows.length);
    const created = await call("/api/breakdowns/manual", json("POST", { projectId, brief, discipline: "stage", header, rows, proposal }), withoutAI, plain);
    expect(created.status).toBe(201);
    const draft = (await created.json()) as Read;
    expect(draft).toMatchObject({ status: "draft", modelId: MANUAL_BREAKDOWN_MODEL, quotedCredits: 0, durationMs: null, proposal, proposalIssues: [] });
    const edited = await call(`/api/breakdowns/${draft.id}`, json("PATCH", { rows: [rows[0]], proposal: { ...proposal, objects: [{ row: 0, roomId: "room-main-hall" }] }, expectedUpdatedAt: draft.updatedAt }), target, plain);
    expect(edited.status).toBe(200);
    const confirmed = await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", { expectedUpdatedAt: ((await edited.json()) as Read).updatedAt }), target, plain);
    expect(confirmed.status).toBe(200);
    expect(runs()).toBe(0);
    expect(stub).not.toHaveBeenCalled();
  });

  it("validates a manual draft like a model's and stores nothing when it is refused", async () => {
    const count = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM breakdowns").first<{ n: number }>())!.n;
    const bad = [
      { projectId, brief, discipline: "stage", rows: [] },
      { projectId, brief, discipline: "stage", rows, fixedDimensions: { width: 2, depth: 2, height: 2 } },
      { projectId, brief, discipline: "stage", rows, proposal: { ...proposalFromModel(modelProposal, brief, 2), objects: [{ row: 5, roomId: null }] } },
      { projectId, brief, discipline: "stage", rows, model: "@cf/meta/llama-3.1-8b-instruct" },
    ];
    const statuses = [];
    for (const body of bad) statuses.push((await call("/api/breakdowns/manual", json("POST", body))).status);
    expect(statuses).toEqual([400, 400, 422, 400]);
    expect(await count()).toBe(0);
    const other = await registerUser("other@example.test");
    const foreign = await app.fetch(new Request("https://example.com/api/breakdowns/manual", { ...json("POST", { projectId, brief, discipline: "stage", rows }), headers: { "Content-Type": "application/json", Cookie: other.cookie } }), env);
    expect(foreign.status).toBe(404);
    expect(await count()).toBe(0);
  });

  it("keeps supplied and generated provenance apart in what a reader receives", async () => {
    const manualRows = [rows[0], { ...rows[1], sourcePhrase: "a phrase the brief never says" }];
    const manual = (await (await call("/api/breakdowns/manual", json("POST", { projectId, brief, discipline: "stage", rows: manualRows, proposal: proposalFromModel(modelProposal, brief, 2) }))).json()) as Read;
    const model = await generatedDraft();
    // Rows: brief-backed rows carry their source; an unbacked phrase is dropped and marked assumed.
    expect(manual.rows.map((r) => [r.assumed, r.source !== null, r.sourcePhrase])).toEqual([[false, true, "two plywood platforms"], [true, false, null]]);
    // Dimensions: supplied only with brief text behind them; suggestions stay suggestions; gaps stay unresolved.
    const bases = (b: Read) => b.proposal!.rooms.map((r) => [r.id, r.width.basis, r.depth.basis, r.height.basis]);
    expect(bases(model)).toEqual([["room-foyer", "supplied", "supplied", "suggested"], ["room-main-hall", "suggested", "unresolved", "unresolved"]]);
    expect(bases(manual)).toEqual(bases(model));
    // Who wrote the draft is part of what is read back.
    expect([manual.modelId, model.modelId]).toEqual([MANUAL_BREAKDOWN_MODEL, "@cf/meta/llama-3.1-8b-instruct"]);
  });
});
