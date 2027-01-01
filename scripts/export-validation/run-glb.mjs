#!/usr/bin/env node
/**
 * node scripts/export-validation/run-glb.mjs https://ADDRESS PACKAGE_ID
 *
 * The secret comes from EXPORT_VALIDATION_SECRET, never from the command line.
 * Exits 0 when every GLB passed, 1 when one failed, and 2 when the check could
 * not be made. Run by hand: nothing schedules it. See docs/package-receipts.md.
 */
import validator from "gltf-validator";
import { runGlb } from "./glb-runner.mjs";

const [origin, packageId] = process.argv.slice(2), secret = process.env.EXPORT_VALIDATION_SECRET;
if (!origin || !packageId || !secret) {
  console.error("Usage: EXPORT_VALIDATION_SECRET=… node scripts/export-validation/run-glb.mjs https://ADDRESS PACKAGE_ID");
  process.exit(2);
}
try {
  const lines = await runGlb({ origin, secret, packageId, validator });
  for (const l of lines) console.log(`${l.path}: ${l.result}, ${l.errors} errors`);
  process.exitCode = lines.every((l) => l.result === "passed") ? 0 : 1;
} catch (error) {
  console.error(`Not checked: ${error.message}`);
  process.exitCode = 2;
}
