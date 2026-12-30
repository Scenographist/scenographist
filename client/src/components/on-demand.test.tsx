import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { onDemand } from "./on-demand";

afterEach(cleanup);
type Props = { open: boolean; onOpenChange: (open: boolean) => void };
const Sheet = ({ open }: Props) => <p>{open ? "Sheet open" : "Sheet closed"}</p>;
const dialog = { open: (p: Props) => p.open, close: (p: Props) => p.onOpenChange(false) };

it("downloads a dialog the first time it opens, and keeps it so that it can close", async () => {
  const load = vi.fn(async () => Sheet), Part = onDemand<Props>({ part: "Export", load, dialog }), change = vi.fn();
  const view = render(<Part open={false} onOpenChange={change} />);
  expect(load).not.toHaveBeenCalled();
  expect(view.container.innerHTML).toBe("");
  view.rerender(<Part open onOpenChange={change} />);
  expect(screen.getByRole("status").textContent).toBe("Opening Export…");
  await screen.findByText("Sheet open");
  view.rerender(<Part open={false} onOpenChange={change} />);
  expect(screen.getByText("Sheet closed")).toBeTruthy();
  // Another page of the same visit gets it at once.
  view.unmount();
  render(<Part open onOpenChange={change} />);
  expect(screen.getByText("Sheet open")).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(1);
});

it("says that a download failed, and tries again in place or when it is opened again", async () => {
  const load = vi.fn<() => Promise<ComponentType<Props>>>().mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(Sheet);
  const Part = onDemand<Props>({ part: "Export", load, dialog }), change = vi.fn();
  const view = render(<Part open onOpenChange={change} />);
  expect((await screen.findByRole("alert")).textContent).toContain("Export could not load. Nothing was changed.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(screen.getByRole("status").textContent).toBe("Opening Export…");
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(change).toHaveBeenCalledWith(false);
  view.rerender(<Part open={false} onOpenChange={change} />);
  await new Promise((done) => setTimeout(done, 20));
  // Closed means closed: nothing is shown and nothing is downloaded.
  expect(view.container.innerHTML).toBe("");
  expect(load).toHaveBeenCalledTimes(2);
  view.rerender(<Part open onOpenChange={change} />);
  await screen.findByText("Sheet open");
  expect(screen.queryByRole("alert")).toBeNull();
});
