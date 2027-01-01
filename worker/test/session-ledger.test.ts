/** What holds in the ledger, and what a project may remember, as rules on their own (#1381, #1383). */
import { describe, expect, it } from "vitest";
import { contradictions, established, memoryBytes, MEMORY_LIMITS, newMemory, type MemoryEntry, type MemoryStore, type NewMemory } from "../../shared/project-memory";
import { liveEntries, type LedgerEntry } from "../../shared/session-ledger";
import { SessionError } from "../../shared/sessions";

const at = "2026-01-01T00:00:00.000Z", now = Date.parse(at), soon = "2026-01-01T00:10:00.000Z", digest = "a".repeat(64);
const quote = (id: string): LedgerEntry => ({ kind: "quote", id, at, digest, credits: 4, sceneId: "s", revision: 1, expiresAt: soon });
const approval = (id: string, quoteId: string): LedgerEntry => ({ kind: "approval", id, at, quoteId, digest, credits: 4 });
const lock = (id: string, objectId: string | null, locked: boolean): LedgerEntry => ({ kind: "lock", id, at, sceneId: "s", objectId, locked });
const live = (entries: LedgerEntry[], when = now) => liveEntries(entries, when).map((e) => e.id);

describe("what still holds in the ledger", () => {
  it("drops a price and its approval when it expires or is used", () => {
    const entries = [quote("q"), approval("a", "q")];
    expect([live(entries), live(entries, Date.parse(soon) - 1), live(entries, Date.parse(soon))]).toEqual([["q", "a"], ["q", "a"], []]);
    expect(live([...entries, { kind: "used", id: "u", at, approvalId: "a", operationId: "o" }])).toEqual([]);
    expect(live([approval("a", "q")])).toEqual([]);
  });
  it("keeps the last word on a lock, a right and the plan, and every refusal", () => {
    const rights = (id: string, basis: "own" | "unknown"): LedgerEntry => ({ kind: "rights", id, at, ref: { kind: "file", id: "f" }, basis });
    const plan = (id: string): LedgerEntry => ({ kind: "plan", id, at, plan: "p", credits: 1 }), refusal = (id: string): LedgerEntry => ({ kind: "refusal", id, at, code: "c", operationId: null });
    expect(live([lock("1", "wall", true), lock("2", null, true), lock("3", "deck", true), lock("4", "wall", false), rights("5", "own"), rights("6", "unknown"), plan("7"), plan("8"), refusal("9"), refusal("10")]))
      .toEqual(["2", "3", "6", "8", "9", "10"]);
  });
  it("keeps reserved credits until they are settled or released", () => {
    const reservation = (id: string): LedgerEntry => ({ kind: "reservation", id, at, reservationId: `r-${id}`, credits: 4 });
    expect(live([reservation("1"), reservation("2"), { kind: "settlement", id: "3", at, reservationId: "r-1", outcome: "released", credits: 4 }])).toEqual(["2"]);
  });
});

/** Only for tests: nothing is stored in the app until the owner decides whose memory it is (#1412). */
class FixtureMemory implements MemoryStore {
  private all = new Map<string, MemoryEntry[]>();
  constructor(private owners: Record<string, string>) {}
  private of(owner: string, project: string) {
    if (this.owners[project] !== owner) throw new SessionError("not-found");
    return this.all.get(project) ?? this.all.set(project, []).get(project)!;
  }
  private one(owner: string, project: string, id: string) {
    const found = this.of(owner, project).find((e) => e.id === id);
    if (!found) throw new SessionError("not-found");
    return found;
  }
  async list(owner: string, project: string) { return structuredClone(this.of(owner, project)); }
  async add(owner: string, project: string, entry: NewMemory) {
    const made = newMemory(entry, at), all = this.of(owner, project);
    if (all.length >= MEMORY_LIMITS.entries || memoryBytes([...all, made]) > MEMORY_LIMITS.bytes) throw new SessionError("full");
    all.push(made);
    return structuredClone(made);
  }
  async decide(owner: string, project: string, id: string, state: "accepted" | "rejected") { return structuredClone(Object.assign(this.one(owner, project, id), { state, decidedAt: at })); }
  async remove(owner: string, project: string, id: string) { this.all.set(project, this.of(owner, project).filter((e) => e !== this.one(owner, project, id))); }
}

describe("project memory, on a fixture", () => {
  const store = () => new FixtureMemory({ p: "a", q: "b" });
  const entry = (id: string, more: Partial<NewMemory> = {}): NewMemory => ({ id, kind: "venue-constraint", topic: "Stage width", text: "8 m", source: "person", from: null, ...more });

  it("uses what a model or a file proposed only after a person accepted it", async () => {
    const memory = store();
    for (const source of ["person", "model", "imported"] as const) await memory.add("a", "p", entry(source, { source, topic: source }));
    const used = async () => established(await memory.list("a", "p")).map((e) => e.id);
    expect(await used()).toEqual(["person"]);
    expect(() => newMemory({ ...entry("x", { source: "model" }), state: "accepted" } as NewMemory, at)).not.toThrow();
    expect(newMemory({ ...entry("x", { source: "model" }), state: "accepted" } as NewMemory, at).state).toBe("proposed");
    await memory.decide("a", "p", "model", "accepted");
    await memory.decide("a", "p", "imported", "rejected");
    expect(await used()).toEqual(["person", "model"]);
  });
  it("shows contradictions among what is accepted, and merges nothing", async () => {
    const memory = store();
    await memory.add("a", "p", entry("1"));
    await memory.add("a", "p", entry("2", { topic: "stage  WIDTH", text: "9 m", source: "model" }));
    await memory.add("a", "p", entry("3", { text: " 8 M" }));
    await memory.add("a", "p", entry("4", { kind: "preference", text: "wide" }));
    expect(contradictions(await memory.list("a", "p"))).toEqual([]);
    await memory.decide("a", "p", "2", "accepted");
    expect(contradictions(await memory.list("a", "p"))).toEqual([["1", "2", "3"]]);
    expect(await memory.list("a", "p")).toHaveLength(4);
  });
  it("gives another person nothing, and refuses what does not fit", async () => {
    const memory = store();
    await memory.add("a", "p", entry("1"));
    for (const call of [() => memory.list("b", "p"), () => memory.add("b", "p", entry("2")), () => memory.decide("b", "p", "1", "rejected"), () => memory.remove("b", "p", "1"), () => memory.list("b", "never")])
      await expect(call()).rejects.toMatchObject({ problem: "not-found" });
    const fill = async () => { for (let i = 0; ; i++) await memory.add("a", "p", entry(`f-${i}`, { text: "x".repeat(500) })); };
    await expect(fill()).rejects.toMatchObject({ problem: "full" });
    expect(memoryBytes(await memory.list("a", "p"))).toBeLessThanOrEqual(MEMORY_LIMITS.bytes);
  });
});
