import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { drawingDocument, type DrawAction } from "@shared/drawing/document";
import { drawnRooms, withDrawnRooms, type RoomDraft } from "@shared/drawing/rooms";
import { DrawnRooms } from "./drawn-rooms";

afterEach(cleanup);
const box = (x: number, y: number, ex: number, ey: number): DrawAction => ({ type: "rectangle", points: [{ x, y }], endPoint: { x: ex, y: ey }, color: "#000000", strokeWidth: 3, erase: false });
const circle: DrawAction = { ...box(700, 500, 720, 500), type: "circle" };
const plan = [box(0, 0, 200, 100), box(300, 0, 600, 150), circle];
const sketch = (key: string, strokes = plan) => ({ key, name: `Sketch ${key}`, strokes });
const plinth: RoomDraft["rows"][number] = { element: "Plinth", type: "set", quantity: 1, size: { width: 1, depth: 1, height: 1 }, material: "", sourcePhrase: null, source: null, assumed: true };
const start: RoomDraft = { rows: [plinth], proposal: null };

function show({ sketches = [sketch("a")], draft = start, disabled = false } = {}) {
  const seen = vi.fn<(next: RoomDraft) => void>();
  function Page() {
    const [now, setNow] = useState(draft);
    return <DrawnRooms sketches={sketches} draft={now} units="metric" disabled={disabled} onChange={(next) => { seen(next); setNow(next); }} />;
  }
  render(<Page />);
  return { seen, last: () => seen.mock.lastCall![0] };
}
const type = (name: string | RegExp, text: string) => { const input = screen.getByLabelText<HTMLInputElement>(name); input.focus(); fireEvent.change(input, { target: { value: text } }); return input; };
/** Enter leaves the field, as in the browser. */
const enter = (input: HTMLInputElement) => fireEvent.keyDown(input, { key: "Enter" });
const press = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const add = () => { type(/real length/, "10"); press(/Add these 2 rooms/); };

describe("finding rooms", () => {
  it("says what it found and adds nothing before a length is given", () => {
    const { seen } = show();
    expect(screen.getByText(/2 rooms found · 1 other mark is left out/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Add these/ }).disabled).toBe(true);
    expect(screen.queryByLabelText("Sizes with this length")).toBeNull();
    expect(seen).not.toHaveBeenCalled();
  });
  it("shows the sizes as the length is typed, for the chosen room and side", () => {
    show();
    type(/real length/, "10");
    expect(screen.getByLabelText("Sizes with this length").textContent).toBe("Room 1 · 10.0 m × 5.0 mRoom 2 · 15.0 m × 7.5 m");
    fireEvent.change(screen.getByLabelText("Room"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Side"), { target: { value: "depth" } });
    expect(screen.getByLabelText("Sizes with this length").textContent).toBe("Room 1 · 13.3 m × 6.7 mRoom 2 · 20.0 m × 10.0 m");
  });
  it("holds Add for a length that cannot be read or makes a room impossible", () => {
    show();
    for (const [text, alert] of [["ten", null], ["9000", /too large/]] as const) {
      type(/real length/, text);
      expect(screen.getByRole<HTMLButtonElement>("button", { name: /Add these/ }).disabled).toBe(true);
      if (alert) expect(screen.getByRole("alert").textContent).toMatch(alert);
    }
  });
  it("says when a drawing has no room, and offers the other one", () => {
    show({ sketches: [sketch("b", [circle]), sketch("a")] });
    expect(screen.getByText(/No rooms found/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    fireEvent.change(screen.getByLabelText("Drawing"), { target: { value: "a" } });
    expect(screen.getByText(/2 rooms found/)).toBeTruthy();
  });
  it("is not there without a sketch, but keeps rooms added before a reload changeable", () => {
    const { seen } = show({ sketches: [] });
    expect(screen.queryByTestId("drawn-rooms")).toBeNull();
    cleanup();
    const drawn = withDrawnRooms(null, drawnRooms(drawingDocument(plan, null))!.rooms, { room: 0, side: "width", metres: 10 }).proposal;
    const { last } = show({ sketches: [], draft: { rows: [plinth], proposal: drawn } });
    enter(type("Height of Drawn room 1", "3"));
    expect(last().rows).toHaveLength(2);
    press(/Take back/);
    expect(last().rows).toEqual([plinth]);
    expect(screen.getByText("The rooms are taken back.")).toBeTruthy();
    expect(seen).not.toHaveBeenCalled();
  });
});

describe("heights and taking back", () => {
  it("adds the rooms without a height or a part, and goes to the first height", () => {
    const { last } = show();
    add();
    expect(last().rows).toEqual([plinth]);
    expect(last().proposal!.rooms.map((r) => r.height.basis)).toEqual(["unresolved", "unresolved"]);
    expect(document.activeElement).toBe(screen.getByLabelText("Height of Drawn room 1"));
    expect(screen.getByLabelText<HTMLInputElement>("Height of Drawn room 1").value).toBe("");
  });
  it("makes one part when a height is given, and goes on to the next height", () => {
    const { last } = show();
    add();
    enter(type("Height of Drawn room 1", "3.5"));
    expect(last().rows[1]).toEqual({ element: "Drawn room 1", type: "set", quantity: 1, size: { width: 10, depth: 5, height: 3.5 }, assumedSize: { depth: 5 }, material: "", sourcePhrase: null, source: null, assumed: true });
    expect(last().rows).toHaveLength(2);
    expect(screen.getByTestId("room-drawn-1-row").textContent).toBe("Part 2");
    expect(document.activeElement).toBe(screen.getByLabelText("Height of Drawn room 2"));
  });
  it("takes the rooms and their parts back, and leaves the rest", () => {
    const { last } = show();
    add();
    enter(type("Height of Drawn room 2", "3"));
    press(/Take back these rooms and their part/);
    expect(last()).toEqual({ rows: [plinth], proposal: { version: 1, rooms: [], objects: [], ambience: [], cues: [] } });
    expect(screen.getByRole("button", { name: /Add these 2 rooms/ })).toBeTruthy();
    expect(screen.getByTestId("drawn-rooms").contains(document.activeElement)).toBe(true);
  });
  it("does not empty the list", () => {
    const { seen } = show({ draft: { rows: [], proposal: null } });
    add();
    enter(type("Height of Drawn room 1", "3"));
    const calls = seen.mock.calls.length, back = screen.getByRole<HTMLButtonElement>("button", { name: /Take back/ });
    expect(back.disabled).toBe(true);
    expect(screen.getByText(/the list cannot be empty/)).toBeTruthy();
    fireEvent.click(back);
    expect(seen).toHaveBeenCalledTimes(calls);
  });
  it("is held while the list is busy", () => {
    show({ disabled: true });
    expect(screen.getByLabelText<HTMLInputElement>(/real length/).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Add these/ }).disabled).toBe(true);
  });
});
