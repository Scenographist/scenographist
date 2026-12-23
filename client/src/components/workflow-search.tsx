import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiRequest } from "@/lib/queryClient";
import { SupportSummary } from "@/components/support-summary";
import { creativeWorkflows, searchWorkflows, workflowAvailability, type WorkflowCapability } from "@shared/creative-workflows";

const guidePaths: Record<string, string> = {
  C06: "/guides/crew-drawing", C11: "/guides/visitor-reveal", C13: "/guides/second-medium",
};
export default function WorkflowSearch({ open, onOpenChange, onReturn }: {
  open: boolean; onOpenChange: (open: boolean) => void; onReturn: () => void;
}) {
  const [query, setQuery] = useState("");
  const capabilities = useQuery({
    queryKey: ["/api/capabilities", "workflow-search"], enabled: open, staleTime: 30_000,
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/capabilities");
      const inventory = await response.json() as { capabilities: WorkflowCapability[] };
      return { inventory, correlationId: response.headers.get("x-correlation-id") };
    },
  });
  const inventory = capabilities.data?.inventory.capabilities ?? [];
  const results = query.trim() ? searchWorkflows(query, "all", inventory) : creativeWorkflows
    .filter(card => ["C05", "C06", "C11", "C13"].includes(card.id))
    .map(card => ({ card, availability: workflowAvailability(card, inventory) }));
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent onCloseAutoFocus={event => { event.preventDefault(); onReturn(); }} className="max-h-[87dvh] max-w-xl overflow-y-auto">
      <DialogHeader><DialogTitle className="font-serif text-2xl">Find a task</DialogTitle>
        <DialogDescription>Find a creative workflow, check what it needs and open an example.</DialogDescription>
      </DialogHeader>
      <Input aria-label="Search creative workflows" placeholder="Resize the opening" value={query} maxLength={160} onChange={e => setQuery(e.target.value)} />
      <p role="status" className="text-xs text-muted-foreground">{query.trim() ? (results.length ? `${results.length} matching tasks` : "No matching tasks.") : "Suggested starting tasks"}</p>
      <ul aria-label="Creative workflows" className="divide-y">
        {results.map(({ card, availability }) => <li key={card.id} className="space-y-2 py-3 text-sm">
          <h3 className="font-medium">{card.id} · {card.name}</h3>
          <p>{card.action}</p>
          <p className="text-xs text-muted-foreground">{availability.label}</p>
          <details>
            <summary className="cursor-pointer">Details</summary>
            <dl className="space-y-1 text-xs">
              <div><dt>Version</dt><dd>{card.version}</dd></div>
              <div><dt>Inputs</dt><dd>{card.parameters.map(p => p.type === "number" ? `${p.name} (${p.unit})` : p.name).join(", ")}</dd></div>
              <div><dt>Output</dt><dd>{card.output} · {card.receiver}</dd></div>
              <div><dt>Constraints</dt><dd>{card.constraints.join(". ")}</dd></div>
              <div><dt>Reference roles</dt><dd>{card.referenceRoles.join(", ")}</dd></div>
              <div><dt>Check the result</dt><dd>{card.validation.join(". ")}</dd></div>
            </dl>
          </details>
          <Button variant="outline" asChild size="sm"><Link href={guidePaths[card.id] ?? "/guides"} onClick={() => onOpenChange(false)}>Read guide</Link></Button>
        </li>)}
      </ul>
      {(capabilities.isError || results.some(result => result.availability.label.startsWith("Execution unavailable")))
        && <SupportSummary key={query} step="workflow-capability" error={capabilities.error} correlationId={capabilities.data?.correlationId} />}
    </DialogContent>
  </Dialog>;
}
