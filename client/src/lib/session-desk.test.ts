/** The conversation as the page holds it, against a synthetic session store (#1368, #1389). */
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import type { SessionDraft } from "@shared/sessions";
import { sessionDesk, type SessionDesk } from "./session-desk";

const scene = (id = "scene") => ({ id, projectId: "p", title: "Gallery A", revision: 3, settings: {}, objects: [{ id: "bench", name: "Bench" }, { id: "b2", name: "Bench 2" }] }) as unknown as Scene;
const at = "2026-12-27T10:00:00.000Z", later = "2026-12-27T11:00:00.000Z";
const proposal = (id: string, words = "widen the bench") => ({ id, sceneId: "scene", baseRevision: 3, words, mentions: [], selection: [], calls: [], reader: "rules", createdAt: at });
const rows = [{ kind: "operation", index: 0, call: { tool: "resize", input: {} }, tool: "resize", objectId: "bench", objectName: "Bench", op: null, changes: [{ field: "width", before: 2, after: 2.2, unit: "m" }], credits: 0, free: true }];

/** What each request gets: a reply, a refusal, or no answer at all. */
type Reply = { status?: number; json?: unknown; lost?: boolean };
let calls: { method: string; path: string; body: any }[];
let server: { draft: SessionDraft; session: Record<string, unknown>; proposal: unknown; messages: unknown[] };
let special: (method: string, path: string, body: any) => Reply | Promise<Reply> | undefined;
const real = (method: string, path: string, body: any): Reply => {
  if (path === "") return { status: 201, json: { session: { id: "made", title: body.title } } };
  if (path.endsWith("/draft") && method === "GET") return { json: { draft: server.draft } };
  if (path.endsWith("/draft")) {
    if (body.version !== server.draft.version) return { status: 409, json: { error: "This changed in the meantime.", details: { problem: "conflict" } } };
    server.draft = { version: body.version + 1, text: body.text, refs: body.refs };
    return { json: { draft: server.draft } };
  }
  if (path.includes("/messages")) return { json: { items: server.messages, next: null, total: server.messages.length } };
  if (path.endsWith("/recheck")) return { json: { proposal: server.proposal, check: { revision: 5, message: null, rows } } };
  if (path.endsWith("/reject")) { server.proposal = null; return { json: { session: {} } }; }
  return { json: { session: server.session, proposal: server.proposal } };
};
beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  special = () => undefined;
  server = { draft: { version: 0, text: "", refs: [] }, session: { id: "s1", sceneId: "scene", title: "The reveal", state: "active", createdAt: at, lastActiveAt: at }, proposal: null, messages: [] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const path = url.replace("/api/sessions", ""), method = init.method!, body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const reply = await special(method, path, body) ?? real(method, path, body);
    if (reply.lost) throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(reply.json ?? {}), { status: reply.status ?? 200 });
  }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const open = (asked: string | null = "s1", client = new QueryClient(), account = "u1") => sessionDesk(client, account, scene(), asked);
/** What the rail does with each change of its field. */
const type = (desk: SessionDesk, text: string, mentions: { id: string; name: string }[] = []) => {
  desk.memory.current = { ...(desk.memory.current ?? { proposal: null, checked: new Set(), applying: false, unanswered: false, outdated: false, error: null, failed: null, asked: null, asking: null, show: () => {} }), sceneId: "scene", text, mentions };
  desk.typed();
};
const text = (desk: SessionDesk) => desk.memory.current?.text;
const puts = () => calls.filter((c) => c.method === "PUT").map((c) => [c.body.version, c.body.text]);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const elsewhere = (words: string) => { server.draft = { version: server.draft.version + 1, text: words, refs: [] }; };

