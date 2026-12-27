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
import { readHistoryBase, type HistoryBase } from "./history";

export interface CliOptions extends Options {
  online: boolean;
  json: boolean;
  secretsFile?: string;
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
  };
}
export async function runPreflight(
  options: CliOptions,
  token = process.env.CLOUDFLARE_API_TOKEN,
) {
  const initial = inspect(options);
  return options.online ? verifyRemote(initial, token) : initial.report;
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
