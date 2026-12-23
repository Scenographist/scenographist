import { expect, it } from "vitest";
import { briefLengthRefusal, briefLongEnough, countWords } from "../../shared/brief-policy";

it("needs twelve words, however they are spaced", () => {
  const words = (n: number) => Array(n).fill("word").join(" \n\t ");
  expect([0, 1, 11, 12, 13].map((n) => briefLongEnough(words(n)))).toEqual([false, false, false, true, true]);
  expect(countWords("  one\ttwo \n three ")).toBe(3);
  expect(briefLengthRefusal(words(1))).toBe("Too short to break down: 1 word, and at least 12 are needed.");
  // Characters alone never pass: the older rule let 30 through.
  expect(briefLongEnough("x".repeat(200))).toBe(false);
  expect(briefLengthRefusal(words(12))).toBeNull();
});
