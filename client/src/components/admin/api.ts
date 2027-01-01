// Operations console (#129): the response shapes of /api/admin/* and the one
// fetch helper every console view uses. The server decides access; this file
// only classifies its answers. The full contract is documented in
// docs/super-admin.md ("Response contract").
import type { PlanId } from "@shared/plans";
import { ADMIN_CONTRACT_VERSION, redactPrivate } from "@shared/admin";

/** The overview contract version this console was written against. */
export const SUPPORTED_CONTRACT_VERSION = ADMIN_CONTRACT_VERSION;

export type SectionStatus = "ok" | "degraded" | "unavailable";

export interface SectionEnvelope<T> {
  status: SectionStatus;
  asOf: string;
  /** Newest timestamp in the section's source data (contract v2); null when the source holds none. */
  sourceAsOf?: string | null;
  reason: string | null;
  /** Omitted when the section is unavailable. */
  data?: T;
}

export interface ApiData {
  windowMinutes: number;
  /** Null when no telemetry was written inside the window (stale collection), never a zero. */
  requests: number | null;
  errors5xx: number | null;
  errors4xx: number | null;
  p50Ms: number | null;
  maxMs: number | null;
  byRoute: { route: string; requests: number; errors5xx: number; avgMs: number }[] | null;
  recentErrors: { correlationId: string; route: string; status: number; at: string }[];
}
export interface QueueData {
  workloads: {
    workload: string;
    queued: number;
    running: number;
    oldestQueuedSeconds: number | null;
    failedLast24h: number;
    succeededLast24h: number;
    /** #159 statuses (contract v3). Null when the workload has no such status. */
    blockedLast24h?: number | null;
    interruptedLast24h?: number | null;
    cancelledLast24h?: number | null;
    /** Null when the workload's retries are not recorded (exports). */
    retriedLast24h?: number | null;
    awaitingRetry?: number | null;
  }[];
}
export interface ProvidersData {
  providers: {
    id: string;
    /** Per-provider status (contract v2): unavailable when not configured. */
    status?: SectionStatus;
    configured: boolean;
    reason: string | null;
    /** Null, not 0, when the provider is not configured. */
    failedLast24h: number | null;
    succeededLast24h: number | null;
  }[];
}
export interface UsageData {
  users: number;
  newUsers7d: number;
  scenes: number;
  jobsLast24h: number;
  creditsLast24h: number;
  creditsLast30d: number;
  tiers: Record<PlanId, number>;
}
export interface StorageProbe {
  ok: boolean;
  latencyMs: number | null;
}
export interface StorageData {
  d1: StorageProbe;
  r2: StorageProbe;
}
export interface ExportsData {
  failedLast24h: number;
  succeededLast24h: number;
  /** Owner-cancelled packages (contract v3); not failures. */
  cancelledLast24h?: number;
  queued: number;
  oldestQueuedSeconds: number | null;
  recentFailures: { packageId: string; kind: string; at: string }[];
}
export interface AuthData {
  signInsLast24h: number;
  failedSignInsLast24h: number;
  rateLimitedLast24h: number;
  activeSessions: number;
}
export interface ConnectorsData {
  activeTokens: number;
  revokedTokens: number;
  tokensUsedLast24h: number;
  mcpErrorsLast24h: number | null;
}

/** #132 environment readiness (docs/capabilities.md), admin view: names only, never values. */
export type CapabilityState = "available" | "disabled" | "unconfigured" | "unavailable";
export interface CapabilityRow {
  id: string;
  area: string;
  label: string;
  state: CapabilityState;
  reason: string;
  since: string | null;
  provider: string | null;
  missing: string[];
  /** Billing only (#132): newest signed Stripe evidence; null = none on record; absent = not tracked. */
  verifiedAt?: string | null;
}
export interface CapabilitiesData {
  environment: string;
  checkedAt: string;
  counts: Record<CapabilityState, number>;
  providerRunsRead: boolean;
  /** False: the billing evidence could not be read, so verification is not shown. Absent on older servers. */
  billingEvidenceRead?: boolean;
  capabilities: CapabilityRow[];
}

export interface ScheduleData {
  tasks: { task: string; lastOkAt: string | null; lastFailedAt: string | null; late: boolean }[];
}

export interface Overview {
  contractVersion?: number;
  generatedAt: string;
  /** Whether changes are sent to operators (#1123); absent from earlier servers. */
  alerting?: "on" | "off" | "invalid";
  sections: {
    api?: SectionEnvelope<ApiData>;
    queue?: SectionEnvelope<QueueData>;
    providers?: SectionEnvelope<ProvidersData>;
    usage?: SectionEnvelope<UsageData>;
    storage?: SectionEnvelope<StorageData>;
    exports?: SectionEnvelope<ExportsData>;
    auth?: SectionEnvelope<AuthData>;
    connectors?: SectionEnvelope<ConnectorsData>;
    /** Absent from servers before #132's admin wiring: shown as not reported. */
    capabilities?: SectionEnvelope<CapabilitiesData>;
    /** Hourly jobs (#1323); absent from earlier servers. */
    schedule?: SectionEnvelope<ScheduleData>;
  };
}
export type SectionKey = keyof Overview["sections"];
export const SECTION_KEYS: SectionKey[] = ["api", "queue", "providers", "usage", "storage", "exports", "auth", "connectors", "capabilities", "schedule"];

