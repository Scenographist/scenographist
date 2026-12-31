import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { FORKED, usableApproval, type LedgerEntry } from "../../shared/session-ledger";
import {
  PIN_LIMITS, REPLY_LIMIT_MS, SessionError, type Finish, type NewMessage, type ProposalOutcome, type RunningOperation, type Session, type SessionDraft,
  type SessionEvent, type SessionMessage, type SessionPin, type SessionProblem, type SessionProposal, type SessionRef, type Turn, type TurnError,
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

type State = { owner: string; asked: string; session: Omit<Session, "running">; draft: SessionDraft; proposal: SessionProposal | null; deleted: string[]; erased: number };
type Operation = { id: string; state: "queued" | "running" | "succeeded" | "failed" | "cancelled"; started: number; value: string };
/** What a turn keeps besides its operation. */
type Ended = Pick<Turn, "endedAt" | "runs" | "error" | "usage" | "manifest">;
/** What a copy of a session gets besides its messages. */
export interface Carried { pins: SessionPin[]; ledger: string[] }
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
    sql.exec("CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS manifests (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS pins (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
    // Only ever added to. `value` is the entry's own text, which is never written again.
    sql.exec("CREATE TABLE IF NOT EXISTS ledger (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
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
    const running = this.rows<Operation>("SELECT * FROM operations WHERE state IN ('queued', 'running') ORDER BY started, rowid").map(({ state, value }): RunningOperation => {
      const { queued: _, ...operation }: RunningOperation = JSON.parse(value);
      return state === "queued" ? { ...operation, queued: true } : operation;
    });
    return { ...this.read("session")!, running };
  }
  /** Runs `act` for the owner, or says why not. Nothing is written before a refusal. */
  private run<T>(owner: string, writes: boolean, act: (session: Session) => T): Reply<T> {
    if (!this.used() || this.read("owner") !== owner || !this.read("session")) return { problem: "not-found" };
    // One made by an earlier version may lack a table.
    this.prepare();
    for (const { id, value, started } of this.rows<Operation>("SELECT * FROM operations WHERE state IN ('queued', 'running')"))
      if ((JSON.parse(value) as RunningOperation).kind === "reply" && Date.now() - started >= REPLY_LIMIT_MS) this.end(id, "failed", { error: "too-long" });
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
  private place(operation: RunningOperation) {
    const { operationId } = operation;
    this.rows("INSERT OR REPLACE INTO operations VALUES (?, ?, ?, ?)", operationId, operation.queued ? "queued" : "running", Date.now(), JSON.stringify(operation));
    this.keep(operationId, { runs: this.ended(operationId).runs + 1, endedAt: null, error: null, usage: null, manifest: null });
    this.rows("DELETE FROM manifests WHERE id = ?", operationId);
  }
  private end(id: string, state: Operation["state"], { error = null, usage = null }: { error?: TurnError | null; usage?: Turn["usage"] } = {}) {
    this.rows("UPDATE operations SET state = ? WHERE id = ?", state, id);
    this.keep(id, { ...this.ended(id), endedAt: new Date().toISOString(), error, usage });
  }
  private keep(id: string, ended: Ended) { this.rows("INSERT OR REPLACE INTO turns VALUES (?, ?)", id, JSON.stringify(ended)); }
  private ended(id: string): Ended {
    const row = this.rows<{ value: string }>("SELECT value FROM turns WHERE id = ?", id)[0];
    return row ? JSON.parse(row.value) : { runs: 0, endedAt: null, error: null, usage: null, manifest: null };
  }
  private turn({ id, state, started }: Operation): Turn {
    return { operationId: id, state: state === "succeeded" ? "completed" : state, startedAt: new Date(started).toISOString(), ...this.ended(id) };
  }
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
  make(owner: string, session: Session, messages: SessionMessage[], { pins, ledger }: Carried = { pins: [], ledger: [] }): Reply<Session> {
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
    for (const pin of pins) this.rows("INSERT INTO pins VALUES (?, ?)", pin.id, JSON.stringify(pin));
    for (const value of ledger) this.rows("INSERT INTO ledger VALUES (?, ?)", (JSON.parse(value) as LedgerEntry).id, value);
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
        this.place(operation);
        return this.add(message, { operationId: operation.operationId });
      }
      const question = this.message("operation_id", operation.operationId)!;
      if (question.text !== message.text || JSON.stringify(question.refs) !== JSON.stringify(message.refs)) throw new SessionError("conflict");
      if (state === "failed") this.place(operation);
      return question;
    });
  }
  start(owner: string, operationId: string, attempt: string, manifest?: { digest: string; text: string }) {
    return this.run(owner, true, () => {
      const operation = this.operation(operationId);
      if (operation?.state !== "queued" || (JSON.parse(operation.value) as RunningOperation).attempt !== attempt) return false;
      this.rows("UPDATE operations SET state = 'running', started = ? WHERE id = ?", Date.now(), operationId);
      if (manifest) {
        this.rows("INSERT OR REPLACE INTO manifests VALUES (?, ?)", operationId, manifest.text);
        this.keep(operationId, { ...this.ended(operationId), manifest: manifest.digest });
      }
      return true;
    });
  }
  manifest(owner: string, operationId: string) {
    return this.run(owner, false, () => this.rows<{ value: string }>("SELECT value FROM manifests WHERE id = ?", operationId)[0]?.value ?? null);
  }
  turns(owner: string, operationIds: string[]) {
    return this.run(owner, false, () => operationIds.flatMap((id) => {
      const operation = this.operation(id);
      return operation ? [this.turn(operation)] : [];
    }));
  }
  cancel(owner: string, operationId: string) {
    return this.run(owner, false, () => {
      const operation = this.operation(operationId);
      if (!operation) throw new SessionError("not-found");
      if (operation.state === "queued" || operation.state === "running") {
        if ((JSON.parse(operation.value) as RunningOperation).kind !== "reply") throw new SessionError("busy");
        this.end(operationId, "cancelled");
        this.touch();
      }
      return this.turn(this.operation(operationId)!);
    });
  }
  /** `closed`: its project is deleted for now. The work ends, and counts as failed when its result is dropped. */
  finish(owner: string, operationId: string, result: Finish, attempt: string | undefined, closed: boolean) {
    return this.run(owner, false, ({ usage }) => {
      const operation = this.operation(operationId);
      // A repeat after a lost answer: false would make the caller remove files that are saved.
      if (operation?.state === "succeeded" && result.outcome === "succeeded") return this.answered(operationId, result.message);
      if ((operation?.state !== "running" && operation?.state !== "queued") || (JSON.parse(operation.value) as RunningOperation).attempt !== attempt) return false;
      if (closed && result.outcome === "succeeded") this.end(operationId, "failed", { error: "project-deleted" });
      else this.end(operationId, result.outcome, result.outcome === "succeeded" ? { usage: result.usage } : { error: result.error ?? (result.outcome === "failed" ? "stopped" : null) });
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
      if (event.outcome && outcome !== "applied") throw new SessionError("conflict");
      this.mark(proposalId, outcome);
      if (message) this.add(message);
      return this.touch();
    });
  }
  private pinned() { return this.rows<{ value: string }>("SELECT value FROM pins ORDER BY rowid").map((r): SessionPin => JSON.parse(r.value)); }
  pins(owner: string) { return this.run(owner, false, () => this.pinned()); }
  pin(owner: string, pin: { id: string; text: string } | { id: string; messageId: string }) {
    return this.run(owner, true, () => {
      const pins = this.pinned(), before = pins.find((p) => p.id === pin.id);
      const message = "messageId" in pin ? this.rows<{ value: string }>("SELECT value FROM messages").map((r): SessionMessage => JSON.parse(r.value)).find((m) => m.id === pin.messageId) : null;
      if (message === undefined) throw new SessionError("not-found");
      const text = message ? message.text : (pin as { text: string }).text;
      if (before) {
        if (before.text !== text || (before.message?.id ?? null) !== (message?.id ?? null)) throw new SessionError("conflict");
        return before;
      }
      const saved: SessionPin = { id: pin.id, text, message: message && { id: message.id, seq: message.seq }, createdAt: new Date().toISOString() };
      const size = [...pins, saved].reduce((n, p) => n + new TextEncoder().encode(p.text).byteLength, 0);
      if (text.length > 2000 || pins.length >= PIN_LIMITS.entries || size > PIN_LIMITS.bytes) throw new SessionError("full");
      this.rows("INSERT INTO pins VALUES (?, ?)", saved.id, JSON.stringify(saved));
      return saved;
    });
  }
  unpin(owner: string, id: string) { return this.run(owner, true, () => { this.rows("DELETE FROM pins WHERE id = ?", id); return null; }); }

  private recorded() { return this.rows<{ value: string }>("SELECT value FROM ledger ORDER BY rowid").map((r) => r.value); }
  private append(entry: LedgerEntry) {
    const value = JSON.stringify(entry), before = this.rows<{ value: string }>("SELECT value FROM ledger WHERE id = ?", entry.id)[0];
    if (before && before.value !== value) throw new SessionError("conflict");
    if (!before) this.rows("INSERT INTO ledger VALUES (?, ?)", entry.id, value);
  }
  ledger(owner: string) { return this.run(owner, false, () => this.recorded()); }
  /** Also while archived: a price that is settled, or a refusal, happened whether or not anybody may write here. */
  record(owner: string, entry: LedgerEntry) { return this.run(owner, false, () => { this.append(entry); return null; }); }
  useApproval(owner: string, use: { approvalId: string; operationId: string; digest: string; revision: number }) {
    return this.run(owner, true, () => {
      const entries = this.recorded().map((value): LedgerEntry => JSON.parse(value)), { approvalId, operationId } = use;
      const before = entries.find((e) => e.kind === "used" && e.approvalId === approvalId);
      if (before?.kind === "used") return before.operationId === operationId;
      if (!usableApproval(entries, use, Date.now())) return false;
      this.append({ kind: "used", id: `used-${approvalId}`.slice(0, 100), at: new Date().toISOString(), approvalId, operationId });
      return true;
    });
  }
  /** What a copy up to `through` keeps: its own pins, and of the ledger what is not about a price. */
  carried(owner: string, through: number) {
    return this.run(owner, false, (): Carried => ({
      pins: this.pinned().filter((p) => !p.message || p.message.seq <= through),
      ledger: this.recorded().filter((value) => FORKED.has((JSON.parse(value) as LedgerEntry).kind)),
    }));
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
  clear(owner: string, from?: number) {
    return this.run(owner, true, (session) => {
      const { running, generation } = session;
      if (from !== undefined && generation === from + 1) return session;
      if (from !== undefined && generation !== from) throw new SessionError("conflict");
      if (running.length) throw new SessionError("busy");
      return this.touch({ generation: generation + 1, clearedThrough: this.count() });
    });
  }

  /** Whether anything was ever kept here, deleted or not. */
  known() { return this.used(); }
  /** Removes everything but a mark, how many messages there were and the names of the files still to remove. Again gives the same. */
  erase(owner: string, folder: string[] = []): { files: string[]; messages: number } {
    this.prepare();
    const before = this.read("deleted");
    if (before) return { files: before, messages: this.read("erased") ?? 0 };
    const messages = this.count();
    const files = Array.from(new Set([...this.rows<{ value: string }>("SELECT value FROM messages ORDER BY seq").flatMap((r) => (JSON.parse(r.value) as SessionMessage).files), ...folder]));
    this.ctx.storage.transactionSync(() => {
      for (const table of ["messages", "operations", "turns", "manifests", "pins", "ledger", "state"]) this.rows(`DELETE FROM ${table}`);
      this.write("owner", owner);
      this.write("deleted", files);
      this.write("erased", messages);
    });
    return { files, messages };
  }
}
