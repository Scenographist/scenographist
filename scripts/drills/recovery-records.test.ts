import { test } from "node:test";
import assert from "node:assert/strict";
import type { RestoreRecords, WithdrawalEntry } from "../../shared/withdrawal-history";
import { prepareIsolatedRestore } from "./recovery-fence";
import { planReopen, reopenProblems, type RestoredState } from "./recovery-reopen";
import { readdirSync, readFileSync } from "node:fs";
import { fromRecords, type Decisions, type RestorePoint } from "./recovery-records";

const day = (n: number) => new Date(Date.UTC(2026, 5, n)).toISOString();
const entry = (sequence: number, kind: WithdrawalEntry["kind"], id: string, more: Partial<WithdrawalEntry> = {}): WithdrawalEntry =>
  ({ sequence, kind, id, change: "withdrawn", askedAt: day(12), settledAt: day(12), ...more });
const file = (id: string) => `users/u/projects/p/files/${id}`;

const backup = { projectId: "p", revision: 9, sceneDigest: "b".repeat(64), historyThrough: 5, media: [file("a"), file("b")], grants: ["review-link:l", "api-token:t"] };
const point: RestorePoint = { userId: "u", takenAt: day(10), closedAt: day(20), revisionsKeptSince: day(1) };
const records = (entries: WithdrawalEntry[], more: Partial<RestoreRecords> = {}): RestoreRecords => ({
  readAt: day(21), history: { entries, prunedThrough: 3, through: 3 + entries.length },
  coverage: { since: day(2), last: day(20) }, issuedRevisions: { s: 12 }, ...more,
});
const usual = [entry(4, "file", "a", { projectId: "p" }), entry(5, "review-link", "l")];
const scenes = [{ id: "s", revision: 9 }];
const run = (r = records(usual), p: Partial<RestorePoint> = {}, decisions?: Decisions, restored = scenes) => fromRecords(backup, { ...point, ...p }, r, restored, decisions);
const missing = (...args: Parameters<typeof run>) => { const out = run(...args); return out.state === "held" ? out.missing : []; };
function verified(entries: WithdrawalEntry[], decisions?: Decisions) {
  const out = run(records(entries), {}, decisions);
  if (out.state !== "read") throw new Error(out.missing.join());
  return prepareIsolatedRestore(out.backup, {
    projectId: "p", generation: 1, preparedBy: "a", verifiedBy: "b", approvedBy: "c", evidenceFreshUntil: 30, ...out.history,
  }, backup.sceneDigest, 10);
}

test("applies every entry still in the record, even one noted before the backup", () => {
  const out = verified([...usual, entry(6, "scene", "x", { projectId: "p" }), entry(7, "chat", "c"), entry(8, "task", "k")]);
  assert(out.state === "verified");
  assert.deepEqual([out.media, out.grants, out.deletedScenes, out.deletedChats, out.deletedTasks],
    [[file("b")], ["api-token:t"], ["x"], ["c"], ["k"]]);
});

test("the last entry decides, and another project's entries do not count", () => {
  const out = verified([entry(4, "file", "a", { projectId: "p" }), entry(5, "file", "a", { projectId: "p", change: "returned" }),
    entry(6, "file", "b", { projectId: "other" }), entry(7, "project", "other")]);
  assert(out.state === "verified");
  assert.deepEqual(out.media, backup.media);
  assert.equal(verified([entry(4, "project", "p"), entry(5, "task", "k")]).state, "held");
});

test("holds on a gap, an extra entry or a record shorter than at the backup", () => {
  assert.deepEqual(missing(), []);
  assert.deepEqual(missing(records([], { history: { entries: [usual[1]], prunedThrough: 3, through: 5 } })), ["entry 4 of the withdrawal record"]);
  assert.deepEqual(missing(records([], { history: { entries: [usual[0]], prunedThrough: 3, through: 5 } })), ["entry 5 of the withdrawal record"]);
  assert.deepEqual(missing(records([], { history: { entries: [...usual, entry(6, "task", "k")], prunedThrough: 3, through: 5 } })),
    ["a withdrawal record without extra entries"]);
  assert.deepEqual(missing(records([usual[0]])), ["a withdrawal record at least as long as when the backup was taken"]);
});