it("saves what is typed once in two seconds, and at once when the field is left", async () => {
  const desk = open();
  await desk.sync();
  for (const letters of ["w", "wi", "wid", "wide"]) { type(desk, letters); await pass(400); }
  expect(puts()).toEqual([]);
  await pass(400);
  expect(puts()).toEqual([[0, "wide"]]);
  type(desk, "widen @Bench ", [{ id: "bench", name: "Bench" }]);
  await desk.save();
  expect(server.draft).toEqual({ version: 2, text: "widen @Bench ", refs: [{ kind: "object", id: "bench", sceneId: "scene" }] });
  await pass(60_000);
  // Nothing is sent again while nothing changed.
  expect([puts().length, desk.unsaved()]).toEqual([2, false]);
});

it("makes no session until the first question, and one only when the answer to that is lost", async () => {
  const desk = open(null);
  await desk.sync();
  type(desk, "widen the bench by 20 cm");
  await pass(30_000);
  expect(calls).toEqual([]);
  // It is nowhere but here, so leaving the page asks first.
  expect(desk.unsaved()).toBe(true);
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);

  special = (method, path) => (path === "" ? { lost: true } : undefined);
  const body = { instruction: "widen the bench by 20 cm", mentions: [] };
  await expect(desk.ask(body, "op-1")).rejects.toThrow("Failed to fetch");
  expect([desk.state.sessionId, text(desk)]).toEqual([null, "widen the bench by 20 cm"]);
  special = (_, path) => (path.endsWith("/ask") ? { json: { answer: {}, waiting: { proposal: proposal("p1"), check: { revision: 3, message: null, rows } } } } : undefined);
  const answer = await desk.ask(body, "op-1");
  const [first, second] = calls.filter((c) => c.path === "").map((c) => c.body);
  expect(second).toEqual(first);
  expect(first).toMatchObject({ projectId: "p", sceneId: "scene", title: "Widen the bench by 20 cm" });
  expect([answer.saved, answer.revision, desk.state.sessionId, desk.state.title]).toEqual(["p1", 3, "made", "Widen the bench by 20 cm"]);
  // From here on the text is in the session too.
  await pass(2_000);
  expect(server.draft.text).toBe("widen the bench by 20 cm");
});

it("shows both texts when the draft was changed elsewhere, saves nothing meanwhile, and does what the person chooses", async () => {
  for (const choice of ["here", "there"] as const) {
    const desk = open();
    server.draft = { version: 0, text: "", refs: [] };
    calls = [];
    await desk.sync();
    type(desk, "raise the bench");
    elsewhere("turn the bench");
    await pass(2_000);
    expect([desk.state.conflict?.text, text(desk), server.draft.text]).toEqual(["turn the bench", "raise the bench", "turn the bench"]);
    type(desk, "raise the bench by");
    await pass(30_000);
    expect(puts()).toHaveLength(1);
    desk.choose(choice);
    await pass(2_000);
    const kept = choice === "here" ? "raise the bench by" : "turn the bench";
    expect([desk.state.conflict, text(desk), server.draft.text]).toEqual([null, kept, kept]);
  }
});

it("takes a text from another device when nothing was typed here since, and keeps words that only this page has", async () => {
  const desk = open();
  type(desk, "typed before it was read");
  await desk.sync();
  expect([text(desk), desk.state.conflict]).toEqual(["typed before it was read", null]);
  await desk.save();
  elsewhere("from the phone");
  await desk.sync();
  expect(text(desk)).toBe("from the phone");
  type(desk, "from the phone, and more");
  // Emptied there, as after an Apply: there is only one text to keep.
  elsewhere("");
  await desk.sync();
  expect([text(desk), desk.state.conflict]).toEqual(["from the phone, and more", null]);
});

it("knows its own save again after a lost answer, and tries a refused one later with the text kept", async () => {
  const desk = open();
  await desk.sync();
  type(desk, "one");
  special = (method, path, body) => { if (method !== "PUT") return undefined; real(method, path, body); return { lost: true }; };
  await desk.save();
  expect(desk.state.unsaved).toMatch(/could not be reached/);
  special = () => undefined;
  type(desk, "one two");
  await pass(12_000);
  expect([desk.state.conflict, desk.state.unsaved, server.draft.text]).toEqual([null, null, "one two"]);
  for (const status of [429, 503]) {
    special = (method) => (method === "PUT" ? { status, json: { error: "Too many requests" } } : undefined);
    type(desk, `text ${status}`);
    await desk.save();
    expect([desk.state.unsaved, text(desk), desk.unsaved()]).toEqual(["Too many requests", `text ${status}`, true]);
    const sent = puts().length;
    await pass(9_000);
    expect(puts()).toHaveLength(sent);
    special = () => undefined;
    await pass(2_000);
    expect(server.draft.text).toBe(`text ${status}`);
  }
});

