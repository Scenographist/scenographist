// The metrics-only Worker of the dead-letter queue (SCENO-INT-21, #601; owner
// decision of 2026-12-22).
//
// Every queue binding can send: Cloudflare has no metrics-only one. So this
// Worker alone holds the producer binding on sceno-intel-processing-dlq, and
// the main intelligence Worker reaches it through a service binding
// (INTEL_DLQ_METRICS) that offers one RPC method, metrics(). The main Worker
// therefore holds nothing that can put a message in the dead-letter queue.
//
// Plan: docs/intelligence/resource-plan.json (metricsWorker). Example config,
// not deployable: deployment/intelligence/wrangler.intelligence-dlq-metrics.example.toml.
// Contract: docs/intelligence/queue-dlq.md, "The metrics-only Worker".
//
// Keep it this small. It has no fetch, scheduled or queue handler, no other
// binding and no other import, and it names no send method. A test pins the
// whole file by digest (METRICS_WORKER_SHA256 in test/binding-check.ts).

import { WorkerEntrypoint } from 'cloudflare:workers';

interface Metrics {
  backlogCount: number;
  backlogBytes: number;
  oldestMessageTimestamp?: Date | number | null;
}

/** The producer binding, declared with the one method this Worker calls. */
interface Env {
  INTEL_DLQ: { metrics(): Promise<Metrics> };
}

export default class DlqMetricsWorker extends WorkerEntrypoint<Env> {
  /** The queue's three figures and nothing else. A failure reaches the caller, whose run then fails. */
  async metrics(): Promise<Metrics> {
    const { backlogCount, backlogBytes, oldestMessageTimestamp } = await this.env.INTEL_DLQ.metrics();
    return { backlogCount, backlogBytes, oldestMessageTimestamp: oldestMessageTimestamp ?? null };
  }
}
