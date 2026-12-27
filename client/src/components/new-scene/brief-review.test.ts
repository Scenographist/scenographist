import { expect, it } from "vitest";
import { THREE_ROOM_BRIEF } from "@shared/deterministic-breakdown";
import { missingWords, readListed, reviewActions } from "./brief-review";

const offer = { unanswered: false, started: null, listed: false, paid: false, longEnough: true };

it("offers the first way that fits as the main one, and the others after it", () => {
  expect(reviewActions(offer)).toEqual(["manual"]);
  expect(reviewActions({ ...offer, paid: true })).toEqual(["paid", "manual"]);
  expect(reviewActions({ ...offer, listed: true })).toEqual(["listed", "manual"]);
  expect(reviewActions({ ...offer, listed: true, paid: true })).toEqual(["listed", "paid", "manual"]);
  // Too short to be read is never the main button.
  expect(reviewActions({ ...offer, paid: true, longEnough: false })).toEqual(["manual", "paid"]);
});

it("holds the main place while it is not known whether the paid reading is offered, and only where that would be the main button", () => {
  const checking = { ...offer, checking: true };
  expect(reviewActions(checking)).toEqual(["checking", "manual"]);
  expect(reviewActions({ ...checking, listed: true })).toEqual(["listed", "manual"]);
  expect(reviewActions({ ...checking, longEnough: false })).toEqual(["manual"]);
  expect(reviewActions({ ...checking, started: "same" })).toEqual(["open", "another"]);
});

it("a started list comes before anything that would take its place", () => {
  const all = { ...offer, listed: true, paid: true };
  expect(reviewActions({ ...all, started: "same" })).toEqual(["open", "another"]);
  expect(reviewActions({ ...all, started: "other" })).toEqual(["another", "open"]);
  expect(reviewActions({ ...all, started: "reading" })).toEqual(["open"]);
  expect(reviewActions({ ...all, started: "same", unanswered: true })).toEqual(["retry"]);
});

it("reads listed lines, and names the one that cannot be read", () => {
  expect(readListed(THREE_ROOM_BRIEF)).toEqual({ listed: true, problem: null });
  expect(readListed(THREE_ROOM_BRIEF.replace("6m x 4m x 3m", "6 x 4 x 3")).problem).toMatch(/^Line 2: .*Missing dimensions stay unresolved/);
  for (const prose of ["", "A dark hall with one bench.", "Either oak | or ash."]) expect(readListed(prose)).toEqual({ listed: false, problem: null });
});

it("names only the checks that did not pass, and none for a list of sizes", () => {
  expect(missingWords("A stage with a ring truss.", false).map((check) => check.key)).toEqual(["length", "scale"]);
  expect(missingWords(THREE_ROOM_BRIEF, true)).toEqual([]);
});
