/**
 * Writes the #387 offline spatial fixture record. Deterministic: re-running it
 * must produce the same file. Usage: npx tsx scripts/sound/offline-fixture.ts
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { runOfflineFixture } from "../../shared/sound/evidence";

const out = resolve(
  import.meta.dirname,
  "../../docs/sound/2026-12-11-offline-spatial-fixture.json",
);
writeFileSync(
  out,
  `${JSON.stringify({ date: "2026-12-11", ...runOfflineFixture() }, null, 2)}\n`,
);
console.log(out.replace(resolve(import.meta.dirname, "../.."), "."));
