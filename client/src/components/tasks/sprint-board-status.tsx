import { AlertCircle, LayoutGrid, RotateCw, Target } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Sprint } from "@shared/schema";

export type SprintBoardState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "empty" }
  | { kind: "active"; sprint: Sprint };

/**
 * What the Scrum view should show. A lookup that is still running or that
 * failed is not the same as having no active sprint (#356): treating both as
 * "No active sprint" tells the user something that may be untrue.
 */
export function sprintBoardState(query: {
  data: Sprint[] | undefined;
  isLoading: boolean;
  isError: boolean;
  /** TanStack Query's count of failed fetches. A retry after a failure with no
   * data goes back to "pending", which must not swap the error (and its focused
   * Try again button) for a loading skeleton. */
  errorUpdateCount?: number;
}): SprintBoardState {
  if (query.data === undefined) {
    if (query.isError || (query.errorUpdateCount ?? 0) > 0) return { kind: "error" };
    return { kind: "loading" };
  }
  const sprint = query.data.find((s) => s.status === "active");
  if (sprint) return { kind: "active", sprint };
  // Stale data plus a failed refetch still counts as a failed lookup.
  if (query.isError) return { kind: "error" };
  return { kind: "empty" };
}

/**
 * The Scrum view when there is no active sprint to show. Scenographist has no
 * way to create or start a sprint (only GET /api/sprints exists), so the empty
 * state explains that and offers the one real next step, the Kanban board,
 * instead of promising "Create a new sprint".
 */
export function SprintBoardStatus({
  state,
  retrying = false,
  onRetry,
  onShowKanban,
}: {
  state: Exclude<SprintBoardState["kind"], "active">;
  retrying?: boolean;
  onRetry: () => void;
  onShowKanban: () => void;
}) {
  if (state === "loading") {
    return (
      <div role="status" className="space-y-4 p-4" data-testid="sprint-board-loading">
        <span className="sr-only">Loading sprints…</span>
        <Skeleton className="h-36 w-full rounded-xl" />
        <Skeleton className="h-16 w-full rounded-xl" />
      </div>
    );
  }

  const showKanban = (
    <Button
      variant={state === "empty" ? "default" : "outline"}
      className="gap-2"
      onClick={onShowKanban}
      data-testid="button-sprint-show-kanban"
    >
      <LayoutGrid className="h-4 w-4" />
      Show Kanban board
    </Button>
  );

  if (state === "error") {
    return (
      <div className="flex flex-col items-center justify-center px-4 py-16 text-center" data-testid="sprint-board-error">
        <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-muted">
          <AlertCircle className="h-8 w-8 text-destructive" />
        </div>
        <div role="alert">
          <h3 className="mb-2 text-lg font-medium">Sprints couldn't be loaded</h3>
          <p className="max-w-sm text-muted-foreground">
            Your tasks are unchanged. Try again, or keep working on the Kanban board.
          </p>
        </div>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          {/* aria-disabled, not disabled, so focus stays on the button while it retries. */}
          <Button
            className="gap-2"
            aria-disabled={retrying || undefined}
            onClick={() => {
              if (!retrying) onRetry();
            }}
            data-testid="button-sprint-retry"
          >
            <RotateCw className={retrying ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
            {retrying ? "Retrying…" : "Try again"}
          </Button>
          {showKanban}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center px-4 py-16 text-center" data-testid="sprint-board-empty">
      <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-muted">
        <Target className="h-8 w-8 text-muted-foreground" />
      </div>
      <h3 className="mb-2 text-lg font-medium">No active sprint</h3>
      <p className="max-w-sm text-muted-foreground">
        Sprints can't be started in Scenographist yet. Your tasks are on the Kanban board, where you can add and move
        them.
      </p>
      <div className="mt-6">{showKanban}</div>
    </div>
  );
}