export interface IncidentRef {
  id: string;
  kind: string;
  status: string;
}
export interface Incident {
  correlationId: string;
  route: string;
  status: number;
  at: string;
  durationMs: number | null;
  job: IncidentRef | null;
  export: IncidentRef | null;
}

export interface AuditEntry {
  id: string;
  at: string;
  actorUserId: string | null;
  action: string;
  target: string | null;
  reason: string | null;
  outcome: string;
  correlationId: string | null;
}
export interface AuditPage {
  entries: AuditEntry[];
  nextCursor: string | null;
}

export interface Grant {
  userId: string;
  grantedAt: string;
  grantedBy: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  reason: string | null;
}
export interface GrantList {
  grants: Grant[];
}

/**
 * Why a console request did not produce data.
 * - denied: the server refused this session (401/403), or the admin routes do
 *   not exist for it (404 on a collection). Never retried.
 * - not-found: a single record is missing (incident lookup).
 * - failed: network error, 5xx or an unreadable body. Offered a Retry.
 */
export class AdminRequestError extends Error {
  constructor(
    readonly kind: "denied" | "not-found" | "failed",
    readonly status: number | null,
    readonly correlationId: string | null,
  ) {
    super(`admin request ${kind}${status === null ? "" : ` (${status})`}`);
    this.name = "AdminRequestError";
  }
}

export async function adminGet<T>(
  url: string,
  { signal, missing = "denied" }: { signal?: AbortSignal; missing?: "denied" | "not-found" } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "include", cache: "no-store", signal });
  } catch {
    throw new AdminRequestError("failed", null, null);
  }
  const correlationId = res.headers.get("x-correlation-id");
  if (res.status === 401 || res.status === 403) throw new AdminRequestError("denied", res.status, correlationId);
  if (res.status === 404) throw new AdminRequestError(missing, 404, correlationId);
  if (!res.ok) {
    // Error bodies repeat the correlation id; only that field is read.
    const body = (await res.json().catch(() => null)) as { correlationId?: unknown } | null;
    const fromBody = typeof body?.correlationId === "string" ? body.correlationId : null;
    throw new AdminRequestError("failed", res.status, correlationId ?? fromBody);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new AdminRequestError("failed", res.status, correlationId);
  }
}

export const isDenied = (error: unknown) => error instanceof AdminRequestError && error.kind === "denied";

/** The sidebar link and palette command follow this flag; access is still the server's decision. */
export function isSuperAdmin(user: unknown): boolean {
  return !!user && typeof user === "object" && (user as { isSuperAdmin?: unknown }).isSuperAdmin === true;
}

const EMAIL = /[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[^\s@<>()"',;:]+/g;
/**
 * Server text as the console may show it. The contract carries user ids, never
 * addresses; anything shaped like an address is withheld all the same, and
 * any other private shape (storage key, token, signed URL) is redacted with
 * the server's own detector.
 */
export function safeText(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return "";
  return redactPrivate(value.replace(EMAIL, "[withheld]"));
}

/** A count with thousands separators, or null when the server sent no finite number. */
export function formatCount(value: unknown): string | null {
  return typeof value === "number" && Number.isFinite(value) ? value.toLocaleString("en-US") : null;
}

/** 42 s · 3 min 5 s · 2 h 4 min. */
export function formatSeconds(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 60)} min`;
  const minutes = Math.floor((s % 3600) / 60);
  return minutes ? `${Math.floor(s / 3600)} h ${minutes} min` : `${Math.floor(s / 3600)} h`;
}

/** Milliseconds since epoch, or null for a missing or unparseable timestamp. */
export function parseTime(iso: unknown): number | null {
  if (typeof iso !== "string" || !iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/** 2026-12-08 10:15:00 UTC — one unambiguous form for every operator. */
export function formatAbsolute(iso: unknown): string | null {
  const t = parseTime(iso);
  return t === null ? null : `${new Date(t).toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

export function formatAge(ms: number): string {
  if (ms < 5_000) return "just now";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

export const STALE_AFTER_MS = 5 * 60_000;
export const REFRESH_EVERY_MS = 60_000;

/** A refused or failed state change, with the server's own message when it sent one. */
export class AdminActionError extends Error {
  constructor(
    readonly status: number | null,
    message: string,
    readonly correlationId: string | null,
  ) {
    super(message);
    this.name = "AdminActionError";
  }
}

/**
 * The one state-changing request the console makes (#130). A same-origin
 * fetch with a JSON body: the browser sends Origin itself, and the server
 * refuses anything else (403 cross-origin, 415 not JSON).
 */
export async function adminPost<T>(url: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AdminActionError(null, "The request did not reach the server.", null);
  }
  const parsed = (await res.json().catch(() => null)) as { error?: unknown; correlationId?: unknown } | null;
  if (!res.ok) {
    const message = typeof parsed?.error === "string" && parsed.error ? safeText(parsed.error) : `HTTP ${res.status}`;
    const correlationId =
      res.headers.get("x-correlation-id") ?? (typeof parsed?.correlationId === "string" ? parsed.correlationId : null);
    throw new AdminActionError(res.status, message, correlationId);
  }
  return parsed as T;
}
