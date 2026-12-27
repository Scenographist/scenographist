import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import {
  REPLY_LIMIT_MS, SessionError, type Finish, type NewMessage, type ProposalOutcome, type RunningOperation, type Session, type SessionDraft,
  type SessionEvent, type SessionMessage, type SessionProblem, type SessionProposal, type SessionRef,
} from "../../shared/sessions";

/**
 * The private part of one work session (#1368): the conversation, what runs in
 * it and what waits. Named by owner and session id; services/sessions.ts is the
 * only caller and checks the database first. The rules are in docs/sessions.md.
 *
 * One more object per account, named by user id, holds only the ids of deleted
 * sessions, so a restored database cannot list one again.
 *
 * Problems are answered, not thrown: an error loses its fields on the way back.
 */
export type Reply<T> = { session: Session; value: T } | { problem: SessionProblem };

type State = { owner: string; asked: string; session: Omit<Session, "running">; draft: SessionDraft; proposal: SessionProposal | null; deleted: string[] };
type Operation = { id: string; state: "running" | "succeeded" | "failed" | "cancelled"; started: number; value: string };
type Saved = Omit<SessionMessage, "seq" | "createdAt">;

/** What a creation was asked for. The same again is a repeat, not a second session. A fork takes its parent's title, which may change. */
const asked = ({ projectId, sceneId, title, origin, parent }: Omit<Session, "running">) =>
  JSON.stringify([projectId, sceneId, parent ? null : title, origin, parent?.sessionId, parent?.through]);

