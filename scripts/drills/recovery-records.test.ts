import { test } from "node:test";
import assert from "node:assert/strict";
import type { RestoreRecords, WithdrawalEntry } from "../../shared/withdrawal-history";
import { prepareIsolatedRestore } from "./recovery-fence";
import { planReopen, reopenProblems, type RestoredState } from "./recovery-reopen";
import { readdirSync, readFileSync } from "node:fs";
import { fromRecords, type Decisions, type HighestRevisions, type RestorePoint } from "./recovery-records";

const day = (n: number) => new Date(Date.UTC(2026, 5, n)).toISOString();
const entry = (sequence: number, kind: WithdrawalEntry["kind"], id: string, more: Partial<WithdrawalEntry> = {}): WithdrawalEntry =>
  ({ sequence, kind, id, change: "withdrawn", askedAt: day(12), settledAt: day(12), ...more });
const file = (id: string) => `users/u/projects/p/files/${id}`;

const backup = { projectId: "p", revision: 9, sceneDigest: "b".repeat(64), historyThrough: 5, media: [file("a"), file("b")], grants: ["review-link:l", "api-token:t"] };
const point: RestorePoint = { userId: "u", takenAt: day(10), closedAt: day(20), revisionsKeptSince: day(1) };
const records = (entries: WithdrawalEntry[], more: Partial<RestoreRecords> = {}): RestoreRecords => ({
  readAt: day(21), history: { entries, prunedThrough: 3, through: 3 + entries.length },
  coverage: { since: day(2), last: day(20) }, witnessedThrough: null, issuedRevisions: { s: 12 }, editedScenes: ["s"], registeredScenes: ["s"], liveRevisions: null, liveNewest: null, recentlyDeleted: null, ...more,
});
const usual = [entry(4, "file", "a", { projectId: "p" }), entry(5, "review-link", "l")];
const scenes = [{ id: "s", revision: 9, editedAt: day(9) as string | null }];
const run = (r = records(usual), p: Partial<RestorePoint> = {}, decisions?: Decisions, restored = scenes, highest?: HighestRevisions) => fromRecords(backup, { ...point, ...p }, r, restored, decisions, highest);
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

test("a deleted package stays deleted with its files, and a revoked package link stays revoked", () => {
  const packaged = "users/u/exports/gone/engine/scene.glb", kept = "users/u/exports/kept/engine/scene.glb";
  const out = fromRecords({ ...backup, media: [packaged, kept], grants: ["package-link:open", "package-link:ended", "estimate-link:over"] }, point,
    records([entry(4, "export-package", "gone"), entry(5, "package-link", "ended"), entry(6, "estimate-link", "over")]), scenes);
  assert(out.state === "read");
  const restore = prepareIsolatedRestore(out.backup, {
    projectId: "p", generation: 1, preparedBy: "a", verifiedBy: "b", approvedBy: "c", evidenceFreshUntil: 30, ...out.history,
  }, backup.sceneDigest, 10);
  assert(restore.state === "verified");
  assert.deepEqual([restore.media, restore.grants, restore.deletedPackages], [[kept], ["package-link:open"], ["gone"]]);
  const plan = planReopen(restore, {
    scenes: [], chats: [], tasks: [], media: { [packaged]: "x", [kept]: "y" }, grants: ["package-link:open", "package-link:ended", "estimate-link:over"],
    unfinishedJobs: [], unfinishedExports: [], fileChecks: [], proposals: [], adminGrants: [], sessions: 0, recoveryLinks: 0, briefDraft: null,
  }, { [kept]: "y" }, { sceneRevisions: {}, briefDraftVersion: 0, briefDraftDiscarded: false, neverDispatched: [], revokedAdminGrants: [], revokedChecks: [] }, "now");
  assert(plan.state === "ready");
  assert.deepEqual(plan.deleteMedia, [packaged]);
  for (const [sql, id] of [["DELETE FROM export_packages WHERE id = ?", "gone"], ["UPDATE package_share_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", "ended"],
    ["UPDATE estimate_share_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", "over"]])
    assert(plan.statements.some(x => x.sql === sql && x.params.at(-1) === id), sql);
});

