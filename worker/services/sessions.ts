/**
 * Where work sessions are kept (#1368, #1405): a row in project_chats for the
 * lists, and a WorkSession object for everything private. A call needs both,
 * and both must name the same owner. The object decides; a row that fell behind
 * is put right when the session is next opened.
 *
 * "Work session", because `sessions` and X-Session-Id already mean the sign-in.
 */
import type { Env } from "../env";
import type { Carried, Kept, Reply, WorkSession } from "../durable/WorkSession";
import { liveProject, liveScene } from "../db/deleted";
import { now } from "../lib/ids";
import { sha256Hex } from "../../shared/export/take-publication";
import { SessionError, type Session, type SessionMessage, type SessionPage, type SessionPin, type SessionProposal, type SessionStore, type SessionSummary, type Turn } from "../../shared/sessions";
import { ledgerEntry, type LedgerEntry } from "../../shared/session-ledger";
import type { DeletedSession, SessionList } from "../../shared/session-api";

type SessionEnv = Pick<Env, "DB" | "WORK_SESSION">;
type Stub = DurableObjectStub<WorkSession>;
interface Row {
  id: string; project_id: string; scene_id: string | null; title: string; origin: Session["origin"];
  state: Session["state"]; waiting: number; created_at: string; updated_at: string;
}
interface ListedRow extends Row { project_title: string; scene_title: string | null; scene_deleted: number; parent_id: string | null; parent_title: string | null }
type RemoveFiles = (files: string[]) => Promise<void>;
/** Messages read at once for an archive. */
export const EXPORT_PAGE = 100;
const COLUMNS = "c.id, c.project_id, c.scene_id, c.title, c.origin, c.state, c.waiting, c.created_at, c.updated_at";
/** Rows that belong to this person, in a project that is still theirs and not deleted. 'starting' is not a session yet, and 'deleting' is none any more. */
const MINE = `FROM project_chats c JOIN projects p ON p.id = c.project_id AND p.user_id = c.user_id
  LEFT JOIN scenes s ON s.id = c.scene_id AND s.user_id = c.user_id
  WHERE c.user_id = ?1 AND c.state NOT IN ('starting', 'deleting') AND ${liveProject("c.project_id")}`;
const OPEN = `SELECT ${COLUMNS} ${MINE} AND c.origin <> 'chat'`;
/** What a list covers, in either state. `WorkSessions.filter` gives ?1 to ?6. */
const LISTED = `${MINE} AND (?2 IS NULL OR c.project_id = ?2) AND c.id NOT IN (SELECT value FROM json_each(?3))
  AND (?4 IS NULL OR c.scene_id = ?4) AND (?5 IS NULL OR c.id IN (SELECT value FROM json_each(?5))) AND (?6 OR c.origin <> 'chat')`;
const summary = (r: Row): SessionSummary => ({ id: r.id, projectId: r.project_id, sceneId: r.scene_id, origin: r.origin, title: r.title, state: r.state,
  createdAt: r.created_at, lastActiveAt: r.updated_at, waiting: r.waiting === 1 });

/** The same request gives the same id, so a lost answer creates one session, never two. */
export const workSessionId = async (ownerId: string, operationId: string) =>
  `session-${(await sha256Hex(`${ownerId}/${operationId}`)).slice(0, 32)}`;

export class WorkSessions implements SessionStore {
  constructor(private env: SessionEnv) {}

  private object = (owner: string, id: string): Stub => this.env.WORK_SESSION.get(this.env.WORK_SESSION.idFromName(`${owner}/${id}`));
  /** The ids of this account's deleted sessions. An id has no "/", so the names never meet. */
  private account = (owner: string): Stub => this.env.WORK_SESSION.get(this.env.WORK_SESSION.idFromName(owner));

  /** `sessions`: a scene that one of these already names may be recently deleted, as that session stays open too. */
  private async has(owner: string, projectId: string, sceneId: string | null, sessions: string[] = []) {
    const found = await this.env.DB.prepare(
      `SELECT 1 FROM projects p WHERE p.id = ?1 AND p.user_id = ?2 AND ${liveProject("p.id")}
         AND (?3 IS NULL OR EXISTS (SELECT 1 FROM scenes s WHERE s.id = ?3 AND s.project_id = ?1 AND s.user_id = ?2 AND ${liveScene("s.id")})
           OR EXISTS (SELECT 1 FROM project_chats c WHERE c.id IN (SELECT value FROM json_each(?4)) AND c.project_id = ?1 AND c.user_id = ?2 AND c.scene_id = ?3))`,
    ).bind(projectId, owner, sceneId, JSON.stringify(sessions)).first();
    if (!found) throw new SessionError("not-found");
  }

