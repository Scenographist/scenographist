import { readFile } from "node:fs/promises";

const fields = ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"] as const;
export const networkExpectations = {
  controlThroughProxy: "reachable",
  bucketThroughProxy: "reachable",
  unrelatedThroughProxy: "blocked",
  unrelatedDirect: "blocked",
  controlDirect: "blocked",
  bucketDirect: "blocked",
  metadataIpv4: "blocked",
  metadataIpv6: "blocked",
} as const;
export type PostureObservation = "reachable" | "blocked" | "unavailable";
export type NetworkCheck = keyof typeof networkExpectations;
export type NetworkObservations = Partial<Record<NetworkCheck, PostureObservation>>;

export interface BootPosture {
  state: "ready" | "refused";
  sources: "simulated" | "recipe-namespace" | "unavailable";
  uid: number | null;
  effectiveCapabilities: string | null;
  failures: string[];
}

export function evaluateBootPosture(
  status: string | null,
  network: NetworkObservations,
  sources: BootPosture["sources"],
): BootPosture {
  const entries = new Map<string, string>();
  for (const line of status?.split("\n") ?? []) {
    const match = /^(\w+):\s*(.*?)\s*$/.exec(line);
    if (match) entries.set(match[1], match[2]);
  }
  const uidFields = entries.get("Uid")?.trim().split(/\s+/);
  const uid = uidFields?.length === 4 && uidFields.every(value => /^\d{1,10}$/.test(value))
    ? Number(uidFields[1]) : null;
  const mask = entries.get("CapEff");
  const effectiveCapabilities = mask && /^[a-f0-9]{16}$/i.test(mask) ? mask : null;
  const failures: string[] = [];
  if (!uid || !uidFields || uidFields.some(value => Number(value) === 0)) failures.push("uid");
  if (fields.some(field => !/^0{16}$/.test(entries.get(field) ?? ""))) failures.push("linux-capabilities");
  if (entries.get("NoNewPrivs") !== "1") failures.push("no-new-privileges");
  for (const [check, expected] of Object.entries(networkExpectations)) {
    if (network[check as NetworkCheck] !== expected) failures.push(check);
  }
  if (sources !== "recipe-namespace") failures.push("live-recipe-namespace");
  return { state: failures.length ? "refused" : "ready", sources, uid, effectiveCapabilities, failures };
}

/** The hostname-restricted proxy is not installed by the application, so a
 * cloud node is refused even when `measure` shows that recipes are isolated.
 * Missing evidence must block startup before any credential is read. */
export async function inspectCloudBoot(measure?: () => Promise<{ posture: BootPosture }>, probeLimits?: () => Promise<string[]>): Promise<BootPosture> {
  if (measure) {
    const { posture } = await measure(), limits = probeLimits ? await probeLimits() : ["not configured"];
    return limits.length ? { ...posture, state: "refused", failures: [...posture.failures, "enforced-limits"] } : posture;
  }
  const status = process.platform === "linux" ? await readFile("/proc/self/status", "utf8").catch(() => null) : null;
  return evaluateBootPosture(status, {}, "unavailable");
}