it("asks again under the same id while another request still reads the question", async () => {
  const desk = open();
  await desk.sync();
  let times = 0;
  special = (_, path) => (path.endsWith("/ask") ? (++times < 3 ? { status: 202, json: { answer: null, waiting: null } } : { json: { answer: { text: "I can't read that yet.\n\"make Bench 20 cm wider\"", event: null, refs: [] }, waiting: null } }) : undefined);
  const answer = desk.ask({ instruction: "warmer", mentions: [] }, "op-1");
  await pass(4_000);
  expect(await answer).toMatchObject({ rows: [], message: "I can't read that yet.", examples: ["make Bench 20 cm wider"], request: { instruction: "warmer" } });
  expect(new Set(calls.filter((c) => c.path.endsWith("/ask")).map((c) => c.body.operationId))).toEqual(new Set(["op-1"]));
});

it("opens with the proposal that waits, checked on the scene as it is now", async () => {
  Object.assign(server, { proposal: proposal("p1"), session: { ...server.session, lastActiveAt: later }, messages: [{ role: "user", text: "widen the bench", refs: [] }, { role: "assistant", text: "Bench", refs: [], event: { kind: "proposal", proposalId: "p1", outcome: null } }] });
  const desk = open();
  await desk.sync();
  expect(desk.memory.current?.proposal).toMatchObject({ saved: "p1", revision: 5, request: { instruction: "widen the bench" } });
  expect(desk.memory.current?.checked).toEqual(new Set([0]));
  // Decided in another window.
  Object.assign(server, { proposal: null, session: { ...server.session, lastActiveAt: "2026-12-27T12:00:00.000Z" } });
  type(desk, "next");
  await desk.sync();
  expect([desk.memory.current?.proposal, text(desk)]).toEqual([null, "next"]);
  expect(desk.state.outcome?.text).toContain("decided in another window");
});

it("opens with the question that waits for a pick, over a proposal that waits too", async () => {
  Object.assign(server, { proposal: proposal("p1"), session: { ...server.session, lastActiveAt: later },
    messages: [{ role: "user", text: "turn the bench", refs: [{ kind: "object", id: "b2", sceneId: "scene" }] }, { role: "assistant", text: "Which one?", refs: ["bench", "gone"].map((id) => ({ kind: "object", id, sceneId: "scene" })), event: { kind: "question" } }] });
  const desk = open();
  await desk.sync();
  expect(desk.memory.current).toMatchObject({ proposal: { rows: [{ kind: "choice", question: "Which one?", candidates: [{ id: "bench", name: "Bench" }] }], request: { instruction: "turn the bench", mentions: ["b2"] }, behind: { saved: "p1" } }, asked: { mentions: ["b2"] } });
});

it("offers a question that has no answer yet again, under its own id", async () => {
  Object.assign(server, { session: { ...server.session, lastActiveAt: later }, messages: [{ role: "user", text: "turn the bench", refs: [], operationId: "op-9" }] });
  const desk = open();
  await desk.sync();
  expect(desk.memory.current).toMatchObject({ error: "Your last question has no answer yet.", failed: { instruction: "turn the bench" }, sentAs: { operationId: "op-9" } });
});

