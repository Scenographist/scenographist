/** The rules of shared/sessions.ts as tests. Each session storage runs them (#1368, #1369, #1388, #1389). */
import { beforeEach, describe, expect, it } from "vitest";
import { sendable, sessionMessage, sessionSchema, type NewMessage, type RunningOperation, type SessionStore } from "../../shared/sessions";

/** Two people, each with a project of the same name. Deleting a project or losing it is `forget`. */
export interface Setup {
  store: SessionStore;
  a: string; b: string; projectA: string; projectB: string; sceneA: string;
  forget(owner: string, projectId: string): Promise<void>;
  /** The project now belongs to someone else. */
  handOver(from: string, to: string, projectId: string): Promise<void>;
  /** The database as it is now; calling the result puts it back. Private storage is not part of it. */
  backup(): Promise<() => Promise<void>>;
}

let n = 0;
const say = (text: string, role: NewMessage["role"] = "user"): NewMessage => ({ id: `m-${++n}`, role, text, refs: [] });
const work = (more: Partial<RunningOperation> = {}): RunningOperation => ({ operationId: crypto.randomUUID(), kind: "reply", startedAt: "2026-01-01T00:00:00.000Z", ...more });
const refused = (promise: Promise<unknown>, problem: string) => expect(promise).rejects.toMatchObject({ problem });

