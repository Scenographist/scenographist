import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { BriefReferenceAssertion, BriefReferenceLocator } from "@shared/brief-reference-evidence";
import { SourceRegion } from "./source-region";

afterEach(cleanup);
const fileId = "a".repeat(64), region = { left: 0.1, top: 0.2, right: 0.6, bottom: 0.5 };
const show = (locator: BriefReferenceLocator, brief = "", status: BriefReferenceAssertion["status"] = "suggested") =>
  render(<SourceRegion projectId="p" brief={brief} assertion={{ id: "s", digest: fileId, draftRevision: 1, status, confidence: "unverified",
    outputIds: ["o"], locator, intent: { role: "context", description: "x" } }} />).container;

it("underlines the exact words, shortens long text and keeps brief text inert", () => {
  const brief = `${"a".repeat(80)}<b>2.2 m</b>${"c".repeat(80)}`, start = brief.indexOf("2.2 m");
  const view = show({ kind: "brief-text", start, end: start + 5 }, brief);
  expect(view.querySelector("mark")!.textContent).toBe("2.2 m");
  expect(view.querySelector("b")).toBeNull();
  expect(view.textContent).toBe(`…${"a".repeat(57)}<b>2.2 m</b>${"c".repeat(56)}…`);
});

it("does not cut a character pair at either end of the shown text", () => {
  const brief = `${"🎭".repeat(40)}x2 mx${"🎭".repeat(40)}`, start = brief.indexOf("2 m");
  expect(show({ kind: "brief-text", start, end: start + 3 }, brief).textContent).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
});

it("shows no place for an excerpt whose brief has changed", () => {
  for (const [brief, status] of [["new words here", "needs-review"], ["ab", "suggested"]] as const) {
    const view = show({ kind: "brief-text", start: 0, end: 5 }, brief, status);
    expect(view.querySelector("mark")).toBeNull();
    expect(view.textContent).toContain("The brief changed since this was read");
    cleanup();
  }
});

it("says where the area is in words, and says so when the picture cannot be opened", () => {
  show({ kind: "image", fileId, region });
  expect(screen.getByTestId("source-mark").style.width).toBe("50%");
  expect(screen.getByText("Marked area: 10% to 60% from the left, 20% to 50% from the top.")).toBeTruthy();
  fireEvent.error(screen.getByRole("img", { name: "Reference picture" }));
  expect(screen.getByText("The picture could not be opened.")).toBeTruthy();
  expect(screen.queryByTestId("source-mark")).toBeNull();
});

it("opens a PDF at its page, and names a model part", () => {
  show({ kind: "pdf", fileId, page: 3, region });
  expect(screen.getByRole("link", { name: "Open page 3" }).getAttribute("href")).toBe(`/api/projects/p/files/${fileId}#page=3`);
  // The page is drawn, and its reader loaded, only once it is opened here.
  expect(screen.getByRole("button", { name: "View page 3 here" })).toBeTruthy();
  cleanup();
  expect(show({ kind: "glb", fileId, node: 4, frame: { up: "Y", handedness: "right", unit: "m" } }).textContent).toBe("Model part 4, read in metres with Y up.");
});