it("opens the scene without a session that is unknown, archived or about another scene, and keeps the text", async () => {
  for (const [problem, change] of [["missing", { status: 404, json: { error: "Not found" } }], ["archived", { json: { session: { ...server.session, state: "archived" }, proposal: null } }], ["elsewhere", { json: { session: { ...server.session, sceneId: "other" }, proposal: null } }]] as const) {
    special = (method, path) => (path === "/s1" ? change : undefined);
    const desk = open();
    type(desk, "raise the bench");
    await desk.sync();
    expect([desk.state.sessionId, desk.state.problem, text(desk)], problem).toEqual([null, problem, "raise the bench"]);
    // Said once. It can come back.
    desk.dismiss();
    await desk.sync();
    expect(desk.state.problem).toBeNull();
    special = () => undefined;
    await desk.sync();
    expect([desk.state.sessionId, desk.state.title]).toEqual(["s1", "The reveal"]);
  }
});

it("does not take a session for gone when it could not be read", async () => {
  special = () => ({ lost: true });
  const desk = open();
  await desk.sync();
  expect([desk.state.sessionId, desk.state.problem]).toEqual(["s1", "unread"]);
  special = () => undefined;
  await desk.sync();
  expect([desk.state.problem, desk.state.title]).toEqual([null, "The reveal"]);
});

it("keeps a proposal that could not be rejected, and lets one go that was applied already", async () => {
  Object.assign(server, { proposal: proposal("p1"), session: { ...server.session, lastActiveAt: later } });
  const desk = open();
  await desk.sync();
  special = (_, path) => (path.endsWith("/reject") ? { lost: true } : undefined);
  expect(await desk.reject("p1", "Rejected.")).toBe(false);
  expect(desk.memory.current).toMatchObject({ proposal: { saved: "p1" }, error: expect.stringContaining("It still waits.") });
  special = (_, path) => (path.endsWith("/reject") ? { status: 409, json: { error: "This change was already applied." } } : undefined);
  server.proposal = null;
  expect(await desk.reject("p1", "Rejected.")).toBe(true);
  expect([desk.memory.current?.proposal, desk.state.outcome?.text]).toEqual([null, "This change was already applied."]);
});

it("keeps two sessions, two scenes and two accounts apart, and one session as one", () => {
  const client = new QueryClient();
  const one = open("s1", client);
  expect(open("s1", client)).toBe(one);
  const others = [open("s2", client), open(null, client), open("s1", client, "u2"), sessionDesk(client, "u1", scene("other"), "s1")];
  type(one, "private");
  for (const other of others) expect([other === one, text(other)]).toEqual([false, undefined]);
});

it("still finds the question to answer when the first reading stopped half way, and says when another change waits now", async () => {
  Object.assign(server, { session: { ...server.session, lastActiveAt: later }, messages: [{ role: "user", text: "turn it", refs: [] }, { role: "assistant", text: "Whose left?", refs: [], event: { kind: "question" } }] });
  special = (_, path) => (path.includes("/messages") ? { status: 503 } : undefined);
  const desk = open();
  await desk.sync();
  expect([desk.state.problem, desk.memory.current?.proposal ?? null]).toEqual(["unread", null]);
  special = () => undefined;
  await desk.sync();
  expect([desk.state.problem, desk.memory.current?.proposal?.message]).toEqual([null, "Whose left?"]);
  for (const id of ["p1", "p2"]) {
    Object.assign(server, { proposal: proposal(id), session: { ...server.session, lastActiveAt: `2026-12-27T1${id === "p1" ? 2 : 3}:00:00.000Z` } });
    await desk.sync();
    expect(desk.memory.current?.proposal?.behind?.saved).toBe(id);
  }
  expect(desk.state.outcome).toMatchObject({ elsewhere: true, text: expect.stringContaining("waits here now") });
});

it("does not bring back words that were cleared or changed while a save of them had no answer", async () => {
  const lose = () => { special = (method, path, body) => { if (method !== "PUT") return undefined; special = () => undefined; real(method, path, body); return { lost: true }; }; };
  // Cleared, as after an Apply, and edited back to the text that was saved before.
  for (const [before, saved, now] of [["", "widen the bench", ""], ["raise it", "raise it by 2 m", "raise it"]]) {
    server.draft = { version: 0, text: before, refs: [] };
    const desk = open();
    await desk.sync();
    type(desk, saved);
    lose();
    await desk.save();
    expect(server.draft.text).toBe(saved);
    type(desk, now);
    await pass(15_000);
    expect([text(desk), desk.state.conflict, server.draft.text]).toEqual([now, null, now]);
  }
});

