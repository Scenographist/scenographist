/** #156: after Field, say once what was kept. The workspace itself is as it was. */
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function ReturnNotice({ testId, className, onDismiss, children }: { testId: string; className?: string; onDismiss: () => void; children: ReactNode }) {
  return (
    <div role="status" data-testid={testId} className={cn("flex flex-wrap items-center gap-2 border-b bg-card px-3 py-1 text-xs", className)}>
      <div className="min-w-0 flex-1">{children}</div>
      <Button size="sm" variant="ghost" type="button" className="min-h-9 max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11" onClick={onDismiss}>Dismiss</Button>
    </div>
  );
}
