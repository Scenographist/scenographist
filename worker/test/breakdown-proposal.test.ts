/**
 * Editable proposal (#6 M1) and offline assistance replays. Every model here
 * is an injected stub or a fake AI binding that counts calls: no Workers AI
 * request, no credit. Fixture results, not acceptance.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import cases from "../../evals/breakdown/cases.json";
import { createApp } from "../index";
import { decodeBreakdownResponse, type BreakdownModel } from "../services/breakdown";
import { overrideProvider } from "../services/providers";
import {
  confirmDimension,
  proposalFromModel,
  proposalIssues,
  proposalSchema,
  renameRoom,
  sourceProblem,
  type Proposal,
} from "../../shared/breakdown-proposal";
import type { Breakdown } from "../../shared/breakdown";
import { json, registerUser, resetDatabase, type TestUser } from "./helpers";

/** One synthetic brief, used for both response shapes. Contains a non-BMP character before every room phrase. */
const brief =
  "🎭 Gallery of echoes. The foyer is 12 m wide and 8 m deep. Place two plywood platforms, each 3 m wide, 2 m deep and 1 m high, in the main hall. Add four chorus markers, each 0.5 m wide, 0.5 m deep and 1.75 m high.";
const legacy = {
  header: { period: "contemporary", mood: "hushed", palette: ["#223344"], performerCount: 4 },
  rows: [
    { element: "Platform", type: "set", quantity: 2, size: { width: 3, depth: 2, height: 1 }, material: "plywood", sourcePhrase: "two plywood platforms" },
    { element: "Chorus marker", type: "people", quantity: 4, size: { width: 0.5, depth: 0.5, height: 1.75 }, material: "grey", sourcePhrase: "four chorus markers" },
  ],
  missing: [],
};
const withProposal = {
  ...legacy,
  proposal: {
    rooms: [
      { name: "Main hall", sourcePhrase: "in the main hall", size: { width: 20, depth: null } },
      { name: "Foyer", sourcePhrase: "The foyer is 12 m wide and 8 m deep", size: { width: 12, depth: 8, height: 4 } },
    ],
    placements: ["Main hall", "Backstage"],
    ambience: [{ room: "Foyer", descriptors: ["hushed", "echoing"], note: "Visitors arrive in near silence." }],
    cues: [{ room: "Main hall", label: "Chorus enters" }],
  },
};

let user: TestUser, projectId: string;
const responses = new Map<string, unknown>();
const stub = vi.fn<BreakdownModel>(async (_env, breakdown) => decodeBreakdownResponse(structuredClone(responses.get(breakdown.brief))));
const app = createApp(stub);
const call = (path: string, init: RequestInit = {}, target: typeof env = env, using = app) => {
  const headers = new Headers(init.headers);
  headers.set("Cookie", user.cookie);
  headers.set("cf-connecting-ip", `203.0.113.11-${crypto.randomUUID()}`);
  return using.fetch(new Request(`https://example.com${path}`, { ...init, headers }), target);
};
type Read = Breakdown & { proposalIssues: string[] };
async function create(response: unknown, text = brief) {
  responses.set(text, response);
  const res = await call("/api/breakdowns", json("POST", { projectId, brief: text, discipline: "stage" }));
  return { status: res.status, body: (await res.json()) as Read & { error?: string; details?: { breakdownId: string } } };
}
const count = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM breakdowns").first<{ n: number }>())!.n;

beforeEach(async () => {
  await resetDatabase();
  stub.mockClear();
  responses.clear();
  user = await registerUser("proposal@example.test");
  const p = await call("/api/projects", json("POST", { title: "Echoes", category: "stage-design", chatType: "concept" }));
  projectId = ((await p.json()) as { id: string }).id;
});

