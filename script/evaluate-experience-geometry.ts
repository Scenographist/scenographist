/** Reproducible offline handoffs for original scenes, without scene registration or providers. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import museum from "../tests/fixtures/experience/museum.json" with { type: "json" };
import immersive from "../tests/fixtures/experience/immersive-installation.json" with { type: "json" };
import exhibition from "../tests/fixtures/experience/exhibition.json" with { type: "json" };
import festival from "../tests/fixtures/experience/festival.json" with { type: "json" };
import retail from "../tests/fixtures/experience/experiential-retail.json" with { type: "json" };
import { sceneSchema } from "../shared/scene";
import { analyzeJourneys } from "../shared/lens/experience/journeys";
import { analyzeExhibition } from "../shared/lens/experience/exhibition";
import {
  ledSurface,
  projectionGeometry,
  surfaceGeometry,
  viewingAnalysis,
} from "../shared/lens/experience/audiovisual";
import { experienceHandoff } from "../shared/lens/experience/handoff";
import { materialAssembly } from "../tests/fixtures/experience/material-assembly";

const root = process.argv[2];
if (!root)
  throw new Error(
    "Usage: node --import tsx script/evaluate-experience-geometry.ts OUTPUT_DIRECTORY",
  );
let files = 0;
const results = [];
for (const sample of [museum, immersive, exhibition, festival, retail]) {
  const scene = sceneSchema.parse(sample.scene),
    before = JSON.stringify({ scene, plan: sample.plan });
  const journeys = analyzeJourneys(sample.plan, scene),
    stands = analyzeExhibition(sample.plan, scene, sample.options);
  const av = {
    surface: surfaceGeometry(sample.av.surface),
    viewing: viewingAnalysis(sample.av.viewer, sample.av.surface),
    projection: projectionGeometry({
      ...sample.av.projection,
      throwRatio: {
        ...sample.av.projection.throwRatio,
        evidence: {
          ...sample.av.projection.throwRatio.evidence,
          kind: "explicit-input",
        },
      },
    }),
    led: ledSurface({
      ...sample.av.led,
      evidence: { ...sample.av.led.evidence, kind: "explicit-input" },
    }),
  };
  assert.deepEqual(
    journeys.routes.map((r) => r.lengthM),
    sample.expected.routeLengthsM,
  );
  assert.equal(stands.utilization.venueAreaM2, sample.expected.venueAreaM2);
  assert.equal(
    stands.utilization.allocatedAreaM2,
    sample.expected.allocatedAreaM2,
  );
  assert.equal(av.surface.areaM2, sample.expected.screenAreaM2);
  assert.deepEqual(av.projection.distanceRangeM, sample.expected.throwRangeM);
  assert.equal(av.led.areaM2, sample.expected.ledAreaM2);
  assert.equal(JSON.stringify({ scene, plan: sample.plan }), before);
  const directory = path.join(root, scene.id);
  await mkdir(directory, { recursive: true });
  const outputs = {
    ...experienceHandoff(sample.plan, scene),
    "geometry-analysis.json":
      JSON.stringify(
        { version: 1, units: "m", journeys, exhibition: stands, av },
        null,
        2,
      ) + "\n",
  };
  for (const [name, content] of Object.entries(outputs)) {
    await writeFile(path.join(directory, name), content);
    files++;
  }
  results.push({
    id: scene.id,
    routeLengthsM: sample.expected.routeLengthsM,
    allocatedAreaM2: stands.utilization.allocatedAreaM2,
    venueAreaM2: stands.utilization.venueAreaM2,
  });
}
// A distinct authored hierarchy fixture exercises existing scene material semantics.
const assembly=materialAssembly(), materialDirectory=path.join(root,assembly.s.id);
await mkdir(materialDirectory,{recursive:true});
for(const [name,content] of Object.entries(experienceHandoff(assembly.p,assembly.s))){
  await writeFile(path.join(materialDirectory,name),content);files++;
}
console.log(
  JSON.stringify(
    {
      fixtures: results,
      files,
      materialFixtures: 1,
      providerCalls: 0,
      sceneSchemaChanges: false,
      complianceCertification: false,
    },
    null,
    2,
  ),
);
