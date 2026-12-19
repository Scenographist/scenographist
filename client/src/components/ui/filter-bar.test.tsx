// #154: one Filters button with a count, removable chips and undo, against
// synthetic choices only.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleShortcut, useShortcuts } from "@/lib/shortcuts";
import { FilterBar, UNDO_MS, activeFilters, chipText, type FilterGroup } from "./filter-bar";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function Harness({ initial = { type: "cad", room: "archive" } }: { initial?: Record<string, string> }) {
  const [type, setType] = useState(initial.type);
  const [room, setRoom] = useState(initial.room);
  const groups: FilterGroup[] = [
    {
      id: "type", label: "Type", groupLabel: "File type", value: type, defaultValue: "all", onChange: setType,
      options: [{ value: "all", label: "All", count: 12 }, { value: "cad", label: "3D & CAD", count: 7 }, { value: "images", label: "Images", count: 5 }],
    },
    {
      id: "room", label: "Room", value: room, defaultValue: "any", onChange: setRoom,
      options: [{ value: "any", label: "Any room" }, { value: "archive", label: "Room 2 · Archive, with a very long synthetic name" }],
    },
  ];
  return (
    <>
      <input aria-label="Search" defaultValue="rev B" />
      <FilterBar groups={groups} applyLabel="Show 7 files" shortcutId="test-filters" shortcutGroup="Test" testId="bar" />
      <p data-testid="state">{`${type}|${room}`}</p>
    </>
  );
}

function Commands() {
  const commands = useShortcuts();
  return <p data-testid="commands">{commands.map((c) => `${c.id}:${c.key}`).join(",")}</p>;
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("FilterBar", () => {
  it("counts active choices and names each chip with its group", () => {
    render(<Harness />);
    expect(screen.getByTestId("bar-open").textContent).toContain("Filters · 2 active");
    const chips = screen.getByRole("list", { name: "Active filters" });
    expect(chips.querySelectorAll("button")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Remove filter Type: 3D & CAD" })).toBeTruthy();
    // A long choice keeps its full text in the name and title; the chip truncates visually.
    const long = screen.getByTestId("bar-chip-room");
    expect(long.getAttribute("title")).toBe("Room: Room 2 · Archive, with a very long synthetic name");
    expect(screen.getByTestId("bar-clear")).toBeTruthy();
  });

  it("shows no count, chips or Clear all when nothing is active", () => {
    render(<Harness initial={{ type: "all", room: "any" }} />);
    expect(screen.getByTestId("bar-open").textContent).toBe("Filters");
    expect(screen.queryByRole("list", { name: "Active filters" })).toBeNull();
    expect(screen.queryByTestId("bar-clear")).toBeNull();
  });

  it("removes a chip by click or Delete, moves focus to the next chip then Filters, and undoes", () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId("bar-chip-type"));
    expect(screen.getByTestId("state").textContent).toContain("all|archive");
    expect(document.activeElement).toBe(screen.getByTestId("bar-chip-room"));
    expect(screen.getByRole("status").textContent).toContain("Filter removed");
    fireEvent.keyDown(screen.getByTestId("bar-chip-room"), { key: "Delete" });
    expect(screen.getByTestId("state").textContent).toContain("all|any");
    expect(document.activeElement).toBe(screen.getByTestId("bar-open"));
    // Undo restores the last removal and returns focus to Filters; search is untouched.
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByTestId("state").textContent).toContain("all|archive");
    expect(document.activeElement).toBe(screen.getByTestId("bar-open"));
    expect((screen.getByLabelText("Search") as HTMLInputElement).value).toBe("rev B");
  });

  it("Clear all is undoable, and the undo offer lapses after eight seconds", () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId("bar-clear"));
    expect(screen.getByTestId("state").textContent).toContain("all|any");
    expect(screen.getByRole("status").textContent).toContain("Filters cleared");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByTestId("state").textContent).toContain("cad|archive");
    fireEvent.click(screen.getByTestId("bar-clear"));
    act(() => { vi.advanceTimersByTime(UNDO_MS - 100); });
    expect(screen.queryByTestId("bar-undo")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.queryByTestId("bar-undo")).toBeNull();
  });

  it("opens one sheet with labelled radio groups and counts; Reset is undoable; closing keeps choices", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId("bar-open"));
    const sheet = await screen.findByRole("dialog", { name: "Filters" });
    expect(sheet.textContent).toContain("2 active");
    const type = screen.getByRole("radiogroup", { name: "File type" });
    const cad = screen.getByRole("radio", { name: "3D & CAD" });
    expect(cad.getAttribute("aria-checked")).toBe("true");
    expect(type.contains(cad)).toBe(true);
    expect(document.getElementById(cad.getAttribute("aria-describedby")!)?.textContent).toContain("7 results");
    fireEvent.click(screen.getByRole("radio", { name: "Images" }));
    expect(screen.getByTestId("state").textContent).toContain("images|archive");
    fireEvent.click(screen.getByTestId("bar-reset"));
    expect(screen.getByTestId("state").textContent).toContain("all|any");
    // Reset disables itself; focus moves to Undo inside the sheet, then back to Reset.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Undo" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(document.activeElement).toBe(screen.getByTestId("bar-reset"));
    expect(screen.getByTestId("state").textContent).toContain("images|archive");
    fireEvent.click(screen.getByTestId("bar-apply"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("state").textContent).toContain("images|archive");
  });

  it("arrows, Home and End move focus and choose at once, wrapping at the ends", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId("bar-open"));
    const cad = await screen.findByRole("radio", { name: "3D & CAD" });
    cad.focus();
    for (const [key, value] of [["ArrowDown", "images"], ["ArrowDown", "all"], ["ArrowUp", "images"], ["Home", "all"], ["End", "images"], ["ArrowLeft", "cad"]]) {
      fireEvent.keyDown(document.activeElement!, { key });
      expect(screen.getByTestId("state").textContent).toBe(`${value}|archive`);
      expect(document.activeElement?.getAttribute("value")).toBe(value);
    }
  });

  it("registers F to open Filters and a palette command to clear them", async () => {
    render(<><Harness /><Commands /></>);
    expect(screen.getByTestId("commands").textContent).toContain("test-filters-open:f");
    expect(screen.getByTestId("commands").textContent).toContain("test-filters-clear:");
    act(() => { handleShortcut(new KeyboardEvent("keydown", { key: "f" })); });
    expect(await screen.findByRole("dialog", { name: "Filters" })).toBeTruthy();
  });

  it("derives chips only from non-default choices", () => {
    const group = (value: string): FilterGroup => ({ id: "g", label: "Kind", value, defaultValue: "all", onChange: () => {}, options: [{ value: "all", label: "All" }, { value: "x", label: "Synthetic X" }] });
    expect(activeFilters([group("all")])).toHaveLength(0);
    expect(activeFilters([group("x")])).toHaveLength(1);
    expect(chipText(group("x"))).toBe("Kind: Synthetic X");
  });
});
