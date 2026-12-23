import type { HTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const statusLabel = cva(
  "inline-flex max-w-full items-center gap-1.5 rounded-sm border px-1.5 py-0.5 text-[11px] font-mono",
  {
    variants: {
      intent: {
        neutral: "text-muted-foreground",
        working: "bg-muted text-foreground",
        warning: "border-amber-700/40 text-amber-700 dark:border-amber-400/40 dark:text-amber-400",
        error: "border-destructive/40 text-destructive",
      },
    },
    defaultVariants: { intent: "neutral" },
  },
);

/** Workflow/availability labels; scene-object lifecycle dots use StatusDot. */
export function StatusLabel({
  intent,
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & VariantProps<typeof statusLabel>) {
  return <span className={cn(statusLabel({ intent }), className)} {...props} />;
}
