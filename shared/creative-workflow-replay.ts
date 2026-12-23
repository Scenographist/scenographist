import { z } from "zod";
import { bindWorkflowParameters, checkWorkflowComposition, creativeWorkflows, type CreativeWorkflow } from "./creative-workflows";
import { canonicalJson, sha256Hex } from "./export/take-publication";

type ArtifactKind = CreativeWorkflow["input"];
type Artifact = { kind: ArtifactKind; values: Record<string, string | number | boolean | null> };
type Step = { id: CreativeWorkflow["id"]; version: CreativeWorkflow["version"]; parameters: Record<string, unknown> };

const values = z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/), z.union([
  z.string().max(300), z.number().finite(), z.boolean(), z.null(),
])).refine(value => Object.keys(value).length <= 32);
const identity = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);

/** The fixture receiver may vary presentation only. The values form its comparison contract. */
export type OfflineFixtureAdapter = {
  id: string;
  evaluate: (request: { step: Step; input: Artifact; expectedOutput: ArtifactKind }) => {
    kind: ArtifactKind;
    values: Artifact["values"];
    presentation: "compact" | "expanded";
  };
};

/** Exercises authored synthetic fixtures only. No provider, project or asset IO. */
export async function replayWorkflowFixture(input: Artifact, steps: readonly Step[], adapter: OfflineFixtureAdapter) {
  const adapterId = identity.parse(adapter.id);
  if (!steps.length || steps.length > 13) throw new Error("Supply one to thirteen pinned workflow steps");
  const cards = steps.map(step => {
    const card = creativeWorkflows.find(candidate => candidate.id === step.id && candidate.version === step.version);
    if (!card) throw new Error(`Unknown workflow version for ${step.id}`);
    return card;
  });
  checkWorkflowComposition(cards);
  if (cards[0].input !== input.kind) throw new Error("Initial fixture artifact is incompatible");
  const bound = steps.map((step, index) => ({ id: step.id, version: step.version, parameters: bindWorkflowParameters(cards[index], step.parameters) }));
  const fixture = { kind: input.kind, values: values.parse(input.values) };
  const fixtureDigest = await sha256Hex(canonicalJson(fixture));
  const definitions = await Promise.all(cards.map(card => sha256Hex(canonicalJson(card))));
  const recipeDigest = await sha256Hex(canonicalJson({ steps: bound, definitions }));
  let current = fixture;
  const receipts = [];
  for (let index = 0; index < bound.length; index++) {
    const step = bound[index];
    const expectedOutput = cards[index].output;
    const result = adapter.evaluate({ step: structuredClone(step), input: structuredClone(current), expectedOutput });
    if (result.kind !== expectedOutput) throw new Error(`${step.id} returned an incompatible artifact`);
    const output = { kind: result.kind, values: values.parse(result.values) };
    const presentation = z.enum(["compact", "expanded"]).parse(result.presentation);
    receipts.push({
      id: step.id, version: step.version, definitionDigest: definitions[index],
      inputDigest: await sha256Hex(canonicalJson(current)), parameterDigest: await sha256Hex(canonicalJson(step.parameters)),
      semanticDigest: await sha256Hex(canonicalJson(output)), artifactDigest: await sha256Hex(canonicalJson({ ...output, presentation })),
    });
    current = output;
  }
  return { schema: "scenographist.workflow-fixture/v1" as const, adapterId, fixtureDigest, recipeDigest, receipts, final: current };
}
