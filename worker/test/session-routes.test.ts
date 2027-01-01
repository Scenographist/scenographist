/** The session routes (#1368, #1388, #1389). The rules of the storage itself are in session-contract.ts. */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { REPLY_LIMIT_MS, sessionMessage, sessionProposal, sessionSchema, type Session, type SessionMessage, type Turn } from "../../shared/sessions";
import type { MessageList, OpenSession, SessionList } from "../../shared/session-api";
import type { Scene, SceneOp } from "../../shared/scene";
import { WorkSession } from "../durable/WorkSession";
import type { AppliedCommand, OperationRow } from "../services/sceneCommands";
import type { CheckedProposal, SessionAnswer } from "../services/sessionRequests";
import { WorkSessions } from "../services/sessions";
import { expireDeleted, json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";

const MARK = "synthetic-private-words";
const opening = primitive("wall", "opening", { name: "Opening", position: { x: 0, y: 1.5, z: 5 }, size: { width: 2, depth: 0.3, height: 3 } });
const bench = (n: number) => primitive("platform", `bench-${n}`, { name: `Bench ${n}`, position: { x: -4 + 4 * n, y: 0.5, z: -3 }, size: { width: 1, depth: 1, height: 1 } });
let user: TestUser, other: TestUser, scene: Scene, id: string;
const logged: unknown[][] = [];

/** Calls a route and requires a private answer, whatever it says. */
async function call<T = unknown>(method: string, path: string, body?: unknown, as = user): Promise<{ status: number; body: T }> {
  const res = await requestAs(as, `/api/sessions${path}`, body === undefined ? { method } : json(method, body));
  expect(res.headers.get("Cache-Control"), `${method} ${path}`).toBe("private, no-store");
  return { status: res.status, body: (await res.json()) as T };
}
async function made<T>(method: string, path: string, body?: unknown, status = 200): Promise<T> {
  const res = await call<T>(method, path, body);
  expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBe(status);
  return res.body;
}
const start = async (title = "The reveal", sceneId: string | null = scene.id) =>
  (await made<{ session: Session }>("POST", "", { operationId: crypto.randomUUID(), projectId: scene.projectId, sceneId, title }, 201)).session.id;
const question = (text: string, more: object = {}) => ({ operationId: crypto.randomUUID(), text, ...more });
const ask = (text: string, more: object = {}, session = id) => made<SessionAnswer>("POST", `/${session}/ask`, question(text, more));
const apply = (proposalId: string, revision: number, session = id) =>
  call<{ session: Session; applied: AppliedCommand; error?: string; details?: { revision: number } }>("POST", `/${session}/proposal/apply`, { proposalId, revision });
const conversation = async (session = id) => (await made<MessageList>("GET", `/${session}/messages`)).items;
const events = async () => (await conversation()).map((m) => m.event);
const change = async (...ops: SceneOp[]) => expect((await edit(user, scene.id, ops)).status).toBe(200);
const width = async () => (await getScene(user, scene.id)).objects.find((o) => o.id === "opening")!.size.width;
/** Without the first take, which a new scene has by itself. */
const count = async (table: "takes" | "scene_commands") =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}${table === "takes" ? " WHERE number > 1" : ""}`).first<{ n: number }>())!.n;
const widen = "widen the opening by 20 cm";

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("session-owner@example.test");
  other = await registerUser("session-other@example.test");
  scene = await createScene(user);
  await change(...[opening, bench(1), bench(2)].map((object) => ({ type: "add" as const, object })));
  scene = await getScene(user, scene.id);
  id = await start();
  vi.spyOn(env.AI, "run").mockRejectedValue(new Error("no model may be called"));
  logged.length = 0;
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => { logged.push(args); });
});
afterEach(() => {
  expect(env.AI.run).not.toHaveBeenCalled();
  expect(JSON.stringify(logged)).not.toContain(MARK);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the list, names and state", () => {
  it("creates one session for one request, also after it was renamed, and refuses the id for something else", async () => {
    const input = { operationId: crypto.randomUUID(), projectId: scene.projectId, sceneId: scene.id, title: " Check the stage " };
    const { session } = await made<{ session: Session }>("POST", "", input, 201);
    expect(sessionSchema.parse(session)).toMatchObject({ title: "Check the stage", sceneId: scene.id, state: "active", waiting: false, model: null });
    await made("PATCH", `/${session.id}`, { title: "Renamed" });
    expect((await made<{ session: Session }>("POST", "", input, 201)).session).toMatchObject({ id: session.id, title: "Renamed" });
    expect((await call("POST", "", { ...input, title: "Other" })).status).toBe(409);
    expect((await made<SessionList>("GET", "")).items).toHaveLength(2);
  });

  it("lists by state, project, scene and name, in pages", async () => {
    const second = await createScene(user), elsewhere = (await made<{ session: Session }>("POST", "", { operationId: crypto.randomUUID(), projectId: second.projectId, sceneId: second.id, title: "Elsewhere" }, 201)).session.id;
    const none = await start("No scene", null);
    const ids = async (query: string) => (await made<SessionList>("GET", query)).items.map((s) => s.id);
    expect(await ids("")).toEqual([none, elsewhere, id]);
    expect(await ids(`?projectId=${scene.projectId}`)).toEqual([none, id]);
    expect(await ids(`?sceneId=${scene.id}`)).toEqual([id]);
    expect(await ids("?q=REVEAL")).toEqual([id]);
    const first = await made<SessionList>("GET", "?limit=2"), rest = await made<SessionList>("GET", `?limit=2&cursor=${encodeURIComponent(first.next!)}`);
    expect([first.items.map((s) => s.id), rest]).toEqual([[none, elsewhere], { items: [expect.objectContaining({ id })], counts: { active: 3, archived: 0 }, next: null }]);
    await made("PATCH", `/${id}`, { state: "archived" });
    expect([await ids("?q=reveal"), await ids("?state=archived")]).toEqual([[], [id]]);
    const school = await start("École des arts");
    expect(await made<SessionList>("GET", `?q=${encodeURIComponent("éCOLE")}`)).toMatchObject({ items: [{ id: school }], counts: { active: 1, archived: 0 } });
    // Only names are searched, not what was said.
    await ask(MARK, {}, elsewhere);
    expect(await ids(`?q=${MARK}`)).toEqual([]);
    for (const query of ["?cursor=x", `?cursor=${btoa('["now","x"]')}`, "?limit=0", "?limit=101", "?state=deleted"]) expect((await call("GET", query)).status, query).toBe(400);
  });

  it("counts every page in each state, and names the project and the scene, also a deleted one", async () => {
    const second = await start("Second"), old = await start("Old");
    await made("PATCH", `/${old}`, { state: "archived" });
    const page = await made<SessionList>("GET", "?limit=1");
    expect([page.items.map((s) => s.id), page.counts]).toEqual([[second], { active: 2, archived: 1 }]);
    expect((await made<SessionList>("GET", "?q=reveal&state=archived"))).toMatchObject({ items: [], counts: { active: 1, archived: 0 } });
    expect((await made<SessionList>("GET", `?sceneId=${scene.id}&limit=1`)).counts).toEqual({ active: 2, archived: 1 });
    const { title: projectTitle } = (await (await requestAs(user, `/api/projects/${scene.projectId}`)).json()) as { title: string };
    const named = async () => (await made<SessionList>("GET", "?q=reveal")).items[0];
    expect(await named()).toMatchObject({ projectTitle, sceneTitle: scene.title, sceneDeleted: false });
    await requestAs(user, `/api/scenes/${scene.id}`, { method: "DELETE" });
    expect(await named()).toMatchObject({ sceneId: scene.id, sceneTitle: scene.title, sceneDeleted: true });
    await env.DB.prepare("DELETE FROM scenes WHERE id = ?").bind(scene.id).run();
    expect(await named()).toMatchObject({ sceneId: null, sceneTitle: null, sceneDeleted: false });
    // The other person sees none of it, and a deleted project closes its sessions.
    expect((await call<SessionList>("GET", "", undefined, other)).body).toEqual({ items: [], counts: { active: 0, archived: 0 }, next: null });
    await requestAs(user, `/api/projects/${scene.projectId}`, { method: "DELETE" });
    expect(await made<SessionList>("GET", "")).toEqual({ items: [], counts: { active: 0, archived: 0 }, next: null });
  });

  it("lists the project chats from before sessions only when asked, and opens none of them here", async () => {
    const chat = (await (await requestAs(user, `/api/projects/${scene.projectId}/chats`, json("POST", { title: "Older reveal chat" }))).json()) as { id: string };
    expect((await made<SessionList>("GET", ""))).toMatchObject({ items: [{ id }], counts: { active: 1 } });
    const first = await made<SessionList>("GET", "?chats=1&q=reveal&limit=1");
    expect(first).toMatchObject({ items: [{ id: chat.id, origin: "chat", sceneId: null, sceneTitle: null, waiting: false }], counts: { active: 2, archived: 0 } });
    expect((await made<SessionList>("GET", `?chats=1&q=reveal&limit=1&cursor=${encodeURIComponent(first.next!)}`)).items.map((s) => s.id)).toEqual([id]);
    expect((await call<SessionList>("GET", "?chats=1", undefined, other)).body.items).toEqual([]);
    expect((await call("GET", "?chats=yes")).status).toBe(400);
    expect((await call("PATCH", `/${chat.id}`, { state: "archived" })).status).toBe(404);
  });

  it("makes an archived session read-only until it is brought back", async () => {
    const { waiting } = await ask(widen);
    const proposalId = waiting!.proposal.id;
    await made("PATCH", `/${id}`, { state: "archived" });
    const before = await conversation();
    for (const [method, path, body] of [
      ["PATCH", "", { title: "x" }], ["PUT", "/draft", { version: 0, text: "x", refs: [] }], ["POST", "/ask", question("x")],
      ["POST", "/proposal/apply", { proposalId, revision: scene.revision }], ["POST", "/proposal/reject", { proposalId }],
    ] as const) expect((await call("" + method, `/${id}${path}`, body)), path).toMatchObject({ status: 409, body: { details: { problem: "archived" } } });
    expect([await conversation(), await width()]).toEqual([before, 2]);
    expect((await made<{ session: Session }>("PATCH", `/${id}`, { state: "active" })).session.state).toBe("active");
    expect((await made<OpenSession>("GET", `/${id}`)).proposal).toMatchObject({ id: proposalId });
    expect((await call("PATCH", `/${id}`, { title: "x", state: "archived" })).status).toBe(400);
    expect((await call("PATCH", `/${id}`, {})).status).toBe(400);
  });

  it("keeps a draft for another device, and refuses a stale one", async () => {
    expect(await made("GET", `/${id}/draft`)).toEqual({ draft: { version: 0, text: "", refs: [] } });
    const refs = [{ kind: "object", id: "bench-1", sceneId: scene.id }];
    await made("PUT", `/${id}/draft`, { version: 0, text: "from the desk", refs });
    expect((await call("PUT", `/${id}/draft`, { version: 0, text: "from the phone", refs: [] }))).toMatchObject({ status: 409, body: { details: { problem: "conflict" } } });
    expect(await made("GET", `/${id}/draft`)).toEqual({ draft: { version: 1, text: "from the desk", refs } });
  });

  it("reads messages newest page first, each in reading order", async () => {
    for (let i = 1; i <= 2; i++) await ask(`note ${i}`);
    const page = await made<MessageList>("GET", `/${id}/messages?limit=3`);
    expect([page.items.map((m) => m.seq), page.next, page.total]).toEqual([[2, 3, 4], "2", 4]);
    expect(await made<MessageList>("GET", `/${id}/messages?limit=3&cursor=${page.next}`)).toMatchObject({ items: [{ seq: 1, text: "note 1" }], next: null, total: 4 });
    expect(await made("GET", `/${await start("Empty")}/messages`)).toEqual({ items: [], turns: [], next: null, total: 0 });
    for (const message of page.items) sessionMessage.parse(message);
  });
});

describe("asking", () => {
  it("saves the question and a proposal read by rules, and changes nothing in the scene", async () => {
    const answer = await ask(widen);
    expect(answer).toMatchObject({
      question: { role: "user", text: widen }, answer: { role: "assistant", text: "Opening, width 2 m to 2.2 m", event: { kind: "proposal", outcome: null } },
      waiting: { proposal: { words: widen, reader: "rules", baseRevision: scene.revision }, check: { answer: "same", revision: scene.revision, rows: [{ free: true, changes: [{ field: "width", before: 2, after: 2.2 }] }] } },
    });
    const { session, proposal } = await made<OpenSession>("GET", `/${id}`);
    expect([session.waiting, session.running, sessionProposal.parse(proposal)]).toEqual([true, [], answer.waiting!.proposal]);
    expect((await getScene(user, scene.id)).revision).toBe(scene.revision);
  });

  it("asks back with the objects to choose from, and the pick settles it", async () => {
    const benches = ["bench-1", "bench-2"];
    expect((await ask("make it 1.5 m wide", { selection: benches })).answer!.text).toBe("Which one: Bench 1, Bench 2?");
    await change(...benches.map((object) => ({ type: "rename" as const, id: object, name: "Bench" })));
    const choice = await ask("make the bench 1.5 m wide");
    expect(choice).toMatchObject({ waiting: null, answer: { event: { kind: "question" }, text: "Several objects are called Bench. Which one?", refs: benches.map((object) => ({ kind: "object", id: object, sceneId: scene.id })) } });
    const { waiting, question: asked } = await ask("make the bench 1.5 m wide", { mentions: ["bench-2"] });
    expect(waiting!.check.rows).toMatchObject([{ objectId: "bench-2" }]);
    expect(asked.refs).toEqual([{ kind: "object", id: "bench-2", sceneId: scene.id }]);
    expect((await ask("widen it by 20 cm", { selection: ["opening"] })).waiting!.check.rows).toMatchObject([{ objectId: "opening" }]);
  });

  it("says what it cannot read, what the scene refuses and what is already so, without a proposal", async () => {
    const unread = await ask(MARK);
    expect(unread).toMatchObject({ waiting: null, answer: { event: null, text: expect.stringMatching(/^I can't read that yet\..+\n"make .+ 20 cm wider"/) } });
    expect(await ask("move the opening 40 cm to the left")).toMatchObject({ waiting: null, answer: { event: { kind: "question" } } });
    expect(await ask("make the opening 2 m wide")).toMatchObject({ waiting: null, answer: { event: null, text: "Opening is already like that." } });
    await change({ type: "set locked", id: "opening", locked: true });
    expect(await ask(widen)).toMatchObject({ waiting: null, answer: { event: null, text: expect.stringMatching(/locked/i) } });
  });

  it("gives the saved answer when the same question is sent again, also at once, and refuses the id for other words", async () => {
    const asked = question(widen);
    const [one, two] = await Promise.all([1, 2].map(() => call<SessionAnswer>("POST", `/${id}/ask`, asked)));
    expect([one.status, two.status].every((status) => status === 200 || status === 202)).toBe(true);
    const again = await made<SessionAnswer>("POST", `/${id}/ask`, asked);
    for (const { body, status } of [one, two]) if (status === 200) expect(body).toEqual(again);
    expect(await conversation()).toEqual([again.question, again.answer]);
    expect((await call("POST", `/${id}/ask`, { ...asked, text: "other" })).status).toBe(409);
  });

  it("runs a question again when the first request stopped, and says so while another one still works on it", async () => {
    const asked = question(widen);
    const stop = vi.spyOn(WorkSessions.prototype, "finish").mockRejectedValue(new Error("stopped"));
    expect((await call("POST", `/${id}/ask`, asked)).status).toBe(500);
    const first = stop.mock.calls[0];
    stop.mockRestore();
    expect(await made("POST", `/${id}/ask`, asked, 202)).toMatchObject({ question: { text: widen }, answer: null, waiting: null });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + REPLY_LIMIT_MS });
    const answer = await made<SessionAnswer>("POST", `/${id}/ask`, asked);
    expect(answer.waiting).not.toBeNull();
    // Each request named its own attempt, so the first one's late result is not kept.
    expect(await new WorkSessions(env).finish(...first)).toBe(false);
    expect(await conversation()).toEqual([answer.question, answer.answer]);
  });

  it("keeps two sessions about one scene apart", async () => {
    const two = await start("Another");
    await ask(widen);
    expect([await conversation(two), (await made<OpenSession>("GET", `/${two}`)).proposal]).toEqual([[], null]);
  });
});

describe("a question as a turn", () => {
  const turn = async (operationId: string) => (await made<{ turn: Turn }>("GET", `/${id}/turns/${operationId}`)).turn;

  it("is listed with its question, and says when it was answered", async () => {
    const { question: asked } = await ask(widen);
    const { items, turns } = await made<MessageList>("GET", `/${id}/messages`);
    expect([items.length, turns]).toEqual([2, [await turn(asked.operationId!)]]);
    expect(turns[0]).toMatchObject({ state: "completed", runs: 1, error: null });
    expect((await call("GET", `/${id}/turns/${crypto.randomUUID()}`)).status).toBe(404);
  });

  it("is read by nothing when it is cancelled before it starts, and then needs a new question", async () => {
    const input = question(widen), begin = WorkSessions.prototype.begin;
    vi.spyOn(WorkSessions.prototype, "begin").mockImplementationOnce(async function (this: WorkSessions, ...args) {
      const saved = await begin.apply(this, args);
      expect((await turn(input.operationId)).state).toBe("queued");
      expect((await made<{ turn: Turn }>("POST", `/${id}/turns/${input.operationId}/cancel`, {})).turn.state).toBe("cancelled");
      return saved;
    });
    for (let i = 0; i < 2; i++) expect(await call("POST", `/${id}/ask`, input)).toMatchObject({ status: 409, body: { details: { turn: "cancelled" } } });
    expect((await conversation()).map((m) => m.role)).toEqual(["user"]);
    expect((await made<OpenSession>("GET", `/${id}`)).session).toMatchObject({ running: [], waiting: false });
    await ask(widen);
  });

  it("stays visible as failed when the request was killed, and runs again under its own id", async () => {
    const input = question(widen);
    vi.spyOn(WorkSessions.prototype, "start").mockRejectedValueOnce(new Error("killed"));
    expect((await call("POST", `/${id}/ask`, input)).status).toBe(500);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + REPLY_LIMIT_MS });
    const { items, turns } = await made<MessageList>("GET", `/${id}/messages`);
    expect([items.map((m) => m.text), turns]).toMatchObject([[widen], [{ state: "failed", error: "too-long" }]]);
    expect((await made<SessionAnswer>("POST", `/${id}/ask`, input)).answer).not.toBeNull();
    expect(await turn(input.operationId)).toMatchObject({ state: "completed", runs: 2 });
    expect(await conversation()).toHaveLength(2);
  });
});

describe("clear, fork and delete", () => {
  it("clears once, also when it is sent again, and keeps the messages and the draft", async () => {
    await ask(widen);
    await made("PUT", `/${id}/draft`, { version: 0, text: MARK, refs: [] });
    const before = await conversation();
    for (let i = 0; i < 2; i++) expect((await made<{ session: Session }>("POST", `/${id}/clear`, { generation: 0 })).session).toMatchObject({ generation: 1, clearedThrough: 2 });
    expect([await conversation(), await made("GET", `/${id}/draft`)]).toEqual([before, { draft: { version: 1, text: MARK, refs: [] } }]);
    expect(await call("POST", `/${id}/clear`, { generation: 5 })).toMatchObject({ status: 409, body: { details: { problem: "conflict" } } });
    expect((await call("POST", `/${id}/clear`, {})).status).toBe(400);
  });

  it("pins a message or a fact, says when there is no room, and shows only what still holds in the ledger", async () => {
    await ask(MARK);
    const [{ id: messageId }] = await conversation(), pin = { id: crypto.randomUUID(), messageId };
    for (let i = 0; i < 2; i++) await made("POST", `/${id}/pins`, pin, 201);
    expect(await made("GET", `/${id}/pins`)).toMatchObject({ pins: [{ text: MARK }], limits: { entries: 20 } });
    expect((await call("POST", `/${id}/pins`, { id: crypto.randomUUID(), text: " " })).status).toBe(400);
    for (let i = 0; i < 3; i++) await made("POST", `/${id}/pins`, { id: crypto.randomUUID(), text: "x".repeat(2000) }, 201);
    expect(await call("POST", `/${id}/pins`, { id: crypto.randomUUID(), text: "x".repeat(2000) })).toMatchObject({ status: 409, body: { details: { problem: "full" } } });
    expect((await requestAs(user, `/api/sessions/${id}/pins/${pin.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await made<{ pins: unknown[] }>("GET", `/${id}/pins`)).pins).toHaveLength(3);

    const store = new WorkSessions(env), at = new Date().toISOString(), quote = { kind: "quote" as const, at, digest: "a".repeat(64), credits: 4, sceneId: scene.id, revision: scene.revision };
    await store.record(user.id, id, { ...quote, id: "q-1", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    await store.record(user.id, id, { ...quote, id: "q-2", expiresAt: at });
    expect(await made("GET", `/${id}/ledger`)).toMatchObject({ live: [{ id: "q-1" }] });
    expect((await call("POST", `/${id}/ledger`, { ...quote, id: "q-3" })).status).toBe(404);
  });

  it("copies up to a message once, shows where the copy is from, and the copy outlives the first", async () => {
    await ask(widen);
    await ask(MARK);
    const input = { operationId: crypto.randomUUID(), through: 2 };
    const copy = (await made<{ session: Session }>("POST", `/${id}/fork`, input, 201)).session;
    expect((await made<{ session: Session }>("POST", `/${id}/fork`, input, 201)).session.id).toBe(copy.id);
    expect(copy).toMatchObject({ origin: "fork", waiting: false, parent: { sessionId: id, through: 2 } });
    expect((await made<OpenSession>("GET", `/${copy.id}`)).proposal).toBeNull();
    expect((await conversation(copy.id)).map((m) => m.text)).not.toContain(MARK);
    const parents = async () => Object.fromEntries((await made<SessionList>("GET", "")).items.map((s) => [s.id, s.parent]));
    expect(await parents()).toEqual({ [id]: null, [copy.id]: { id, title: "The reveal" } });
    const said = await conversation(copy.id);
    await made("DELETE", `/${id}`);
    expect([await parents(), await conversation(copy.id)]).toEqual([{ [copy.id]: { id, title: null } }, said]);
  });

  it("deletes the session and its files, says what stays, and answers the same when asked again", async () => {
    const { waiting } = await ask(widen);
    await apply(waiting!.proposal.id, scene.revision);
    const file = `users/${user.id}/sessions/${id}/a.png`, store = new WorkSessions(env), operationId = crypto.randomUUID();
    await env.BUCKET.put(file, "x");
    await store.begin(user.id, id, { operationId, kind: "job", startedAt: new Date().toISOString() }, { id: "q", role: "user", text: MARK, refs: [] });
    await store.finish(user.id, id, operationId, { outcome: "succeeded", message: { id: "f", role: "assistant", text: MARK, refs: [], files: [file] }, usage: {} });
    expect((await call("DELETE", `/${id}`, undefined, other)).status).toBe(404);
    const deleted = { sessionId: id, removed: { messages: 5, files: 1 }, kept: [{ what: "scene-changes" }, { what: "recovery-copies" }] };
    const receipts = [await made("DELETE", `/${id}`), await made("DELETE", `/${id}`)];
    expect(receipts[0]).toMatchObject({ deleted });
    expect(receipts[1]).toEqual(receipts[0]);
    expect(JSON.stringify(receipts)).not.toContain(MARK);
    expect([await env.BUCKET.head(file), await width()]).toEqual([null, 2.2]);
    expect((await call("GET", `/${id}`)).status).toBe(404);
    expect((await call("DELETE", "/session-never")).status).toBe(404);
    expect((await made<SessionList>("GET", "")).items).toEqual([]);
  });
});

