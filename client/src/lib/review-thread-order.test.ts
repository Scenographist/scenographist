import { describe, expect, it } from "vitest";
import { mergeDecisions, supersedes } from "./review-thread-order";

const list = (...replies: number[]) => replies.map((n) => ({ replies: Array.from({ length: n }) }));
describe("review comments that arrive out of order (#138)", () => {
  it("a list with fewer comments never replaces a newer one", () => {
    expect(supersedes(list(0), list(0, 0))).toBe(false);
    expect(supersedes(list(1), list(2))).toBe(false);
    expect(supersedes(list(0, 0), list(0))).toBe(true);
    expect(supersedes([], [])).toBe(true);
  });
  it("the same comments replace what is shown when one was resolved, but not from a read that was overtaken", () => {
    expect(supersedes(list(1), list(1))).toBe(true);
    expect(supersedes(list(1), list(1), true)).toBe(false);
    expect(supersedes(list(2), list(1), true)).toBe(true);
  });
  it("shows each decision once, newest first, whatever order they came in", () => {
    const d = (decision: string, second: number) => ({ decision, reviewerName: "Ana", createdAt: `2026-12-25T10:00:0${second}.000Z` });
    const first = d("changes_requested", 1), later = d("approved", 2);
    expect(mergeDecisions([later], [first])).toEqual([later, first]);
    expect(mergeDecisions([first], [later])).toEqual([later, first]);
    expect(mergeDecisions([later, first], [later])).toEqual([later, first]);
    expect(mergeDecisions([], [])).toEqual([]);
  });
});