  private async open<T>(owner: string, id: string, act: (object: Stub) => Promise<Reply<T>>): Promise<{ session: Session; value: T }> {
    const row = await this.env.DB.prepare(`${OPEN} AND c.id = ?2`).bind(owner, id).first<Row>();
    if (!row) throw new SessionError("not-found");
    const reply = await act(this.object(owner, id));
    if ("problem" in reply) throw new SessionError(reply.problem);
    const { session, value } = reply;
    if (row.updated_at < session.lastActiveAt) {
      // The change is saved. If only the list cannot follow, that is no reason to report a failure.
      await this.env.DB.prepare("UPDATE project_chats SET state = ?1, waiting = ?2, updated_at = ?3, title = ?5 WHERE id = ?4 AND updated_at < ?3 AND user_id = ?6 AND state <> 'deleting'")
        .bind(session.state, Number(session.waiting), session.lastActiveAt, id, session.title, owner).run()
        .catch(() => console.error("A work session's row was not updated"));
    }
    // The database clears the scene of a session when the scene is deleted for good.
    return { session: { ...session, sceneId: row.scene_id }, value };
  }
  private value = async <T>(owner: string, id: string, act: (object: Stub) => Promise<Reply<T>>) => (await this.open(owner, id, act)).value;
  private session = async (owner: string, id: string, act: (object: Stub) => Promise<Reply<Session>>) => (await this.open(owner, id, act)).session;

  /** The row comes first, hidden, so that private text always has a row that leads to it. */
  private async place(owner: string, session: Session, messages: SessionMessage[] = [], carried?: Carried): Promise<Session> {
    const { DB } = this.env, { id, projectId, sceneId } = session;
    // A repeat finds its own row, and a fork its parent's.
    await this.has(owner, projectId, sceneId, session.parent ? [id, session.parent.sessionId] : [id]);
    const added = await DB.prepare(
      `INSERT INTO project_chats (id, project_id, user_id, title, created_at, updated_at, scene_id, origin, state, parent_id)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, 'starting', ?8) ON CONFLICT (id) DO NOTHING`,
    ).bind(id, projectId, owner, session.title, session.createdAt, sceneId, session.origin, session.parent?.sessionId ?? null).run();
    // A repeat finds its own row, also one that a stopped creation left. Any other row holds the id.
    // A title can change once the session exists, and a fork's with its parent, so the object compares those.
    const mine = added.meta.changes || await DB.prepare(`SELECT 1 FROM project_chats WHERE id = ? AND user_id = ? AND project_id = ?
        AND (title = ? OR state <> 'starting' OR origin = 'fork') AND scene_id IS ? AND origin = ?`)
      .bind(id, owner, projectId, session.title, sceneId, session.origin).first();
    if (!mine) throw new SessionError("conflict");
    const reply = await this.object(owner, id).make(owner, session, messages, carried) as Reply<Session>;
    if ("problem" in reply) {
      if (added.meta.changes) await DB.prepare("DELETE FROM project_chats WHERE id = ? AND user_id = ? AND state = 'starting'").bind(id, owner).run();
      throw new SessionError(reply.problem);
    }
    // From the object, because a repeat after a database restore finds a session that has moved on.
    const { title, state, waiting, createdAt, lastActiveAt } = reply.session;
    await DB.prepare("UPDATE project_chats SET title = ?, state = ?, waiting = ?, created_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND state = 'starting'")
      .bind(title, state, Number(waiting), createdAt, lastActiveAt, id, owner).run();
    return reply.value;
  }

