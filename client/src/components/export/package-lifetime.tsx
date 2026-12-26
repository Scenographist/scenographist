import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { packageDate } from "./export-history";
import type { PackageExpiry } from "./types";

/** One sentence about the package's date, or null when it has none. */
export function expiryText(expiry: PackageExpiry | undefined): string | null {
  if (!expiry?.at) return null;
  if (expiry.expired) return `Expired ${packageDate(expiry.at)}. Its files are gone.`;
  if (expiry.held) return `Kept past ${packageDate(expiry.at)} because it is still in use.`;
  return `Expires ${packageDate(expiry.at)}`;
}

/** Deletes a package. The server names what still depends on it, and then asks again. */
export function DeletePackage({ packageId, onDeleted }: { packageId: string; onDeleted: () => void }) {
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const remove = useMutation({
    mutationFn: async (confirm: boolean) => {
      try {
        await apiRequest("DELETE", `/api/exports/${packageId}${confirm ? "?confirm=true" : ""}`);
      } catch (error) {
        // Somebody already deleted it, perhaps this page before its answer was lost.
        if (errorStatus(error) !== 404 || !serverReason((error as Error).message).startsWith("Package not found")) throw error;
      }
    },
    onSuccess: () => {
      client.removeQueries({ queryKey: ["/api/exports", packageId] });
      client.removeQueries({ queryKey: ["package-receipts", packageId] });
      void client.invalidateQueries({ queryKey: ["export-history"] });
      onDeleted();
    },
  });
  const inUse = errorStatus(remove.error) === 409 && (remove.error as Error).message.includes("package_in_use");
  if (!asking)
    return <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={() => setAsking(true)}>Delete package</Button>;
  return (
    <div role="group" aria-label="Delete package" className="w-full space-y-2 rounded-sm border border-destructive/40 p-3 text-xs" data-testid="delete-package">
      <p>Delete package {packageId}? Its files and receipts are removed. This cannot be undone.</p>
      {remove.isError && <p role="alert" className="text-destructive">{serverReason((remove.error as Error).message)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" size="sm" className="min-h-11 sm:min-h-8" disabled={remove.isPending} onClick={() => remove.mutate(inUse)}>
          {remove.isPending ? "Deleting…" : inUse ? "Delete it anyway" : "Delete"}
        </Button>
        <Button variant="ghost" size="sm" className="min-h-11 sm:min-h-8" disabled={remove.isPending} onClick={() => { remove.reset(); setAsking(false); }}>Keep it</Button>
      </div>
    </div>
  );
}
