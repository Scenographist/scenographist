// Operations overview (#129): one card per section of GET /api/admin/overview.
// A section that is unavailable shows its reason and no figures at all.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusLabel } from "@/components/ui/status-label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useShortcut } from "@/lib/shortcuts";
import {
  adminGet,
  formatAbsolute,
  formatCount,
  formatSeconds,
  isDenied,
  parseTime,
  REFRESH_EVERY_MS,
  safeText,
  SECTION_KEYS,
  STALE_AFTER_MS,
  SUPPORTED_CONTRACT_VERSION,
  type ApiData,
  type AuthData,
  type CapabilitiesData,
  type ConnectorsData,
  type ExportsData,
  type Overview,
  type ProvidersData,
  type QueueData,
  type ScheduleData,
  type SectionEnvelope,
  type SectionKey,
  type SectionStatus,
  type StorageData,
  type StorageProbe,
  type UsageData,
} from "./api";
import { incidentReturn } from "./incident";
import { RecoveryCheck } from "./recovery";
import { currentAdminError, useVerifiedAdminData } from "./verified-read";
import {
  cell,
  Figure,
  Figures,
  head,
  inlineLink,
  LoadingState,
  RequestFailed,
  busy,
  busyClass,
  ScrollRegion,
  SectionStatusLabel,
  TimeAgo,
  Timestamp,
  useNow,
} from "./parts";

export const OVERVIEW_KEY = ["/api/admin/overview"] as const;

const TITLES: Record<SectionKey, string> = {
  api: "API",
  queue: "Queue",
  providers: "Providers",
  usage: "Usage",
  storage: "Storage",
  exports: "Exports",
  auth: "Sign-in",
  connectors: "Connectors",
  capabilities: "Environment readiness",
  schedule: "Hourly jobs",
};
const STATUSES: readonly string[] = ["ok", "degraded", "unavailable"];

/** What a card shows: the reported status, or unavailable when the report cannot be trusted as data. */
function resolve(section: SectionEnvelope<unknown> | undefined): { status: SectionStatus; reason: string } {
  if (!section || typeof section !== "object")
    return { status: "unavailable", reason: "This section was not reported by the server." };
  if (!STATUSES.includes(section.status))
    return { status: "unavailable", reason: "The server reported a status this console does not recognise." };
  if (section.status === "unavailable")
    return { status: "unavailable", reason: safeText(section.reason) || "No reason was given." };
  if (section.data === undefined || section.data === null)
    return { status: "unavailable", reason: "The server reported no data for this section." };
  return { status: section.status, reason: safeText(section.reason) };
}

const count = formatCount;
const ms = (value: unknown) => count(value);
const seconds = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? formatSeconds(value) : null);
const list = <T,>(value: T[] | undefined | null): T[] | null => (Array.isArray(value) ? value : null);
const notReported = <span className="text-muted-foreground">not reported</span>;
/** The oldest wait: "nothing queued" only when nothing is; queued items without a wait are not reported. */
const wait = (oldest: unknown, queued: unknown): ReactNode =>
  seconds(oldest) ?? (typeof queued === "number" && queued > 0 ? notReported : <span className="text-muted-foreground">nothing queued</span>);
/** One key per value, numbered when a value repeats. */
function uniqueKeys(values: string[]): string[] {
  const seen = new Map<string, number>();
  return values.map((value) => {
    const n = seen.get(value) ?? 0;
    seen.set(value, n + 1);
    return n ? `${value}#${n}` : value;
  });
}