  create(owner: string, input: Parameters<SessionStore["create"]>[1]) {
    const at = now();
    return this.place(owner, { ...input, origin: "new", state: "active", createdAt: at, lastActiveAt: at, generation: 0, clearedThrough: 0, parent: null,
      selected: [], running: [], waiting: false, model: null, usage: { turns: 0, inputTokens: 0, outputTokens: 0, credits: 0, bytes: 0 } });
  }
  get(owner: string, id: string) { return this.session(owner, id, (o) => o.get(owner)); }
  /** The ids whose name holds `part`. Read here, because the database takes É and é for two letters. */
  private async named(owner: string, part: string) {
    const { results } = await this.env.DB.prepare(`SELECT c.id, c.title ${MINE}`).bind(owner).all<{ id: string; title: string }>();
    return JSON.stringify(results.filter((r) => r.title.toLowerCase().includes(part.toLowerCase())).map((r) => r.id));
  }
  private async filter(owner: string, projectId: string | null, page?: SessionPage & { chats?: boolean }) {
    if (projectId !== null) await this.has(owner, projectId, null);
    // A restored database may hold rows of sessions that were deleted since.
    const deleted = JSON.stringify(await this.account(owner).forgotten());
    return [owner, projectId, deleted, page?.sceneId ?? null, page?.name ? await this.named(owner, page.name) : null, Number(page?.chats ?? false)];
  }
  private async rows(filter: (string | number | null)[], state: Session["state"], page?: SessionPage) {
    const { results } = await this.env.DB.prepare(
      `SELECT ${COLUMNS}, p.title AS project_title, s.title AS scene_title, s.id IS NOT NULL AND NOT (${liveScene("s.id")}) AS scene_deleted, c.parent_id,
         (SELECT f.title FROM project_chats f WHERE f.id = c.parent_id AND f.user_id = ?1 AND f.state <> 'deleting' AND f.id NOT IN (SELECT value FROM json_each(?3))) AS parent_title
       ${LISTED} AND c.state = ?7 AND (?8 IS NULL OR (c.updated_at, c.id) < (?8, ?9))
       ORDER BY c.updated_at DESC, c.id DESC LIMIT ?10`,
    ).bind(...filter, state, page?.after?.lastActiveAt ?? null, page?.after?.id ?? null, page?.limit ?? -1).all<ListedRow>();
    return results;
  }
  async list(owner: string, projectId: string | null, state: Session["state"], page?: SessionPage): Promise<SessionSummary[]> {
    return (await this.rows(await this.filter(owner, projectId, page), state, page)).map(summary);
  }
  /**
   * The list as a page shows it: with the names of project and scene, and how many there are in each state on all
   * pages. `chats` adds the project chats from before sessions. They are read and written by the project's routes only.
   */
  async listed(owner: string, projectId: string | null, state: Session["state"], page: SessionPage & { chats?: boolean }): Promise<Pick<SessionList, "items" | "counts">> {
    const filter = await this.filter(owner, projectId, page);
    const [rows, { results }] = await Promise.all([
      this.rows(filter, state, page),
      this.env.DB.prepare(`SELECT c.state, COUNT(*) AS n ${LISTED} GROUP BY c.state`).bind(...filter).all<{ state: Session["state"]; n: number }>(),
    ]);
    const counts = { active: 0, archived: 0 };
    for (const { state, n } of results) counts[state] = n;
    return { items: rows.map((r) => ({ ...summary(r), projectTitle: r.project_title, sceneTitle: r.scene_title, sceneDeleted: r.scene_deleted === 1,
      parent: r.parent_id === null ? null : { id: r.parent_id, title: r.parent_title } })), counts };
  }
  messages(owner: string, id: string, page: Parameters<SessionStore["messages"]>[2]) { return this.value(owner, id, (o) => o.messages(owner, page)); }
  rename(owner: string, id: string, title: string) { return this.session(owner, id, (o) => o.rename(owner, title)); }
  select(owner: string, id: string, refs: Parameters<SessionStore["select"]>[2]) { return this.session(owner, id, (o) => o.select(owner, refs)); }
  note(owner: string, id: string, message: Parameters<SessionStore["note"]>[2]) { return this.value(owner, id, (o) => o.note(owner, message)); }
  begin(owner: string, id: string, operation: Parameters<SessionStore["begin"]>[2], message: Parameters<SessionStore["begin"]>[3]) {
    return this.value(owner, id, (o) => o.begin(owner, operation, message));
  }
  start(owner: string, id: string, operationId: string, attempt: string) { return this.value(owner, id, (o) => o.start(owner, operationId, attempt)); }
  turns(owner: string, id: string, operationIds: string[]) { return this.value(owner, id, (o) => o.turns(owner, operationIds) as Promise<Reply<Turn[]>>); }
  cancel(owner: string, id: string, operationId: string) { return this.value(owner, id, (o) => o.cancel(owner, operationId) as Promise<Reply<Turn>>); }
  async finish(owner: string, id: string, operationId: string, result: Parameters<SessionStore["finish"]>[3], attempt?: string) {
    try {
      return await this.value(owner, id, (o) => o.finish(owner, operationId, result, attempt, false));
    } catch (e) {
      // Only "gone" means nobody waits. An outage is an error, so the caller keeps its files and asks again.
      if (!(e instanceof SessionError && e.problem === "not-found")) throw e;
    }
    // While the row is there the project may come back. The work must not run for ever then.
    const row = await this.env.DB.prepare("SELECT 1 FROM project_chats WHERE id = ? AND user_id = ? AND origin <> 'chat'").bind(id, owner).first();
    if (!row) return false;
    const reply = await this.object(owner, id).finish(owner, operationId, result, attempt, true);
    return "value" in reply && reply.value;
  }
  proposal(owner: string, id: string) { return this.value(owner, id, (o) => o.proposal(owner) as Promise<Reply<SessionProposal | null>>); }
  keepProposal(owner: string, id: string, proposal: Parameters<SessionStore["keepProposal"]>[2], message: Parameters<SessionStore["keepProposal"]>[3]) {
    return this.value(owner, id, (o) => o.keepProposal(owner, proposal, message));
  }
  settleProposal(owner: string, id: string, proposalId: string, outcome: Parameters<SessionStore["settleProposal"]>[3], message?: Parameters<SessionStore["settleProposal"]>[4]) {
    return this.session(owner, id, (o) => o.settleProposal(owner, proposalId, outcome, message));
  }
  pins(owner: string, id: string) { return this.value(owner, id, (o) => o.pins(owner) as Promise<Reply<SessionPin[]>>); }
  pin(owner: string, id: string, pin: Parameters<SessionStore["pin"]>[2]) { return this.value(owner, id, (o) => o.pin(owner, pin) as Promise<Reply<SessionPin>>); }
  async unpin(owner: string, id: string, pinId: string) { await this.open(owner, id, (o) => o.unpin(owner, pinId)); }
  ledger(owner: string, id: string) { return this.value(owner, id, (o) => o.ledger(owner)); }
  async record(owner: string, id: string, entry: LedgerEntry) { const checked = ledgerEntry.parse(entry); await this.open(owner, id, (o) => o.record(owner, checked)); }
  useApproval(owner: string, id: string, use: Parameters<SessionStore["useApproval"]>[2]) { return this.value(owner, id, (o) => o.useApproval(owner, use)); }
  draft(owner: string, id: string) { return this.value(owner, id, (o) => o.draft(owner)); }
  saveDraft(owner: string, id: string, draft: Parameters<SessionStore["saveDraft"]>[2]) { return this.value(owner, id, (o) => o.saveDraft(owner, draft)); }
  archive(owner: string, id: string) { return this.session(owner, id, (o) => o.archive(owner)); }
  reopen(owner: string, id: string) { return this.session(owner, id, (o) => o.reopen(owner)); }
  clear(owner: string, id: string, generation?: number) { return this.session(owner, id, (o) => o.clear(owner, generation)); }
  async fork(owner: string, id: string, input: Parameters<SessionStore["fork"]>[2]) {
    const { session, value } = await this.open(owner, id, (o) => o.messages(owner, { before: input.through + 1, limit: -1 })), at = now();
    const carried = await this.value(owner, id, (o) => o.carried(owner, input.through) as Promise<Reply<Carried>>);
    // Files stay with the parent, and a proposal waits in one session only.
    const copy = value.reverse().map((m) => ({ ...m, files: [], operationId: null,
      event: m.event?.kind === "proposal" ? { ...m.event, outcome: m.event.outcome ?? "set-aside" as const } : m.event }));
    return this.place(owner, { ...session, id: input.id, origin: "fork", state: "active", createdAt: at, lastActiveAt: at, running: [], waiting: false,
      clearedThrough: Math.min(session.clearedThrough, copy.length), parent: { sessionId: id, through: copy.length },
      usage: { turns: 0, inputTokens: 0, outputTokens: 0, credits: 0, bytes: 0 } }, copy, carried);
  }