describe("the waiting proposal", () => {
  const propose = async (text = widen) => (await ask(text)).waiting!.proposal;

  it("is applied once, named after the change, and undone in the conversation", async () => {
    const proposal = await propose();
    const first = await apply(proposal.id, scene.revision);
    expect(first).toMatchObject({ status: 201, body: { session: { waiting: false }, applied: { takeName: "Opening, width 2 m to 2.2 m", replayed: false, command: { sessionId: id, instruction: "Opening, width 2 m to 2.2 m", creditsCharged: 0 } } } });
    const { command, takeId } = first.body.applied;
    expect(await width()).toBe(2.2);
    // After a lost answer, with whatever revision the page then knows.
    for (const revision of [scene.revision, (await getScene(user, scene.id)).revision])
      expect(await apply(proposal.id, revision)).toMatchObject({ status: 200, body: { applied: { command: { id: command.id }, takeId, replayed: true } } });
    expect([await count("takes"), await count("scene_commands"), await width()]).toEqual([1, 1, 2.2]);
    expect((await requestAs(user, `/api/commands/${command.id}/undo`, json("POST", {}))).status).toBe(200);
    expect(await width()).toBe(2);
    expect(await events()).toEqual([null, { kind: "proposal", proposalId: proposal.id, outcome: "applied" }, { kind: "applied", proposalId: proposal.id, commandId: command.id }, { kind: "undone", commandId: command.id }]);
  });

  it("puts none of the person's words in the database, the take, the command or the scene's log", async () => {
    await change({ type: "add", object: primitive("column", "oak", { name: "Plinth", material: "zinnoberrot", position: { x: 8, y: 1.5, z: 0 } }) });
    const { waiting } = await ask("finish the opening in zinnoberrot");
    const { body } = await apply(waiting!.proposal.id, waiting!.check.revision);
    expect(body.applied).toMatchObject({ takeName: "Opening, new material" });
    await ask(MARK);
    const command = await env.DB.prepare("SELECT instruction FROM scene_commands").first(), take = await env.DB.prepare("SELECT name FROM takes WHERE number > 1").first();
    expect(JSON.stringify([command, take])).not.toMatch(/zinnoberrot|finish/i);
    for (const table of ["project_chats", "scene_commands", "takes", "scenes", "scene_operations"])
      expect(JSON.stringify((await env.DB.prepare(`SELECT * FROM ${table}`).all()).results), table).not.toMatch(new RegExp(`${MARK}|finish the opening`));
  });

  it("applies nothing to a scene that moved on, until the change was seen for the new revision", async () => {
    const proposal = await propose();
    await change({ type: "resize", id: "opening", size: { width: 3, depth: 0.3, height: 3 } });
    const now = scene.revision + 1;
    expect(await apply(proposal.id, scene.revision)).toMatchObject({ status: 409, body: { details: { revision: now } } });
    expect([await width(), await count("takes")]).toEqual([3, 0]);
    const { check } = await made<CheckedProposal>("POST", `/${id}/proposal/recheck`, { proposalId: proposal.id });
    expect(check).toMatchObject({ answer: "new", revision: now, rows: [{ changes: [{ before: 3, after: 3.2 }] }] });
    expect(await apply(proposal.id, now)).toMatchObject({ status: 201, body: { applied: { takeName: "Opening, width 3 m to 3.2 m" } } });
    expect(await width()).toBe(3.2);
  });

  it("does not apply what the scene refuses by now, and gives the reason", async () => {
    const proposal = await propose();
    await change({ type: "remove", id: "opening" });
    expect(await apply(proposal.id, scene.revision + 1)).toMatchObject({ status: 409, body: { error: expect.any(String) } });
    expect([await count("takes"), (await made<OpenSession>("GET", `/${id}`)).session.waiting]).toEqual([0, true]);
  });

  it("records an apply that stopped after the scene changed, and never applies the words twice", async () => {
    for (const next of ["apply", "recheck", "reject", "ask"] as const) {
      const before = await width(), { waiting } = await ask(widen), { proposal, check } = waiting!;
      const prepare = env.DB.prepare.bind(env.DB);
      const broken = { ...env, DB: { prepare: (query: string) => { if (query.includes("INSERT INTO scene_commands")) throw new Error("stopped"); return prepare(query); }, batch: env.DB.batch.bind(env.DB) } as D1Database };
      const res = await app.fetch(new Request(`https://example.com/api/sessions/${id}/proposal/apply`, { ...json("POST", { proposalId: proposal.id, revision: check.revision }), headers: { Cookie: user.cookie, "Content-Type": "application/json" } }), broken);
      expect(res.status).toBe(500);
      const after = await width();
      expect(after).toBeCloseTo(before + 0.2);
      expect((await made<OpenSession>("GET", `/${id}`)).session.waiting).toBe(true);
      const revision = (await getScene(user, scene.id)).revision;
      const answer = next === "ask" ? await call<SessionAnswer>("POST", `/${id}/ask`, question(widen))
        : await call("POST", `/${id}/proposal/${next}`, { proposalId: proposal.id, ...(next === "apply" ? { revision } : {}) });
      expect(answer.status, next).toBe({ apply: 201, recheck: 409, reject: 409, ask: 200 }[next]);
      expect(await width(), next).toBe(after);
      // A new question and its answer come after what was recorded.
      const messages = await conversation();
      expect((next === "ask" ? messages.slice(0, -2) : messages).slice(-2).map((m) => m.event), next).toMatchObject([{ kind: "proposal", outcome: "applied" }, { kind: "applied", proposalId: proposal.id }]);
    }
    expect([await count("scene_commands"), await count("takes")]).toEqual([4, 4]);
  });

  it("says applied, and can be undone, when a rejection arrives while the change is being applied", async () => {
    const proposal = await propose(), read = WorkSessions.prototype.proposal;
    vi.spyOn(WorkSessions.prototype, "proposal").mockImplementationOnce(async function (this: WorkSessions, ...args) {
      const saved = await read.apply(this, args);
      await made("POST", `/${id}/proposal/reject`, { proposalId: proposal.id });
      return saved;
    });
    const { status, body: { applied: { command } } } = await apply(proposal.id, scene.revision);
    expect([status, await width()]).toEqual([201, 2.2]);
    const applied = [null, { kind: "proposal", proposalId: proposal.id, outcome: "applied" }, { kind: "applied", proposalId: proposal.id, commandId: command.id }];
    expect(await events()).toEqual(applied);
    expect((await call("POST", `/${id}/proposal/reject`, { proposalId: proposal.id })).status).toBe(409);
    expect((await requestAs(user, `/api/commands/${command.id}/undo`, json("POST", {}))).status).toBe(200);
    expect([await width(), await events()]).toEqual([2, [...applied, { kind: "undone", commandId: command.id }]]);
  });

  it("notes an apply whose session answered too late, when it is sent again", async () => {
    const proposal = await propose();
    const down = vi.spyOn(WorkSession.prototype, "settleProposal").mockImplementationOnce(() => { throw new Error("unavailable"); });
    expect((await apply(proposal.id, scene.revision)).status).toBe(500);
    down.mockRestore();
    expect(await apply(proposal.id, scene.revision)).toMatchObject({ status: 200, body: { session: { waiting: false }, applied: { replayed: true } } });
    expect([await width(), await count("takes")]).toEqual([2.2, 1]);
  });

  it("applies free changes only, before anything is written", async () => {
    const proposal = sessionProposal.parse({ id: crypto.randomUUID(), sceneId: scene.id, baseRevision: scene.revision, words: MARK, mentions: [], selection: [],
      calls: [{ tool: "regenerate", input: { id: "bench-1", quality: "draft" } }], reader: "model", createdAt: new Date().toISOString() });
    await new WorkSessions(env).keepProposal(user.id, id, proposal, { id: "m", role: "assistant", text: "x", refs: [] });
    expect(await apply(proposal.id, scene.revision)).toMatchObject({ status: 409 });
    expect([await count("takes"), await count("scene_commands"), (await getScene(user, scene.id)).revision]).toEqual([0, 0, scene.revision]);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{ n: number }>())!.n).toBe(0);
  });

  it("can be rejected once, and an answer to another proposal is refused", async () => {
    const first = await propose();
    for (let i = 0; i < 2; i++) expect((await made<{ session: Session }>("POST", `/${id}/proposal/reject`, { proposalId: first.id })).session.waiting).toBe(false);
    expect((await apply(first.id, scene.revision)).status).toBe(409);
    const second = await propose(), third = await propose("make bench 1 1.5 m wide");
    for (const path of ["recheck", "reject"]) expect((await call("POST", `/${id}/proposal/${path}`, { proposalId: second.id })).status, path).toBe(409);
    expect((await apply(second.id, scene.revision)).status).toBe(409);
    expect((await made<CheckedProposal>("POST", `/${id}/proposal/recheck`, { proposalId: third.id })).check.answer).toBe("same");
    expect([await width(), await count("takes")]).toEqual([2, 0]);
  });

  it("can be set aside instead of turned down, which the conversation tells apart, and never says applied that way", async () => {
    const proposal = await propose(), aside = { proposalId: proposal.id, outcome: "set-aside" };
    for (const outcome of ["applied", "later"]) expect((await call("POST", `/${id}/proposal/reject`, { ...aside, outcome })).status, outcome).toBe(400);
    // Sent again after a lost answer, too.
    for (let i = 0; i < 2; i++) expect((await made<{ session: Session }>("POST", `/${id}/proposal/reject`, aside)).session.waiting).toBe(false);
    expect((await events()).at(-1)).toEqual({ kind: "proposal", proposalId: proposal.id, outcome: "set-aside" });
    expect((await call("POST", `/${id}/proposal/reject`, { proposalId: proposal.id })).status).toBe(409);
    expect((await apply(proposal.id, scene.revision)).status).toBe(409);
    expect((await call("POST", `/${id}/proposal/reject`, aside, other)).status).toBe(404);
    expect(await width()).toBe(2);
  });

  it("still undoes when the session is archived, and leaves its conversation alone", async () => {
    const proposal = await propose(), { command } = (await apply(proposal.id, scene.revision)).body.applied;
    await made("PATCH", `/${id}`, { state: "archived" });
    const before = await conversation();
    expect((await requestAs(user, `/api/commands/${command.id}/undo`, json("POST", {}))).status).toBe(200);
    expect([await width(), await conversation()]).toEqual([2, before]);
  });
});

