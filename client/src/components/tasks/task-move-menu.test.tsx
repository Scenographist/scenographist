import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import type { TaskStatus } from "@shared/schema";
import { claimPendingTaskMenuFocus, TaskMoveMenu } from "./task-move-menu";

afterEach(cleanup);

// The same arrangement as the Tasks board: the sortable listeners are spread
// over the whole card and the menu sits inside it.
function Card({ status, onMove }: { status: TaskStatus; onMove: (id: string, s: TaskStatus) => void }) {
  const { attributes, listeners, setNodeRef } = useSortable({ id: "task-1" });
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} data-testid="card">
      <span>Synthetic hang plot</span>
      <TaskMoveMenu taskId="task-1" taskTitle="Synthetic hang plot" status={status} onMove={onMove} />
    </div>
  );
}

function Board({
  status = "backlog",
  onMove = () => {},
  onDragStart = () => {},
}: {
  status?: TaskStatus;
  onMove?: (id: string, s: TaskStatus) => void;
  onDragStart?: () => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  return (
    <DndContext sensors={sensors} onDragStart={onDragStart}>
      <SortableContext items={["task-1"]}>
        <Card status={status} onMove={onMove} />
      </SortableContext>
    </DndContext>
  );
}

const press = { button: 0, isPrimary: true, pointerId: 1, pointerType: "mouse", clientX: 5, clientY: 5 };

function openMenu() {
  const trigger = screen.getByRole("button", { name: "Actions for Synthetic hang plot" });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter", code: "Enter" });
  return trigger;
}

describe("TaskMoveMenu inside a sortable card (#359)", () => {
  it("names the trigger after the task", () => {
    render(<Board />);
    expect(screen.getByTestId("button-task-menu-task-1").getAttribute("aria-label")).toBe(
      "Actions for Synthetic hang plot",
    );
  });

  it("a pointer press on the trigger or a menu item never starts a card drag", () => {
    const onDragStart = vi.fn();
    render(<Board onDragStart={onDragStart} />);
    fireEvent.pointerDown(screen.getByTestId("button-task-menu-task-1"), press);
    // The first press opens the menu, as Radix intends.
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("menuitem", { name: /Move to Done/ }), press);
    expect(onDragStart).not.toHaveBeenCalled();
  });

  it("Enter on the trigger opens the menu without starting a keyboard drag", () => {
    const onDragStart = vi.fn();
    render(<Board onDragStart={onDragStart} />);
    openMenu();
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(onDragStart).not.toHaveBeenCalled();
  });

  it("a pointer click on Move to Done moves the task once and closes the menu", () => {
    const onMove = vi.fn();
    render(<Board onMove={onMove} />);
    openMenu();
    const item = screen.getByRole("menuitem", { name: /Move to Done/ });
    fireEvent.pointerDown(item, press);
    fireEvent.pointerUp(item, press);
    fireEvent.click(item);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith("task-1", "done");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keyboard Enter on a menu item moves the task once", () => {
    const onMove = vi.fn();
    render(<Board onMove={onMove} />);
    openMenu();
    const item = screen.getByRole("menuitem", { name: /Move to Review/ });
    item.focus();
    fireEvent.keyDown(item, { key: "Enter", code: "Enter" });
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith("task-1", "review");
  });

  it("the task's current column is not offered as a move", () => {
    const onMove = vi.fn();
    render(<Board status="backlog" onMove={onMove} />);
    openMenu();
    const current = screen.getByRole("menuitem", { name: /Move to Backlog/ });
    expect(current.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(current);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("the remounted card's trigger takes focus after a move", () => {
    const { unmount } = render(<Board onMove={() => {}} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /Move to Done/ }));
    unmount();
    render(<Board status="done" />);
    expect(document.activeElement).toBe(screen.getByTestId("button-task-menu-task-1"));
  });

  it("a stale focus claim expires", () => {
    render(<Board onMove={() => {}} />);
    openMenu();
    act(() => {
      fireEvent.click(screen.getByRole("menuitem", { name: /Move to Done/ }));
    });
    expect(claimPendingTaskMenuFocus("task-1", Date.now() + 60_000)).toBe(false);
    expect(claimPendingTaskMenuFocus("task-1")).toBe(false);
  });
});
