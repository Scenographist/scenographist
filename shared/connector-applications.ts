/**
 * The applications a person can connect or open a file in (#1283), and the
 * dated records that say what was really tried. The Apps page reads a card's
 * state from these records only, so no card can claim more than one shows.
 *
 * To change a card, add a record file to docs/receiving or docs/evidence, then
 * a line here. A test checks that the file exists and agrees on date and version.
 */
export const APPLICATIONS = ["claude", "chatgpt", "unreal", "blender", "unity", "godot"] as const;
export type Application = (typeof APPLICATIONS)[number];
export const APPLICATION_NAMES: Record<Application, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  unreal: "Unreal Engine",
  blender: "Blender",
  unity: "Unity",
  godot: "Godot",
};
export const isAssistant = (application: string) => application === "claude" || application === "chatgpt";

/** What a token says it is for. "other" is any client the list does not name. */
export const CONNECTION_KINDS = [...APPLICATIONS, "other"] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

export interface ApplicationRecord {
  application: Application;
  /** The day it was tried. */
  date: string;
  version: string;
  /** Path in this repository. */
  record: string;
  result: "passed" | "failed";
  /** "part": some steps of the full run were not done, so the card cannot read Available. */
  covers: "full" | "part";
  /** One or two plain sentences for the card. */
  finding: string;
}

export const APPLICATION_RECORDS: readonly ApplicationRecord[] = [
  {
    application: "claude",
    date: "2026-12-09",
    version: "Claude Code 2.1.340",
    record: "docs/evidence/mcp-claude-code-local.json",
    result: "passed",
    covers: "part",
    finding: "It connected with a token, listed the tools, and was refused after the token was revoked. This was on a local server. It has not read a scene in a recorded run, and sign-in from claude.ai has not been tried.",
  },
  {
    application: "blender",
    date: "2026-12-09",
    version: "5.3.1",
    record: "docs/receiving/2026-12-09-publication-blender.json",
    result: "passed",
    covers: "full",
    finding: "Published test takes opened with their objects and materials in place.",
  },
  {
    application: "godot",
    date: "2026-12-23",
    version: "4.7.2",
    record: "docs/receiving/2026-12-23-godot-doorways.json",
    result: "passed",
    covers: "full",
    finding: "A test level opened with its collision, and a test player walked through a door.",
  },
];

/**
 * Applications a scheduled job checks again, with its last recorded pass. A
 * run that fails, or that nobody recorded, leaves the date behind, so the card
 * goes out of date by itself. Record a failed run with result "failed" to say
 * so at once. .github/workflows/receiver-compatibility.yml cannot write here.
 */
export const SCHEDULED_CHECKS: readonly {
  application: Application;
  workflow: string;
  everyDays: number;
  last: { date: string; result: "passed" | "failed"; run: string };
}[] = [
  {
    application: "godot",
    workflow: ".github/workflows/receiver-compatibility.yml",
    everyDays: 7,
    last: { date: "2026-12-22", result: "passed", run: "https://github.com/Scenographist/scenographist/actions/runs/51051830675" },
  },
];

export type ApplicationState = "available" | "stale" | "partial" | "failed" | "unopened" | "untested";
export interface ApplicationStatus {
  state: ApplicationState;
  /** The newest record, or null when there is none. */
  record: ApplicationRecord | null;
  /** Last scheduled check, when the application has one. */
  checked: { date: string; result: "passed" | "failed" } | null;
}
const DAY_MS = 86_400_000;

export function applicationStatus(
  application: Application,
  now: number,
  records: readonly ApplicationRecord[] = APPLICATION_RECORDS,
  schedule: typeof SCHEDULED_CHECKS = SCHEDULED_CHECKS,
): ApplicationStatus {
  const record = records.filter((r) => r.application === application).sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;
  const check = schedule.find((s) => s.application === application) ?? null;
  const checked = check && { date: check.last.date, result: check.last.result };
  const state = ((): ApplicationState => {
    if (!record) return isAssistant(application) ? "untested" : "unopened";
    if (record.result === "failed") return "failed";
    // One day's grace: the job runs in the morning and is recorded after it.
    if (check && (check.last.result === "failed" || now >= Date.parse(check.last.date) + (check.everyDays + 2) * DAY_MS)) return "stale";
    return record.covers === "part" ? "partial" : "available";
  })();
  return { state, record, checked };
}

/**
 * The assistant a sign-in belongs to, from the web address its sign-in code is
 * sent to. The name a client gives itself is not used, and an address on the
 * person's own computer names no one. No real sign-in from either assistant
 * has been recorded yet, so these addresses are still to be confirmed.
 */
const SIGN_IN_HOSTS: Record<string, Application> = {
  "claude.ai": "claude",
  "claude.com": "claude",
  "chatgpt.com": "chatgpt",
};
export function applicationForRedirect(redirectUri: string): Application | null {
  try {
    const url = new URL(redirectUri);
    return url.protocol === "https:" && Object.hasOwn(SIGN_IN_HOSTS, url.host) ? SIGN_IN_HOSTS[url.host] : null;
  } catch {
    return null;
  }
}
