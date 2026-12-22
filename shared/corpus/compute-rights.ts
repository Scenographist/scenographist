import { z } from "zod";
import { permissionSchema } from "./example";

const id = z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,99}$/);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const purpose = z.enum(["evaluation", "training", "inference"]);
const byteLimit = z.number().int().positive().max(1024 * 1024);
export const RIGHTS_SCHEMA = "scenographist.compute-rights/v1";

export const computeRightsSchema = z.object({
  schema: z.literal(RIGHTS_SCHEMA),
  id,
  assetId: id,
  digest: sha256,
  source: z.object({
    origin: z.enum(["authored-fixture", "external", "customer-project"]),
    reference: z.string().trim().min(1).max(500),
  }).strict(),
  licenseText: z.string().trim().min(1).max(4000),
  permission: permissionSchema.omit({ scope: true }),
  approval: z.object({
    // The fixture checks the policy contract. This can never name a live approval.
    authority: z.literal("synthetic-owner-fixture"),
    reference: id,
    purpose: z.array(purpose).min(1).max(3),
    approvedRecipes: z.array(id).min(1).max(16),
    customerTrainingConsent: id.optional(),
  }).strict(),
}).strict();
export type ComputeRights = z.infer<typeof computeRightsSchema>;

export const researchArtifactSchema = z.object({
  id,
  kind: z.enum(["dataset", "weights"]),
  digest: sha256,
  bytes: byteLimit,
  rightsId: id,
}).strict();
type Artifact = z.infer<typeof researchArtifactSchema>;

const scopeSchema = z.object({
  id,
  stage: z.literal("synthetic-fixture"),
  weightsId: id,
  trainingDatasetIds: z.array(id).min(1).max(16),
  codeDigest: sha256,
  evaluationDigest: sha256,
}).strict();

export const researchCatalogSchema = z.object({
  artifacts: z.array(researchArtifactSchema).max(100),
  rights: z.array(z.unknown()).max(100),
  models: z.array(scopeSchema).max(40),
  recipes: z.array(z.object({
    id,
    purpose,
    inputs: z.array(id).min(1).max(16),
    modelId: id.optional(),
  }).strict()).max(40),
}).strict();

export const fixtureLeaseInputSchema = z.object({
  id,
  nodeId: id,
  recipeId: id,
  cap: z.object({
    wallMs: z.number().int().positive().max(60_000),
    inputBytes: byteLimit,
    // Production cap policy and checkpoint lifecycle belong to #455.
    creditMicros: z.literal(0),
  }).strict(),
}).strict();

type Recipe = z.infer<typeof researchCatalogSchema>["recipes"][number];
type Model = z.infer<typeof scopeSchema>;
type Purpose = z.infer<typeof purpose>;

export type ResearchRefusal =
  | "invalid-fixture-lease"
  | "model-unavailable"
  | "artifact-unavailable"
  | "rights-incomplete"
  | "rights-withdrawn"
  | "recipe-not-permitted"
  | "ingest-not-approved"
  | "customer-training-not-permitted"
  | "input-cap-exceeded"
  | "lease-unavailable"
  | "artifact-mismatch";

export class ResearchRefused extends Error {
  constructor(readonly reason: ResearchRefusal) {
    super(reason);
  }
}

function indexById<T extends { id: string }>(records: T[]) {
  const index = new Map(records.map(record => [record.id, record]));
  if (index.size !== records.length) throw new ResearchRefused("invalid-fixture-lease");
  return index;
}

interface Lease {
  nodeId: string;
  recipe: Recipe;
  end: number;
  inputs: Set<string>;
  requiredRights: Set<string>;
  disabled: boolean;
}

/** Local admission/read fixture for #454. It has no URL issuer, node route,
 * production registry adapter or execution API. The store is private to the
 * broker and never addressed by a path supplied by a node. */
export class FixtureResearchGate {
  private readonly artifacts: Map<string, Artifact>;
  private readonly rights: Map<string, ComputeRights>;
  private readonly models: Map<string, Model>;
  private readonly recipes: Map<string, Recipe>;
  private readonly leases = new Map<string, Lease>();
  private readonly withdrawn = new Set<string>();
  private readonly getBytes: (id: string) => Promise<Uint8Array | null>;
  private readonly clock: () => number;

  constructor(catalog: unknown, getBytes: (id: string) => Promise<Uint8Array | null>, clock: () => number) {
    const validated = researchCatalogSchema.parse(catalog);
    this.artifacts = indexById(validated.artifacts);
    // An invalid record is absent. Multiple rows naming the same record are
    // ambiguous even if only one is well formed, so none of them grant rights.
    const ids = new Map<string, number>();
    for (const raw of validated.rights) {
      if (raw && typeof raw === "object" && "id" in raw && typeof raw.id === "string")
        ids.set(raw.id, (ids.get(raw.id) ?? 0) + 1);
    }
    this.rights = new Map();
    for (const raw of validated.rights) {
      const parsed = computeRightsSchema.safeParse(raw);
      if (parsed.success && ids.get(parsed.data.id) === 1) this.rights.set(parsed.data.id, parsed.data);
    }
    this.models = indexById(validated.models);
    this.recipes = indexById(validated.recipes);
    this.getBytes = getBytes;
    this.clock = clock;
  }

