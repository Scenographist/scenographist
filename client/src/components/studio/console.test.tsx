import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioConsole } from "./console";

afterEach(cleanup);

it("an applied rail row offers undo with its scope and a second action that opens the new take", () => {
  const undo = vi.fn(),
    open = vi.fn();
  const row = {
    time: "2026-12-08T10:00:00.000Z",
    message: "rail · move Ring truss · Take 5",
    failed: false,
    action: { label: "undo", run: undo, note: "reverts only this command's operations" },
    more: [{ label: "open Take 5", run: open }],
  };
  const { rerender } = render(<StudioConsole rows={[row]} />);
  expect(screen.getByText("reverts only this command's operations")).toBeTruthy();
  const buttons = screen.getAllByRole("button");
  expect(buttons.map((b) => b.textContent)).toEqual(["undo", "open Take 5"]);
  // Both are real buttons, so Tab reaches them.
  buttons[1].focus();
  expect(document.activeElement).toBe(buttons[1]);
  fireEvent.click(buttons[1]);
  expect(open).toHaveBeenCalled();
  fireEvent.click(buttons[0]);
  expect(undo).toHaveBeenCalled();

  rerender(<StudioConsole rows={[{ ...row, action: { ...row.action, label: "undone", disabled: true } }]} />);
  expect((screen.getByRole("button", { name: "undone" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "open Take 5" }) as HTMLButtonElement).disabled).toBe(false);
});

it("shows the empty state with no rows", () => {
  render(<StudioConsole rows={[]} />);
  expect(screen.getByText("No operations in this session.")).toBeTruthy();
});
