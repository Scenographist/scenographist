/**
 * First-party execution policy (#372).
 *
 * Decides whether a job may leave Scenographist's own machines. The Worker asks
 * at every point that could reach a hosted model or generation service: when a
 * request is submitted, when a queue message is consumed (first delivery,
 * redelivery or dead-letter replay), on retry, on every poll of a running job
 * and when a cancel would call the provider.
 *
 * EXECUTION_POLICY is a plain variable, not a secret:
 * - unset or "hosted-legacy": this deployment behaves as it did before;
 * - "first-party-only", or any value not recognised: only providers named in
 *   firstPartyProviders may run. A typing mistake therefore closes the gate.
 *
 * The date hosted features stop, what people see and how existing credits are
 * treated are decision D23 in #439. Until the owner records it, no committed
 * configuration sets this variable.
 */
import type { Env } from "../env";
import { capabilityRefused } from "../lib/errors";

/** Providers that run on machines Scenographist operates. None is approved yet (#388, #415). */
const firstPartyProviders: ReadonlySet<string> = new Set();

export const HOSTED_OFF = "Hosted generation is switched off here. Nothing was submitted or charged.";
/** A task was already accepted by the provider, so its outcome is not known here. */
export const HOSTED_OFF_RUNNING = "Hosted generation was switched off while this job was running; inspect the provider before retrying";

export function executionRefused(env: Pick<Env, "EXECUTION_POLICY">, provider: string): boolean {
  if (!env.EXECUTION_POLICY || env.EXECUTION_POLICY === "hosted-legacy") return false;
  return !firstPartyProviders.has(provider);
}

/** 503 before anything is written, quoted or sent. */
export function assertExecution(env: Pick<Env, "EXECUTION_POLICY">, provider: string, capability: string | null): void {
  if (executionRefused(env, provider)) throw capabilityRefused(HOSTED_OFF, capability, "runtime_not_permitted");
}