  private permitted(artifact: Artifact, recipe: Recipe, use = recipe.purpose) {
    const rights = this.rights.get(artifact.rightsId);
    if (!rights || rights.assetId !== artifact.id || rights.digest !== artifact.digest || rights.permission.status === "unresolved")
      throw new ResearchRefused("rights-incomplete");
    if (this.withdrawn.has(rights.id) || rights.permission.status === "revoked")
      throw new ResearchRefused("rights-withdrawn");
    if (!rights.approval.approvedRecipes.includes(recipe.id) || !rights.approval.purpose.includes(use))
      throw new ResearchRefused("recipe-not-permitted");
    if (rights.source.origin === "customer-project" && use === "training" && !rights.approval.customerTrainingConsent)
      throw new ResearchRefused("customer-training-not-permitted");
    // External and customer storage are outside this repository fixture even if their metadata is complete.
    if (!/^fixture:\/\/[a-z0-9][a-z0-9._/-]{0,180}$/.test(rights.source.reference) || rights.source.origin !== "authored-fixture")
      throw new ResearchRefused("ingest-not-approved");
    return rights.id;
  }

  private artifact(artifactId: string) {
    const artifact = this.artifacts.get(artifactId);
    if (!artifact) throw new ResearchRefused("artifact-unavailable");
    return artifact;
  }

  admit(input: unknown) {
    const request = fixtureLeaseInputSchema.safeParse(input);
    if (!request.success || this.leases.has(request.data.id))
      throw new ResearchRefused("invalid-fixture-lease");
    const { id: leaseId, nodeId, recipeId, cap } = request.data;
    const recipe = this.recipes.get(recipeId);
    if (!recipe || new Set(recipe.inputs).size !== recipe.inputs.length)
      throw new ResearchRefused("invalid-fixture-lease");

    const requiredRights = new Set<string>();
    const declaredWeights = recipe.inputs.filter(id => this.artifact(id).kind === "weights");
    if (declaredWeights.length || recipe.modelId || recipe.purpose === "inference") {
      const model = this.models.get(recipe.modelId ?? "");
      if (!model || declaredWeights.length !== 1 || declaredWeights[0] !== model.weightsId)
        throw new ResearchRefused("model-unavailable");
      // An approved evaluation/inference lease does not confer access to the
      // lineage payload, but withdrawing that payload invalidates derived weights.
      for (const datasetId of model.trainingDatasetIds) {
        const dataset = this.artifact(datasetId);
        if (dataset.kind !== "dataset") throw new ResearchRefused("model-unavailable");
        requiredRights.add(this.permitted(dataset, recipe, "training"));
      }
    }

    let bytes = 0;
    for (const artifactId of recipe.inputs) {
      const artifact = this.artifact(artifactId);
      requiredRights.add(this.permitted(artifact, recipe));
      bytes += artifact.bytes;
    }
    if (bytes > cap.inputBytes) throw new ResearchRefused("input-cap-exceeded");
    const end = this.clock() + cap.wallMs;
    this.leases.set(leaseId, { nodeId, recipe, end, inputs: new Set(recipe.inputs), requiredRights, disabled: false });
    return { leaseId, nodeId, recipeId, expiresMs: end };
  }

  private current(leaseId: string, nodeId: string, artifactId: string) {
    const lease = this.leases.get(leaseId);
    if (!lease || lease.disabled || lease.end <= this.clock() || lease.nodeId !== nodeId || !lease.inputs.has(artifactId))
      throw new ResearchRefused("lease-unavailable");
    const artifact = this.artifact(artifactId);
    this.permitted(artifact, lease.recipe);
    return artifact;
  }

  async read(leaseId: string, nodeId: string, artifactId: string) {
    const artifact = this.current(leaseId, nodeId, artifactId);
    const data = await this.getBytes(artifact.id);
    this.current(leaseId, nodeId, artifactId);
    if (!data || data.byteLength !== artifact.bytes) throw new ResearchRefused("artifact-mismatch");
    const bytes = Uint8Array.from(data);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    this.current(leaseId, nodeId, artifactId);
    if (Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("") !== artifact.digest)
      throw new ResearchRefused("artifact-mismatch");
    return bytes;
  }

  withdraw(rightsId: string) {
    if (!this.rights.has(rightsId)) throw new ResearchRefused("rights-incomplete");
    this.withdrawn.add(rightsId);
    const affectedLeases: string[] = [];
    this.leases.forEach((lease, id) => {
      if (lease.disabled || lease.end <= this.clock() || !lease.requiredRights.has(rightsId)) return;
      lease.disabled = true;
      affectedLeases.push(id);
    });
    return { rightsId, affectedLeases: affectedLeases.sort() };
  }
}
