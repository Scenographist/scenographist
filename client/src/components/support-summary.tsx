import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiResponseError } from "@/lib/queryClient";
import { supportSummary, type SupportStep } from "@shared/support-summary";

export function SupportSummary({ step, error, correlationId, appRevision }: { step: SupportStep; error?: unknown; correlationId?: string | null; appRevision?: string | null }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const previewContent = useRef<HTMLPreElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [status, setStatus] = useState("");
  useEffect(() => { if (preview !== null) previewContent.current?.focus(); }, [preview]);
  async function prepare() {
    setReading(true);
    setStatus("");
    const at = new Date();
    const response = error instanceof ApiResponseError ? error : null;
    const release = await fetch("/api/release", { cache: "no-store", signal: AbortSignal.timeout(3000) })
      .then(async r => r.ok ? (await r.json() as { release: unknown }).release : null)
      .catch(() => null);
    const code = step === "app-version" ? "no-failure" : step === "workflow-capability" ? "capability-unavailable"
      : response && response.status < 500 ? "request-refused" : "service-unavailable";
    setPreview(JSON.stringify(supportSummary({ step, code, at, release, appRevision, correlationId: response?.correlationId ?? correlationId }), null, 2));
    setReading(false);
  }
  if (preview === null)
    return <Button ref={trigger} type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={reading} onClick={() => void prepare()}>
      {reading ? "Preparing summary…" : "Preview support summary"}
    </Button>;
  return <section aria-label="Support summary" className="space-y-2">
    <pre ref={previewContent} tabIndex={0} className="max-w-full whitespace-pre-wrap break-all rounded border p-2 text-xs">{preview}</pre>
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" className="min-h-11 sm:min-h-8" onClick={() => {
        void (async () => {
          try {
            await navigator.clipboard.writeText(preview);
            setStatus("Support summary copied.");
          } catch {
            setStatus("Copy unavailable. Select the summary to copy it manually.");
          }
        })();
      }}>Copy summary</Button>
      <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-8" onClick={() => { setPreview(null); requestAnimationFrame(() => trigger.current?.focus()); }}>Cancel summary</Button>
    </div>
    {status && <p role="status">{status}</p>}
  </section>;
}
