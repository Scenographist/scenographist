/**
 * An in-memory session store that keeps the rules of shared/sessions.ts, for
 * tests until #1405 decides on real storage. Like the likely real one it has
 * two parts: `rows`, the list in the database, and `objects`, each session's
 * private storage. A call needs both, and both must name the same owner.
 */
import { SessionError, type Finish, type Session, type SessionDraft, type SessionMessage, type SessionStore } from "../../../shared/sessions";

export interface Row { owner: string; projectId: string }
interface Private { owner: string; session: Session; messages: SessionMessage[]; draft: SessionDraft }
/** What a deleted session leaves: its mark, and the files still to be removed. */
interface Deleted { owner: string; files: string[] }

export class MemorySessions implements SessionStore {
  rows = new Map<string, Row>();
  /** A deleted one keeps its mark, so a row from an old backup opens nothing. */
  objects = new Map<string, Private | Deleted>();
  private clock = Date.parse("2026-01-01T00:00:00.000Z");
  /** What the database says: whether this person has this project, or scene in it. */
  constructor(private owns: (owner: string, projectId: string, sceneId: string | null) => boolean) {}

  private now = () => new Date((this.clock += 1000)).toISOString();
  private live(id: string) {
    const found = this.objects.get(id);
    return found && "session" in found ? found : undefined;
  }
  private open(owner: string, id: string, writes = false): Private {
    const row = this.rows.get(id), found = this.live(id);
    if (!row || !found || row.owner !== owner || found.owner !== owner || !this.owns(owner, row.projectId, null)) throw new SessionError("not-found");
    if (writes && found.session.state === "archived") throw new SessionError("archived");
    return found;
  }
  private put(owner: string, session: Session, messages: SessionMessage[] = []): Session {
    if (!this.owns(owner, session.projectId, session.sceneId)) throw new SessionError("not-found");
    // Also for an id that was deleted, or that is someone else's.
    if (this.rows.has(session.id) || this.objects.has(session.id)) throw new SessionError("conflict");
    this.rows.set(session.id, { owner, projectId: session.projectId });
    this.objects.set(session.id, { owner, session, messages, draft: { version: 0, text: "", refs: [] } });
    return structuredClone(session);
  }
  private touch(p: Private, change: Partial<Session> = {}): Session {
    Object.assign(p.session, change, { lastActiveAt: this.now() });
    return structuredClone(p.session);
  }
  private add(p: Private, message: Pick<SessionMessage, "id" | "role" | "text" | "refs" | "operationId" | "files">): SessionMessage {
    const saved = structuredClone({ ...message, seq: p.messages.length + 1, createdAt: this.now() });
    p.messages.push(saved);
    this.touch(p);
    return structuredClone(saved);
  }

  async create(owner: string, input: { id: string; projectId: string; sceneId: string | null; title: string }) {
    const at = this.now();
    return this.put(owner, { ...input, origin: "new", state: "active", createdAt: at, lastActiveAt: at, generation: 0, clearedThrough: 0, parent: null,
      selected: [], running: [], model: null, usage: { turns: 0, inputTokens: 0, outputTokens: 0, credits: 0, bytes: 0 } });
  }
  async get(owner: string, id: string) { return structuredClone(this.open(owner, id).session); }
  async list(owner: string, projectId: string, state: Session["state"]) {
    if (!this.owns(owner, projectId, null)) throw new SessionError("not-found");
    return [...this.rows].filter(([id, row]) => row.owner === owner && row.projectId === projectId && this.live(id)?.owner === owner)
      .map(([id]) => structuredClone(this.live(id)!.session)).filter((s) => s.state === state)
      .sort((a, b) => (a.lastActiveAt < b.lastActiveAt ? 1 : -1));
  }
  async messages(owner: string, id: string, { before = Infinity, limit }: { before?: number; limit: number }) {
    return structuredClone(this.open(owner, id).messages.filter((m) => m.seq < before).reverse().slice(0, limit));
  }
  async select(owner: string, id: string, refs: Session["selected"]) { return this.touch(this.open(owner, id, true), { selected: structuredClone(refs) }); }
  async note(owner: string, id: string, message: Parameters<SessionStore["note"]>[2]) {
    return this.add(this.open(owner, id, true), { ...message, operationId: null, files: [] });
  }
  async begin(owner: string, id: string, operation: Session["running"][number], message: Parameters<SessionStore["begin"]>[3]) {
    const p = this.open(owner, id, true), asked = p.messages.find((m) => m.role === "user" && m.operationId === operation.operationId);
    if (asked) {
      if (asked.text !== message.text || JSON.stringify(asked.refs) !== JSON.stringify(message.refs)) throw new SessionError("conflict");
      return structuredClone(asked);
    }
    p.session.running.push(structuredClone(operation));
    return this.add(p, { ...message, operationId: operation.operationId, files: [] });
  }
  async finish(owner: string, id: string, operationId: string, result: Finish) {
    let p: Private;
    try { p = this.open(owner, id); } catch { return false; }
    const at = p.session.running.findIndex((r) => r.operationId === operationId);
    if (at < 0) return false;
    p.session.running.splice(at, 1);
    if (result.outcome === "succeeded") {
      this.add(p, { ...result.message, operationId });
      const u = p.session.usage, more = result.usage;
      p.session.usage = { turns: u.turns + 1, inputTokens: u.inputTokens + (more.inputTokens ?? 0), outputTokens: u.outputTokens + (more.outputTokens ?? 0),
        credits: u.credits + (more.credits ?? 0), bytes: u.bytes + (more.bytes ?? 0) };
    }
    return true;
  }
  async draft(owner: string, id: string) { return structuredClone(this.open(owner, id).draft); }
  async saveDraft(owner: string, id: string, draft: SessionDraft) {
    const p = this.open(owner, id, true);
    if (draft.version !== p.draft.version) throw new SessionError("conflict");
    return structuredClone((p.draft = structuredClone({ ...draft, version: draft.version + 1 })));
  }
  async archive(owner: string, id: string) {
    const p = this.open(owner, id);
    if (p.session.running.length) throw new SessionError("busy");
    return this.touch(p, { state: "archived" });
  }
  async reopen(owner: string, id: string) { return this.touch(this.open(owner, id), { state: "active" }); }
  async clear(owner: string, id: string) {
    const p = this.open(owner, id, true);
    if (p.session.running.length) throw new SessionError("busy");
    return this.touch(p, { generation: p.session.generation + 1, clearedThrough: p.messages.length });
  }
  async fork(owner: string, id: string, input: { id: string; through: number }) {
    const { session, messages } = this.open(owner, id), at = this.now();
    // Files stay with the parent; the copy keeps the text and what it refers to.
    const copy = messages.filter((m) => m.seq <= input.through).map((m) => ({ ...structuredClone(m), files: [], operationId: null }));
    return this.put(owner, { ...structuredClone(session), id: input.id, origin: "fork", state: "active", createdAt: at, lastActiveAt: at, running: [],
      clearedThrough: Math.min(session.clearedThrough, copy.length), parent: { sessionId: id, through: copy.length },
      usage: { turns: 0, inputTokens: 0, outputTokens: 0, credits: 0, bytes: 0 } }, copy);
  }
  async remove(owner: string, id: string) {
    const found = this.objects.get(id);
    if (found?.owner !== owner) throw new SessionError("not-found");
    const files = "files" in found ? found.files : found.messages.flatMap((m) => m.files);
    this.objects.set(id, { owner, files });
    this.rows.delete(id);
    return [...files];
  }
}
