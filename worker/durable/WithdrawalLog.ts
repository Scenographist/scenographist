import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import {
  WITHDRAWAL_RETENTION_DAYS, type Coverage, type WithdrawalEntry, type WithdrawalHistory, type WithdrawalTarget,
} from "../../shared/withdrawal-history";

/**
 * What an account has deleted or revoked (#548), kept outside D1 so that a
 * database restore cannot undo it. One object per account, named by user id.
 * Holds ids and times only. See docs/withdrawal-record.md.
 */
const DAY = 86_400_000;
/** Longer than this without an hourly sweep and revocations may have been missed. */
export const COVERAGE_GAP_DAYS = 2;
/** The one object that says since when every account has been recorded. */
export const COVERAGE_OBJECT = "coverage";
/** A second object per account, which holds one number. User ids contain no colon. */
export const witnessObject = (userId: string) => `witness:${userId}`;

type Row = {
  seq: number; kind: WithdrawalTarget["kind"]; id: string; project_id: string;
  change: WithdrawalEntry["change"]; asked_at: string; settled_at: string | null;
};

export class WithdrawalLog extends DurableObject<Env> {
  /** Created on first use. */
  private get sql() {
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS entries (
      seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, id TEXT NOT NULL, project_id TEXT NOT NULL,
      change TEXT NOT NULL, asked_at TEXT NOT NULL, settled_at TEXT)`);
    this.ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS entries_target ON entries (kind, id, project_id)");
    // A table, not key-value storage, so that a database export is readable.
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    return this.ctx.storage.sql;
  }
  private latest(t: WithdrawalTarget): Row | undefined {
    return this.sql.exec<Row>(
      "SELECT * FROM entries WHERE kind = ? AND id = ? AND project_id = ? ORDER BY seq DESC LIMIT 1", t.kind, t.id, t.projectId ?? "",
    ).toArray()[0];
  }
  private read(key: string): string | null {
    return this.sql.exec<{ value: string }>("SELECT value FROM state WHERE key = ?", key).toArray()[0]?.value ?? null;
  }
  private write(key: string, value: string | number) {
    this.sql.exec("INSERT INTO state VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, String(value));
  }
  private number(key: string) { return Number(this.read(key) ?? 0); }
  private append(t: WithdrawalTarget, change: Row["change"], at: string, settledAt: string | null): number {
    const seq = this.number("through") + 1;
    // A newer entry decides, so an unconfirmed older one for the same target has no question left.
    this.sql.exec("UPDATE entries SET settled_at = ? WHERE kind = ? AND id = ? AND project_id = ? AND settled_at IS NULL",
      at, t.kind, t.id, t.projectId ?? "");
    this.sql.exec("INSERT INTO entries VALUES (?, ?, ?, ?, ?, ?, ?)", seq, t.kind, t.id, t.projectId ?? "", change, at, settledAt);
    this.write("through", seq);
    this.prune();
    return seq;
  }
  /** Drop old entries from the front only, so what is left has no gap. An unconfirmed one stays, and so does all after it. */
  private prune() {
    const cutoff = new Date(Date.now() - WITHDRAWAL_RETENTION_DAYS * DAY).toISOString();
    const keep = this.sql.exec<{ seq: number }>(
      "SELECT MIN(seq) AS seq FROM entries WHERE settled_at IS NULL OR settled_at >= ?", cutoff).one().seq;
    const through = keep === null ? this.number("through") : keep - 1;
    if (through <= this.number("prunedThrough")) return;
    this.sql.exec("DELETE FROM entries WHERE seq <= ?", through);
    this.write("prunedThrough", through);
  }

  /** Before a deletion. A retry of an unconfirmed one gets the same entry. */
  ask(target: WithdrawalTarget): number {
    const last = this.latest(target);
    if (last?.change === "withdrawn" && !last.settled_at) return last.seq;
    return this.append(target, "withdrawn", new Date().toISOString(), null);
  }
  /** After it. */
  settle(sequence: number): void {
    this.sql.exec("UPDATE entries SET settled_at = ? WHERE seq = ? AND settled_at IS NULL", new Date().toISOString(), sequence);
  }
  /** Already withdrawn, as a revocation is. Recording it again changes nothing. Returns the last entry. */
  withdrawn(targets: WithdrawalTarget[]): number {
    const at = new Date().toISOString();
    for (const target of targets) {
      const last = this.latest(target);
      if (last?.change !== "withdrawn") this.append(target, "withdrawn", at, at);
      else if (!last.settled_at) this.settle(last.seq);
    }
    return this.number("through");
  }
  /** Before a withdrawn target exists again; settle it after. Null when there is nothing to record. */
  returning(target: WithdrawalTarget): number | null {
    const last = this.latest(target);
    if (last?.change === "returned" && !last.settled_at) return last.seq;
    if (last?.change !== "withdrawn") return null;
    return this.append(target, "returned", new Date().toISOString(), null);
  }
  /**
   * A scene is about to be edited for the first time since recording began. Its
   * coordinator then keeps the highest revision; this keeps the fact that there
   * is one, so a coordinator that lost it does not look like an unedited scene.
   */
  sceneEdited(id: string): void {
    this.sql.exec("CREATE TABLE IF NOT EXISTS edited_scenes (id TEXT PRIMARY KEY, at TEXT NOT NULL)");
    this.sql.exec("INSERT INTO edited_scenes VALUES (?, ?) ON CONFLICT(id) DO NOTHING", id, new Date().toISOString());
  }
  editedScenes(): string[] {
    this.sql.exec("CREATE TABLE IF NOT EXISTS edited_scenes (id TEXT PRIMARY KEY, at TEXT NOT NULL)");
    return this.sql.exec<{ id: string }>("SELECT id FROM edited_scenes ORDER BY id").toArray().map(r => r.id);
  }
  history(): WithdrawalHistory {
    const entries = this.sql.exec<Row>("SELECT * FROM entries ORDER BY seq").toArray().map((r): WithdrawalEntry => ({
      sequence: r.seq, kind: r.kind, id: r.id, ...(r.project_id ? { projectId: r.project_id } : {}),
      change: r.change, askedAt: r.asked_at, settledAt: r.settled_at,
    }));
    return { entries, through: this.number("through"), prunedThrough: this.number("prunedThrough") };
  }

  /**
   * On an account's witness object only: the record had reached this entry. A
   * record later put back in time on its own is then shorter than its witness.
   */
  witness(sequence: number): void {
    if (sequence > this.number("witnessed")) this.write("witnessed", sequence);
  }
  /** On the witness object only. Null when it has seen nothing. */
  witnessed(): number | null { return this.number("witnessed") || null; }

  /** On the coverage object only. */
  covered(): Coverage | null {
    const since = this.read("since"), last = this.read("last");
    return since && last ? { since, last } : null;
  }
  /** Hourly, on the coverage object only: recording is on and revocations are caught up, or it is off. */
  cover(recording: boolean, at: string): Coverage | null {
    const since = this.read("since"), last = this.read("last");
    if (!recording) {
      if (since) this.sql.exec("DELETE FROM state WHERE key IN ('since', 'last')");
      return null;
    }
    const unbroken = since && last && Date.parse(at) - Date.parse(last) <= COVERAGE_GAP_DAYS * DAY;
    const next = { since: unbroken ? since : at, last: at };
    this.write("since", next.since);
    this.write("last", next.last);
    return next;
  }
}
