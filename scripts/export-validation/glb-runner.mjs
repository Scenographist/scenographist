/**
 * Checks the GLB files of one handoff package with the Khronos glTF Validator
 * and sends the results (#1100). run-glb.mjs is the command.
 *
 * It sends nothing unless every GLB was read and the validator finished on all
 * of them. An outage, a timeout or a crash therefore leaves the package "not
 * yet" checked. It can never leave it passed.
 */
export const TOOL = "Khronos glTF Validator";
const TIMEOUT = 60_000;
/** The API keeps at most this many findings; the error count is always the full one. */
const MAX_FINDINGS = 50;

const cut = (text, length) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);
async function sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** What the validator found in one file, as the API takes it. */
export async function checkGlb(validator, bytes) {
  const report = await validator.validateBytes(bytes, {
    format: "glb", maxIssues: 0, writeTimestamp: false,
    // A package holds everything it needs. Anything outside the file is an error, and nothing is fetched.
    externalResourceFunction: () => Promise.reject(new Error("The file refers to something outside itself")),
  });
  const { numErrors, messages } = report?.issues ?? {};
  if (!Number.isInteger(numErrors) || !Array.isArray(messages)) throw new Error("The validator did not finish its report");
  return {
    checks: [{ name: "Errors against the glTF 2.0 specification", expected: 0, observed: numErrors }],
    findings: messages.filter((m) => m.severity <= 1).sort((a, b) => a.severity - b.severity).slice(0, MAX_FINDINGS).map((m) => ({
      severity: m.severity === 0 ? "error" : "warning", code: cut(m.code, 200), message: cut(m.message, 500), ...(m.pointer ? { pointer: cut(m.pointer, 300) } : {}),
    })),
  };
}

/** Returns one line per file. Throws, having sent nothing, when any file could not be checked. */
export async function runGlb({ origin, secret, packageId, validator, fetch = globalThis.fetch, now = () => new Date() }) {
  const url = new URL(origin);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("The address must start with https://");
  const base = `${url.origin}/api/validation-runner/exports/${encodeURIComponent(packageId)}`;
  const call = async (path, init = {}) => {
    // Never follow a redirect: it would carry the secret to another address.
    const res = await fetch(`${base}${path}`, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT), headers: { ...init.headers, Authorization: `Bearer ${secret}` } });
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path || "package"} answered ${res.status}`);
    return res;
  };
  const manifest = await (await call("")).json();
  const files = manifest.files.filter((f) => f.path.toLowerCase().endsWith(".glb"));
  if (!files.length) throw new Error("This package has no GLB file");
  const toolVersion = validator.version(), reports = [];
  if (!toolVersion) throw new Error("The validator did not state its version");
  for (const file of files) {
    const bytes = new Uint8Array(await (await call(`/files/${file.path.split("/").map(encodeURIComponent).join("/")}`)).arrayBuffer());
    if ((await sha256(bytes)) !== file.sha256) throw new Error(`${file.path} is not the file the package lists`);
    reports.push({ path: file.path, sha256: file.sha256, packageSha256: manifest.packageSha256, tool: TOOL, toolVersion, ranAt: now().toISOString(), ...(await checkGlb(validator, bytes)) });
  }
  const lines = [];
  for (const report of reports) {
    const { result } = await (await call("/results", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(report) })).json();
    lines.push({ path: report.path, result, errors: report.checks[0].observed });
  }
  return lines;
}
