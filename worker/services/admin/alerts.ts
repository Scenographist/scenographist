/**
 * Tells operators when a section of the operations console changes (#1123).
 * Once an hour the sections are compared with what was last sent, and the
 * changes go out as one message. It holds section names, states and the
 * console's own reasons, which are counts; never an account, a prompt or an id.
 *
 * ALERT_WEBHOOK_URL is a secret, because whoever has it can post there. Unset
 * means nothing is sent or remembered, and the console says so.
 */
import type { Env } from "../../env";
import type { TaskReport } from "../schedule";
import { buildOverview, scheduleTrouble, type Section } from "./overview";

export type Alerting = "on" | "off" | "invalid";
const TIMEOUT_MS = 10_000;

function destination(env: Pick<Env, "ALERT_WEBHOOK_URL">): URL | null | "invalid" {
  const value = env.ALERT_WEBHOOK_URL;
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url : "invalid";
  } catch {
    return "invalid";
  }
}

export function alerting(env: Pick<Env, "ALERT_WEBHOOK_URL">): Alerting {
  const to = destination(env);
  return to === null ? "off" : to === "invalid" ? "invalid" : "on";
}

/** A quiet hour: nothing was measured, so there is no news either way. */
const UNKNOWN = /^no telemetry in the last /;
/** Comes and goes in ordinary use: one person trying a password too often. */
const ORDINARY = / rate limited in the last /;

/** What is wrong with a section, in the console's words; empty when nothing is, null when it is not known. */
function trouble(name: string, section: Section<unknown>): string[] | null {
  if (section.status === "ok") return [];
  if (name === "schedule" && section.status === "degraded") {
    // This job's own failed run is not news: whoever would read it did not get it.
    const { tasks } = section.data as { tasks: TaskReport[] };
    return scheduleTrouble(tasks.filter((t) => t.task !== "sendAlerts"))?.split("; ") ?? [];
  }
  const reason = section.reason ?? section.status;
  return UNKNOWN.test(reason) ? null : reason.split("; ").filter((part) => !ORDINARY.test(part));
}

/** The JSON body `{ "text": ... }` is what Slack and many other services take. */
async function send(to: URL, lines: string[]): Promise<void> {
  let ok = false;
  try {
    // Not following a redirect: the message goes to the address that was set, or nowhere.
    const res = await fetch(to, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: lines.join("\n") }),
      redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel();
    ok = res.ok;
  } catch { /* The error can hold the address, so it is not passed on. */ }
  if (!ok) throw new Error("The alert was not accepted");
}

export async function sendAlerts(env: Env, nowMs = Date.now()): Promise<void> {
  const to = destination(env);
  if (to === null) return;
  if (to === "invalid") throw new Error("ALERT_WEBHOOK_URL is not an https address");
  const place = `Scenographist ${env.ENVIRONMENT}`;

  let told: Map<string, string>;
  try {
    const { results } = await env.DB.prepare("SELECT section, kind FROM alert_state").all<{ section: string; kind: string }>();
    told = new Map(results.map((row) => [row.section, row.kind]));
  } catch {
    // What was said before cannot be known. An outage is worth saying every hour.
    await send(to, [`${place}: the database could not be read.`]);
    throw new Error("The alert state could not be read");
  }

  const { sections } = await buildOverview(env, nowMs);
  const changes = Object.entries(sections).flatMap(([name, section]) => {
    const reasons = trouble(name, section);
    if (!reasons) return [];
    // Without the counts, so that one more failure of the same kind is not a new message.
    const kind = reasons.length ? `${section.status}: ${reasons.join("; ").replace(/\d+/g, "#")}` : "";
    return [{ name, kind, line: reasons.length ? `${section.status} (${reasons.join("; ")})` : "ok again" }];
  }).filter(({ name, kind }) => kind !== (told.get(name) ?? ""));
  if (!changes.length) return;
  await send(to, [
    `${place}: the operations console changed.`,
    ...changes.map(({ name, line }) => `- ${name}: ${line}`),
  ]);
  // Written after sending: if this fails, the same news comes twice and is not lost.
  await env.DB.batch(changes.map(({ name, kind }) => env.DB.prepare(
    "INSERT INTO alert_state (section, kind, told_at) VALUES (?1, ?2, ?3) ON CONFLICT (section) DO UPDATE SET kind = ?2, told_at = ?3",
  ).bind(name, kind, new Date(nowMs).toISOString())));
}