test("the last entry decides, and another project's entries do not count", () => {
  const out = verified([entry(4, "file", "a", { projectId: "p" }), entry(5, "file", "a", { projectId: "p", change: "returned" }),
    entry(6, "file", "b", { projectId: "other" }), entry(7, "project", "other")]);
  assert(out.state === "verified");
  assert.deepEqual(out.media, backup.media);
  assert.equal(verified([entry(4, "project", "p"), entry(5, "task", "k")]).state, "held");
  // A deleted account holds back each of its projects, like a deleted project does.
  assert.equal(verified([entry(4, "account", "u"), entry(5, "task", "k")]).state, "held");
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

/** What each witness says about scene s, which the backup has at 9. */
function revision(more: Partial<RestoreRecords>, highest?: HighestRevisions, editedAt: string | null = day(9)) {
  const out = run(records(usual, more), {}, undefined, [{ id: "s", revision: 9, editedAt }], highest);
  return out.state === "read" ? out.sceneRevisions.s : out.missing;
}
const never = { issuedRevisions: { s: null }, editedScenes: [], registeredScenes: [] };

test("takes the highest revision from the coordinator, or from the backup when nothing was edited since recording began", () => {
  assert.equal(revision({}), 12);
  assert.equal(revision({ issuedRevisions: { s: 9 } }), 9);
  // Never edited, or last edited before recording began.
  assert.equal(revision(never, undefined, null), 9);
  assert.equal(revision(never, undefined, day(1)), 9);
  assert.deepEqual(revision({ issuedRevisions: {} }), ["an answer from the coordinator of scene s"]);
  assert.deepEqual(missing(undefined, { revisionsKeptSince: day(11) }), ["a backup taken after the highest revision was kept"]);
});

test("a coordinator that lost its number does not pass for an unedited scene", () => {
  const lost = "the highest revision of scene s: it was edited while recording was on, and its coordinator has no number";
  assert.deepEqual(revision({ issuedRevisions: { s: null }, registeredScenes: [] }), [lost]);
  // An interrupted first edit leaves the same evidence, and is held the same way.
  assert.deepEqual(revision({ issuedRevisions: { s: null } }, undefined, null), [lost]);
  assert.deepEqual(revision({ issuedRevisions: { s: 8 } }), ["the highest revision of scene s: its coordinator says 8, below the backup's 9"]);
  // The replaced database, while it can be read, is one more witness.
  assert.deepEqual(revision({ issuedRevisions: { s: 10 }, liveRevisions: { s: 12 } }),
    ["the highest revision of scene s: its coordinator says 10, below the replaced database's 12"]);
  assert.deepEqual(revision({ ...never, liveRevisions: { s: 12 } }, undefined, null),
    ["the highest revision of scene s: the replaced database has 12, and its coordinator has no number"]);
  assert.equal(revision({ liveRevisions: { s: 12 } }), 12);
  // Deleted there for good: the record must say so, or one of the two is not what it is taken for.
  assert.deepEqual(revision({ liveRevisions: {} }), ["the real replaced database, or a complete withdrawal record: scene s is not in that database, and the record has no deletion of it"]);
  const withEntry = (e: WithdrawalEntry) => run(records([...usual, e], { liveRevisions: {} }), {}, undefined, [{ id: "s", revision: 9, editedAt: day(9) }]);
  for (const e of [entry(6, "scene", "s", { projectId: "p" }), entry(6, "project", "p")]) assert.equal(withEntry(e).state, "read");
  // Nor does an upload back, or a person who says it was kept, explain why it is missing there.
  assert.equal(withEntry(entry(6, "scene", "s", { projectId: "p", change: "returned" })).state, "held");
  const kept = run(records([...usual, entry(6, "scene", "s", { projectId: "p", settledAt: null })], { liveRevisions: {} }), {}, { 6: "kept" }, [{ id: "s", revision: 9, editedAt: day(9) }]);
  assert.match(kept.state === "held" ? kept.missing.join() : "", /^the real replaced database, or a complete withdrawal record/);
});

test("a person's number is used only when a coordinator lost its own, and never below what is known", () => {
  const lost = { issuedRevisions: { s: null }, registeredScenes: [], liveRevisions: { s: 11 } };
  assert.equal(revision(lost, { s: 11 }), 11);
  assert.equal(revision(lost, { s: 40 }), 40);
  for (const s of [10, 11.5, Number.NaN, -1]) assert.equal(typeof revision(lost, { s }), "object", String(s));
  assert.equal(revision({}, { s: 40 }), 12);
});

test("a withdrawal record that lost its list is held, whatever a person says about the scene", () => {
  const by = (who: string) => [`a complete withdrawal record: ${who} shows scene s was edited while recording was on, and the record does not`];
  assert.deepEqual(revision({ editedScenes: [] }, { s: 40 }), by("its coordinator"));
  // Both lost: the backup's own history still shows the edit.
  assert.deepEqual(revision(never, { s: 40 }), by("the backup"));
});

test("stays closed while admin access that was revoked works again", () => {
  const out = run(records([...usual, entry(6, "admin-grant", "g")]));
  assert(out.state === "read");
  assert.deepEqual(out.adminGrants, ["g"]);
  const restore = verified([...usual, entry(6, "admin-grant", "g")]);
  assert(restore.state === "verified");
  const state = (adminGrants: string[]): RestoredState => ({ scenes: [], chats: [], tasks: [], media: { [file("b")]: "x" }, grants: [], adminGrants,
    unfinishedJobs: [], unfinishedExports: [], fileChecks: [], proposals: [], sessions: 0, recoveryLinks: 0, briefDraft: null });
  const plan = planReopen(restore, state(["g", "other"]), { [file("b")]: "x" },
    { sceneRevisions: {}, briefDraftVersion: 0, briefDraftDiscarded: false, neverDispatched: [], revokedChecks: [], revokedAdminGrants: out.adminGrants }, day(21));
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

test("holds when the record is shorter than its witness saw, or its reader is too old to say", () => {
  assert.deepEqual(missing(records(usual, { witnessedThrough: 5 })), []);
  assert.deepEqual(missing(records(usual, { witnessedThrough: 4 })), []);
  assert.deepEqual(missing(records(usual, { witnessedThrough: 7 })), ["a complete withdrawal record: it ends at entry 5, and its witness saw entry 7"]);
  assert.equal(missing(records(usual, { witnessedThrough: undefined } as never)).length, 1);
});
