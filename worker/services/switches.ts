/**
 * Pause switches and read-only mode (#1329).
 *
 * Read from D1 on every request that changes something, never cached, so a pause
 * applies to the next request. Reading stays possible throughout. A pause stops new
 * work: jobs already accepted finish, because stopping them would lose what they cost.
 */
import type { Context, Next } from "hono";
import type { AppEnv, Env } from "../env";
import { ApiError, forbidden } from "../lib/errors";
import { now } from "../lib/ids";
import { EVERYONE_ONLY, SWITCHES, type ServiceSwitch, type SwitchId, type SwitchName } from "../../shared/service-switch";
import type { PublicNotice } from "../../shared/service-notice";
import { conditionalAuditStatement } from "./admin/audit";
import { ACTOR_AUTHORIZED, actorBinds, type Actor } from "./admin/grants";
import type { CapabilityDetail, CapabilityInventory } from "./capabilities";
import { accountPlan } from "./entitlements";

type Database = Pick<Env, "DB">;
export interface Person { id: string; plan?: string }

interface Row { name: string; scope: string; paused: number; reason: string | null; changed_at: string; changed_by: string }

export async function readSwitches(env: Database): Promise<ServiceSwitch[]> {
  try {
    const { results } = await env.DB.prepare("SELECT * FROM service_switches ORDER BY name, scope").all<Row>();
    return results.map((r) => ({ name: r.name, scope: r.scope, paused: r.paused === 1, reason: r.reason, changedAt: r.changed_at, changedBy: r.changed_by }));
  } catch (error) {
    // A Worker released before its migration has nothing paused. Any other failure must
    // not switch paid work back on.
    if (/no such table/i.test(String(error))) return [];
    throw error;
  }
}

/** The switch that pauses this for this person, or undefined. */
export function pausedBy(switches: ServiceSwitch[], id: SwitchId, person?: Person): ServiceSwitch | undefined {
  const scopes = [person && `account:${person.id}`, person?.plan && `plan:${person.plan}`, "all"];
  const applies = (name: string) => {
    for (const scope of scopes) {
      const row = scope && switches.find((s) => s.name === name && s.scope === scope);
      if (row) return row.paused ? row : undefined;
    }
  };
  return (id.startsWith("generation.") ? applies("generation") : undefined) ?? applies(id);
}

function refusal(row: ServiceSwitch, capability: string): ApiError {
  const label = SWITCHES[row.name as SwitchName] ?? "This generator";
  const saved = row.name === "changes" ? " Nothing was saved." : " Nothing was sent or charged.";
  return new ApiError(503, `${label} is paused.${row.reason ? ` ${row.reason}` : ""}${saved}`, { capability, reason: "paused" });
}

export function assertRunning(switches: ServiceSwitch[], id: SwitchId, person?: Person): void {
  const row = pausedBy(switches, id, person);
  if (row) throw refusal(row, id);
}

/** The plan is the one that applies now: paid, kept for the grace days, or given by an operator (#1279, #1280). Read only when a switch names a plan. */
export async function personOf(env: Database, switches: ServiceSwitch[], userId: string): Promise<Person> {
  return { id: userId, plan: switches.some((s) => s.scope.startsWith("plan:")) ? (await accountPlan(env.DB, userId)).plan : undefined };
}

/**
 * For one generator. insertJob asks last, before a job is stored. A route that calls a
 * model, or changes something before insertJob, asks first.
 */
export async function assertGeneration(env: Database, userId: string, ...providers: string[]): Promise<void> {
  const switches = await readSwitches(env);
  if (!switches.length) return;
  const person = await personOf(env, switches, userId);
  for (const provider of new Set(providers)) assertRunning(switches, `generation.${provider}`, person);
}

/** New accounts through Google or X are made by a GET, which the gate below lets through. */
export async function newAccountsPaused(env: Database): Promise<boolean> {
  const switches = await readSwitches(env);
  return !!(pausedBy(switches, "sign_ups") ?? pausedBy(switches, "changes"));
}

/** Signing in and out, and opening a protected review, stay possible while changes are paused. */
const KEPT = [/^\/api\/auth\/login$/, /^\/api\/logout$/, /^\/api\/review\/[^/]+\/unlock$/];
/** Results of work accepted earlier, sent by render machines. Refusing one would lose what it cost. */
const MACHINES = /^\/api\/(host-files|fleet\/v1)\//;
/**
 * Requests that start a model or a generation job, with the generator where the path
 * decides it. The others ask assertGeneration once they know.
 */
