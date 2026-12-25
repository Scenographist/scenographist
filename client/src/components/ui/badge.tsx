import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
  // Whitespace-nowrap: Badges should never wrap.
  "whitespace-nowrap inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2" +
  " hover-elevate " ,
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-secondary text-secondary-foreground shadow-xs",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        destructive:
          "border-transparent bg-destructive text-destructive-foreground shadow-xs",

        outline: " border [border-color:var(--badge-outline)] shadow-xs",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

/** A badge that is a choice: a real button with its state, for keyboard and AT. */
function ToggleBadge({ className, pressed, tone = "default", ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  pressed: boolean
  tone?: "default" | "destructive"
}) {
  return (
    <button type="button" aria-pressed={pressed}
      className={cn(badgeVariants({ variant: pressed ? tone : "outline" }), "min-h-6", className)} {...props} />
  );
}

export { Badge, ToggleBadge, badgeVariants }
