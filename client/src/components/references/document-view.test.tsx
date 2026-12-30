import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { DocumentView } from "./document-view";

afterEach(cleanup);
const url = "/api/projects/p/files/f";
const open = () => {
  render(<DocumentView url={url} region={{ left: 0.5, top: 0.5, right: 1, bottom: 1 }} place="Marked area: bottom right." />);
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open picture" }));
  return within(screen.getByRole("dialog", { name: "The original picture" }));
};

it("opens the app's own file with the place marked, enlarges it around the mark and fits it again", () => {
  const view = open();
  expect(view.getByRole("img", { name: "Reference picture" }).getAttribute("src")).toBe(url);
  expect(view.getByText("Marked area: bottom right.")).toBeTruthy();
  expect(view.getByTestId("source-mark").style.left).toBe("50%");
  const frame = view.getByRole("region", { name: "The picture" });
  for (const [key, value] of Object.entries({ scrollWidth: 1200, clientWidth: 400, scrollHeight: 800, clientHeight: 300 }))
    Object.defineProperty(frame, key, { value });
  fireEvent.click(view.getByRole("button", { name: "Enlarge" }));
  expect([frame.scrollLeft, frame.scrollTop]).toEqual([700, 450]);
  fireEvent.click(view.getByRole("button", { name: "Fit the picture" }));
  expect(view.getByRole("button", { name: "Enlarge" })).toBeTruthy();
});

it("says so when the picture cannot be opened, with no mark or Enlarge left over", () => {
  const view = open();
  fireEvent.error(view.getByRole("img"));
  expect(view.getByRole("alert").textContent).toBe("The picture could not be opened.");
  expect(view.queryByTestId("source-mark")).toBeNull();
  expect(view.queryByRole("button", { name: "Enlarge" })).toBeNull();
});
