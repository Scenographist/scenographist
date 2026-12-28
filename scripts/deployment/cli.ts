import { boundedText } from "./files";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  inspect,
  exitCode,
  parseSecretNames,
  SECRET_NAMES,
  type Target,
  type Capability,
  type Options,
  type Intent,
  type Report,
} from "./preflight";
import { verifyRemote } from "./remote";
import { compareApplied, readApplied } from "./applied";
import { migrationsIn } from "./schema";
import { operationEnvironment, wranglerIn, type Wrangler } from "./wrangler";
import { readHistoryBase, type HistoryBase } from "./history";

export interface CliOptions extends Options {
  online: boolean;
  json: boolean;
  secretsFile?: string;
  /** Where a remote migration puts its export and restore point. */
  backupDir?: string;
}
const capabilities = [
  "breakdown",
  "vision",
  "world",
  "sam3d",
  "segmentation",
  "cad",
  "meshy",
  "tripo",
];
export function argumentsFor(argv: string[], root = process.cwd()): CliOptions {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      target: { type: "string", default: "local" },
      config: { type: "string" },
      intent: { type: "string" },
      "secret-names": { type: "string" },
      "secrets-file": { type: "string" },
      capabilities: { type: "string" },
      "history-base": { type: "string" },
      "backup-dir": { type: "string" },
      online: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
  });
  if (!["local", "preview", "production"].includes(values.target!))
    throw new Error();
  const selected = values.capabilities ? values.capabilities.split(",") : [];
  if (selected.some((x) => !capabilities.includes(x))) throw new Error();
  function jsonFile(file: string) {
    const text = boundedText(resolve(root, file));
    if (text.length > 1024 * 1024) throw new Error();
    return JSON.parse(text);
  }
  const names = values["secret-names"]
    ? parseSecretNames(jsonFile(values["secret-names"]))
    : [];
  const plannedNames: string[] = [];
  if (values["secrets-file"]) {
    const secrets = jsonFile(values["secrets-file"]);
    if (
      !secrets ||
      typeof secrets !== "object" ||
      Array.isArray(secrets) ||
      Object.keys(secrets).some(
        (k) =>
          !(SECRET_NAMES as readonly string[]).includes(k) ||
          typeof secrets[k] !== "string" ||
          !secrets[k].trim(),
      )
    )
      throw new Error();
    plannedNames.push(...Object.keys(secrets));
  }
  let historyBase: HistoryBase | "unavailable" | undefined;
  if (values["history-base"] !== undefined)
    try {
      historyBase = readHistoryBase(
        root,
        values["history-base"],
        values.config,
      );
    } catch {
      historyBase = "unavailable";
    }
  return {
    root,
    config: values.config,
    historyBase,
    target: values.target as Target,
    intent: values.intent ? (jsonFile(values.intent) as Intent) : undefined,
    secretNames: [
      ...new Set(values.online ? plannedNames : [...names, ...plannedNames]),
    ],
    capabilities: selected as Capability[],
    online: values.online!,
    json: values.json!,
    secretsFile: values["secrets-file"],
    backupDir: values["backup-dir"],
  };
}
export async function runPreflight(
  options: CliOptions,
  token = process.env.CLOUDFLARE_API_TOKEN,
) {
  const initial = inspect(options);
  if (!options.online) return initial.report;
  const report = await verifyRemote(initial, token);
  if (report.remote !== "verified" || !options.intent) return report;
  return verifyApplied(
    report,
    options.root,
    ["--config", resolve(options.root, options.config ?? "wrangler.toml"), "--env", options.target, "--remote"],
    wranglerIn(options.root, options.root, operationEnvironment(process.env, options.intent.accountId)),
  );
}
/** Adds what the database has applied to a report whose remote checks passed. */
export async function verifyApplied(report: Report, root: string, where: string[], wrangler: Wrangler): Promise<Report> {
  try {
    const { findings, ...applied } = compareApplied(migrationsIn(root), await readApplied(wrangler, where));
    report.applied = applied;
    report.findings.push(...findings.map((f) => ({ ...f, level: "error" as const })));
    if (applied.pending.length)
      report.findings.push({
        code: "APPLIED_PENDING", level: "warning", field: "d1_migrations",
        message: `The database lacks ${applied.pending.length} migration(s): ${applied.pending.join(", ")}. Apply them before deploying.`,
      });
  } catch {
    report.findings.push({ code: "APPLIED_READ", level: "error", field: "d1_migrations", message: "The database's applied migrations could not be read. Details are suppressed." });
  }
  report.ok = !report.findings.some((f) => f.level === "error");
  report.remote = report.ok ? "verified" : "incomplete";
  return report;
}
export function render(report: Report, json = false) {
  if (json) return JSON.stringify(report, null, 2);
  return [
    `Deployment preflight: ${report.target}; ${report.findings.some((f) => f.code === "WORKER_INITIAL") ? "first deploy; " : ""}${report.ok ? "configuration checks passed" : "blocked"}; remote ${report.remote}`,
    ...report.findings.map(
      (f) => `${f.level.toUpperCase()} ${f.code} [${f.field}] ${f.message}`,
    ),
    ...(report.target !== "local" && report.remote !== "verified"
      ? ["Remote readiness is unverified. This command performs no deployment."]
      : []),
  ].join("\n");
}
export async function main(argv = process.argv.slice(2)) {
  try {
    const options = argumentsFor(argv);
    const report = await runPreflight(options);
    console.log(render(report, options.json));
    process.exitCode = exitCode(report);
  } catch {
    console.error(
      "ERROR PREFLIGHT_INPUT: Invalid arguments, configuration or metadata file. Input values and parser details are suppressed.",
    );
    process.exitCode = 1;
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await main();