export function sessionContract(name: string, setup: () => Promise<Setup>) {
  describe(`session storage: ${name}`, () => {
    let s: Setup, one: string, two: string;
    const texts = async (id: string, owner = s.a) => (await s.store.messages(owner, id, { limit: 50 })).map((m) => m.text).reverse();
    const answer = (text: string, files: string[] = []) => ({ outcome: "succeeded" as const, message: { ...say(text, "assistant"), files }, usage: { inputTokens: 10, outputTokens: 5, bytes: 3 } });
    beforeEach(async () => {
      s = await setup();
      one = (await s.store.create(s.a, { id: `s-${++n}`, projectId: s.projectA, sceneId: s.sceneA, title: "One" })).id;
      two = (await s.store.create(s.a, { id: `s-${++n}`, projectId: s.projectA, sceneId: s.sceneA, title: "Two" })).id;
    });

    it("gives another person nothing, whichever call names the session", async () => {
      await s.store.note(s.a, one, say("private marker"));
      const file = "users/a/sessions/one/x.png", op = work();
      await s.store.begin(s.a, one, op, say("question"));
      const before = [await s.store.get(s.a, one), await texts(one)];
      const calls: ((id: string) => Promise<unknown>)[] = [
        (id) => s.store.get(s.b, id), (id) => s.store.messages(s.b, id, { limit: 5 }), (id) => s.store.select(s.b, id, []), (id) => s.store.note(s.b, id, say("x")),
        (id) => s.store.begin(s.b, id, work(), say("x")), (id) => s.store.draft(s.b, id), (id) => s.store.saveDraft(s.b, id, { version: 0, text: "x", refs: [] }),
        (id) => s.store.archive(s.b, id), (id) => s.store.reopen(s.b, id), (id) => s.store.clear(s.b, id), (id) => s.store.fork(s.b, id, { id: `s-${++n}`, through: 1 }), (id) => s.store.remove(s.b, id),
      ];
      for (const call of calls) {
        await refused(call(one), "not-found");
        await refused(call("s-never"), "not-found"); // the same answer as for one that does not exist
      }
      await refused(s.store.list(s.b, s.projectA, "active"), "not-found");
      await refused(s.store.create(s.b, { id: `s-${++n}`, projectId: s.projectA, sceneId: null, title: "x" }), "not-found");
      await refused(s.store.create(s.b, { id: `s-${++n}`, projectId: s.projectB, sceneId: s.sceneA, title: "x" }), "not-found");
      await refused(s.store.create(s.b, { id: one, projectId: s.projectB, sceneId: null, title: "x" }), "conflict");
      expect(await s.store.finish(s.b, one, op.operationId, answer("x", [file]))).toBe(false);
      expect(await s.store.list(s.b, s.projectB, "active")).toEqual([]);
      expect([await s.store.get(s.a, one), await texts(one)]).toEqual(before);
    });

    it("keeps two sessions about one scene apart", async () => {
      await s.store.note(s.a, one, say("only one"));
      await s.store.select(s.a, one, [{ kind: "object", id: "bench", sceneId: s.sceneA, revision: 4 }]);
      await s.store.saveDraft(s.a, one, { version: 0, text: "unsent", refs: [] });
      await s.store.note(s.a, two, say("only two"));
      expect([await texts(one), await texts(two)]).toEqual([["only one"], ["only two"]]);
      expect((await s.store.get(s.a, two)).selected).toEqual([]);
      expect((await s.store.draft(s.a, two)).text).toBe("");
      expect((await s.store.list(s.a, s.projectA, "active")).map((x) => x.id)).toEqual([two, one]);
      for (const id of [one, two]) sessionSchema.parse(await s.store.get(s.a, id));
      for (const m of await s.store.messages(s.a, one, { limit: 5 })) sessionMessage.parse(m);
    });

    it("saves a note without starting anything or using anything", async () => {
      await s.store.note(s.a, one, say("a note"));
      expect(await s.store.get(s.a, one)).toMatchObject({ running: [], usage: { turns: 0, inputTokens: 0, outputTokens: 0, credits: 0, bytes: 0 } });
    });

    it("asks once and answers once, however often either is repeated", async () => {
      const op = work({ baseRevision: 7 }), question = say("question");
      const saved = await s.store.begin(s.a, one, op, question);
      expect(await s.store.begin(s.a, one, op, question)).toEqual(saved);
      await refused(s.store.begin(s.a, one, op, say("another question")), "conflict");
      expect((await s.store.get(s.a, one)).running).toEqual([op]);
      expect(await s.store.finish(s.a, two, op.operationId, answer("lost"))).toBe(false); // the wrong session
      expect(await s.store.finish(s.a, one, op.operationId, answer("reply"))).toBe(true);
      expect(await s.store.finish(s.a, one, op.operationId, answer("again"))).toBe(false);
      expect(await s.store.begin(s.a, one, op, question)).toEqual(saved); // a late repeat starts nothing
      expect([await texts(one), await texts(two)]).toEqual([["question", "reply"], []]);
      expect(await s.store.get(s.a, one)).toMatchObject({ running: [], usage: { turns: 1, inputTokens: 10, outputTokens: 5, bytes: 3 } });
    });

    it("keeps a failed question, and lets another be asked", async () => {
      const op = work();
      await s.store.begin(s.a, one, op, say("question"));
      expect(await s.store.finish(s.a, one, op.operationId, { outcome: "failed" })).toBe(true);
      expect(await s.store.get(s.a, one)).toMatchObject({ running: [], usage: { turns: 0 } });
      expect(await texts(one)).toEqual(["question"]);
    });

    it("reads messages in pages", async () => {
      for (let i = 1; i <= 5; i++) await s.store.note(s.a, one, say(`${i}`));
      const page = await s.store.messages(s.a, one, { limit: 2 });
      expect(page.map((m) => m.text)).toEqual(["5", "4"]);
      expect((await s.store.messages(s.a, one, { before: page[1].seq, limit: 9 })).map((m) => m.text)).toEqual(["3", "2", "1"]);
    });

    it("shows a draft on another device and refuses a stale one", async () => {
      const first = await s.store.saveDraft(s.a, one, { version: 0, text: "from the desk", refs: [] });
      expect(await s.store.draft(s.a, one)).toEqual(first);
      await refused(s.store.saveDraft(s.a, one, { version: 0, text: "from the phone", refs: [] }), "conflict");
      expect((await s.store.draft(s.a, one)).text).toBe("from the desk");
    });

    it("archive hides and keeps everything, and opens again", async () => {
      await s.store.note(s.a, one, say("kept"));
      await s.store.archive(s.a, one);
      expect((await s.store.list(s.a, s.projectA, "active")).map((x) => x.id)).toEqual([two]);
      expect((await s.store.list(s.a, s.projectA, "archived")).map((x) => x.id)).toEqual([one]);
      expect(await texts(one)).toEqual(["kept"]);
      await refused(s.store.note(s.a, one, say("x")), "archived");
      await refused(s.store.begin(s.a, one, work(), say("x")), "archived");
      await s.store.reopen(s.a, one);
      await s.store.note(s.a, one, say("again"));
      expect(await texts(one)).toEqual(["kept", "again"]);
    });

    it("clear keeps the messages readable and sends none of them again", async () => {
      await s.store.note(s.a, one, say("old"));
      const cleared = await s.store.clear(s.a, one);
      await s.store.note(s.a, one, say("new"));
      expect(cleared.generation).toBe(1);
      expect(await texts(one)).toEqual(["old", "new"]);
      expect(sendable(cleared, await s.store.messages(s.a, one, { limit: 9 })).map((m) => m.text)).toEqual(["new"]);
    });

    it("does not archive or clear while something runs", async () => {
      const op = work();
      await s.store.begin(s.a, one, op, say("question"));
      await refused(s.store.archive(s.a, one), "busy");
      await refused(s.store.clear(s.a, one), "busy");
      await s.store.finish(s.a, one, op.operationId, { outcome: "cancelled" });
      await s.store.archive(s.a, one);
    });

    it("a fork has its own copy, without running work, drafts or files, and outlives its parent", async () => {
      const done = work(), open = work();
      await s.store.note(s.a, one, say("first"));
      await s.store.begin(s.a, one, done, say("second"));
      await s.store.finish(s.a, one, done.operationId, answer("made", ["users/a/sessions/one/made.png"]));
      await s.store.begin(s.a, one, open, say("still running"));
      await s.store.saveDraft(s.a, one, { version: 0, text: "unsent", refs: [] });
      const fork = await s.store.fork(s.a, one, { id: `s-${++n}`, through: 3 });
      expect(fork).toMatchObject({ origin: "fork", parent: { sessionId: one, through: 3 }, running: [], sceneId: s.sceneA, usage: { turns: 0, credits: 0 } });
      expect((await s.store.draft(s.a, fork.id)).text).toBe("");
      await s.store.note(s.a, fork.id, say("only here"));
      expect(await texts(one)).toEqual(["first", "second", "made", "still running"]);
      expect(await s.store.finish(s.a, fork.id, open.operationId, answer("x"))).toBe(false);
      expect(await s.store.remove(s.a, one)).toEqual(["users/a/sessions/one/made.png"]);
      expect(await s.store.remove(s.a, one)).toEqual(["users/a/sessions/one/made.png"]); // after a lost answer
      await refused(s.store.remove(s.b, one), "not-found");
      expect(await texts(fork.id)).toEqual(["first", "second", "made", "only here"]);
      expect(await s.store.remove(s.a, fork.id)).toEqual([]);
    });

    it("a result that arrives after deletion is not kept, and the id is not used again", async () => {
      const op = work();
      await s.store.begin(s.a, one, op, say("question"));
      await s.store.remove(s.a, one);
      expect(await s.store.finish(s.a, one, op.operationId, answer("late", ["users/a/sessions/one/late.png"]))).toBe(false);
      await refused(s.store.get(s.a, one), "not-found");
      await refused(s.store.create(s.a, { id: one, projectId: s.projectA, sceneId: null, title: "x" }), "conflict");
      expect((await s.store.list(s.a, s.projectA, "active")).map((x) => x.id)).toEqual([two]);
    });

    it("a deleted session stays deleted when the database comes back from an older backup", async () => {
      await s.store.note(s.a, one, say("private marker"));
      const restore = await s.backup();
      await s.store.remove(s.a, one);
      await restore();
      await refused(s.store.get(s.a, one), "not-found");
      expect((await s.store.list(s.a, s.projectA, "active")).map((x) => x.id)).toEqual([two]);
    });

    it("stays private when its project gets another owner", async () => {
      await s.store.note(s.a, one, say("private marker"));
      await s.handOver(s.a, s.b, s.projectA);
      for (const owner of [s.a, s.b]) await refused(s.store.get(owner, one), "not-found");
      await refused(s.store.messages(s.b, one, { limit: 5 }), "not-found");
      expect(await s.store.list(s.b, s.projectA, "active")).toEqual([]);
    });

    it("closes with its project, and a result is not kept then either", async () => {
      const op = work();
      await s.store.begin(s.a, one, op, say("question"));
      await s.forget(s.a, s.projectA);
      for (const call of [s.store.get(s.a, one), s.store.messages(s.a, one, { limit: 5 }), s.store.list(s.a, s.projectA, "active"), s.store.note(s.a, one, say("x"))]) await refused(call, "not-found");
      expect(await s.store.finish(s.a, one, op.operationId, answer("late"))).toBe(false);
      expect(await s.store.remove(s.a, one)).toEqual([]);
    });
  });
}