describe("proposal from a model suggestion (pure)", () => {
  const proposal = () => proposalFromModel(withProposal.proposal, brief, 2);

  it("gives stable room ids in brief order, whatever order the model lists rooms in", () => {
    const a = proposal();
    const b = proposalFromModel({ ...withProposal.proposal, rooms: [...withProposal.proposal.rooms].reverse() }, brief, 2);
    expect(a.rooms.map((r) => r.id)).toEqual(["room-foyer", "room-main-hall"]);
    expect(b.rooms.map((r) => r.id)).toEqual(a.rooms.map((r) => r.id));
    const twice = proposalFromModel({ rooms: [{ name: "Bay", sourcePhrase: null }, { name: "Bay", sourcePhrase: null }] }, brief, 0);
    expect(twice.rooms.map((r) => r.id)).toEqual(["room-bay", "room-bay-2"]);
  });

  it("links objects to rooms that exist and leaves an unknown room unplaced", () => {
    expect(proposal().objects).toEqual([{ row: 0, roomId: "room-main-hall" }, { row: 1, roomId: null }]);
    expect(proposalIssues(proposal(), brief, 2)).toEqual([]);
  });

  it("separates supplied, suggested and unresolved dimensions", () => {
    const [foyer, hall] = proposal().rooms;
    expect(foyer.width).toMatchObject({ value: 12, basis: "supplied" });
    expect(foyer.depth).toMatchObject({ value: 8, basis: "supplied" });
    expect(foyer.height).toEqual({ value: 4, basis: "suggested", source: null }); // the brief states no height
    expect(hall.width).toEqual({ value: 20, basis: "suggested", source: null });
    expect(hall.depth).toEqual({ value: null, basis: "unresolved", source: null });
    expect(hall.height).toEqual({ value: null, basis: "unresolved", source: null });
  });

  it("validates source offsets as UTF-16 positions in a brief with a non-BMP character", () => {
    const foyer = proposal().rooms[0];
    expect(brief.slice(foyer.source!.start, foyer.source!.end)).toBe("The foyer is 12 m wide and 8 m deep");
    expect(sourceProblem(brief, { start: 1, end: 5 })).toBe("splits a character"); // inside the emoji's surrogate pair
    expect(sourceProblem(brief, { start: 0, end: brief.length + 1 })).toBe("runs past the end of the brief");
    const bad: Proposal = { ...proposal(), rooms: proposal().rooms.map((r, i) => (i ? r : { ...r, source: { start: 1, end: 9 } })) };
    expect(proposalIssues(bad, brief, 2)).toContain("Room room-foyer source splits a character");
  });

  it("refuses a supplied claim the brief does not back", () => {
    const p = proposal();
    const forged: Proposal = { ...p, rooms: p.rooms.map((r, i) => (i ? r : { ...r, height: { value: 4, basis: "supplied", source: r.source } })) };
    expect(proposalIssues(forged, brief, 2)).toContain("Room room-foyer height is marked supplied but the brief does not state 4 m there");
  });

  it("keeps ambience descriptive and cues inert", () => {
    const p = proposal();
    expect(p.ambience).toEqual([{ roomId: "room-foyer", descriptors: ["hushed", "echoing"], note: "Visitors arrive in near silence." }]);
    expect(p.cues).toEqual([{ roomId: "room-main-hall", label: "Chorus enters", cueId: null }]);
    // No level, track, change or timing can be stored.
    expect(proposalSchema.safeParse({ ...p, ambience: [{ ...p.ambience[0], level: 0.4 }] }).success).toBe(false);
    expect(proposalSchema.safeParse({ ...p, cues: [{ ...p.cues[0], tracks: [], changes: [] }] }).success).toBe(false);
    expect(proposalSchema.safeParse({ ...p, cues: [{ ...p.cues[0], cueId: "cue:chorus-enters" }] }).success).toBe(true);
    expect(proposalSchema.safeParse({ ...p, cues: [{ ...p.cues[0], cueId: "not a stable id" }] }).success).toBe(false);
  });

  it("confirms an edited missing dimension once, keeps ids through a rename", () => {
    const first = confirmDimension(proposal(), "room-main-hall", "depth", 15);
    expect(first.changed).toBe(true);
    expect(first.proposal.rooms[1].depth).toEqual({ value: 15, basis: "confirmed", source: null });
    const again = confirmDimension(first.proposal, "room-main-hall", "depth", 16);
    expect(again).toEqual({ proposal: first.proposal, changed: false });
    expect(confirmDimension(first.proposal, "room-foyer", "width", 99).changed).toBe(false); // supplied by the brief
    const renamed = renameRoom(first.proposal, "room-main-hall", "Great hall");
    expect(renamed.rooms[1]).toMatchObject({ id: "room-main-hall", label: "Great hall" });
    expect(proposalIssues(renamed, brief, 2)).toEqual([]);
  });
});