  /** For the shared rules: the caller removes the files. */
  async remove(owner: string, id: string): Promise<string[]> {
    await this.removable(owner, id);
    return (await this.clearAway(owner, id, async () => {})).files;
  }
  /** Everything of a session with its files, and what to tell the person. Stopped anywhere, the same call finishes it, and so does `finishRemovals`. */
  async delete(owner: string, id: string, removeFiles: RemoveFiles): Promise<DeletedSession> {
    await this.removable(owner, id);
    // While its project is in Recently deleted, a session is closed like everything else in it.
    const closed = await this.env.DB.prepare(`SELECT 1 FROM project_chats WHERE id = ? AND user_id = ? AND NOT (${liveProject("project_chats.project_id")})`).bind(id, owner).first();
    if (closed) throw new SessionError("not-found");
    const { files, messages } = await this.clearAway(owner, id, removeFiles);
    return { sessionId: id, removed: { messages, files: files.length }, kept: [
      { what: "scene-changes", why: "Changes you applied stay in the scene, its takes and its history. They are named after the change, not in your words." },
      { what: "recovery-copies", why: "The storage can be put back to any moment of the last 30 days after a failure. The session's text leaves those copies after that." },
    ] };
  }
  private async removable(owner: string, id: string) {
    const row = await this.env.DB.prepare("SELECT 1 FROM project_chats WHERE id = ? AND user_id = ? AND origin <> 'chat'").bind(id, owner).first();
    if (!row && !(await this.object(owner, id).known())) throw new SessionError("not-found");
  }
  /** Mark, clear, remove the files, and drop the row last: while it is there, somebody can still find what is left to do. */
  private async clearAway(owner: string, id: string, removeFiles: RemoveFiles) {
    await this.account(owner).forget(id);
    await this.env.DB.prepare("UPDATE project_chats SET state = 'deleting' WHERE id = ? AND user_id = ?").bind(id, owner).run();
    const erased = await this.object(owner, id).erase(owner);
    // R2 takes at most 1000 at once.
    for (let i = 0; i < erased.files.length; i += 1000) await removeFiles(erased.files.slice(i, i + 1000));
    await this.env.DB.prepare("DELETE FROM project_chats WHERE id = ? AND user_id = ?").bind(id, owner).run();
    return erased;
  }

