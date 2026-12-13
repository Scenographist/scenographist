import { useEffect, useRef, type SyntheticEvent } from "react";
import { CheckCircle2, Circle, Eye, MoreHorizontal, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { TaskStatus } from "@shared/schema";
import { taskStatusInfo } from "@shared/schema";

export const taskMoveStatuses: TaskStatus[] = ["backlog", "todo", "in-progress", "review", "done"];

const statusIcons: Record<TaskStatus, React.ReactNode> = {
  backlog: <Circle className="h-4 w-4 text-muted-foreground" />,
  todo: <Circle className="h-4 w-4 text-blue-500" />,
  "in-progress": <Timer className="h-4 w-4 text-yellow-500" />,
  review: <Eye className="h-4 w-4 text-purple-500" />,
  done: <CheckCircle2 className="h-4 w-4 text-green-500" />,
};

// The task card spreads dnd-kit's sortable listeners (onPointerDown and
// onKeyDown) over the whole card. React delivers events from the portalled
// menu through the component tree, so without this a press on "Move to Done"
// starts a drag of the card, dnd-kit swallows the click that follows, and the
// menu never selects (#359). Stopping propagation here keeps the menu's own
// handlers intact while the card never sees the press.
const isolate = (event: SyntheticEvent) => event.stopPropagation();

// A move puts the card in another column, which remounts it, so the trigger
// that had focus is gone. The new card's menu claims focus when it mounts.
const FOCUS_WINDOW_MS = 5000;
let pendingFocus: { taskId: string; at: number } | null = null;

export function claimPendingTaskMenuFocus(taskId: string, now = Date.now()): boolean {
  if (!pendingFocus || pendingFocus.taskId !== taskId) return false;
  const fresh = now - pendingFocus.at <= FOCUS_WINDOW_MS;
  pendingFocus = null;
  return fresh;
}

export function TaskMoveMenu({
  taskId,
  taskTitle,
  status,
  onMove,
}: {
  taskId: string;
  taskTitle: string;
  status: TaskStatus;
  onMove: (taskId: string, status: TaskStatus) => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (claimPendingTaskMenuFocus(taskId)) triggerRef.current?.focus();
  }, [taskId]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          variant="ghost"
          size="icon"
          className="shrink-0 size-6"
          aria-label={`Actions for ${taskTitle}`}
          data-testid={`button-task-menu-${taskId}`}
          onPointerDown={isolate}
          onKeyDown={isolate}
        >
          <MoreHorizontal className="h-3 w-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onPointerDown={isolate} onKeyDown={isolate}>
        {taskMoveStatuses.map((target) => (
          <DropdownMenuItem
            key={target}
            disabled={target === status}
            onSelect={() => {
              pendingFocus = { taskId, at: Date.now() };
              onMove(taskId, target);
            }}
            className="gap-2"
            data-testid={`menuitem-task-move-${taskId}-${target}`}
          >
            {statusIcons[target]}
            Move to {taskStatusInfo[target].name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