it("does not bring back words that were cleared while their save was still on its way", async () => {
  const desk = open();
  await desk.sync();
  type(desk, "widen the bench");
  let release = () => {};
  special = (method, path, body) => {
    if (method !== "PUT") return undefined;
    special = () => undefined;
    const reply = real(method, path, body);
    return new Promise((resolve) => { release = () => resolve(reply); });
  };
  const saving = desk.save();
  await pass(0);
  type(desk, "");
  await desk.sync();
  expect(text(desk)).toBe("");
  release();
  await saving;
  await pass(4_000);
  expect([text(desk), server.draft.text]).toEqual(["", ""]);
});

it("shows both texts when another one came while a save of this page had no answer", async () => {
  server.draft = { version: 0, text: "raise it", refs: [] };
  const desk = open();
  await desk.sync();
  type(desk, "raise it by 2 m");
  special = (method) => (method === "PUT" ? { lost: true } : undefined);
  await desk.save();
  special = () => undefined;
  type(desk, "raise it");
  elsewhere("turn it");
  await desk.sync();
  expect([text(desk), desk.state.conflict?.text]).toEqual(["raise it", "turn it"]);
});

it("does not call a change that was asked for here one of another window", async () => {
  Object.assign(server, { proposal: proposal("p1"), session: { ...server.session, lastActiveAt: later } });
  const desk = open(), body = { instruction: "raise the bench", mentions: [] };
  await desk.sync();
  const waits = (id: string, hour: number) => Object.assign(server, { proposal: proposal(id, body.instruction), session: { ...server.session, lastActiveAt: `2026-12-27T${hour}:00:00.000Z` } });
  // The answer came after Stop, so only the session shows it.
  special = (_, path) => (path.endsWith("/ask") ? { json: { answer: {}, waiting: { proposal: waits("p2", 12).proposal, check: { revision: 3, message: null, rows } } } } : undefined);
  await desk.ask(body, "op-1");
  await desk.sync();
  expect([desk.memory.current?.proposal?.saved, desk.state.outcome?.text]).toEqual(["p2", "The answer to your last question came: the change waits here now."]);
  // Its answer was lost.
  special = (_, path) => { if (!path.endsWith("/ask")) return undefined; waits("p3", 13); return { lost: true }; };
  await expect(desk.ask(body, "op-2")).rejects.toThrow();
  desk.tell(null);
  await desk.sync();
  expect([desk.memory.current?.proposal?.saved, desk.state.outcome?.text]).toEqual(["p3", "The answer to your last question came: the change waits here now."]);
});

/** A proposal about Bench that waits, shown on revision 3 and then checked on a scene at 5. */
const checkedAt5 = (change: { answer?: string; message?: string }) => ({ proposal: { ...proposal("p1"), calls: [{ tool: "resize", input: { id: "bench" } }] },
  check: { answer: "same", revision: 5, message: null, rows, ...change } });
const wide = { type: "resize" as const, id: "bench", size: { width: 3, height: 1, depth: 1 } };
async function moved(change: Parameters<typeof checkedAt5>[0]) {
  server.proposal = proposal("p1");
  server.session.lastActiveAt = later;
  special = (_, path) => (path.endsWith("/recheck") ? { json: { proposal: proposal("p1"), check: { answer: "same", revision: 3, message: null, rows } } } : undefined);
  const desk = open();
  await desk.sync();
  type(desk, "");
  special = (_, path) => (path.endsWith("/recheck") ? { json: checkedAt5(change) } : undefined);
  desk.scene = { ...scene(), revision: 5 };
  return desk;
}
const outcomes = () => calls.filter((c) => c.path.endsWith("/reject")).map((c) => c.body);