it("stays readable while its scene is deleted, says so when asked, and has nothing to ask about without one", async () => {
  const { waiting } = await ask(widen), proposalId = waiting!.proposal.id, before = await conversation();
  expect((await requestAs(user, `/api/scenes/${scene.id}`, { method: "DELETE" })).status).toBe(204);
  expect([await conversation(), (await made<SessionList>("GET", "")).items]).toEqual([before, [expect.objectContaining({ id, sceneId: scene.id, waiting: true })]]);
  for (const [path, body] of [["ask", question("x")], ["proposal/recheck", { proposalId }], ["proposal/apply", { proposalId, revision: scene.revision }]] as const)
    expect(await call("POST", `/${id}/${path}`, body), path).toMatchObject({ status: 409, body: { error: "The scene of this session is in Recently deleted. Restore it first." } });
  expect(await conversation()).toEqual(before);
  await expireDeleted();
  expect((await made<OpenSession>("GET", `/${id}`)).session.sceneId).toBeNull();
  expect(await call("POST", `/${id}/ask`, question("x"))).toMatchObject({ status: 409, body: { error: expect.stringContaining("no scene") } });
  await made("POST", `/${id}/proposal/reject`, { proposalId });
});

it("answers another person 404 on every route, and lets their session reach nothing here", async () => {
  const { waiting, question: { operationId: operation } } = await ask(`${widen}`), proposalId = waiting!.proposal.id;
  await ask(MARK);
  const theirs = await createScene(other), before = [await conversation(), await made("GET", `/${id}`)];
  const { body: { session: own } } = await call<{ session: Session }>("POST", "", { operationId: crypto.randomUUID(), projectId: theirs.projectId, sceneId: theirs.id, title: "Own" }, other);
  const calls = (session: string): [string, string, unknown?][] => [
    ["POST", `/${session}/clear`, { generation: 0 }], ["POST", `/${session}/fork`, { operationId: crypto.randomUUID(), through: 1 }], ["DELETE", `/${session}`],
    ["GET", `/${session}/ledger`], ["GET", `/${session}/pins`], ["POST", `/${session}/pins`, { id: crypto.randomUUID(), text: "x" }], ["DELETE", `/${session}/pins/x`],
    ["GET", `/${session}/turns/${operation}`], ["POST", `/${session}/turns/${operation}/cancel`, {}], ["GET", `/${session}/turns/${operation}/context`], ["GET", `/${session}/context`],
    ["GET", `/${session}`], ["PATCH", `/${session}`, { title: "x" }], ["PATCH", `/${session}`, { state: "archived" }], ["GET", `/${session}/messages`], ["GET", `/${session}/draft`],
    ["PUT", `/${session}/draft`, { version: 0, text: "x", refs: [] }], ["POST", `/${session}/ask`, question(widen)], ["POST", `/${session}/proposal/recheck`, { proposalId }],
    ["POST", `/${session}/proposal/apply`, { proposalId, revision: scene.revision }], ["POST", `/${session}/proposal/reject`, { proposalId }],
  ];
  for (const session of [id, "session-never"])
    for (const [method, path, body] of calls(session)) expect(await call(method, path, body, other), `${method} ${path}`).toMatchObject({ status: 404, body: { error: "Not found" } });
  for (const [method, path, body] of calls(id)) expect((await request(`/api/sessions${path}`, body === undefined ? { method } : json(method, body))).status, path).toBe(401);
  // This person's ids inside the other one's own requests.
  expect((await call("GET", `?projectId=${scene.projectId}`, undefined, other)).status).toBe(404);
  expect((await call<SessionList>("GET", `?sceneId=${scene.id}`, undefined, other)).body.items).toEqual([]);
  for (const input of [{ projectId: scene.projectId, sceneId: null }, { projectId: theirs.projectId, sceneId: scene.id }])
    expect((await call("POST", "", { operationId: crypto.randomUUID(), title: "x", ...input }, other)).status).toBe(404);
  for (const [path, body] of [["recheck", { proposalId }], ["apply", { proposalId, revision: 1 }], ["reject", { proposalId }]] as const) {
    const res = await call("POST", `/${own.id}/proposal/${path}`, body, other);
    expect([res.status, JSON.stringify(res.body).includes(MARK)], path).toEqual([409, false]);
  }
  expect((await call<SessionList>("GET", "", undefined, other)).body.items.map((s) => s.id)).toEqual([own.id]);
  expect([await conversation(), await made("GET", `/${id}`), await width()]).toEqual([...before, 2]);
});
