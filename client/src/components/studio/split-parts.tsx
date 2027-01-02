/**
 * #32 "Split into parts" for an isolated object. Shows the cost before the
 * run, then the run's progress with Cancel, a failure with Retry, and the
 * visual-only notice. The parts arrive through the scene like any other edit.
 */
import { useCallback, useContext, useEffect, useState, useRef } from "react";
import { serverReason } from "@/lib/request-reason";
import { paidRequest, priceChanged } from "@/lib/paid-request";
import { apiRequest } from "@/lib/queryClient";
import { useQueryClient } from "@tanstack/react-query";
import type { SceneObject } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { CostLine } from "@/components/ui/cost-line";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { NoCredits, NoCreditsNote } from "./no-credits";

type Granularity = "simple" | "balanced" | "detailed";
export interface SplitEstimate {
  provider: string;
  unavailable: string | null;
  providerQuote?: {
    usd: number;
    providerCredits: number;
    checkedOn: string;
    source: string;
  };
  price: { credits: number; usd: number; minutes: number } | null;
  unit: string;
  hasModel: boolean;
  granularities: Granularity[];
  notice: string;
}
export interface SplitJob {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed" | "blocked" | "interrupted" | "cancelled";
  progress: number;
  error: string | null;
  /** Why a blocked, interrupted or cancelled split stopped (#159). */
  reason?: string | null;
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

/** What still works when a split fails or cannot run, with the ways there. */
export function StillWorks({
  onOpenMaterials,
  onDressMode,
}: {
  onOpenMaterials?: () => void;
  onDressMode?: () => void;
}) {
  return (
    <div data-testid="split-still-works" className="space-y-1 border-t pt-2">
      <p className="uppercase tracking-wider text-muted-foreground">Still works</p>
      <ul className="list-disc pl-4 space-y-0.5">
        <li>A whole-object material from the palette</li>
        <li>Hide, scale and lock the object in the scene</li>
        <li>New whole-object candidates in Dress mode</li>
      </ul>
      <div className="flex flex-wrap gap-2">
        {onOpenMaterials && (
          <Button size="sm" variant="outline" onClick={onOpenMaterials}>
            Open materials
          </Button>
        )}
        {onDressMode && (
          <Button size="sm" variant="ghost" onClick={onDressMode}>
            Go to Dress mode
          </Button>
        )}
      </div>
    </div>
  );
}

export function SplitParts({
  sceneId,
  object,
  disabled,
  onOpenMaterials,
  onDressMode,
}: {
  sceneId: string;
  object: SceneObject;
  disabled: boolean;
  onOpenMaterials?: () => void;
  onDressMode?: () => void;
}) {
  const client = useQueryClient();
  const base = `/api/scenes/${sceneId}/objects/${object.id}/split`;
  const [estimate, setEstimate] = useState<SplitEstimate | null>(null);
  const [job, setJob] = useState<SplitJob | null>(null);
  const [granularity, setGranularity] = useState<Granularity>("balanced");
  const [error, setError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0),
    sequence = useRef(0),
    pending = useRef(false);

  const refresh = useCallback(async () => {
    const current = generation.current,
      request = ++sequence.current;
    try {
      const res = await fetch(`${base}/jobs`, { credentials: "include" });
      if (!res.ok) throw new Error(await errorText(res));
      const latest =
        ((await res.json()) as { jobs: SplitJob[] }).jobs[0] ?? null;
      if (current !== generation.current || request !== sequence.current)
        return;
      setPollError(null);
      setJob((previous) => {
        if (
          previous &&
          previous.status !== "succeeded" &&
          latest?.id === previous.id &&
          latest.status === "succeeded"
        )
          void client.invalidateQueries({ queryKey: ["/api/scenes", sceneId] });
        return latest;
      });
    } catch (e) {
      if (current === generation.current && request === sequence.current)
        setPollError(e instanceof Error ? serverReason(e.message) : "Could not load split jobs");
    }
  }, [base, client, sceneId]);

  const loadEstimate = useCallback(
    async (signal?: AbortSignal) => {
      const current = generation.current;
      try {
        const res = await fetch(`${base}/estimate`, {
          credentials: "include",
          signal,
        });
        if (!res.ok) throw new Error(await errorText(res));
        const next = (await res.json()) as SplitEstimate;
        if (current === generation.current) {
          setEstimate(next);
          setError(null);
        }
      } catch (e) {
        if (current === generation.current && !signal?.aborted)
          setError(
            e instanceof Error ? serverReason(e.message) : "Could not load split estimate",
          );
      }
    },
    [base],
  );
  useEffect(() => {
    generation.current++;
    pending.current = false;
    setEstimate(null);
    setJob(null);
    setError(null);
    setPollError(null);
    setBusy(false);
    const abort = new AbortController();
    void loadEstimate(abort.signal);
    void refresh();
    return () => {
      generation.current++;
      abort.abort();
    };
  }, [base, refresh, loadEstimate]);

  const empty = useContext(NoCredits);
  const active = job && (job.status === "queued" || job.status === "running");
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void refresh(), SPLIT_POLL_MS);
    return () => clearInterval(timer);
  }, [active, refresh]);

  /** Paid work sends the price shown; a cancel is free. */
  async function call(url: string, body: Record<string, unknown> = {}, paid = false) {
    if (pending.current) return;
    pending.current = true;
    const current = generation.current;
    setBusy(true);
    setError(null);
    try {
      const price = estimate?.price && { credits: estimate.price.credits, provider: estimate.provider };
      await (paid ? paidRequest(url, body, price) : apiRequest("POST", url, body));
      if (current === generation.current) await refresh();
    } catch (e) {
      // Read before the reason is shown: a price that loads clears the message.
      if (priceChanged(e)) await loadEstimate();
      if (current === generation.current)
        setError(
          e instanceof Error
            ? serverReason(e.message)
            : "Split request failed; retry when connected",
        );
    } finally {
      // The scene's jobs follow it from here, and with them the credits.
      void client.invalidateQueries({ queryKey: [`/api/scenes/${sceneId}/dress/jobs`] });
      if (current === generation.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  }

  if (!estimate)
    return (
      <section
        aria-label="Split into parts"
        className="mt-4 space-y-2 font-mono text-xs border-t pt-3"
      >
        {error || pollError ? (
          <>
            <p role="alert" className="text-destructive">
              {error ?? pollError}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setError(null);
                setPollError(null);
                void loadEstimate();
                void refresh();
              }}
            >
              Retry split configuration
            </Button>
          </>
        ) : (
          <p role="status">Loading split configuration…</p>
        )}
      </section>
    );
  const blocked =
    estimate.unavailable ??
    (estimate.hasModel
      ? null
      : "Dress this object with a model before splitting it.");
  // Another reason is said instead. A missing price is not a free one.
  const waits = !!empty && !blocked && estimate.price?.credits !== 0;
  return (
    <section
      aria-label="Split into parts"
      className="mt-4 space-y-2 font-mono text-xs border-t pt-3"
    >
      <div className="flex items-center justify-between">
        <h4 className="uppercase tracking-wider text-muted-foreground">
          Split into parts
        </h4>
        <ProvenanceTag value="visual only" />
      </div>
      {estimate.price ? (
        <CostLine
          state="known"
          amount={estimate.price.credits}
          unit={estimate.unit}
        />
      ) : (
        <CostLine state="unavailable" />
      )}
      {estimate.providerQuote && (
        <p className="text-muted-foreground">
          Tripo API · ${estimate.providerQuote.usd.toFixed(2)} ·{" "}
          {estimate.providerQuote.providerCredits} provider credits. Product
          quote shown separately.
        </p>
      )}
      <label className="flex items-center gap-2">
        Detail
        <select
          disabled={disabled || busy || !!active}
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
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void call(`${base}/${job.id}/cancel`)}
          >
            Cancel split
          </Button>
        </div>
      ) : (
        <Button
          size="sm"
          disabled={disabled || busy || !!blocked || waits}
          aria-describedby={blocked ? "split-blocked" : waits ? "split-no-credits" : undefined}
          onClick={() => void call(base, { granularity }, true)}
        >
          Split into parts
        </Button>
      )}
      {blocked && !active && (
        <p id="split-blocked" className="text-muted-foreground">
          {blocked}
        </p>
      )}
      {waits && !active && <NoCreditsNote id="split-no-credits" />}
      {job?.status === "failed" && (
        <div data-testid="split-failed" className="space-y-1">
          <p role="alert" className="text-destructive">
            Split failed: {job.error ?? "unknown error"}
          </p>
          {job.error !== "Cancelled" && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !!blocked || waits}
              aria-describedby={waits ? "split-no-credits" : undefined}
              onClick={() => void call(`/api/jobs/${job.id}/retry`, {}, true)}
            >
              Retry split
            </Button>
          )}
        </div>
      )}
      {job && (job.status === "blocked" || job.status === "interrupted" || job.status === "cancelled") && (
        <p role="status" data-testid="split-stopped">
          Split {job.status}{job.reason ? `: ${job.reason}` : ""}
        </p>
      )}
      {/* A finished split can carry the reason its parts never reached the scene. */}
      {job?.status === "succeeded" && job.error && (
        <p role="alert" data-testid="split-not-placed" className="text-destructive">
          {job.error}
        </p>
      )}
      {job?.status === "succeeded" && !job.error && (
        <p data-testid="split-done">Parts updated from the last split.</p>
      )}
      {!active &&
        (job?.status === "succeeded"
          ? !!job.error
          : (job?.status === "failed" && job.error !== "Cancelled") || !!blocked) && (
          <StillWorks onOpenMaterials={onOpenMaterials} onDressMode={onDressMode} />
        )}
      {(error || pollError) && (
        <p role="alert" className="text-destructive">
          {error ?? pollError}
        </p>
      )}
      <p className="text-muted-foreground">{estimate.notice}</p>
    </section>
  );
}
