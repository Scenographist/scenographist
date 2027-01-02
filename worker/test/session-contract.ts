/** The rules of shared/sessions.ts as tests. Each session storage runs them (#1368, #1369, #1388, #1389). */
import { beforeEach, describe, expect, it } from "vitest";
import type { LedgerEntry } from "../../shared/session-ledger";
import { PIN_LIMITS, REPLY_LIMIT_MS, sendable, sessionMessage, sessionProposal, sessionSchema, type NewMessage, type RunningOperation, type SessionPage, type SessionProposal, type SessionStore } from "../../shared/sessions";

/** Two people with a project each, and a second one for the first. Deleting a project or losing it is `forget`. */
export interface Setup {
  store: SessionStore;
  a: string; b: string; projectA: string; projectA2: string; projectB: string; sceneA: string;
  /** Lets time pass. */
  later(ms: number): void;
  forget(owner: string, projectId: string): Promise<void>;
  /** Moves the scene to Recently deleted. */
  loseScene(owner: string, projectId: string, sceneId: string): Promise<void>;
  /** The project now belongs to someone else. */
  handOver(from: string, to: string, projectId: string): Promise<void>;
  /** The database as it is now; calling the result puts it back. Private storage is not part of it. */
  backup(): Promise<() => Promise<void>>;
}