export class WorkSession extends DurableObject<Env> {
  /** Created on first write, so an object that is only asked a question stores nothing. */
  private prepare() {
    const { sql } = this.ctx.storage;
    sql.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY, operation_id TEXT, proposal_id TEXT, value TEXT NOT NULL)");
    // `started` is this object's own time: what a caller calls the start is not trusted.
    sql.exec("CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, state TEXT NOT NULL, started INTEGER NOT NULL, value TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS forgotten (id TEXT PRIMARY KEY)");
  }
  private rows<T extends Record<string, SqlStorageValue>>(query: string, ...values: SqlStorageValue[]) {
    return this.ctx.storage.sql.exec<T>(query, ...values).toArray();
  }
  private used() { return this.rows("SELECT 1 FROM sqlite_master WHERE name = 'state'").length > 0; }
  private read<K extends keyof State>(key: K): State[K] | undefined {
    const row = this.rows<{ value: string }>("SELECT value FROM state WHERE key = ?", key)[0];
    return row && JSON.parse(row.value);
  }
  private write<K extends keyof State>(key: K, value: State[K]) {
    this.rows("INSERT INTO state VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, JSON.stringify(value));
  }

  /* ------------------------------------------------- the account's object */

  forget(id: string) {
    this.prepare();
    this.rows("INSERT OR IGNORE INTO forgotten VALUES (?)", id);
  }
  forgotten(): string[] {
    return this.used() ? this.rows<{ id: string }>("SELECT id FROM forgotten").map((r) => r.id) : [];
  }

  /* --------------------------------------------------------- one session */

  private session(): Session {
    const running = this.rows<Operation>("SELECT * FROM operations WHERE state = 'running' ORDER BY started, rowid").map((r): RunningOperation => JSON.parse(r.value));
    return { ...this.read("session")!, running };
  }
  /** Runs `act` for the owner, or says why not. Nothing is written before a refusal. */
  private run<T>(owner: string, writes: boolean, act: (session: Session) => T): Reply<T> {
    if (!this.used() || this.read("owner") !== owner || !this.read("session")) return { problem: "not-found" };
    for (const { id, value, started } of this.rows<Operation>("SELECT * FROM operations WHERE state = 'running'"))
      if ((JSON.parse(value) as RunningOperation).kind === "reply" && Date.now() - started >= REPLY_LIMIT_MS) this.end(id, "failed");
    const session = this.session();
    if (writes && session.state === "archived") return { problem: "archived" };
    try {
      const value = act(session);
      return { session: this.session(), value };
    } catch (e) {
      if (e instanceof SessionError) return { problem: e.problem };
      throw e;
    }
  }
  private touch(change: Partial<Session> = {}): Session {
    const { running: _, ...session } = this.session();
    // Always later than before, so the list can tell an older state from a newer one.
    const at = Math.max(Date.now(), Date.parse(session.lastActiveAt) + 1);
    this.write("session", { ...session, ...change, lastActiveAt: new Date(at).toISOString() });
    return this.session();
  }
  private save(seq: number, message: Omit<SessionMessage, "seq">): SessionMessage {
    const saved = { ...message, seq };
    this.rows("INSERT OR REPLACE INTO messages VALUES (?, ?, ?, ?)", seq, message.operationId,
      message.event?.kind === "proposal" ? message.event.proposalId : null, JSON.stringify(saved));
    return saved;
  }
  private count() { return this.rows<{ n: number }>("SELECT COALESCE(MAX(seq), 0) AS n FROM messages")[0].n; }
  private add(message: NewMessage | Saved, more: Partial<Saved> = {}): SessionMessage {
    const { id, role, text, refs, event = null } = message;
    const { lastActiveAt } = this.touch();
    return this.save(this.count() + 1, { id, role, text, refs, event, operationId: null, files: [], ...more, createdAt: lastActiveAt });
  }
  private message(column: "operation_id" | "proposal_id", id: string): SessionMessage | undefined {
    const row = this.rows<{ value: string }>(`SELECT value FROM messages WHERE ${column} = ? ORDER BY seq LIMIT 1`, id)[0];
    return row && JSON.parse(row.value);
  }
  private start(operation: RunningOperation) {
    this.rows("INSERT OR REPLACE INTO operations VALUES (?, 'running', ?, ?)", operation.operationId, Date.now(), JSON.stringify(operation));
  }
  private end(id: string, state: Operation["state"]) { this.rows("UPDATE operations SET state = ? WHERE id = ?", state, id); }
  private operation(id: string): Operation | undefined { return this.rows<Operation>("SELECT * FROM operations WHERE id = ?", id)[0]; }
  /** Whether this is the answer that was saved. It is the operation's last message; the question is its first. */
  private answered(operationId: string, { id, files }: Pick<SessionMessage, "id" | "files">) {
    const row = this.rows<{ value: string }>("SELECT value FROM messages WHERE operation_id = ? ORDER BY seq DESC LIMIT 1", operationId)[0];
    const saved: SessionMessage = JSON.parse(row.value);
    return saved.id === id && JSON.stringify(saved.files) === JSON.stringify(files);
  }
  /** Its message, and the proposal in place of the one that waited. */
  private propose(proposal: SessionProposal, message: NewMessage, more: Partial<Saved> = {}): SessionMessage {
    const before = this.read("proposal");
    if (before) this.mark(before.id, "set-aside");
    this.write("proposal", proposal);
    this.touch({ waiting: true });
    return this.add(message, { ...more, event: { kind: "proposal", proposalId: proposal.id, outcome: null } });
  }
  private mark(proposalId: string, outcome: ProposalOutcome) {
    const message = this.message("proposal_id", proposalId)!;
    this.save(message.seq, { ...message, event: { kind: "proposal", proposalId, outcome } });
    if (this.read("proposal")?.id !== proposalId) return;
    this.write("proposal", null);
    this.touch({ waiting: false });
  }

  /** A new session. The same again gives the one already made; a deleted one is never made again. */
  make(owner: string, session: Session, messages: SessionMessage[]): Reply<Session> {
    this.prepare();
    if (this.read("deleted")) return { problem: "conflict" };
    const { running: _, ...made } = session;
    // Kept apart from the session, whose title can change.
    if (this.read("session")) return this.read("owner") === owner && this.read("asked") === asked(made) ? this.run(owner, false, (s) => s) : { problem: "conflict" };
    this.write("owner", owner);
    this.write("asked", asked(made));
    this.write("session", made);
    this.write("draft", { version: 0, text: "", refs: [] });
    for (const { seq, ...message } of messages) this.save(seq, message);
    return this.run(owner, false, (s) => s);
  }
  get(owner: string) { return this.run(owner, false, (s) => s); }
  messages(owner: string, { before, limit, operationId = null }: { before?: number; limit: number; operationId?: string | null }) {
    return this.run(owner, false, () => this.rows<{ value: string }>("SELECT value FROM messages WHERE seq < ?1 AND (?2 IS NULL OR operation_id = ?2) ORDER BY seq DESC LIMIT ?3",
      before ?? Number.MAX_SAFE_INTEGER, operationId, limit).map((r): SessionMessage => JSON.parse(r.value)));
  }
  rename(owner: string, title: string) { return this.run(owner, true, () => this.touch({ title })); }
  select(owner: string, selected: SessionRef[]) { return this.run(owner, true, () => this.touch({ selected })); }
  note(owner: string, message: NewMessage) { return this.run(owner, true, () => this.add(message)); }
  begin(owner: string, operation: RunningOperation, message: NewMessage) {
    return this.run(owner, true, () => {
      const state = this.operation(operation.operationId)?.state;
      if (!state) {
        this.start(operation);
        return this.add(message, { operationId: operation.operationId });
      }
      const question = this.message("operation_id", operation.operationId)!;
      if (question.text !== message.text || JSON.stringify(question.refs) !== JSON.stringify(message.refs)) throw new SessionError("conflict");
      if (state === "failed") this.start(operation);
      return question;
    });
  }
  /** `closed`: its project is deleted for now. The work ends, and counts as failed when its result is dropped. */
  finish(owner: string, operationId: string, result: Finish, attempt: string | undefined, closed: boolean) {
    return this.run(owner, false, ({ usage }) => {
      const operation = this.operation(operationId);
      // A repeat after a lost answer: false would make the caller remove files that are saved.
      if (operation?.state === "succeeded" && result.outcome === "succeeded") return this.answered(operationId, result.message);
      if (operation?.state !== "running" || (JSON.parse(operation.value) as RunningOperation).attempt !== attempt) return false;
      this.end(operationId, closed && result.outcome === "succeeded" ? "failed" : result.outcome);
      if (closed) return false;
      if (result.outcome !== "succeeded") return true;
      const { message, proposal, usage: more } = result, about = { operationId, files: message.files };
      if (proposal) this.propose(proposal, message, about);
      else this.add(message, about);
      this.touch({ usage: { turns: usage.turns + 1, inputTokens: usage.inputTokens + (more.inputTokens ?? 0), outputTokens: usage.outputTokens + (more.outputTokens ?? 0),
        credits: usage.credits + (more.credits ?? 0), bytes: usage.bytes + (more.bytes ?? 0) } });
      return true;
    });
  }
  proposal(owner: string) { return this.run(owner, false, () => this.read("proposal") ?? null); }
  keepProposal(owner: string, proposal: SessionProposal, message: NewMessage) {
    return this.run(owner, true, () => {
      const shown = this.message("proposal_id", proposal.id);
      if (shown && shown.text !== message.text) throw new SessionError("conflict");
      return shown ?? this.propose(proposal, message);
    });
  }
  settleProposal(owner: string, proposalId: string, outcome: ProposalOutcome, message?: NewMessage) {
    return this.run(owner, true, (session) => {
      const event = this.message("proposal_id", proposalId)?.event as Extract<SessionEvent, { kind: "proposal" }> | undefined;
      if (!event) throw new SessionError("conflict");
      if (event.outcome === outcome) return session;
      if (event.outcome && !(event.outcome === "set-aside" && outcome === "applied")) throw new SessionError("conflict");
      this.mark(proposalId, outcome);
      if (message) this.add(message);
      return this.touch();
    });
  }
  draft(owner: string) { return this.run(owner, false, () => this.read("draft")!); }
  saveDraft(owner: string, draft: SessionDraft) {
    return this.run(owner, true, () => {
      if (draft.version !== this.read("draft")!.version) throw new SessionError("conflict");
      const saved = { ...draft, version: draft.version + 1 };
      this.write("draft", saved);
      return saved;
    });
  }
  archive(owner: string) {
    return this.run(owner, false, ({ running }) => {
      if (running.length) throw new SessionError("busy");
      return this.touch({ state: "archived" });
    });
  }
  reopen(owner: string) { return this.run(owner, false, () => this.touch({ state: "active" })); }
  clear(owner: string) {
    return this.run(owner, true, ({ running, generation }) => {
      if (running.length) throw new SessionError("busy");
      return this.touch({ generation: generation + 1, clearedThrough: this.count() });
    });
  }

  /** Whether anything was ever kept here, deleted or not. */
  known() { return this.used(); }
  /** Removes everything but a mark and the names of the files still to remove. Again gives the same names. */
  erase(owner: string): string[] {
    this.prepare();
    const before = this.read("deleted");
    if (before) return before;
    const files = this.rows<{ value: string }>("SELECT value FROM messages ORDER BY seq").flatMap((r) => (JSON.parse(r.value) as SessionMessage).files);
    this.ctx.storage.transactionSync(() => {
      for (const table of ["messages", "operations", "state"]) this.rows(`DELETE FROM ${table}`);
      this.write("owner", owner);
      this.write("deleted", files);
    });
    return files;
  }
}