function SectionCard<T>({
  id,
  section,
  now,
  recovered,
  children,
}: {
  id: SectionKey;
  section: SectionEnvelope<T> | undefined;
  now: number;
  recovered: boolean;
  children: (data: T) => ReactNode;
}) {
  const headingId = useId();
  const { status, reason } = resolve(section);
  const asOf = parseTime(section?.asOf);
  const stale = asOf !== null && now - asOf > STALE_AFTER_MS;
  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 rounded-md border bg-card p-3"
      data-testid={`admin-section-${id}`}
      data-status={status}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={headingId} className="mr-auto font-serif text-lg leading-tight">
          {TITLES[id]}
        </h3>
        {recovered && status === "ok" && <StatusLabel data-testid="section-recovered">recovered</StatusLabel>}
        {stale && (
          <StatusLabel intent="warning" data-testid="section-stale">
            stale
          </StatusLabel>
        )}
        <SectionStatusLabel status={status} />
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground" data-testid="section-freshness">
        {section ? <TimeAgo iso={section.asOf} now={now} prefix="as of " /> : "no report"}
        {stale ? " · older than 5 min, figures may be out of date" : ""}
        {section && typeof section.sourceAsOf === "string" ? (
          <span data-testid="section-source">
            {" · "}
            <TimeAgo iso={section.sourceAsOf} now={now} prefix="newest data " />
          </span>
        ) : null}
      </p>
      {reason && (
        <p className="mt-2 text-xs" data-testid="section-reason">
          <span className="text-muted-foreground">Reason: </span>
          {reason}
        </p>
      )}
      {status === "unavailable" ? (
        <p className="mt-2 text-xs text-muted-foreground">No figures are shown while this section is unavailable.</p>
      ) : (
        <div className="mt-3 space-y-3">{children(section!.data as T)}</div>
      )}
    </section>
  );
}

