/**
 * #32 "Split into parts" for an isolated object. Shows the cost before the
 * run, then the run's progress with Cancel, a failure with Retry, and the
 * visual-only notice. The parts arrive through the scene like any other edit.
 */
import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SceneObject } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { CostLine } from "@/components/ui/cost-line";
import { ProvenanceTag } from "@/components/ui/provenance-tag";

type Granularity = "simple" | "balanced" | "detailed";
export interface SplitEstimate {
  provider: string;
  unavailable: string | null;
  price: { credits: number; usd: number; minutes: number } | null;
  unit: string;
  hasModel: boolean;
  granularities: Granularity[];
  notice: string;
}
export interface SplitJob {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  progress: number;
  error: string | null;
}

async function errorText(res: Response) {
  try {
    return ((await res.json()) as { error?: string }).error ?? res.statusText;
  } catch {
    return res.statusText;
  }
}

/** Poll interval while a split runs. */
export const SPLIT_POLL_MS = 4000;

export function SplitParts({ sceneId, object, disabled }: { sceneId: string; object: SceneObject; disabled: boolean }) {
  const client = useQueryClient();
  const base = `/api/scenes/${sceneId}/objects/${object.id}/split`;
  const [estimate, setEstimate] = useState<SplitEstimate | null>(null);
  const [job, setJob] = useState<SplitJob | null>(null);
  const [granularity, setGranularity] = useState<Granularity>("balanced");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const res = await fetch(`${base}/jobs`, { credentials: "include" }).catch(() => null);
    if (!res?.ok) return;
    const latest = ((await res.json()) as { jobs: SplitJob[] }).jobs[0] ?? null;
    setJob((previous) => {
      if (previous && previous.status !== "succeeded" && latest?.id === previous.id && latest.status === "succeeded")
        void client.invalidateQueries({ queryKey: ["/api/scenes", sceneId] });
      return latest;
    });
  }, [base, client, sceneId]);

  useEffect(() => {
    let live = true;
    fetch(`${base}/estimate`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((e) => live && setEstimate(e as SplitEstimate | null))
      .catch(() => undefined);
    void refresh();
    return () => {
      live = false;
    };
  }, [base, refresh]);

  const active = job && (job.status === "queued" || job.status === "running");
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void refresh(), SPLIT_POLL_MS);
    return () => clearInterval(timer);
  }, [active, refresh]);

  async function call(url: string, body?: unknown) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      if (!res.ok) setError(await errorText(res));
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  if (!estimate) return null;
  const blocked = estimate.unavailable ?? (estimate.hasModel ? null : "Dress this object with a model before splitting it.");
  return (
    <section aria-label="Split into parts" className="mt-4 space-y-2 font-mono text-xs border-t pt-3">
      <div className="flex items-center justify-between">
        <h4 className="uppercase tracking-wider text-muted-foreground">Split into parts</h4>
        <ProvenanceTag value="visual only" />
      </div>
      {estimate.price ? (
        <CostLine state="known" amount={estimate.price.credits} unit={estimate.unit} />
      ) : (
        <CostLine state="unavailable" />
      )}
      <label className="flex items-center gap-2">
        Detail
        <select
          aria-label="Split detail"
          value={granularity}
          onChange={(e) => setGranularity(e.target.value as Granularity)}
          className="bg-transparent border px-1"
        >
          {estimate.granularities.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
      </label>
      {active ? (
        <div data-testid="split-running" className="space-y-1">
          <p role="status">Splitting · {job.progress}%</p>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void call(`${base}/${job.id}/cancel`)}>
            Cancel split
          </Button>
        </div>
      ) : (
        <Button
          size="sm"
          disabled={disabled || busy || !!blocked}
          aria-describedby={blocked ? "split-blocked" : undefined}
          onClick={() => void call(base, { granularity })}
        >
          Split into parts
        </Button>
      )}
      {blocked && !active && (
        <p id="split-blocked" className="text-muted-foreground">
          {blocked}
        </p>
      )}
      {job?.status === "failed" && (
        <div data-testid="split-failed" className="space-y-1">
          <p className="text-destructive">Split failed: {job.error ?? "unknown error"}</p>
          {job.error !== "Cancelled" && (
            <Button size="sm" variant="outline" disabled={busy || !!blocked} onClick={() => void call(`/api/jobs/${job.id}/retry`)}>
              Retry split
            </Button>
          )}
        </div>
      )}
      {job?.status === "succeeded" && <p data-testid="split-done">Parts updated from the last split.</p>}
      {error && <p className="text-destructive">{error}</p>}
      <p className="text-muted-foreground">{estimate.notice}</p>
    </section>
  );
}