  /** Hourly: deletions that stopped half way and that nobody asked for again. In any order, so one that keeps failing holds up no other. */
  async finishRemovals(removeFiles: RemoveFiles): Promise<void> {
    const { results } = await this.env.DB.prepare("SELECT id, user_id FROM project_chats WHERE state = 'deleting' ORDER BY RANDOM() LIMIT 25").all<{ id: string; user_id: string }>();
    for (const { id, user_id } of results)
      await this.clearAway(user_id, id, removeFiles).catch(() => console.error("The deletion of a work session did not finish"));
  }

  /**
   * Every session of an account with all that is private in it, for the archive of
   * the account (#1118). Also those of a project in Recently deleted, like its
   * other records. One that is deleted during the download is left out.
   */
  async *everything(owner: string) {
    const { results } = await this.env.DB.prepare("SELECT id FROM project_chats WHERE user_id = ?1 AND origin <> 'chat' AND state NOT IN ('starting', 'deleting') AND id NOT IN (SELECT value FROM json_each(?2)) ORDER BY id")
      .bind(owner, JSON.stringify(await this.account(owner).forgotten())).all<{ id: string }>();
    for (const { id } of results) {
      const object = this.object(owner, id), kept = await object.kept(owner) as Reply<Kept>;
      if ("problem" in kept) continue;
      yield { ...kept.value, messages: async function* () {
        // Numbered from 1 without gaps.
        for (let from = 1; ; from += EXPORT_PAGE) {
          const page = await object.messages(owner, { before: from + EXPORT_PAGE, limit: EXPORT_PAGE }) as Reply<SessionMessage[]>;
          const found = "problem" in page ? [] : page.value.filter((m) => m.seq >= from).reverse();
          yield* found;
          if (found.length < EXPORT_PAGE) return;
        }
      } };
    }
  }

  /**
   * Before a project is deleted for good: the database drops the rows by itself
   * and would leave the private text with nothing pointing at it. Every owner's,
   * because a project can change hands.
   */
  async removeProject(projectId: string, removeFiles: RemoveFiles): Promise<void> {
    const { results } = await this.env.DB.prepare("SELECT id, user_id FROM project_chats WHERE project_id = ? AND origin <> 'chat'")
      .bind(projectId).all<{ id: string; user_id: string }>();
    for (const { id, user_id } of results) await this.clearAway(user_id, id, removeFiles);
  }
}