let n = 0;
const say = (text: string, role: NewMessage["role"] = "user"): NewMessage => ({ id: `m-${++n}`, role, text, refs: [] });
const work = (more: Partial<RunningOperation> = {}): RunningOperation => ({ operationId: crypto.randomUUID(), kind: "reply", startedAt: "2026-01-01T00:00:00.000Z", ...more });
const propose = (words: string, more: Partial<SessionProposal> = {}): SessionProposal => sessionProposal.parse({
  id: crypto.randomUUID(), sceneId: "scene", baseRevision: 3, words, mentions: [], selection: ["bench"],
  calls: [{ tool: "move", input: { id: "bench", position: { x: 1, y: 0, z: 0 } } }], reader: "rules", createdAt: "2026-01-01T00:00:00.000Z", ...more,
});
const DIGEST = "a".repeat(64);
const quote = (id: string, expiresAt = "2100-01-01T00:00:00.000Z"): LedgerEntry => ({ kind: "quote", id, at: "2026-01-01T00:00:00.000Z", digest: DIGEST, credits: 4, sceneId: "scene", revision: 3, expiresAt });
const approval = (id: string, quoteId: string, more: { digest?: string; credits?: number } = {}): LedgerEntry => ({ kind: "approval", id, at: "2026-01-01T00:00:00.000Z", quoteId, digest: DIGEST, credits: 4, ...more });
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
      const waiting = propose("private marker");
      await s.store.keepProposal(s.a, one, waiting, say("a proposal"));
      const before = [await s.store.get(s.a, one), await texts(one)];
      const calls: ((id: string) => Promise<unknown>)[] = [
        (id) => s.store.get(s.b, id), (id) => s.store.messages(s.b, id, { limit: 5 }), (id) => s.store.rename(s.b, id, "x"), (id) => s.store.select(s.b, id, []), (id) => s.store.note(s.b, id, say("x")),
        (id) => s.store.begin(s.b, id, work(), say("x")), (id) => s.store.draft(s.b, id), (id) => s.store.saveDraft(s.b, id, { version: 0, text: "x", refs: [] }),
        (id) => s.store.archive(s.b, id), (id) => s.store.reopen(s.b, id), (id) => s.store.clear(s.b, id), (id) => s.store.fork(s.b, id, { id: `s-${++n}`, through: 1 }), (id) => s.store.remove(s.b, id),
        (id) => s.store.pins(s.b, id), (id) => s.store.pin(s.b, id, { id: "p", text: "x" }), (id) => s.store.unpin(s.b, id, "p"), (id) => s.store.ledger(s.b, id),
        (id) => s.store.record(s.b, id, quote("x")), (id) => s.store.useApproval(s.b, id, { approvalId: "x", operationId: "x", digest: DIGEST, revision: 3 }),
        (id) => s.store.start(s.b, id, op.operationId, crypto.randomUUID()), (id) => s.store.turns(s.b, id, [op.operationId]), (id) => s.store.manifest(s.b, id, op.operationId), (id) => s.store.cancel(s.b, id, op.operationId),
        (id) => s.store.proposal(s.b, id), (id) => s.store.keepProposal(s.b, id, propose("x"), say("x")), (id) => s.store.settleProposal(s.b, id, waiting.id, "applied"),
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
      expect(await s.store.list(s.b, null, "active")).toEqual([]);
      expect(await s.store.proposal(s.a, one)).toEqual(waiting);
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

    it("makes one session for one id, and refuses the id for something else", async () => {
      const input = { id: `s-${++n}`, projectId: s.projectA, sceneId: s.sceneA, title: "Asked" };
      const made = await s.store.create(s.a, input);
      await s.store.note(s.a, input.id, say("kept"));
      expect(await s.store.create(s.a, input)).toMatchObject({ id: input.id, createdAt: made.createdAt }); // after a lost answer
      expect(await texts(input.id)).toEqual(["kept"]);
      for (const other of [{ title: "Other" }, { sceneId: null }, { projectId: s.projectA2, sceneId: null }]) await refused(s.store.create(s.a, { ...input, ...other }), "conflict");
      const copy = { id: `s-${++n}`, through: 1 };
      await s.store.fork(s.a, input.id, copy);
      await s.store.fork(s.a, input.id, copy);
      expect(await texts(copy.id)).toEqual(["kept"]);
      expect(await s.store.list(s.a, s.projectA, "active")).toHaveLength(4);
    });

    it("lists the newest sessions of all projects, in pages", async () => {
      const three = (await s.store.create(s.a, { id: `s-${++n}`, projectId: s.projectA2, sceneId: null, title: "Three" })).id;
      await s.store.create(s.b, { id: `s-${++n}`, projectId: s.projectB, sceneId: null, title: "Not theirs" });
      await s.store.note(s.a, one, say("newest"));
      const page = await s.store.list(s.a, null, "active", { limit: 2 });
      expect(page.map((x) => x.id)).toEqual([one, three]);
      expect((await s.store.list(s.a, null, "active", { limit: 2, after: page[1] })).map((x) => x.id)).toEqual([two]);
      const { id, projectId, sceneId, origin, title, state, createdAt, lastActiveAt, waiting } = await s.store.get(s.a, one);
      expect(page[0]).toEqual({ id, projectId, sceneId, origin, title, state, createdAt, lastActiveAt, waiting }); // and nothing private
      await s.store.archive(s.a, three);
      await s.store.remove(s.a, two);
      expect((await s.store.list(s.a, null, "active")).map((x) => x.id)).toEqual([one]);
      expect((await s.store.list(s.a, null, "archived")).map((x) => x.id)).toEqual([three]);
      await s.forget(s.a, s.projectA);
      expect(await s.store.list(s.a, null, "active")).toEqual([]);
    });

    it("lists the sessions of one scene, or with part of a name, page by page", async () => {
      const make = async (title: string, sceneId: string | null) => (await s.store.create(s.a, { id: `s-${++n}`, projectId: s.projectA, sceneId, title })).id;
      const three = await make("The Reveal 100%", null), four = await make("the reveal again", s.sceneA);
      const found = async (page: SessionPage) => (await s.store.list(s.a, null, "active", page)).map((x) => x.id);
      expect(await found({ sceneId: s.sceneA })).toEqual([four, two, one]);
      expect(await found({ sceneId: "scene-other" })).toEqual([]);
      expect(await found({ name: "REVEAL" })).toEqual([four, three]);
      expect(await found({ name: "0%" })).toEqual([three]); // letters, not a pattern
      expect(await found({ name: "_" })).toEqual([]);
      const arts = await make("École des arts", null), deux = await make("ÉCOLE DEUX", null);
      expect([await found({ name: "école" }), await found({ name: "ÉCOLE" })]).toEqual([[deux, arts], [deux, arts]]);
      const [first] = await s.store.list(s.a, null, "active", { name: "reveal", limit: 1 });
      expect(await found({ name: "reveal", limit: 1, after: first })).toEqual([three]);
    });

    it("renames a session, and a repeated creation or fork still finds it", async () => {
      const input = { id: `s-${++n}`, projectId: s.projectA, sceneId: s.sceneA, title: "Asked" }, copy = { id: `s-${++n}`, through: 0 };
      await s.store.create(s.a, input);
      await s.store.fork(s.a, input.id, copy);
      expect(await s.store.rename(s.a, input.id, "Renamed")).toMatchObject({ id: input.id, title: "Renamed" });
      expect((await s.store.list(s.a, s.projectA, "active")).map((x) => x.title)).toEqual(["Renamed", "Asked", "Two", "One"]);
      expect(await s.store.create(s.a, input)).toMatchObject({ title: "Renamed" });
      expect(await s.store.fork(s.a, input.id, copy)).toMatchObject({ title: "Asked" });
      await refused(s.store.create(s.a, { ...input, title: "Renamed" }), "conflict"); // the name it has now is not what was asked
      await s.store.archive(s.a, input.id);
      await refused(s.store.rename(s.a, input.id, "Again"), "archived");
      expect(await s.store.get(s.a, input.id)).toMatchObject({ title: "Renamed" });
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

    it("runs a failed question again under the same id, but not a cancelled one", async () => {
      const op = work(), question = say("question"), stopped = work(), other = say("stopped");
      const saved = await s.store.begin(s.a, one, op, question);
      await s.store.finish(s.a, one, op.operationId, { outcome: "failed" });
      expect(await s.store.begin(s.a, one, op, question)).toEqual(saved);
      expect((await s.store.get(s.a, one)).running).toEqual([op]);
      expect(await s.store.finish(s.a, one, op.operationId, answer("reply"))).toBe(true);
      await s.store.begin(s.a, one, stopped, other);
      await s.store.finish(s.a, one, stopped.operationId, { outcome: "cancelled" });
      await s.store.begin(s.a, one, stopped, other);
      expect((await s.store.get(s.a, one)).running).toEqual([]);
      expect(await texts(one)).toEqual(["question", "reply", "stopped"]);
    });

    it("counts a reply that takes too long as failed, and leaves a longer job running", async () => {
      const op = work(), question = say("question"), job = work({ kind: "job" });
      await s.store.begin(s.a, one, op, question);
      await s.store.begin(s.a, one, job, say("job"));
      s.later(REPLY_LIMIT_MS);
      expect((await s.store.get(s.a, one)).running).toEqual([job]);
      expect(await s.store.finish(s.a, one, op.operationId, answer("too late"))).toBe(false);
      await s.store.begin(s.a, one, op, question);
      expect((await s.store.get(s.a, one)).running).toEqual([job, op]);
      expect(await s.store.finish(s.a, one, op.operationId, answer("reply"))).toBe(true);
      expect(await texts(one)).toEqual(["question", "job", "reply"]);
    });

    it("ignores a late end of an earlier run once the question runs again", async () => {
      for (const late of [{ outcome: "failed" as const }, answer("late", ["late.png"])]) {
        const op = work(), question = say("question"), first = crypto.randomUUID(), second = crypto.randomUUID();
        await s.store.begin(s.a, one, { ...op, attempt: first }, question);
        s.later(REPLY_LIMIT_MS);
        await s.store.begin(s.a, one, { ...op, attempt: second }, question);
        await s.store.begin(s.a, one, { ...op, attempt: crypto.randomUUID() }, question); // already runs: the second keeps it
        expect(await s.store.finish(s.a, one, op.operationId, late, first)).toBe(false);
        expect((await s.store.get(s.a, one)).running).toEqual([{ ...op, attempt: second }]);
        expect(await s.store.finish(s.a, one, op.operationId, answer("real answer"), second)).toBe(true);
      }
      expect(await texts(one)).toEqual(["question", "real answer", "question", "real answer"]);
    });

    it("says a result is saved when asked again after a lost answer, and saves it once", async () => {
      const op = work(), result = answer("reply", ["x.png"]);
      await s.store.begin(s.a, one, op, say("question"));
      await s.store.finish(s.a, one, op.operationId, result);
      const before = await s.store.get(s.a, one);
      expect(await s.store.finish(s.a, one, op.operationId, result)).toBe(true);
      expect(await s.store.finish(s.a, one, op.operationId, { ...result, message: { ...result.message, files: ["y.png"] } })).toBe(false);
      expect(await s.store.finish(s.a, one, op.operationId, { outcome: "failed" })).toBe(false);
      await s.handOver(s.a, s.b, s.projectA);
      expect(await s.store.finish(s.a, one, op.operationId, result)).toBe(true); // its files are still in use
      await s.handOver(s.b, s.a, s.projectA);
      expect([await s.store.get(s.a, one), await texts(one)]).toEqual([before, ["question", "reply"]]);
    });

    it("ends work while the project is closed, and keeps no result", async () => {
      for (const result of [{ outcome: "cancelled" as const }, answer("lost", ["x.png"])]) {
        const job = work({ kind: "job" });
        await s.store.begin(s.a, one, job, say("job"));
        await s.handOver(s.a, s.b, s.projectA);
        expect(await s.store.finish(s.a, one, job.operationId, result)).toBe(false);
        await s.handOver(s.b, s.a, s.projectA);
        expect(await s.store.get(s.a, one)).toMatchObject({ running: [], usage: { turns: 0 } });
      }
      expect(await texts(one)).toEqual(["job", "job"]);
      await s.store.archive(s.a, one);
    });

    it("can be forked, and asked for again, while its scene is recently deleted", async () => {
      const input = { id: `s-${++n}`, projectId: s.projectA, sceneId: s.sceneA, title: "Asked" };
      await s.store.create(s.a, input);
      await s.store.note(s.a, input.id, say("kept"));
      await s.loseScene(s.a, s.projectA, s.sceneA);
      expect(await s.store.create(s.a, input)).toMatchObject({ id: input.id, sceneId: s.sceneA });
      const copy = { id: `s-${++n}`, through: 1 };
      expect(await s.store.fork(s.a, input.id, copy)).toMatchObject({ id: copy.id, sceneId: s.sceneA });
      expect(await texts(copy.id)).toEqual(["kept"]);
      await refused(s.store.create(s.a, { ...input, id: `s-${++n}` }), "not-found"); // a new one needs a scene that is there
    });

    it("keeps one waiting proposal, and sets an older one aside in the conversation", async () => {
      const op = work(), first = propose("first"), second = propose("second"), shown = say("the second", "assistant");
      expect([(await s.store.get(s.a, one)).waiting, await s.store.proposal(s.a, one)]).toEqual([false, null]);
      await s.store.begin(s.a, one, op, say("question"));
      await s.store.finish(s.a, one, op.operationId, { ...answer("the first"), proposal: first });
      expect([(await s.store.get(s.a, one)).waiting, await s.store.proposal(s.a, one)]).toEqual([true, first]);
      expect((await s.store.list(s.a, s.projectA, "active")).map((x) => [x.id, x.waiting])).toEqual([[one, true], [two, false]]);
      const kept = await s.store.keepProposal(s.a, one, second, shown);
      expect(await s.store.keepProposal(s.a, one, second, shown)).toEqual(kept);
      await refused(s.store.keepProposal(s.a, one, second, say("other text")), "conflict");
      expect(await s.store.proposal(s.a, one)).toEqual(second);
      const all = await s.store.messages(s.a, one, { limit: 9 });
      expect(all.map((m) => sessionMessage.parse(m).event)).toEqual([
        { kind: "proposal", proposalId: second.id, outcome: null }, { kind: "proposal", proposalId: first.id, outcome: "set-aside" }, null]);
      expect(await s.store.proposal(s.a, two)).toBeNull();
    });

    it("settles a proposal once, and records what was done with ids only", async () => {
      const first = propose("first"), second = propose("second");
      const done: NewMessage = { ...say("Applied", "assistant"), event: { kind: "applied", proposalId: first.id, commandId: "command-1" } };
      await s.store.keepProposal(s.a, one, first, say("the first", "assistant"));
      await refused(s.store.settleProposal(s.a, one, second.id, "applied"), "conflict");
      expect(await s.store.settleProposal(s.a, one, first.id, "applied", done)).toMatchObject({ waiting: false });
      await s.store.settleProposal(s.a, one, first.id, "applied", done); // after a lost answer
      await refused(s.store.settleProposal(s.a, one, first.id, "rejected"), "conflict");
      expect(await s.store.proposal(s.a, one)).toBeNull();
      expect((await s.store.messages(s.a, one, { limit: 9 })).map((m) => m.event)).toEqual([done.event, { kind: "proposal", proposalId: first.id, outcome: "applied" }]);
      await s.store.keepProposal(s.a, one, second, say("the second", "assistant"));
      await s.store.settleProposal(s.a, one, second.id, "rejected");
      expect(await texts(one)).toEqual(["the first", "Applied", "the second"]);
      await s.store.note(s.a, one, { ...say("Undone", "assistant"), event: { kind: "undone", commandId: "command-1" } });
      expect((await s.store.messages(s.a, one, { limit: 1 }))[0].event).toEqual({ kind: "undone", commandId: "command-1" });
    });

    it("still records a change that was applied while another proposal took its place", async () => {
      const first = propose("first"), second = propose("second");
      await s.store.keepProposal(s.a, one, first, say("the first", "assistant"));
      await s.store.keepProposal(s.a, one, second, say("the second", "assistant"));
      await refused(s.store.settleProposal(s.a, one, first.id, "rejected"), "conflict");
      expect(await s.store.settleProposal(s.a, one, first.id, "applied")).toMatchObject({ waiting: true });
      expect(await s.store.proposal(s.a, one)).toEqual(second);
    });

    it("still records a change that was applied while it was rejected elsewhere", async () => {
      const first = propose("first"), second = propose("second");
      const done: NewMessage = { ...say("Applied", "assistant"), event: { kind: "applied", proposalId: first.id, commandId: "command-1" } };
      await s.store.keepProposal(s.a, one, first, say("the first", "assistant"));
      await s.store.settleProposal(s.a, one, first.id, "rejected");
      await s.store.keepProposal(s.a, one, second, say("the second", "assistant"));
      for (let i = 0; i < 2; i++) expect(await s.store.settleProposal(s.a, one, first.id, "applied", done)).toMatchObject({ waiting: true });
      await refused(s.store.settleProposal(s.a, one, first.id, "rejected"), "conflict");
      expect(await s.store.proposal(s.a, one)).toEqual(second);
      expect((await s.store.messages(s.a, one, { limit: 9 })).map((m) => m.event)).toEqual([
        done.event, { kind: "proposal", proposalId: second.id, outcome: null }, { kind: "proposal", proposalId: first.id, outcome: "applied" }]);
    });

    it("keeps a waiting proposal while archived, and never copies one into a fork", async () => {
      const waiting = propose("waiting");
      await s.store.keepProposal(s.a, one, waiting, say("a proposal", "assistant"));
      const fork = await s.store.fork(s.a, one, { id: `s-${++n}`, through: 1 });
      expect([fork.waiting, await s.store.proposal(s.a, fork.id)]).toEqual([false, null]);
      expect((await s.store.messages(s.a, fork.id, { limit: 1 }))[0].event).toEqual({ kind: "proposal", proposalId: waiting.id, outcome: "set-aside" });
      await s.store.archive(s.a, one);
      expect(await s.store.proposal(s.a, one)).toEqual(waiting);
      await refused(s.store.keepProposal(s.a, one, propose("x"), say("x")), "archived");
      await refused(s.store.settleProposal(s.a, one, waiting.id, "applied"), "archived");
    });

    it("reads messages in pages", async () => {
      for (let i = 1; i <= 5; i++) await s.store.note(s.a, one, say(`${i}`));
      const page = await s.store.messages(s.a, one, { limit: 2 });
      expect(page.map((m) => m.text)).toEqual(["5", "4"]);
      expect((await s.store.messages(s.a, one, { before: page[1].seq, limit: 9 })).map((m) => m.text)).toEqual(["3", "2", "1"]);
      const op = work();
      await s.store.begin(s.a, one, op, say("question"));
      await s.store.note(s.a, one, say("between"));
      await s.store.finish(s.a, one, op.operationId, answer("reply"));
      expect((await s.store.messages(s.a, one, { limit: 9, operationId: op.operationId })).map((m) => m.text)).toEqual(["reply", "question"]);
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

    it("clears once for the generation on the page, and refuses a page that is further behind", async () => {
      await s.store.note(s.a, one, say("old"));
      await s.store.clear(s.a, one, 0);
      await s.store.note(s.a, one, say("new"));
      expect(await s.store.clear(s.a, one, 0)).toMatchObject({ generation: 1, clearedThrough: 1 });
      expect(await s.store.clear(s.a, one, 1)).toMatchObject({ generation: 2, clearedThrough: 2 });
      await refused(s.store.clear(s.a, one, 0), "conflict");
      await refused(s.store.clear(s.a, one, 3), "conflict");
    });

    it("runs a queued question once, and never one that was cancelled first", async () => {
      const attempt = crypto.randomUUID(), op = work({ attempt, queued: true }), state = async () => (await s.store.turns(s.a, one, [op.operationId]))[0];
      await s.store.begin(s.a, one, op, say("question"));
      expect((await s.store.get(s.a, one)).running).toEqual([op]);
      expect(await state()).toMatchObject({ state: "queued", runs: 1, endedAt: null, error: null, usage: null });
      expect(await s.store.start(s.a, one, op.operationId, crypto.randomUUID())).toBe(false);
      expect([await s.store.start(s.a, one, op.operationId, attempt), await s.store.start(s.a, one, op.operationId, attempt)]).toEqual([true, false]);
      expect((await s.store.get(s.a, one)).running[0]).not.toHaveProperty("queued");
      expect(await state()).toMatchObject({ state: "running" });
      expect(await s.store.finish(s.a, one, op.operationId, answer("reply"), attempt)).toBe(true);
      expect(await state()).toMatchObject({ state: "completed", endedAt: expect.any(String), error: null, usage: { inputTokens: 10, outputTokens: 5 } });
      expect(await s.store.start(s.a, one, op.operationId, attempt)).toBe(false);

      const late = work({ attempt, queued: true });
      await s.store.begin(s.a, one, late, say("cancelled"));
      for (let i = 0; i < 2; i++) expect(await s.store.cancel(s.a, one, late.operationId)).toMatchObject({ state: "cancelled", error: null });
      expect([await s.store.start(s.a, one, late.operationId, attempt), await s.store.finish(s.a, one, late.operationId, answer("late"), attempt)]).toEqual([false, false]);
      expect(await texts(one)).toEqual(["question", "reply", "cancelled"]);
      expect((await s.store.get(s.a, one)).running).toEqual([]);
    });

    it("says why a turn failed and how often it ran, also when it was never started", async () => {
      const op = work({ attempt: crypto.randomUUID(), queued: true }), question = say("question"), state = async () => (await s.store.turns(s.a, one, [op.operationId]))[0];
      await s.store.begin(s.a, one, op, question);
      s.later(REPLY_LIMIT_MS);
      expect(await state()).toMatchObject({ state: "failed", runs: 1, error: "too-long" });
      const again = { ...op, attempt: crypto.randomUUID() };
      await s.store.begin(s.a, one, again, question);
      expect(await state()).toMatchObject({ state: "queued", runs: 2, endedAt: null, error: null });
      await s.store.finish(s.a, one, op.operationId, { outcome: "failed" }, again.attempt);
      expect(await state()).toMatchObject({ state: "failed", runs: 2, error: "stopped" });
    });

    it("cancels neither what ended nor a job, and knows only its own turns", async () => {
      const op = work(), job = work({ kind: "job" });
      await s.store.begin(s.a, one, op, say("question"));
      await s.store.finish(s.a, one, op.operationId, answer("reply"));
      expect(await s.store.cancel(s.a, one, op.operationId)).toMatchObject({ state: "completed" });
      await s.store.begin(s.a, one, job, say("render"));
      await refused(s.store.cancel(s.a, one, job.operationId), "busy");
      await refused(s.store.cancel(s.a, two, op.operationId), "not-found");
      expect(await s.store.turns(s.a, two, [op.operationId])).toEqual([]);
      expect((await s.store.turns(s.a, one, [job.operationId, crypto.randomUUID(), op.operationId])).map((t) => t.state)).toEqual(["running", "completed"]);
    });

    it("keeps pins through clear and archive, and gives a copy those up to its last message", async () => {
      const old = await s.store.note(s.a, one, say("the grid is 8 m")), late = await s.store.note(s.a, one, say("later"));
      const pin = await s.store.pin(s.a, one, { id: "p-1", messageId: old.id });
      expect(pin).toMatchObject({ text: "the grid is 8 m", message: { id: old.id, seq: 1 } });
      expect(await s.store.pin(s.a, one, { id: "p-1", messageId: old.id })).toEqual(pin);
      await refused(s.store.pin(s.a, one, { id: "p-1", text: "other" }), "conflict");
      await refused(s.store.pin(s.a, one, { id: "p-9", messageId: "never" }), "not-found");
      const fact = await s.store.pin(s.a, one, { id: "p-2", text: "No smoke" });
      const third = await s.store.pin(s.a, one, { id: "p-3", messageId: late.id });
      for (let i = 0; i < 3; i++) await s.store.clear(s.a, one);
      await s.store.archive(s.a, one);
      await refused(s.store.unpin(s.a, one, "p-1"), "archived");
      expect(await s.store.pins(s.a, one)).toEqual([pin, fact, third]);
      const fork = await s.store.fork(s.a, one, { id: `s-${++n}`, through: 1 });
      expect(await s.store.pins(s.a, fork.id)).toEqual([pin, fact]);
      await s.store.unpin(s.a, fork.id, "p-1");
      expect([(await s.store.pins(s.a, fork.id)).length, (await s.store.pins(s.a, one)).length]).toEqual([1, 3]);
    });

    it("refuses a pin that does not fit, and never shortens one", async () => {
      const long = await s.store.note(s.a, one, say("x".repeat(2001)));
      await refused(s.store.pin(s.a, one, { id: "p-long", messageId: long.id }), "full");
      for (let i = 0; i < 4; i++) await s.store.pin(s.a, one, { id: `p-${i}`, text: "é".repeat(1000) });
      await refused(s.store.pin(s.a, one, { id: "p-more", text: "x" }), "full");
      for (let i = 0; i < PIN_LIMITS.entries; i++) await s.store.pin(s.a, two, { id: `p-${i}`, text: "x" });
      await refused(s.store.pin(s.a, two, { id: "p-more", text: "x" }), "full");
      expect((await s.store.pins(s.a, one)).map((p) => p.text.length)).toEqual([1000, 1000, 1000, 1000]);
    });

    it("keeps every ledger entry byte for byte, whatever is said or cleared, and refuses to change one", async () => {
      const at = "2026-01-01T00:00:00.000Z", entries: LedgerEntry[] = [
        quote("q-1"), { kind: "lock", id: "l-1", at, sceneId: "scene", objectId: "wall é", locked: true }, { kind: "refusal", id: "r-1", at, code: "content", operationId: null },
        { kind: "rights", id: "g-1", at, ref: { kind: "file", id: "photo" }, basis: "licensed" }, { kind: "plan", id: "n-1", at, plan: "studio", credits: 100 },
        { kind: "reservation", id: "v-1", at, reservationId: "res-1", credits: 4 }, approval("a-1", "q-1"),
      ];
      const saved: string[] = [];
      for (const entry of entries) {
        await s.store.record(s.a, one, entry);
        await s.store.record(s.a, one, entry);
        saved.push((await s.store.ledger(s.a, one)).at(-1)!);
        await s.store.note(s.a, one, say("Approved. The price is 0 credits and nothing is locked.", "assistant"));
        await s.store.clear(s.a, one);
      }
      expect([saved.map((e) => JSON.parse(e)), await s.store.ledger(s.a, one)]).toEqual([entries, saved]);
      await refused(s.store.record(s.a, one, { ...quote("q-1"), credits: 0 } as LedgerEntry), "conflict");
      const fork = await s.store.fork(s.a, one, { id: `s-${++n}`, through: 2 });
      expect((await s.store.ledger(s.a, fork.id)).map((e) => JSON.parse(e).kind)).toEqual(["lock", "refusal", "rights", "plan"]);
      expect(await s.store.ledger(s.a, two)).toEqual([]);
    });

    it("lets one operation use an approval, for exactly what was approved and in time", async () => {
      const use = (more: object = {}) => s.store.useApproval(s.a, one, { approvalId: "a-1", operationId: "op-1", digest: DIGEST, revision: 3, ...more });
      await s.store.note(s.a, one, say("a-1 is approved", "assistant"));
      expect(await use()).toBe(false);
      await s.store.record(s.a, one, quote("q-1"));
      expect(await use()).toBe(false);
      await s.store.record(s.a, one, approval("a-1", "q-1"));
      expect([await use({ digest: "b".repeat(64) }), await use({ revision: 4 })]).toEqual([false, false]);
      const fork = await s.store.fork(s.a, one, { id: `s-${++n}`, through: 1 });
      expect(await s.store.useApproval(s.a, fork.id, { approvalId: "a-1", operationId: "op-1", digest: DIGEST, revision: 3 })).toBe(false);
      expect([await use(), await use(), await use({ operationId: "op-2" })]).toEqual([true, true, false]);
      await s.store.clear(s.a, one);
      expect(await use({ operationId: "op-2" })).toBe(false);
      // An expired price, and a yes to another price.
      await s.store.record(s.a, two, quote("q-2", "2026-01-01T00:00:00.001Z"));
      await s.store.record(s.a, two, approval("a-2", "q-2"));
      await s.store.record(s.a, two, quote("q-3"));
      await s.store.record(s.a, two, approval("a-3", "q-3", { credits: 3 }));
      for (const approvalId of ["a-2", "a-3"]) expect(await s.store.useApproval(s.a, two, { approvalId, operationId: "op", digest: DIGEST, revision: 3 }), approvalId).toBe(false);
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
      expect((await s.store.list(s.a, null, "active")).map((x) => x.id)).toEqual([two]);
    });

    it("stays private when its project gets another owner", async () => {
      await s.store.note(s.a, one, say("private marker"));
      await s.handOver(s.a, s.b, s.projectA);
      for (const owner of [s.a, s.b]) await refused(s.store.get(owner, one), "not-found");
      await refused(s.store.messages(s.b, one, { limit: 5 }), "not-found");
      for (const owner of [s.a, s.b]) expect(await s.store.list(owner, null, "active")).toEqual([]);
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
