/**
 * Which review comments to show when answers arrive out of order (#138).
 *
 * Every write, live message and read carries the whole list. Two writes at once can be
 * delivered in the reverse order, and a read can be overtaken by a message. Comments are
 * only ever added (resolving marks one), so a list with fewer of them is always older.
 */
interface Listed { replies: readonly unknown[] }
const size = (threads: readonly Listed[]) => threads.reduce((n, t) => n + 1 + t.replies.length, 0);

/**
 * True when `next` may replace what is shown. `overtaken`: `next` answers a read that was
 * sent before the shown list arrived, so it only counts when it holds more.
 */
export const supersedes = (next: readonly Listed[], shown: readonly Listed[], overtaken = false) =>
  overtaken ? size(next) > size(shown) : size(next) >= size(shown);

interface Decided { decision: string; reviewerName: string; createdAt: string }
const same = (a: Decided, b: Decided) => a.createdAt === b.createdAt && a.reviewerName === b.reviewerName && a.decision === b.decision;
/** Decisions from both, once each, newest first. One can arrive as a reply, a live message and in a read. */
export function mergeDecisions<T extends Decided>(shown: readonly T[], next: readonly T[]): T[] {
  return [...next, ...shown.filter((d) => !next.some((n) => same(n, d)))].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}
