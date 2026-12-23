import assert from "node:assert/strict";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { main } from "./main";
import { evaluateBootPosture, networkExpectations } from "./posture";

const unprivileged = [
  "Uid:\t1000\t1000\t1000\t1000",
  ...["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"].map(field => `${field}:\t0000000000000000`),
  "NoNewPrivs:\t1",
].join("\n");

test("synthetic posture covers every expected allow and refusal without becoming live evidence", () => {
  const result = evaluateBootPosture(unprivileged, networkExpectations, "simulated");
  assert.deepEqual(result, { state: "refused", sources: "simulated", uid: 1000, effectiveCapabilities: "0000000000000000", failures: ["live-recipe-namespace"] });
  // Model a successful isolated namespace as a verifier test only; no network or process measurement runs.
  assert.equal(evaluateBootPosture(unprivileged, networkExpectations, "recipe-namespace").state, "ready");
  for (const check of Object.keys(networkExpectations) as (keyof typeof networkExpectations)[]) {
    assert.ok(evaluateBootPosture(unprivileged, { ...networkExpectations, [check]: "unavailable" }, "recipe-namespace").failures.includes(check));
  }
  assert.ok(evaluateBootPosture(unprivileged, { ...networkExpectations, metadataIpv6: "reachable" }, "recipe-namespace").failures.includes("metadataIpv6"));
});

test("refuses saved root IDs, nonzero capabilities and missing no-new-privileges", () => {
  const altered = unprivileged.replace("1000\t1000\t1000\t1000", "1000\t1000\t0\t1000")
    .replace("CapAmb:\t0000000000000000", "CapAmb:\t0000000000000400").replace("NoNewPrivs:\t1", "");
  const result = evaluateBootPosture(altered, networkExpectations, "recipe-namespace");
  assert.deepEqual(result.failures, ["uid", "linux-capabilities", "no-new-privileges"]);
});

test("cloud startup with unavailable evidence never reads its enrollment code", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sceno-cloud-posture-"));
  try {
    const file = path.join(dir, "config.json");
    await writeFile(file, JSON.stringify({
      mode: "dedicated", serviceUrl: "https://control.example.test", environment: "fixture", pool: "studio", slots: 1,
      scratchRoot: path.join(dir, "scratch"), identityFile: path.join(dir, "identity.json"), stateFile: path.join(dir, "state.json"),
      limits: { wallClockMs: 1000, inputBytes: 1000, scratchBytes: 1000 }, backoff: { initialMs: 10, maxMs: 100 },
      host: { class: "cloud-ephemeral", displayName: "Synthetic VM", region: "fixture", expiresAt: "2040-01-01T00:00:00Z",
        drainMs: 1000, image: { revision: "fixture", manifestDigest: `sha256:${"a".repeat(64)}` } },
    }));
    const lines: string[] = [];
    const status = await main(["--config", file, "--run"], {
      get SCENOGRAPHIST_ENROLLMENT_CODE(): never { throw Error("Cloud startup accessed the enrollment code"); },
    }, line => lines.push(line));
    assert.equal(status, 1);
    assert.equal(JSON.parse(lines[0]).posture.state, "refused");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