test("holds unless recording covers the backup, the closing and the retention time", () => {
  const since = "a withdrawal record that was on since before the backup", hourly = "an hourly run of the withdrawal record after closing";
  assert.deepEqual(missing(records(usual, { coverage: null })), [since, hourly]);
  assert.deepEqual(missing(records(usual, { coverage: { since: day(11), last: day(20) } })), [since]);
  assert.deepEqual(missing(records(usual, { coverage: { since: day(2), last: day(19) } })), [hourly]);
  assert.deepEqual(missing(records(usual, { readAt: day(101) })), ["a backup younger than 90 days"]);
  assert.deepEqual(missing(records(usual, { readAt: day(19) })), ["a backup time, a closing time and a reading time, in that order"]);
  assert.equal(missing(undefined, { takenAt: "yesterday" }).length > 0, true);
});

test("an unconfirmed deletion waits for a person, and the answer is followed", () => {
  const open = [entry(4, "file", "a", { projectId: "p", settledAt: null }), entry(5, "file", "z", { projectId: "other", settledAt: null })];
  assert.deepEqual(missing(records(open)), ["a decision on entry 4: was file a deleted?"]);
  const media = (d: Decisions) => { const out = verified(open, d); return out.state === "verified" && out.media; };
  assert.deepEqual(media({ 4: "withdrawn" }), [file("b")]);
  assert.deepEqual(media({ 4: "kept" }), backup.media);
  // An upload that may not have been stored is the same question.
  const upload = [entry(4, "file", "a", { projectId: "p" }), entry(5, "file", "a", { projectId: "p", change: "returned", settledAt: null })];
  assert.deepEqual(missing(records(upload)), ["a decision on entry 5: was file a deleted?"]);
  // A later entry already says what happened.
  assert.deepEqual(missing(records([open[0], entry(5, "file", "a", { projectId: "p", change: "returned" })])), []);
});

test("takes the highest revision from the coordinator, or from a backup newer than the release", () => {
  const revision = (issued: Record<string, number | null>) => {
    const out = run(records(usual, { issuedRevisions: issued }));
    return out.state === "read" ? out.sceneRevisions : out.missing;
  };
  assert.deepEqual(revision({ s: 12 }), { s: 12 });
  assert.deepEqual(revision({ s: null }), { s: 9 });
  assert.deepEqual(revision({ s: 9 }), { s: 9 });
  assert.deepEqual(revision({ s: 8 }), ["the highest revision of scene s: its coordinator says 8, below the backup's 9"]);
  assert.deepEqual(revision({}), ["an answer from the coordinator of scene s"]);
  assert.deepEqual(missing(undefined, { revisionsKeptSince: day(11) }), ["a backup taken after the highest revision was kept"]);
});

test("stays closed while admin access that was revoked works again", () => {
  const out = run(records([...usual, entry(6, "admin-grant", "g")]));
  assert(out.state === "read");
  assert.deepEqual(out.adminGrants, ["g"]);
  const restore = verified([...usual, entry(6, "admin-grant", "g")]);
  assert(restore.state === "verified");
  const state = (adminGrants: string[]): RestoredState => ({ scenes: [], chats: [], tasks: [], media: { [file("b")]: "x" }, grants: [], adminGrants,
    unfinishedJobs: [], unfinishedExports: [], sessions: 0, recoveryLinks: 0, briefDraft: null });
  const plan = planReopen(restore, state(["g", "other"]), { [file("b")]: "x" },
    { sceneRevisions: {}, briefDraftVersion: 0, briefDraftDiscarded: false, neverDispatched: [], revokedAdminGrants: out.adminGrants }, day(21));
  assert(plan.state === "ready");
  assert.deepEqual(reopenProblems(plan, state(["g", "other"])), ["admin grant g still works"]);
  assert.deepEqual(reopenProblems(plan, state(["other"])), []);
});

/**
 * The records are only worth something if they are not taken back with the
 * database. Cloudflare rewinds an object only when its own code asks for it.
 */
test("no Worker code can put a live record or coordinator back to an earlier time", () => {
  const files = readdirSync("worker", { recursive: true, encoding: "utf8" }).filter(f => f.endsWith(".ts") && !f.startsWith("test"));
  assert(files.length > 50);
  for (const f of files) assert.doesNotMatch(readFileSync(`worker/${f}`, "utf8"), /RestoreBookmark|getBookmarkForTime/, f);
});
