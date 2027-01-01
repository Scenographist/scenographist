/**
 * One Undo for two sources: hand edits, kept as steps in this browser, and
 * applied requests ("Ask"), which the server reverses. Applying a request
 * moves the revision, which ends the hand-edit steps, so without this the
 * button would be dead right after Apply.
 */
import { useRef } from "react";

export interface LastCommand {
  id: string;
  /** The revision its batch made. */
  revision: number;
  summary: string;
  undone: boolean;
  /** What its regenerations cost: Undo reverses the scene, not those. */
  credits?: number;
  /** The take saved with it. Making that take the current one is a revision of its own, right after the batch. */
  takeId: string | null;
}
/** The last revision made on this page since the command, and the last one shown. */
export interface Tail {
  command: string;
  at: number;
  seen: number;
}

/** `mine`: this page made the shown revision, by a hand edit, by accepting a size or by saving the command's take. The tail
 * never passes a revision somebody else made, not even with a later edit of ours. */
export function nextTail(tail: Tail, revision: number, mine: boolean): Tail {
  return {
    command: tail.command,
    at: mine && revision > tail.at && tail.seen <= tail.at ? revision : tail.at,
    seen: Math.max(tail.seen, revision),
  };
}

/** What Undo reverses now, or null when it is off. */
export function undoSource(now: { revision: number; canUndo: boolean; busy: boolean; command: LastCommand | null; tail: number }): "command" | "edit" | null {
  const command = now.command && !now.command.undone ? now.command : null;
  // The reply to Apply can arrive before its revision does: the steps shown are older than the command.
  if (command && now.revision < command.revision) return now.busy ? null : "command";
  if (now.canUndo) return "edit";
  // The server would reverse it under an edit still being saved.
  return command && !now.busy && now.revision === now.tail ? "command" : null;
}

/** What Undo leaves as it is, for a request that also started paid work. */
export const paidNote = (credits = 0) => credits > 0 ? `The paid work it started goes on, and Undo does not give back its ${credits} credits.` : "";

interface Edits {
  canUndo: boolean;
  canRedo: boolean;
  /** The shown revision was made here, with or without a step to undo. */
  own?: boolean;
  pending: boolean;
  unsaved: unknown;
  undo: () => Promise<void>;
}
/** The hand-edit history with applied requests in it. */
export function useUndoSource(edits: Edits, scene: { revision: number; currentTakeId: string | null }, command: LastCommand | null, undoing: boolean, undoCommand: (id: string) => Promise<void>) {
  const { revision } = scene, tail = useRef<Tail | null>(null);
  if (!command) tail.current = null;
  else {
    if (tail.current?.command !== command.id) tail.current = { command: command.id, at: command.revision, seen: command.revision };
    const ownTake = revision === command.revision + 1 && !!command.takeId && scene.currentTakeId === command.takeId;
    tail.current = nextTail(tail.current, revision, edits.canUndo || edits.canRedo || !!edits.own || ownTake);
  }
  const source = undoSource({ revision, canUndo: edits.canUndo, busy: edits.pending || !!edits.unsaved || undoing, command, tail: tail.current?.at ?? -1 });
  return {
    canUndo: !!source,
    undo: source === "command" && command ? () => undoCommand(command.id) : edits.undo,
    undoNote: source === "command" ? [`Undo the applied request: ${command!.summary || "last request"}`, paidNote(command!.credits)].filter(Boolean).join(". ") : source === "edit" ? "Undo your last hand edit" : undefined,
    redoNote: command?.undone && !edits.canRedo && !edits.canUndo ? "An undone request cannot be redone. Ask for it again." : undefined,
  };
}