function DataTable({
  label,
  columns,
  rows,
  empty,
  rowKeys,
}: {
  label: string;
  columns: string[];
  rows: ReactNode[][] | null;
  empty: string;
  /** Stable identities, so a refresh that inserts a row keeps focus on the same record. */
  rowKeys?: string[];
}) {
  if (rows === null) return <p className="text-xs text-muted-foreground">{label}: not reported.</p>;
  if (rows.length === 0) return <p className="text-xs text-muted-foreground">{empty}</p>;
  return (
    <ScrollRegion label={label}>
      <Table>
        <caption className="sr-only">{label}</caption>
        <TableHeader>
          <TableRow>
            {columns.map((c) => (
              <TableHead key={c} scope="col" className={head}>
                {c}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, i) => (
            <TableRow key={rowKeys?.[i] ?? i}>
              {row.map((value, j) => (
                <TableCell key={j} className={cell}>
                  {value}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </ScrollRegion>
  );
}

const or = (value: string | null, absent = "not reported"): ReactNode =>
  value === null ? <span className="text-muted-foreground">{absent}</span> : value;

function ApiSection({ data }: { data: ApiData }) {
  const span = count(data.windowMinutes);
  const routes = list(data.byRoute);
  const errors = list(data.recentErrors);
  return (
    <>
      <Figures>
        {/* Null means no telemetry was written in the window: not measured, not zero. */}
        <Figure label="Requests" value={count(data.requests)} unit={span ? `in ${span} min` : undefined} absent="not measured" />
        <Figure label="5xx errors" value={count(data.errors5xx)} unit={span ? `in ${span} min` : undefined} absent="not measured" />
        <Figure label="4xx errors" value={count(data.errors4xx)} unit={span ? `in ${span} min` : undefined} absent="not measured" />
        <Figure label="Median duration" value={ms(data.p50Ms)} unit="ms" absent="no samples" />
        <Figure label="Slowest request" value={ms(data.maxMs)} unit="ms" absent="no samples" />
      </Figures>
      <DataTable
        label="Requests by route"
        columns={["Route", "Requests", "5xx errors", "Average"]}
        empty={span ? `No requests in the last ${span} min.` : "No requests in the reporting window."}
        rows={routes && routes.map((r) => [safeText(r.route), or(count(r.requests)), or(count(r.errors5xx)), or(ms(r.avgMs) && `${ms(r.avgMs)} ms`)])}
      />
      {/* recentErrors covers the last 24 h, unlike the 60-minute rollup above. */}
      <h4 className="text-xs text-muted-foreground" id="admin-recent-errors" tabIndex={-1}>
        Recent API errors, last 24 h
      </h4>
      <DataTable
        label="Recent API errors, last 24 h"
        columns={["Correlation id", "Route", "Status", "At"]}
        empty="No API errors in the last 24 h."
        rowKeys={errors ? uniqueKeys(errors.map((e) => String(e.correlationId))) : undefined}
        rows={
          errors &&
          errors.map((e) => [
            <Link
              key="link"
              href={`/admin/incidents/${encodeURIComponent(e.correlationId)}`}
              className={inlineLink}
              data-incident-link={e.correlationId}
              aria-label={`Incident ${safeText(e.correlationId)}`}
            >
              {safeText(e.correlationId)}
            </Link>,
            safeText(e.route),
            or(count(e.status)),
            <Timestamp key="at" iso={e.at} />,
          ])
        }
      />
    </>
  );
}

function QueueSection({ data }: { data: QueueData }) {
  const workloads = list(data.workloads);
  return (
    <DataTable
      label="Queue workloads"
      columns={[
        "Workload",
        "Queued",
        "Running",
        "Oldest queued",
        "Failed, 24 h",
        "Succeeded, 24 h",
        "Interrupted, 24 h",
        "Cancelled, 24 h",
        "Blocked, 24 h",
        "Retried, 24 h",
        "Awaiting retry",
      ]}
      empty="No workloads reported."
      rows={
        workloads &&
        workloads.map((w) => [
          safeText(w.workload),
          or(count(w.queued)),
          or(count(w.running)),
          wait(w.oldestQueuedSeconds, w.queued),
          or(count(w.failedLast24h)),
          or(count(w.succeededLast24h)),
          // #159 statuses. Null: the workload has no such status, which is not zero.
          or(count(w.interruptedLast24h), "not tracked"),
          or(count(w.cancelledLast24h), "not tracked"),
          or(count(w.blockedLast24h), "not tracked"),
          // Null: this workload's retries are not recorded, which is not zero.
          or(count(w.retriedLast24h), "not recorded"),
          or(count(w.awaitingRetry), "not recorded"),
        ])
      }
    />
  );
}

function ProvidersSection({ data }: { data: ProvidersData }) {
  const providers = list(data.providers);
  return (
    <DataTable
      label="Provider configuration"
      columns={["Provider", "Configured", "Status", "Note", "Failed, 24 h", "Succeeded, 24 h"]}
      empty="No providers reported."
      rows={
        providers &&
        providers.map((p) => {
          // An unconfigured provider has no traffic to count; its zeros would read as a healthy idle provider.
          const notConfigured = p.configured === false;
          const counted = (value: unknown) =>
            notConfigured ? <span className="text-muted-foreground">not configured</span> : or(count(value));
          // The provider's own status (contract v2); an unconfigured provider is unavailable whatever older servers sent.
          const status = notConfigured ? "unavailable" : STATUSES.includes(p.status as string) ? (p.status as string) : null;
          return [
            safeText(p.id),
            p.configured === true ? "configured" : notConfigured ? "not configured" : or(null),
            <span key="status" data-testid="provider-status" data-status={status ?? "unknown"}>
              {or(status)}
            </span>,
            safeText(p.reason) || <span className="text-muted-foreground">none</span>,
            counted(p.failedLast24h),
            counted(p.succeededLast24h),
          ];
        })
      }
    />
  );
}

function UsageSection({ data }: { data: UsageData }) {
  const tiers = data.tiers ?? ({} as Partial<UsageData["tiers"]>);
  return (
    <Figures>
      <Figure label="Users" value={count(data.users)} />
      <Figure label="New users" value={count(data.newUsers7d)} unit="in 7 d" />
      <Figure label="Scenes" value={count(data.scenes)} />
      <Figure label="Jobs" value={count(data.jobsLast24h)} unit="in 24 h" />
      <Figure label="Credits spent, 24 h" value={count(data.creditsLast24h)} unit="credits" />
      <Figure label="Credits spent, 30 d" value={count(data.creditsLast30d)} unit="credits" />
      <Figure label="Concept plan" value={count(tiers.concept)} unit="users" />
      <Figure label="Studio plan" value={count(tiers.studio)} unit="users" />
      <Figure label="Production plan" value={count(tiers.production)} unit="users" />
    </Figures>
  );
}

function Probe({ name, probe }: { name: string; probe: StorageProbe | undefined }) {
  const state = probe?.ok === true ? "reachable" : probe?.ok === false ? "not reachable" : null;
  return (
    <>
      <Figure label={name} value={state} />
      <Figure label={`${name} latency`} value={ms(probe?.latencyMs)} unit="ms" absent="not measured" />
    </>
  );
}

function StorageSection({ data }: { data: StorageData }) {
  return (
    <Figures>
      <Probe name="D1 database" probe={data.d1} />
      <Probe name="R2 storage" probe={data.r2} />
    </Figures>
  );
}

function ExportsSection({ data }: { data: ExportsData }) {
  const failures = list(data.recentFailures);
  return (
    <>
      <Figures>
        <Figure label="Failed" value={count(data.failedLast24h)} unit="in 24 h" />
        <Figure label="Succeeded" value={count(data.succeededLast24h)} unit="in 24 h" />
        <Figure label="Cancelled" value={count(data.cancelledLast24h)} unit="in 24 h" />
        <Figure label="Queued" value={count(data.queued)} unit="packages" />
        <Figure
          label="Oldest queued"
          value={seconds(data.oldestQueuedSeconds)}
          absent={typeof data.queued === "number" && data.queued > 0 ? "not reported" : "nothing queued"}
        />
      </Figures>
      {/* recentFailures covers the last 7 days, unlike the 24 h counts above. */}
      <DataTable
        label="Recent export failures, last 7 days"
        columns={["Package", "Kind", "At"]}
        empty="No export failures in the last 7 days."
        rows={failures && failures.map((f) => [safeText(f.packageId), safeText(f.kind), <Timestamp key="at" iso={f.at} />])}
      />
    </>
  );
}

function AuthSection({ data }: { data: AuthData }) {
  return (
    <Figures>
      <Figure label="Sign-ins" value={count(data.signInsLast24h)} unit="in 24 h" />
      <Figure label="Failed sign-ins" value={count(data.failedSignInsLast24h)} unit="in 24 h" />
      <Figure label="Rate limited" value={count(data.rateLimitedLast24h)} unit="in 24 h" />
      <Figure label="Active sessions" value={count(data.activeSessions)} />
    </Figures>
  );
}

function ConnectorsSection({ data }: { data: ConnectorsData }) {
  return (
    <Figures>
      <Figure label="Active tokens" value={count(data.activeTokens)} />
      <Figure label="Revoked tokens" value={count(data.revokedTokens)} />
      <Figure label="Tokens used" value={count(data.tokensUsedLast24h)} unit="in 24 h" />
      <Figure label="MCP errors" value={count(data.mcpErrorsLast24h)} unit="in 24 h" absent="not measured" />
    </Figures>
  );
}

const CAPABILITY_STATES: readonly string[] = ["available", "disabled", "unconfigured", "unavailable"];
/** What each state means to an operator; disabled is a product decision, not a fault. */
const STATE_NOTE: Record<string, string> = {
  available: "available",
  disabled: "off by decision",
  unconfigured: "not configured here",
  unavailable: "provider failing",
};

/**
 * Billing "available" only means its settings are present. Say whether a
 * signed Stripe event has ever confirmed it here (#132); older servers send
 * no evidence and keep the plain word.
 */
function verification(c: { verifiedAt?: string | null }, evidenceRead: boolean | undefined): ReactNode {
  if (evidenceRead === false) return <span className="text-muted-foreground"> · verification not checked</span>;
  if (c.verifiedAt === null) return <span className="text-muted-foreground"> · configured, not verified</span>;
  if (typeof c.verifiedAt === "string")
    return (
      <span className="text-muted-foreground">
        {" · verified "}
        <Timestamp iso={c.verifiedAt} />
      </span>
    );
  return null;
}

function CapabilitiesSection({ data, now }: { data: CapabilitiesData; now: number }) {
  const rows = list(data.capabilities);
  const counts = data.counts ?? ({} as Partial<CapabilitiesData["counts"]>);
  return (
    <>
      <Figures>
        <Figure label="Available" value={count(counts.available)} />
        <Figure label="Off by decision" value={count(counts.disabled)} />
        <Figure label="Not configured" value={count(counts.unconfigured)} />
        <Figure label="Provider failing" value={data.providerRunsRead === false ? null : count(counts.unavailable)} absent="not checked" />
      </Figures>
      <p className="text-[11px] text-muted-foreground" data-testid="capabilities-environment">
        Environment {safeText(data.environment) || "not reported"} · settings checked <TimeAgo iso={data.checkedAt} now={now} prefix="" />
      </p>
      <DataTable
        label="Capabilities"
        columns={["Capability", "State", "Reason", "Since", "Missing settings"]}
        empty="No capabilities reported."
        rows={
          rows &&
          rows.map((c) => {
            const state = CAPABILITY_STATES.includes(c.state as string) ? (c.state as string) : null;
            const missing = list(c.missing);
            return [
              safeText(c.label) || safeText(c.id),
              <span key="state" data-testid="capability-state" data-state={state ?? "unknown"}>
                {or(state && STATE_NOTE[state])}
                {state === "available" && c.area === "billing" && verification(c, data.billingEvidenceRead)}
              </span>,
              <code key="reason" className="text-[11px]">{safeText(c.reason)}</code>,
              typeof c.since === "string" ? <Timestamp key="since" iso={c.since} /> : <span key="since" className="text-muted-foreground">—</span>,
              missing && missing.length ? missing.map((n) => safeText(n)).join(", ") : <span key="m" className="text-muted-foreground">none</span>,
            ];
          })
        }
      />
    </>
  );
}

/** What each hourly job is for, in an operator's words. */
const JOB_LABEL: Record<string, string> = {
  sweepDeleted: "Delete what is past its 30 days",
  pruneTelemetry: "Remove old request records",
  recoverExports: "Restart stuck exports",
  sweepQuarantine: "Remove held uploads nobody needs",
  sweepRevocations: "Confirm withdrawn access",
  sendAlerts: "Send alerts to operators",
};

const ALERTING: Record<string, string> = {
  on: "Alerting is on: a change in any section is sent within the hour.",
  off: "Alerting is off: nobody is told when a section changes. It needs a destination (ALERT_WEBHOOK_URL).",
  invalid: "Alerting is not working: the destination that was set is not an https address.",
};

function ScheduleSection({ data, now }: { data: ScheduleData; now: number }) {
  const rows = list(data.tasks);
  return (
    <DataTable
      label="Last runs of the hourly jobs"
      columns={["Job", "State", "Last worked", "Last failed"]}
      empty="No hourly jobs reported."
      rows={
        rows &&
        rows.map((t) => [
          JOB_LABEL[t.task] ?? safeText(t.task),
          <span key="state" data-testid="schedule-state">{t.late === true ? "late" : t.late === false ? "on time" : notReported}</span>,
          t.lastOkAt ? <TimeAgo key="ok" iso={t.lastOkAt} now={now} /> : <span key="ok" className="text-muted-foreground">not yet</span>,
          t.lastFailedAt ? <TimeAgo key="failed" iso={t.lastFailedAt} now={now} /> : <span key="failed" className="text-muted-foreground">never</span>,
        ])
      }
    />
  );
}

/** Open an incident from a correlation id an operator already holds (an error body, a support thread). */
function IncidentLookup() {
  const [, navigate] = useLocation();
  const [value, setValue] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const id = value.trim();
    if (id) navigate(`/admin/incidents/${encodeURIComponent(id)}`);
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2" aria-label="Find an incident">
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-[11px] text-muted-foreground sm:max-w-sm">
        Correlation id
        <Input value={value} onChange={(e) => setValue(e.target.value)} className="h-8 text-xs" autoComplete="off" spellCheck={false} />
      </label>
      <Button type="submit" size="sm" variant="outline" disabled={!value.trim()}>
        Open incident
      </Button>
    </form>
  );
}

export function OverviewView({ onDenied }: { onDenied: () => void }) {
  const now = useNow();
  const heading = useRef<HTMLHeadingElement>(null);
  const query = useQuery<Overview>({
    queryKey: OVERVIEW_KEY,
    queryFn: ({ signal }) => adminGet<Overview>("/api/admin/overview", { signal }),
    staleTime: 0,
  });
  const { isFetching, refetch, dataUpdatedAt, errorUpdatedAt } = query;
  const error = currentAdminError(query);
  const data = useVerifiedAdminData(OVERVIEW_KEY, query);
  const denied = isDenied(error);
  useEffect(() => {
    if (denied) onDenied();
  }, [denied, onDenied]);

  const refresh = useCallback(() => {
    void refetch();
  }, [refetch]);
  useShortcut(
    useMemo(() => ({ id: "admin-refresh", label: "Refresh Operations overview", key: "", run: refresh, group: "Operations" }), [refresh]),
  );

  // Auto-refresh every 60 s while the tab is visible; coming back to a tab that
  // missed a refresh fetches once.
  const lastAttempt = useRef(0);
  lastAttempt.current = Math.max(dataUpdatedAt, errorUpdatedAt);
  useEffect(() => {
    if (denied) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") refresh();
    }, REFRESH_EVERY_MS);
    const onVisibility = () => {
      if (document.visibilityState === "visible" && Date.now() - lastAttempt.current >= REFRESH_EVERY_MS) refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [denied, refresh]);

  // Recovered: not ok in the previous load, ok in this one.
  const previous = useRef<Overview | null>(null);
  const [recovered, setRecovered] = useState<SectionKey[]>([]);
  useEffect(() => {
    if (!data) return;
    const before = previous.current;
    if (before && before !== data)
      setRecovered(
        SECTION_KEYS.filter(
          (key) => resolve(before.sections?.[key]).status !== "ok" && resolve(data.sections?.[key]).status === "ok",
        ),
      );
    previous.current = data;
  }, [data, dataUpdatedAt]);

  // Returning from an incident puts focus back on the link it was opened from.
  useEffect(() => {
    if (!data || incidentReturn.id === null) return;
    const id = incidentReturn.id;
    incidentReturn.id = null;
    const links = Array.from(document.querySelectorAll<HTMLElement>("[data-incident-link]"));
    (links.find((el) => el.dataset.incidentLink === id) ?? document.getElementById("admin-recent-errors"))?.focus();
  }, [data]);

  if (denied) return null;
  const sections = data?.sections ?? {};
  const card = <K extends SectionKey>(id: K, render: (d: NonNullable<NonNullable<Overview["sections"][K]>["data"]>) => ReactNode) => (
    <SectionCard<NonNullable<NonNullable<Overview["sections"][K]>["data"]>>
      id={id}
      section={sections[id] as SectionEnvelope<NonNullable<NonNullable<Overview["sections"][K]>["data"]>> | undefined}
      now={now}
      recovered={recovered.includes(id)}
    >
      {render}
    </SectionCard>
  );
  const updated = formatAbsolute(data?.generatedAt);
  const version = data?.contractVersion;
  const newerContract = typeof version === "number" && version > SUPPORTED_CONTRACT_VERSION;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 ref={heading} tabIndex={-1} className="mr-auto font-serif text-xl outline-none">Overview</h2>
        <p role="status" className="text-[11px] text-muted-foreground" data-testid="admin-refresh-status">
          {isFetching
            ? "Refreshing…"
            : data
              ? `Generated ${updated ?? "at an unreported time"} · refreshes every 60 s while this tab is visible`
              : ""}
          {!isFetching && recovered.length > 0 ? ` · recovered: ${recovered.map((k) => TITLES[k]).join(", ")}` : ""}
        </p>
        <Button type="button" size="sm" variant="outline" {...busy(isFetching, refresh)} className={busyClass} data-testid="button-admin-refresh">
          Refresh
        </Button>
      </div>
      {error && !denied && (
        <>
          <RequestFailed what={data ? "The latest refresh of the overview" : "The operations overview"} error={error} onRetry={refresh} retrying={isFetching} focusAfter={() => heading.current} />
          {data && <p className="text-xs text-muted-foreground">Showing the figures from the last successful load.</p>}
        </>
      )}
      {!data && !error && <LoadingState label="Loading operations overview" />}
      {newerContract && (
        <p className="text-xs text-muted-foreground" data-testid="admin-contract-notice">
          The server reports overview contract version {version}; this console reads version {SUPPORTED_CONTRACT_VERSION}. Fields it does not know are not shown.
        </p>
      )}
      {data && ALERTING[data.alerting ?? ""] && (
        <p className="text-xs text-muted-foreground" data-testid="admin-alerting">{ALERTING[data.alerting ?? ""]}</p>
      )}
      {data && (
        <>
          <IncidentLookup />
          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2" data-testid="admin-sections">
            {card("api", (d) => <ApiSection data={d} />)}
            {card("queue", (d) => <QueueSection data={d} />)}
            {card("providers", (d) => <ProvidersSection data={d} />)}
            {card("usage", (d) => <UsageSection data={d} />)}
            {card("storage", (d) => <StorageSection data={d} />)}
            {card("exports", (d) => <ExportsSection data={d} />)}
            {card("auth", (d) => <AuthSection data={d} />)}
            {card("connectors", (d) => <ConnectorsSection data={d} />)}
            {card("capabilities", (d) => <CapabilitiesSection data={d} now={now} />)}
            {card("schedule", (d) => <ScheduleSection data={d} now={now} />)}
          </div>
          <RecoveryCheck onDenied={onDenied} />
        </>
      )}
    </div>
  );
}
