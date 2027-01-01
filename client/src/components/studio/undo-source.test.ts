import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { nextTail, undoSource, useUndoSource, type LastCommand } from "./undo-source";

const command: LastCommand = { id: "cmd_1", revision: 4, summary: "move Bench", undone: false, takeId: "take_2" };
const now = { revision: 4, canUndo: false, busy: false, command: command as LastCommand | null, tail: 4 };

it("undoes the command first while the scene shown is still older than it", () => {
  expect(undoSource({ ...now, revision: 3, canUndo: true })).toBe("command");
});

it("undoes a hand edit before the command it came after", () => {
  expect(undoSource({ ...now, revision: 5, canUndo: true, tail: 5 })).toBe("edit");
  expect(undoSource({ ...now, command: null, canUndo: true })).toBe("edit");
});

it("undoes the command at the last revision made here, once", () => {
  expect(undoSource(now)).toBe("command");
  expect(undoSource({ ...now, revision: 6, tail: 6 })).toBe("command");
  expect(undoSource({ ...now, command: { ...command, undone: true } })).toBeNull();
  // Not under an edit that is still being saved.
  expect(undoSource({ ...now, busy: true })).toBeNull();
});

it("is off after somebody else's revision, and with nothing to undo", () => {
  expect(undoSource({ ...now, revision: 5 })).toBeNull();
  expect(undoSource({ ...now, command: null })).toBeNull();
});

it("follows our own revisions, and never passes somebody else's", () => {
  const start = { command: "cmd_1", at: 4, seen: 4 };
  const ours = nextTail(start, 5, true);
  expect(ours).toEqual({ command: "cmd_1", at: 5, seen: 5 });
  const theirs = nextTail(ours, 6, false);
  expect(theirs).toEqual({ command: "cmd_1", at: 5, seen: 6 });
  // An edit of ours on top of theirs, undone again: the command stays out of reach.
  expect(nextTail(theirs, 7, true)).toEqual({ command: "cmd_1", at: 5, seen: 7 });
});

it("makes one Undo of both: edit, then the command, then off with the reason Redo is off", () => {
  const undo = vi.fn(async () => {}), undoCommand = vi.fn(async () => {});
  const edits = (canUndo: boolean, canRedo: boolean) => ({ canUndo, canRedo, pending: false, unsaved: null, undo });
  const { result, rerender } = renderHook((p: { edits: ReturnType<typeof edits>; revision: number; command: LastCommand; currentTakeId?: string }) =>
    useUndoSource(p.edits, { revision: p.revision, currentTakeId: p.currentTakeId ?? null }, p.command, false, undoCommand), { initialProps: { edits: edits(false, false), revision: 4, command } });
  expect(result.current).toMatchObject({ canUndo: true, undoNote: "Undo the applied request: move Bench", redoNote: undefined });
  // Paid work goes on whatever is undone, so the tooltip says so before it is pressed.
  rerender({ edits: edits(false, false), revision: 4, command: { ...command, credits: 30 } });
  expect(result.current.undoNote).toBe("Undo the applied request: move Bench. The paid work it started goes on, and Undo does not give back its 30 credits.");
  rerender({ edits: edits(true, false), revision: 5, command });
  expect(result.current.undoNote).toBe("Undo your last hand edit");
  void result.current.undo();
  expect([undo.mock.calls.length, undoCommand.mock.calls.length]).toEqual([1, 0]);
  rerender({ edits: edits(false, true), revision: 6, command });
  void result.current.undo();
  expect(undoCommand).toHaveBeenCalledWith("cmd_1");
  rerender({ edits: edits(false, false), revision: 7, command: { ...command, undone: true } });
  expect(result.current).toMatchObject({ canUndo: false, redoNote: "An undone request cannot be redone. Ask for it again." });
});

it("counts the command's own take as part of it, and no other revision", () => {
  const edits = { canUndo: false, canRedo: false, pending: false, unsaved: null, undo: async () => {} };
  const at = (steps: { revision: number; currentTakeId: string | null }[]) => {
    const { result, rerender } = renderHook((scene: { revision: number; currentTakeId: string | null }) => useUndoSource(edits, scene, command, false, async () => {}), { initialProps: steps[0] });
    for (const step of steps.slice(1)) rerender(step);
    return result.current.canUndo;
  };
  expect(at([{ revision: 3, currentTakeId: "take_1" }, { revision: 4, currentTakeId: "take_1" }, { revision: 5, currentTakeId: "take_2" }])).toBe(true);
  // The take came after somebody else's edit, or the next revision is theirs.
  expect(at([{ revision: 4, currentTakeId: "take_1" }, { revision: 6, currentTakeId: "take_2" }])).toBe(false);
  expect(at([{ revision: 4, currentTakeId: "take_1" }, { revision: 5, currentTakeId: "take_1" }])).toBe(false);
});

it("counts a size accepted here, which leaves no step to undo, as our own revision", () => {
  const edits = (own: boolean) => ({ canUndo: false, canRedo: false, own, pending: false, unsaved: null, undo: async () => {} });
  const { result, rerender } = renderHook((p: { own: boolean; revision: number }) => useUndoSource(edits(p.own), { revision: p.revision, currentTakeId: null }, command, false, async () => {}), { initialProps: { own: false, revision: 4 } });
  rerender({ own: true, revision: 5 });
  expect(result.current.canUndo).toBe(true);
  rerender({ own: false, revision: 6 });
  expect(result.current.canUndo).toBe(false);
});