it("checks what waits on the scene as it is now, and remembers the scene that it was made for", async () => {
  const desk = await moved({ answer: "new" }), before = desk.memory.current?.proposal;
  expect(before).toMatchObject({ saved: "p1", revision: 3, since: 3, verdict: "same" });
  await Promise.all([desk.recheck(), desk.recheck()]);
  // An edit that was not made here sets nothing aside.
  expect(outcomes()).toEqual([]);
  expect(calls.filter((c) => c.path.endsWith("/recheck"))).toHaveLength(2);
  expect(desk.memory.current?.proposal).toMatchObject({ saved: "p1", revision: 5, since: 3, verdict: "new", then: before!.then, objects: before!.objects });
});

it("sets what waits aside after an edit by hand of the same object, once that is saved, and gives the words back", async () => {
  const desk = await moved({ answer: "new" });
  desk.edited([wide, { type: "set locked", id: "bench", locked: true }], 4);
  await desk.recheck();
  expect(outcomes()).toEqual([{ proposalId: "p1", outcome: "set-aside" }]);
  expect([desk.memory.current?.proposal, text(desk)]).toEqual([null, "widen the bench"]);
  expect(desk.state.outcome?.text).toBe("Bench was changed by hand. The proposal was made for how it was before, so it was set aside. Your words are in the field, to ask again.");

  // Another object, a lock, or an edit from before the proposal, whatever was saved since: it still waits.
  for (const [op, revision] of [[{ ...wide, id: "b2" }, 5], [{ type: "set locked", id: "bench", locked: true }, 5], [wide, 3]] as const) {
    calls = [];
    const other = sessionDesk(new QueryClient(), "u1", scene(), "s1");
    server.proposal = proposal("p1");
    special = () => undefined;
    await other.sync();
    special = (_, path) => (path.endsWith("/recheck") ? { json: checkedAt5({}) } : undefined);
    other.edited([op], revision);
    await other.recheck();
    expect([outcomes(), other.memory.current?.proposal?.saved]).toEqual([[], "p1"]);
  }
});

it("keeps what waits when it could not be set aside or checked, and says so", async () => {
  const desk = await moved({ answer: "new" }), check = special;
  desk.edited([wide], 5);
  type(desk, "something else");
  special = (method, path, body) => (path.endsWith("/reject") ? { status: 500, json: { error: "x" } } : check(method, path, body));
  await desk.recheck();
  expect([desk.memory.current?.proposal?.verdict, desk.state.outcome, text(desk)]).toEqual(["new", null, "something else"]);
  special = (_, path) => (path.endsWith("/recheck") ? { status: 409, json: { error: "The scene of this session is in Recently deleted. Restore it first." } } : undefined);
  await desk.recheck();
  expect([desk.memory.current?.proposal?.saved, desk.state.unchecked]).toEqual(["p1", "The scene of this session is in Recently deleted. Restore it first."]);
  // Another account in this browser: nothing of the first one stays to be applied.
  special = () => ({ status: 404, json: { error: "Not found" } });
  await desk.recheck();
  expect([desk.memory.current?.proposal, desk.state.problem, desk.state.unchecked]).toEqual([null, "missing", null]);
});

it("says that it was set aside when only the answer to that was lost", async () => {
  const desk = await moved({ answer: "new" }), check = special;
  desk.edited([wide], 5);
  special = (method, path, body) => {
    if (!path.endsWith("/reject")) return check(method, path, body);
    server.proposal = null;
    server.session.lastActiveAt = "2026-12-27T12:00:00.000Z";
    return { lost: true };
  };
  await desk.recheck();
  expect(desk.memory.current?.proposal?.saved).toBe("p1");
  special = (_, path) => (path.endsWith("/recheck") ? { status: 409, json: { error: "This proposal no longer waits for a decision." } } : undefined);
  await desk.recheck();
  expect([desk.memory.current?.proposal, text(desk)]).toEqual([null, "widen the bench"]);
  expect(desk.state.outcome?.text).toContain("Bench was changed by hand.");
});

