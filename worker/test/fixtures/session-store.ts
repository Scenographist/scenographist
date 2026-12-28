/**
 * An in-memory session store that keeps the rules of shared/sessions.ts, for
 * tests. Like the real one it has
 * two parts: `rows`, the list in the database, and `objects`, each session's
 * private storage. A call needs both, and both must name the same owner.
 */
import { canonicalJson, sha256Hex } from "../../../shared/export/take-publication";
import type { ContextManifest } from "../../../shared/session-context";
import { FORKED, ledgerEntry, usableApproval, type LedgerEntry } from "../../../shared/session-ledger";
import { PIN_LIMITS, REPLY_LIMIT_MS, SessionError, type Finish, type NewMessage, type ProposalOutcome, type Session, type SessionDraft, type SessionMessage, type SessionPin, type SessionProposal, type SessionStore, type Turn } from "../../../shared/sessions";

export interface Row { owner: string; projectId: string }
/** `started` is this storage's own time: what a caller calls the start is not trusted. */
interface Operation { state: "queued" | "running" | "succeeded" | "failed" | "cancelled"; started: number; kept: Pick<Turn, "runs" | "endedAt" | "error" | "usage" | "manifest">; manifest: ContextManifest | null }
interface Private { owner: string; asked: unknown; session: Session; messages: SessionMessage[]; draft: SessionDraft; proposal: SessionProposal | null; operations: Map<string, Operation>; pins: SessionPin[]; ledger: string[] }
/** What a deleted session leaves: its mark, and the files still to be removed. */
interface Deleted { owner: string; files: string[] }