export const GENERATES: [RegExp, string?][] = [
  [/^\/api\/breakdowns$/, "workersai"],
  [/^\/api\/breakdowns\/[^/]+\/retry$/, "workersai"],
  [/^\/api\/chats\/[^/]+\/messages$/, "workersai"],
  [/^\/api\/scenes\/[^/]+\/commands\/propose$/, "workersai"],
  [/^\/api\/scenes\/[^/]+\/worlds$/, "worldlabs"],
  [/^\/api\/scenes\/[^/]+\/objects\/[^/]+\/split$/, "tripo"],
  [/^\/api\/(generate|iterate|animate)$/],
  [/^\/api\/scenes\/[^/]+\/(dress|dress-all|image-layouts|jobs\/retry-failed)$/],
  [/^\/api\/jobs\/[^/]+\/(retry|regenerate)$/],
];

/** Requests that start a payment. */
const PAYS = ["/api/stripe/checkout", "/api/billing/credits/top-up"];

export async function pauseGate(c: Context<AppEnv>, next: Next) {
  const path = c.req.path;
  // Operators keep their console, or nobody could end a pause.
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method) || path.startsWith("/api/admin/")) return next();
  const switches = await readSwitches(c.env);
  if (switches.length) {
    if (!MACHINES.test(path) && !KEPT.some((p) => p.test(path))) assertRunning(switches, "changes");
    const user = c.get("user");
    const person = user && await personOf(c.env, switches, user.id);
    if (path === "/api/auth/register") assertRunning(switches, "sign_ups");
    if (PAYS.includes(path)) assertRunning(switches, "checkout", person);
    const generates = GENERATES.find(([p]) => p.test(path));
    if (generates) assertRunning(switches, generates[1] ? `generation.${generates[1]}` : "generation", person);
  }
  return next();
}

/** What GET /api/capabilities says while something is paused. Other reasons it is off come first. */
export function withPauses(inventory: CapabilityInventory<CapabilityDetail>, switches: ServiceSwitch[], person?: Person): CapabilityInventory<CapabilityDetail> {
  if (!switches.length) return inventory;
  return {
    ...inventory,
    capabilities: inventory.capabilities.map((c) => {
      const id: SwitchId | null = c.id === "billing.checkout" ? "checkout"
        : c.area === "generation" || c.area === "analysis" ? (c.provider ? `generation.${c.provider}` : "generation") : null;
      if (!id || (c.state !== "available" && c.state !== "unavailable")) return c;
      const row = pausedBy(switches, "changes") ?? pausedBy(switches, id, person);
      return row ? { ...c, state: "disabled", reason: "paused", since: row.changedAt, message: `${c.label} is paused.${row.reason ? ` ${row.reason}` : ""}` } : c;
    }),
  };
}

/** Read-only mode is announced like any other notice. */
export function readOnlyNotice(switches: ServiceSwitch[]): PublicNotice[] {
  const row = pausedBy(switches, "changes");
  return row ? [{
    id: `changes-${row.changedAt}`,
    severity: "maintenance",
    area: SWITCHES.changes,
    body: `You can open your work, but changes made now are not saved.${row.reason ? ` ${row.reason}` : ""}`,
    startsAt: row.changedAt,
    endsAt: null,
  }] : [];
}

export interface SwitchInput { name: string; scope: string; paused: boolean | null; reason: string | null }

/** Sets one switch, or removes it (paused: null). The change and its audit row are one batch. */
export async function setSwitch(env: Env, actor: Actor, input: SwitchInput): Promise<ServiceSwitch[]> {
  const at = now();
  const change = input.paused === null
    ? env.DB.prepare(`DELETE FROM service_switches WHERE name = ? AND scope = ? AND ${ACTOR_AUTHORIZED}`)
        .bind(input.name, input.scope, ...actorBinds(actor))
    : env.DB.prepare(
        `INSERT INTO service_switches (name, scope, paused, reason, changed_at, changed_by)
         SELECT ?, ?, ?, ?, ?, ? WHERE ${ACTOR_AUTHORIZED}
         ON CONFLICT (name, scope) DO UPDATE SET paused = excluded.paused, reason = excluded.reason,
           changed_at = excluded.changed_at, changed_by = excluded.changed_by`,
      ).bind(input.name, input.scope, input.paused ? 1 : 0, input.reason, at, actor.userId, ...actorBinds(actor));
  const verb = input.paused === null ? "removed" : input.paused ? "paused" : "on";
  const [changed] = await env.DB.batch([
    change,
    conditionalAuditStatement(env.DB, {
      actorUserId: actor.userId,
      action: "switch.set",
      target: `${input.name} ${input.scope}`,
      reason: input.reason ? `${verb}: ${input.reason}` : verb,
      outcome: "success",
      correlationId: actor.correlationId,
    }, "changes() > 0", [], at),
  ]);
  if (!changed.meta.changes) {
    if (input.paused !== null) throw forbidden("Super admin access required");
    throw new ApiError(404, "This switch is not set");
  }
  return readSwitches(env);
}

/** Null when the name and scope go together; otherwise what is wrong. */
export function switchProblem(name: string, scope: string): string | null {
  return scope !== "all" && EVERYONE_ONLY.includes(name) ? `${SWITCHES[name as SwitchName]} can only be paused for everyone` : null;
}
