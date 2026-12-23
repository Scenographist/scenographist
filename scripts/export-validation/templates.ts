/** Authored analytic oracles are in template-cases.json, never derived from output geometry. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import cases from "./template-cases.json";
import { TEMPLATES } from "../../worker/services/buildsheet/templates";
import { stepFile } from "../../worker/services/buildsheet/step";

export function writeTemplateFixtures(out: string) {
  mkdirSync(out, { recursive: true });
  const results = cases.map(sample => {
    const result = TEMPLATES[sample.kind]({ ...sample, material: "plywood" });
    const file = `${sample.name}.step`;
    writeFileSync(join(out, file), stepFile({ name: sample.name, primitives: result.primitives,
      timestamp: "2026-12-08T00:00:00Z", description: "Authored nominal dimensions; review before fabrication" }));
    return { file, name: sample.name, solids: sample.expected.solids, expected: sample.expected };
  });
  writeFileSync(join(out, "manifest.json"), JSON.stringify({ providerCalls: 0, results }, null, 2));
  writeFileSync(join(out, "validation-contract.json"), JSON.stringify({ contractVersion: 1, fileUnits: "mm",
    axes: "Piece-local X=scene X, Y=scene Z, Z=scene Y; this axis permutation reverses handedness",
    source: { kind: "authored-template", dimensionReview: "unreviewed", structuralCertification: false },
    cases: results.map(sample => ({ file: sample.file, name: sample.name, expected: {
      volumeM3: sample.expected.volumeM3, solids: sample.expected.solids, faces: 6 * sample.expected.solids,
      dimensionsMm: [sample.expected.overall.width, sample.expected.overall.depth, sample.expected.overall.height].map(n => n * 1000),
      minMm: sample.expected.minMm, maxMm: sample.expected.maxMm,
    } })),
  }, null, 2));
}

if (process.argv[1]?.endsWith("/templates.ts")) {
  if (!process.argv[2]) throw new Error("Usage: tsx scripts/export-validation/templates.ts OUT");
  writeTemplateFixtures(process.argv[2]);
}
