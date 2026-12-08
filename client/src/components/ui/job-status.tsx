import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { StatusLabel } from "./status-label";

export type JobChipStatus = "done" | "simulated" | "running" | "blocked" | "failed" | "queued";

/**
 * A job status chip. Simulated or mock work never reads as provider success:
 * pass `mock` and the chip says so. Progress is shown only when the API gives it.
 */
export function JobStatusChip({ status, progress, mock }: { status: JobChipStatus; progress?: number; mock?: boolean }) {
  const pct = progress !== undefined && Number.isFinite(progress) ? ` ${Math.round(Math.min(100, Math.max(0, progress)))}%` : "";
  const text =
    status === "done" ? "done" : status === "simulated" ? "done · simulated" : status === "running" ? `running${pct}` : status === "blocked" ? "blocked · gated" : status;
  return (
    <StatusLabel
      data-status={status}
      intent={status === "failed" ? "error" : status === "blocked" ? "warning" : status === "running" ? "working" : "neutral"}
    >
      {text}
      {mock && status !== "simulated" && " · mock"}
    </StatusLabel>
  );
}

/**
 * Height of the workspace status bar in app-chrome.tsx (12 px text on a 16 px
 * line, 4 px padding top and bottom, 1 px hairline); toasts sit 18 px above it.
 */
export const STATUS_BAR_HEIGHT = 25;
export const TOAST_OFFSET = STATUS_BAR_HEIGHT + 18;

/**
 * A status-bar toast. `inline` renders it in flow (gallery, tests); otherwise it
 * is fixed 18 px above the status bar.
 */
export function StatusToast({
  tone = "default",
  children,
  action,
  inline,
}: {
  tone?: "default" | "error" | "working";
  children: ReactNode;
  action?: ReactNode;
  inline?: boolean;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      data-tone={tone}
      style={inline ? undefined : { bottom: TOAST_OFFSET }}
      className={cn(
        "flex max-w-sm items-center gap-2 rounded-sm border bg-card px-2.5 py-1.5 font-mono text-xs",
        !inline && "fixed right-4 z-[100]",
        tone === "error" && "border-destructive/40 text-destructive",
        tone === "working" && "text-muted-foreground",
      )}
    >
      <span aria-hidden>{tone === "error" ? "!" : "›"}</span>
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}
