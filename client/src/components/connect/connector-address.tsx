import { useState } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** The address an assistant connects to, with a copy button (#1283). */
export function ConnectorAddress({ name }: { name: string }) {
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const address = `${location.origin}/api/mcp`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  };
  return (
    <div className="space-y-1">
      <div className="flex gap-2">
        <Input readOnly value={address} aria-label={`Address to paste into ${name}`} className="h-11 font-mono text-xs sm:h-9" />
        <Button
          variant="outline"
          size="icon"
          className="h-11 w-11 shrink-0 sm:h-9 sm:w-9"
          aria-label={`Copy the address for ${name}`}
          onClick={() => void copy()}
        >
          <Copy className="h-4 w-4" />
        </Button>
      </div>
      <p role="status" className="text-xs text-muted-foreground">
        {copied === "yes" ? "Copied." : copied === "failed" ? "Could not copy. Select the address and copy it yourself." : ""}
      </p>
    </div>
  );
}