/** The next request of this kind waits here until it is let go. */
function held(ending: string, reply?: Reply) {
  let go!: () => void;
  const before = special, gate = new Promise<void>((resolve) => { go = resolve; });
  special = async (method, path, body) => {
    if (!path.endsWith(ending)) return before(method, path, body);
    await gate;
    return reply ?? before(method, path, body);
  };
  return go;
}
const question = { instruction: "raise the platform", mentions: [] };

it("keeps what is typed or asked while a proposal is being set aside", async () => {
  const cases = {
    typed: (desk: SessionDesk) => type(desk, "raise the platform by half"),
    replaced: async (desk: SessionDesk) => {
      const asked = await desk.ask(question, "op-1");
      desk.memory.current = { ...desk.memory.current!, proposal: asked };
    },
    answered: (desk: SessionDesk) => {
      desk.memory.current = { ...desk.memory.current!, proposal: { ...desk.memory.current!.proposal!, saved: undefined, message: "Which one?", rows: [], behind: desk.memory.current!.proposal! } };
    },
    failed: async (desk: SessionDesk) => {
      const check = special;
      special = (method, path, body) => (path.endsWith("/ask") ? { status: 503, json: { error: "x" } } : check(method, path, body));
      await desk.ask(question, "op-1").catch(() => {});
      desk.memory.current = { ...desk.memory.current!, error: "No answer.", failed: question, asked: question };
    },
  };
  const after = async (meanwhile: (desk: SessionDesk) => unknown) => {
    const desk = await moved({ answer: "new" }), check = special;
    special = (method, path, body) => (path.endsWith("/ask") ? { json: { answer: {}, waiting: { ...checkedAt5({}), proposal: proposal("p2", "raise the platform") } } } : check(method, path, body));
    desk.edited([wide], 5);
    const go = held("/reject"), checking = desk.recheck();
    await pass(0);
    expect(outcomes().at(-1)).toEqual({ proposalId: "p1", outcome: "set-aside" });
    await meanwhile(desk);
    go();
    await checking;
    return desk;
  };
  const typed = await after(cases.typed);
  expect([text(typed), typed.memory.current?.proposal]).toEqual(["raise the platform by half", null]);
  expect(typed.state.outcome?.text).toMatch(/set aside\. Your words are in the conversation\.$/);
  // Its answer came first, and waits now.
  const replaced = await after(cases.replaced);
  expect([replaced.memory.current?.proposal?.saved, replaced.state.outcome]).toEqual(["p2", null]);
  const answered = await after(cases.answered);
  expect(answered.memory.current?.proposal).toMatchObject({ message: "Which one?", behind: undefined });
  const failed = await after(cases.failed);
  expect(failed.memory.current).toMatchObject({ proposal: null, error: "No answer.", failed: question, asked: question });
});

it("uses a check that was under way while a question failed, and says when that check had no answer", async () => {
  for (const reply of [undefined, { lost: true }]) {
    const desk = await moved({ answer: "new" }), check = special;
    special = (method, path, body) => (path.endsWith("/ask") ? { status: 503, json: { error: "x" } } : check(method, path, body));
    const go = held("/recheck", reply), checking = desk.recheck();
    await expect(desk.ask(question, "op-1")).rejects.toThrow();
    go();
    await Promise.all([checking, desk.recheck()]);
    if (reply) expect([desk.memory.current?.proposal?.revision, !!desk.state.unchecked]).toEqual([3, true]);
    else expect([desk.memory.current?.proposal?.revision, desk.memory.current?.proposal?.verdict, desk.state.unchecked]).toEqual([5, "new", null]);
  }
});

it("leaves the proposal alone while an Apply of it is on its way", async () => {
  const desk = await moved({ answer: "new" }), shown = desk.memory.current?.proposal, go = held("/recheck"), checking = desk.recheck();
  desk.memory.current = { ...desk.memory.current!, applying: true };
  go();
  await checking;
  expect(desk.memory.current?.proposal).toBe(shown);
});