describe("routes", () => {
  it("replays one synthetic brief in both response shapes through the real validator", async () => {
    const old = await create(legacy);
    expect(old.status).toBe(201);
    expect(old.body).toMatchObject({ status: "draft", proposal: null, proposalIssues: [] });
    const fresh = await create(withProposal);
    expect(fresh.status).toBe(201);
    expect(fresh.body.rows).toEqual(old.body.rows); // legacy rows are the same either way
    expect(fresh.body.proposal).toEqual(proposalFromModel(withProposal.proposal, brief, 2));
    expect(stub).toHaveBeenCalledTimes(2);
  });

  it("leaves a legacy row as it was: no proposal, same draft, confirmable", async () => {
    const theatre = cases[0];
    const made = await create(theatre.response, theatre.brief);
    expect(made.body.proposal).toBeNull();
    const confirmed = await call(`/api/breakdowns/${made.body.id}/confirm`, json("POST", {}));
    expect(confirmed.status).toBe(200);
  });

  it("rejects truncated JSON without returning or storing the raw response", async () => {
    const raw = '{"header":{"period":"SECRET-RAW-MARKER"';
    const app2 = createApp(async () => decodeBreakdownResponse(raw));
    const res = await call("/api/breakdowns", json("POST", { projectId, brief, discipline: "stage" }), env, app2);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain("SECRET-RAW-MARKER");
    const row = await env.DB.prepare("SELECT header, rows, proposal, error FROM breakdowns").first<Record<string, string | null>>();
    expect(JSON.stringify(row)).not.toContain("SECRET-RAW-MARKER");
    expect(row!.error).toBe("Breakdown model returned malformed JSON");
  });

  it("refuses a model proposal that does not parse as a model fault", async () => {
    const made = await create({ ...legacy, proposal: { rooms: [{ name: "", sourcePhrase: null }] } });
    expect(made.status).toBe(502);
  });

  it("blocks a proposal edit that refers to a missing room, and blocks confirming one left dangling by a rows edit", async () => {
    const made = (await create(withProposal)).body;
    const broken = { ...made.proposal!, objects: [{ row: 0, roomId: "room-nowhere" }] };
    const refused = await call(`/api/breakdowns/${made.id}`, json("PATCH", { proposal: broken, expectedUpdatedAt: made.updatedAt }));
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { details: string[] }).details).toEqual(["Object row 0 refers to missing room room-nowhere"]);
    // A rows edit removes row 1, which the stored proposal still places.
    const shrunk = await call(`/api/breakdowns/${made.id}`, json("PATCH", { rows: [legacy.rows[0]], expectedUpdatedAt: made.updatedAt }));
    const after = (await shrunk.json()) as Read;
    expect(after.proposalIssues).toEqual(["Object row 1 does not exist"]);
    const confirm = await call(`/api/breakdowns/${made.id}/confirm`, json("POST", { expectedUpdatedAt: after.updatedAt }));
    expect(confirm.status).toBe(422);
    expect(((await call(`/api/breakdowns/${made.id}`)).json() as Promise<Read>)).resolves.toMatchObject({ status: "draft", sceneId: null });
  });

  it("round-trips a manually corrected proposal through reload, and a retried edit lands once", async () => {
    const made = (await create(withProposal)).body;
    let p = renameRoom(made.proposal!, "room-main-hall", "Great hall");
    p = confirmDimension(p, "room-main-hall", "depth", 15).proposal;
    p = { ...p, objects: [{ row: 0, roomId: "room-main-hall" }, { row: 1, roomId: "room-foyer" }] };
    const edit = json("PATCH", { proposal: p, expectedUpdatedAt: made.updatedAt });
    const first = (await (await call(`/api/breakdowns/${made.id}`, edit)).json()) as Read;
    expect(first.proposal).toEqual(p);
    // The response was "lost" (a timeout): the client sends the same edit again with its old stamp.
    const retried = await call(`/api/breakdowns/${made.id}`, json("PATCH", { proposal: p, expectedUpdatedAt: made.updatedAt }));
    expect(retried.status).toBe(200);
    const reloaded = (await (await call(`/api/breakdowns/${made.id}`)).json()) as Read;
    expect(reloaded.proposal).toEqual(p);
    expect(reloaded.updatedAt).toBe(first.updatedAt);
    expect(reloaded.rows).toEqual(made.rows);
  });

  it("keeps manual input usable without the AI binding, and manual confirmation calls no model", async () => {
    const withoutAI = { ...env, AI: undefined } as unknown as typeof env;
    // Saving the brief by hand needs no binding.
    const saved = await call(`/api/projects/${projectId}/brief-draft`, json("PUT", { baseVersion: 0, mutationId: "manual-0001", brief, discipline: "stage", references: [] }), withoutAI, createApp());
    expect(saved.ok).toBe(true);
    // A draft already made (here with the stub) is edited and confirmed with no binding and no model.
    const made = (await create(withProposal)).body;
    stub.mockClear();
    let runs = 0;
    const counting = { ...env, AI: { run: async () => { runs++; throw new Error("no model on confirm"); } } } as unknown as typeof env;
    const p = confirmDimension(made.proposal!, "room-main-hall", "depth", 15).proposal;
    const edited = (await (await call(`/api/breakdowns/${made.id}`, json("PATCH", { proposal: p, expectedUpdatedAt: made.updatedAt }), withoutAI, createApp())).json()) as Read;
    const confirmed = await call(`/api/breakdowns/${made.id}/confirm`, json("POST", { expectedUpdatedAt: edited.updatedAt }), counting, createApp());
    expect(confirmed.status).toBe(200);
    expect(runs).toBe(0);
    expect(stub).not.toHaveBeenCalled();
    expect(await count()).toBe(1);
  });

  it("replays a vision stub with an owned, signature-checked test reference", async () => {
    const restore = overrideProvider("workersai-vision", { termsStatus: "confirmed", checkedOn: "2026-12-11", doc: "test" });
    try {
      const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII="), (ch) => ch.charCodeAt(0));
      const key = `users/${user.id}/uploads/synthetic-reference.png`;
      await env.BUCKET.put(key, png, { httpMetadata: { contentType: "image/png" } });
      const seen: string[][] = [];
      const vision = createApp(async (_env, _b, run) => { seen.push(run.images); return structuredClone(withProposal); });
      const res = await call("/api/breakdowns", json("POST", { projectId, brief, discipline: "stage", referenceKeys: [key] }), env, vision);
      expect(res.status).toBe(201);
      const body = (await res.json()) as Read;
      expect(body.modelId).toBe("@cf/mistralai/mistral-small-3.1-24b-instruct");
      expect(body.proposal?.rooms).toHaveLength(2);
      expect(seen).toHaveLength(1);
      expect(seen[0][0]).toMatch(/^data:image\/png;base64,/);
    } finally {
      restore();
    }
  });
});