/** What a creation was asked for. The same again is a repeat, not a second session. A fork takes its parent's title, which may change. */
const asked = ({ projectId, sceneId, title, origin, parent }: Session) => ({ projectId, sceneId, title: parent ? null : title, origin, parent });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class MemorySessions implements SessionStore {
  rows = new Map<string, Row>();
  /** A deleted one keeps its mark, so a row from an old backup opens nothing. */
  objects = new Map<string, Private | Deleted>();
  private clock = Date.parse("2026-01-01T00:00:00.000Z");
  /** What the database says: whether this person has this project, or scene in it. */
  constructor(private owns: (owner: string, projectId: string, sceneId: string | null) => boolean) {}

  /** Lets time pass. */
  later(ms: number) { this.clock += ms; }
  private now = () => new Date((this.clock += 1000)).toISOString();
  private live(id: string) {
    const found = this.objects.get(id);
    return found && "session" in found ? found : undefined;
  }
  private open(owner: string, id: string, writes = false): Private {
    const row = this.rows.get(id), found = this.live(id);
    if (!row || !found || row.owner !== owner || found.owner !== owner || !this.owns(owner, row.projectId, null)) throw new SessionError("not-found");
    for (const { operationId, kind } of [...found.session.running]) {
      if (kind === "reply" && this.clock - found.operations.get(operationId)!.started >= REPLY_LIMIT_MS) this.end(found, operationId, "failed", { error: "too-long" });
    }
    if (writes && found.session.state === "archived") throw new SessionError("archived");
    return found;
  }
  private end(p: Private, operationId: string, state: Operation["state"], more: Partial<Operation["kept"]> = {}) {
    p.session.running = p.session.running.filter((r) => r.operationId !== operationId);
    const operation = p.operations.get(operationId)!;
    operation.state = state;
    Object.assign(operation.kept, { endedAt: this.now() }, more);
  }
  private put(owner: string, session: Session, messages: SessionMessage[] = [], carried: Pick<Private, "pins" | "ledger"> = { pins: [], ledger: [] }): Session {
    if (!this.owns(owner, session.projectId, null)) throw new SessionError("not-found");
    const made = this.live(session.id);
    // A repeat after a lost answer.
    if (made?.owner === owner && same(made.asked, asked(session))) return structuredClone(made.session);
    // A fork keeps its parent's scene, also a recently deleted one.
    if (!session.parent && !this.owns(owner, session.projectId, session.sceneId)) throw new SessionError("not-found");
    // Also for an id that was deleted, or that is someone else's.
    if (this.rows.has(session.id) || this.objects.has(session.id)) throw new SessionError("conflict");
    this.rows.set(session.id, { owner, projectId: session.projectId });
    this.objects.set(session.id, { owner, asked: asked(session), session, messages, draft: { version: 0, text: "", refs: [] }, proposal: null, operations: new Map(), ...structuredClone(carried) });
    return structuredClone(session);
  }
  private touch(p: Private, change: Partial<Session> = {}): Session {
    Object.assign(p.session, change, { lastActiveAt: this.now() });
    return structuredClone(p.session);
  }
  private add(p: Private, { event = null, ...message }: Omit<SessionMessage, "seq" | "createdAt" | "event"> & { event?: SessionMessage["event"] }): SessionMessage {
    const saved = structuredClone({ ...message, event, seq: p.messages.length + 1, createdAt: this.now() });
    p.messages.push(saved);
    this.touch(p);
    return structuredClone(saved);
  }
  /** Its message, and the proposal in place of the one that waited. */
  private propose(p: Private, proposal: SessionProposal, message: Omit<SessionMessage, "seq" | "createdAt" | "event">): SessionMessage {
    if (p.proposal) this.mark(p, p.proposal.id, "set-aside");
    p.proposal = structuredClone(proposal);
    p.session.waiting = true;
    return this.add(p, { ...message, event: { kind: "proposal", proposalId: proposal.id, outcome: null } });
  }
  private shown = (p: Private, proposalId: string) => p.messages.find((m) => m.event?.kind === "proposal" && m.event.proposalId === proposalId);
  private mark(p: Private, proposalId: string, outcome: ProposalOutcome) {
    this.shown(p, proposalId)!.event = { kind: "proposal", proposalId, outcome };
    if (p.proposal?.id === proposalId) { p.proposal = null; p.session.waiting = false; }
  }

  async create(owner: string, input: { id: string; projectId: string; sceneId: string | null; title: string }) {
    const at = this.now();
    return this.put(owner, { ...input, origin: "new", state: "active", createdAt: at, lastActiveAt: at, generation: 0, clearedThrough: 0, parent: null,
      selected: [], running: [], waiting: false, model: null, usage: { turns: 0, inputTokens: 0, outputTokens: 0, credits: 0, bytes: 0 } });
  }
  async get(owner: string, id: string) { return structuredClone(this.open(owner, id).session); }
  async list(owner: string, projectId: string | null, state: Session["state"], page?: Parameters<SessionStore["list"]>[3]) {
    if (projectId !== null && !this.owns(owner, projectId, null)) throw new SessionError("not-found");
    const sorted = [...this.rows].filter(([id, row]) => row.owner === owner && (projectId ?? row.projectId) === row.projectId && this.owns(owner, row.projectId, null) && this.live(id)?.owner === owner)
      .map(([id]) => this.live(id)!.session).filter((s) => s.state === state)
      .sort((a, b) => (a.lastActiveAt < b.lastActiveAt ? 1 : -1))
      .map(({ id, projectId, sceneId, origin, title, state, createdAt, lastActiveAt, waiting }) => ({ id, projectId, sceneId, origin, title, state, createdAt, lastActiveAt, waiting }))
      .filter((s) => (page?.sceneId ?? s.sceneId) === s.sceneId && s.title.toLowerCase().includes((page?.name ?? "").toLowerCase()));
    const after = page?.after;
    return (after ? sorted.filter((s) => s.lastActiveAt < after.lastActiveAt) : sorted).slice(0, page?.limit);
  }
  async messages(owner: string, id: string, { before = Infinity, limit, operationId }: Parameters<SessionStore["messages"]>[2]) {
    return structuredClone(this.open(owner, id).messages.filter((m) => m.seq < before && (operationId ?? m.operationId) === m.operationId).reverse().slice(0, limit));
  }
  async rename(owner: string, id: string, title: string) { return this.touch(this.open(owner, id, true), { title }); }
  async select(owner: string, id: string, refs: Session["selected"]) { return this.touch(this.open(owner, id, true), { selected: structuredClone(refs) }); }
  async note(owner: string, id: string, message: Parameters<SessionStore["note"]>[2]) {
    return this.add(this.open(owner, id, true), { ...message, operationId: null, files: [] });
  }
  async begin(owner: string, id: string, operation: Session["running"][number], message: Parameters<SessionStore["begin"]>[3]) {
    const p = this.open(owner, id, true), asked = p.messages.find((m) => m.role === "user" && m.operationId === operation.operationId);
    if (asked) {
      if (asked.text !== message.text || JSON.stringify(asked.refs) !== JSON.stringify(message.refs)) throw new SessionError("conflict");
      if (p.operations.get(operation.operationId)!.state === "failed") this.place(p, operation);
      return structuredClone(asked);
    }
    this.place(p, operation);
    return this.add(p, { ...message, operationId: operation.operationId, files: [] });
  }
  async start(owner: string, id: string, operationId: string, attempt: string, manifest?: ContextManifest) {
    const p = this.open(owner, id, true), operation = p.operations.get(operationId), running = p.session.running.find((r) => r.operationId === operationId);
    if (operation?.state !== "queued" || running!.attempt !== attempt) return false;
    delete running!.queued;
    Object.assign(operation, { state: "running", started: this.clock, manifest: structuredClone(manifest ?? null) });
    if (manifest) operation.kept.manifest = await sha256Hex(canonicalJson(manifest));
    return true;
  }
  private turn(operationId: string, { state, started, kept }: Operation): Turn {
    return structuredClone({ operationId, state: state === "succeeded" ? "completed" as const : state, startedAt: new Date(started).toISOString(), ...kept });
  }
  async manifest(owner: string, id: string, operationId: string) { return structuredClone(this.open(owner, id).operations.get(operationId)?.manifest ?? null); }
  async turns(owner: string, id: string, operationIds: string[]) {
    const { operations } = this.open(owner, id);
    return operationIds.flatMap((o) => (operations.has(o) ? [this.turn(o, operations.get(o)!)] : []));
  }
  async cancel(owner: string, id: string, operationId: string) {
    const p = this.open(owner, id), operation = p.operations.get(operationId), running = p.session.running.find((r) => r.operationId === operationId);
    if (!operation) throw new SessionError("not-found");
    if (running && running.kind !== "reply") throw new SessionError("busy");
    if (running) { this.end(p, operationId, "cancelled"); this.touch(p); }
    return this.turn(operationId, operation);
  }
  private place(p: Private, operation: Session["running"][number]) {
    p.session.running.push(structuredClone(operation));
    p.operations.set(operation.operationId, { state: operation.queued ? "queued" : "running", started: this.clock,
      kept: { runs: (p.operations.get(operation.operationId)?.kept.runs ?? 0) + 1, endedAt: null, error: null, usage: null, manifest: null }, manifest: null });
  }
  async finish(owner: string, id: string, operationId: string, result: Finish, attempt?: string) {
    const row = this.rows.get(id), found = this.live(id);
    if (!row || row.owner !== owner || found?.owner !== owner) return false;
    const closed = !this.owns(owner, row.projectId, null), p = closed ? found : this.open(owner, id), state = p.operations.get(operationId)?.state;
    if (state === "succeeded" && result.outcome === "succeeded") {
      const saved = p.messages.filter((m) => m.operationId === operationId).at(-1)!;
      return saved.id === result.message.id && same(saved.files, result.message.files);
    }
    if ((state !== "running" && state !== "queued") || p.session.running.find((r) => r.operationId === operationId)!.attempt !== attempt) return false;
    if (closed && result.outcome === "succeeded") this.end(p, operationId, "failed", { error: "project-deleted" });
    else this.end(p, operationId, result.outcome, result.outcome === "succeeded" ? { usage: structuredClone(result.usage) } : { error: result.error ?? (result.outcome === "failed" ? "stopped" : null) });
    if (closed) return false;
    if (result.outcome === "succeeded") {
      const message = { ...result.message, operationId };
      if (result.proposal) this.propose(p, result.proposal, message);
      else this.add(p, message);
      const u = p.session.usage, more = result.usage;
      p.session.usage = { turns: u.turns + 1, inputTokens: u.inputTokens + (more.inputTokens ?? 0), outputTokens: u.outputTokens + (more.outputTokens ?? 0),
        credits: u.credits + (more.credits ?? 0), bytes: u.bytes + (more.bytes ?? 0) };
    }
    return true;
  }
  async proposal(owner: string, id: string) { return structuredClone(this.open(owner, id).proposal); }
  async keepProposal(owner: string, id: string, proposal: SessionProposal, message: NewMessage) {
    const p = this.open(owner, id, true), shown = this.shown(p, proposal.id);
    if (shown && shown.text !== message.text) throw new SessionError("conflict");
    return shown ? structuredClone(shown) : this.propose(p, proposal, { ...message, operationId: null, files: [] });
  }
  async settleProposal(owner: string, id: string, proposalId: string, outcome: ProposalOutcome, message?: NewMessage) {
    const p = this.open(owner, id, true), event = this.shown(p, proposalId)?.event;
    if (event?.kind !== "proposal") throw new SessionError("conflict");
    if (event.outcome === outcome) return structuredClone(p.session);
    if (event.outcome && outcome !== "applied") throw new SessionError("conflict");
    this.mark(p, proposalId, outcome);
    if (message) this.add(p, { ...message, operationId: null, files: [] });
    return this.touch(p);
  }
  async pins(owner: string, id: string) { return structuredClone(this.open(owner, id).pins); }
  async pin(owner: string, id: string, pin: Parameters<SessionStore["pin"]>[2]) {
    const p = this.open(owner, id, true), message = "messageId" in pin ? p.messages.find((m) => m.id === pin.messageId) : null;
    if (message === undefined) throw new SessionError("not-found");
    const made = { id: pin.id, text: "text" in pin ? pin.text : message!.text, message: message && { id: message.id, seq: message.seq } }, before = p.pins.find((x) => x.id === pin.id);
    if (before) {
      if (!same({ ...before, createdAt: undefined }, made)) throw new SessionError("conflict");
      return structuredClone(before);
    }
    const all = [...p.pins, { ...made, createdAt: this.now() }];
    if (made.text.length > 2000 || all.length > PIN_LIMITS.entries || Buffer.byteLength(all.map((x) => x.text).join("")) > PIN_LIMITS.bytes) throw new SessionError("full");
    p.pins = all;
    return structuredClone(all.at(-1)!);
  }
  async unpin(owner: string, id: string, pinId: string) { const p = this.open(owner, id, true); p.pins = p.pins.filter((x) => x.id !== pinId); }
  async ledger(owner: string, id: string) { return [...this.open(owner, id).ledger]; }
  async record(owner: string, id: string, entry: LedgerEntry) {
    const { ledger } = this.open(owner, id), value = JSON.stringify(ledgerEntry.parse(entry)), before = ledger.find((x) => (JSON.parse(x) as LedgerEntry).id === entry.id);
    if (before && before !== value) throw new SessionError("conflict");
    if (!before) ledger.push(value);
  }
  async useApproval(owner: string, id: string, use: Parameters<SessionStore["useApproval"]>[2]) {
    const p = this.open(owner, id, true), entries = p.ledger.map((x): LedgerEntry => JSON.parse(x));
    const before = entries.find((e) => e.kind === "used" && e.approvalId === use.approvalId);
    if (before?.kind === "used") return before.operationId === use.operationId;
    if (!usableApproval(entries, use, this.clock)) return false;
    await this.record(owner, id, { kind: "used", id: `used-${use.approvalId}`, at: this.now(), approvalId: use.approvalId, operationId: use.operationId });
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
  async clear(owner: string, id: string, from?: number) {
    const p = this.open(owner, id, true), { generation } = p.session;
    if (from !== undefined && generation === from + 1) return structuredClone(p.session);
    if (from !== undefined && generation !== from) throw new SessionError("conflict");
    if (p.session.running.length) throw new SessionError("busy");
    return this.touch(p, { generation: p.session.generation + 1, clearedThrough: p.messages.length });
  }
  async fork(owner: string, id: string, input: { id: string; through: number }) {
    const { session, messages, pins, ledger } = this.open(owner, id), at = this.now();
    // Files stay with the parent; the copy keeps the text and what it refers to.
    // A proposal waits in one session only, so in the copy it is set aside.
    const copy = messages.filter((m) => m.seq <= input.through).map((m) => ({ ...structuredClone(m), files: [], operationId: null,
      event: m.event?.kind === "proposal" ? { ...m.event, outcome: m.event.outcome ?? "set-aside" as const } : m.event }));
    return this.put(owner, { ...structuredClone(session), id: input.id, origin: "fork", state: "active", createdAt: at, lastActiveAt: at, running: [], waiting: false,
      clearedThrough: Math.min(session.clearedThrough, copy.length), parent: { sessionId: id, through: copy.length },
      usage: { turns: 0, inputTokens: 0, outputTokens: 0, credits: 0, bytes: 0 } }, copy,
      { pins: pins.filter((x) => !x.message || x.message.seq <= input.through), ledger: ledger.filter((x) => FORKED.has((JSON.parse(x) as LedgerEntry).kind)) });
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
