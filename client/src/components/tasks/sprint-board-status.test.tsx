import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sprint } from "@shared/schema";
import { SprintBoardStatus, sprintBoardState } from "./sprint-board-status";

afterEach(cleanup);

const sprint = (over: Partial<Sprint> = {}): Sprint =>
  ({
    id: "sprint-synthetic-1",
    name: "Synthetic load-in sprint",
    startDate: "2026-12-01",
    endDate: "2026-12-31",
    status: "active",
    ...over,
  }) as Sprint;

describe("sprintBoardState (#356)", () => {
  it("is loading, not empty, before the first answer", () => {
    expect(sprintBoardState({ data: undefined, isLoading: true, isError: false })).toEqual({ kind: "loading" });
  });
  it("is an error, not empty, when the lookup fails", () => {
    expect(sprintBoardState({ data: undefined, isLoading: false, isError: true })).toEqual({ kind: "error" });
    expect(sprintBoardState({ data: [], isLoading: false, isError: true })).toEqual({ kind: "error" });
  });
  it("stays an error while a retry after a failure is in flight", () => {
    expect(sprintBoardState({ data: undefined, isLoading: true, isError: false, errorUpdateCount: 1 })).toEqual({ kind: "error" });
  });
  it("is empty only when the lookup answered with no active sprint", () => {
    expect(sprintBoardState({ data: [], isLoading: false, isError: false })).toEqual({ kind: "empty" });
    expect(
      sprintBoardState({ data: [sprint({ status: "planning" }), sprint({ id: "s2", status: "completed" })], isLoading: false, isError: false }),
    ).toEqual({ kind: "empty" });
  });
  it("picks the active sprint, even if a later refetch failed", () => {
    const active = sprint();
    expect(sprintBoardState({ data: [sprint({ id: "p", status: "planning" }), active], isLoading: false, isError: false })).toEqual({
      kind: "active",
      sprint: active,
    });
    expect(sprintBoardState({ data: [active], isLoading: false, isError: true }).kind).toBe("active");
  });
});

describe("SprintBoardStatus (#356)", () => {
  it("does not promise sprint creation and offers the Kanban board", () => {
    const onShowKanban = vi.fn();
    render(<SprintBoardStatus state="empty" onRetry={() => {}} onShowKanban={onShowKanban} />);
    expect(screen.getByRole("heading", { name: "No active sprint" })).toBeTruthy();
    expect(screen.queryByText(/create a new sprint/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /create|start|new sprint/i })).toBeNull();
    const action = screen.getByRole("button", { name: "Show Kanban board" });
    action.focus();
    expect(document.activeElement).toBe(action);
    fireEvent.click(action);
    expect(onShowKanban).toHaveBeenCalledTimes(1);
  });

  it("says it is loading, without the empty message", () => {
    render(<SprintBoardStatus state="loading" onRetry={() => {}} onShowKanban={() => {}} />);
    expect(screen.getByRole("status").textContent).toContain("Loading sprints");
    expect(screen.queryByText("No active sprint")).toBeNull();
  });

  it("reports a failed lookup with a retry and the Kanban board, without the empty message", () => {
    const onRetry = vi.fn();
    const onShowKanban = vi.fn();
    render(<SprintBoardStatus state="error" onRetry={onRetry} onShowKanban={onShowKanban} />);
    expect(screen.getByRole("alert").textContent).toContain("Sprints couldn't be loaded");
    expect(screen.queryByText("No active sprint")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Show Kanban board" }));
    expect(onShowKanban).toHaveBeenCalledTimes(1);
  });

  it("ignores a second activation while retrying and keeps focus on the button", () => {
    const onRetry = vi.fn();
    const { rerender } = render(<SprintBoardStatus state="error" onRetry={onRetry} onShowKanban={() => {}} />);
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    rerender(<SprintBoardStatus state="error" retrying onRetry={onRetry} onShowKanban={() => {}} />);
    const busy = screen.getByRole("button", { name: "Retrying…" });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(busy);
    fireEvent.click(busy);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
